// The coin scanner as a service of its own (docs/SCANNER.md):
//   npx tsx src/scanner/main.ts        or, built:  node dist/scanner/main.js
//
// The same tasks the keeper runs when SCANNER_ENABLED=true, without the
// keeper: it reads RPC_URL (or SCANNER_RPC_URL when that is set), DATABASE_URL,
// the SCANNER_* settings (SCANNER_PRICE_ENABLED among them: the SOL/USD price
// needs no key) and, for the provider lookups alone, IDENTITY_RECHECK_DAYS,
// FUNDER_RECHECK_DAYS, VALUE_RECHECK_HOURS and HELIUS_API_KEY, and nothing else. On a public cluster this is
// the way to run it: a process and an RPC key of its own, so that nothing it
// reads is taken from what the keeper's cranks need. It loads no keypair and asks for none (KEEPER_KEYPAIR and
// REWARDS_KEYPAIR are never read here), it signs nothing and sends nothing.
// It refuses to start unless SCANNER_ENABLED=true, and on mainnet unless the
// owner's approval phrase is set (scanner/guards.ts).
//
// Two scanners on one database do no harm to the figures: a slot is applied
// once (the cursor row is locked while it is written), so the second one only
// costs RPC calls.
import { Connection } from "@solana/web3.js";
import { hostOf, loadScannerServiceConfig, scannerWantsKey } from "../config.js";
import { publicScanner, startHealthServer } from "../health.js";
import { createLogger, errorMessage } from "../log.js";
import { PgScanRepo } from "../repo-scan.js";
import { clusterRefusal, scanClusterOf, scannerVerdict } from "./guards.js";
import type { IdentityFetch } from "./identity.js";
import { Scanner } from "./scanner.js";
import { BlockFollower } from "./source.js";

async function main(): Promise<void> {
  const cfg = loadScannerServiceConfig();
  const log = createLogger(cfg.logLevel, { service: "bop-scanner" });
  if (!cfg.scanner.enabled) throw new Error("SCANNER_ENABLED is not true: the scanner is off and reads nothing");
  const rpcUrlName = process.env.SCANNER_RPC_URL?.trim() ? "SCANNER_RPC_URL" : "RPC_URL";
  log.info("starting", { rpcHost: hostOf(cfg.rpcUrl), rpcUrlName, ...cfg.scanner });

  const connection = new Connection(cfg.rpcUrl, { commitment: cfg.scanner.commitment });
  // Which cluster is this really, and may the scanner read it? Decided before the database is touched.
  const genesisHash = await connection.getGenesisHash().catch(() => null);
  const verdict = scannerVerdict({ rpcUrl: cfg.rpcUrl, rpcUrlName }, process.env, genesisHash);
  if (verdict.refusals.length > 0) {
    for (const r of verdict.refusals) log.error("refusing to start", { cluster: verdict.cluster, reason: r });
    throw new Error(`refusing to start on ${verdict.cluster}: ${verdict.refusals.join("; ")}`);
  }
  const cluster = scanClusterOf(verdict.cluster);
  if (cluster === null) throw new Error(`refusing to start: "${verdict.cluster}" is not a cluster the scan tables can name`);
  log.info("cluster checked", { cluster });
  const repo = PgScanRepo.connect(cfg.databaseUrl, cfg.databaseSsl);
  await repo.ping();
  // One database, one network: a cursor row of another cluster means these tables hold another network's coins.
  const mixed = clusterRefusal(cluster, await repo.claimCluster(cluster));
  if (mixed !== null) {
    log.error("refusing to start", { cluster, reason: mixed });
    await repo.close().catch(() => {});
    throw new Error(`refusing to start on ${cluster}: ${mixed}`);
  }

  // The provider lookups (identity, funding, wallet value): each only with its switch, a key, and mainnet-beta. The
  // key is handed to the scanner as an object that prints as "[set]"; the request function is Node's own fetch and
  // nothing else.
  const identityFetch: IdentityFetch = (url, init) => fetch(url, init);
  const wanted = scannerWantsKey(cfg.scanner);
  const identity = wanted && cfg.identityKey ? { fetch: identityFetch, key: cfg.identityKey } : null;
  if (wanted && !cfg.identityKey) log.warn("a provider lookup is switched on (SCANNER_IDENTITY_ENABLED, SCANNER_FUNDERS_ENABLED or SCANNER_VALUES_ENABLED) and HELIUS_API_KEY is not set: no lookup is made");
  else if (identity && cluster !== "mainnet-beta") log.warn("the provider lookups are for mainnet-beta wallets: none is made on this cluster", { cluster });
  else if (identity) {
    if (cfg.scanner.identity.enabled) log.info("identity lookups on", { ...cfg.scanner.identity, intervalSecs: cfg.scanner.intervals.scanIdentity });
    if (cfg.scanner.funders.enabled) log.info("funding lookups on", { ...cfg.scanner.funders, intervalSecs: cfg.scanner.intervals.scanFunders });
    if (cfg.scanner.values.enabled) log.info("wallet value lookups on", { ...cfg.scanner.values, intervalSecs: cfg.scanner.intervals.scanValues });
  }

  const scanner = new Scanner({ cfg: cfg.scanner, source: new BlockFollower(connection, { commitment: cfg.scanner.commitment, concurrency: cfg.scanner.blockConcurrency }), repo, log, connection, cluster, identity });
  // The SOL/USD price: with its switch, and on mainnet-beta only. One read of two accounts a pass, on this node.
  if (cfg.scanner.price.enabled && !scanner.priceOn) log.warn("SCANNER_PRICE_ENABLED is set, and the SOL/USD price is read on mainnet-beta only: none is read on this cluster", { cluster });
  else if (scanner.priceOn) log.info("SOL/USD price reads on", { intervalSecs: cfg.scanner.intervals.scanPrice });
  const startedAt = new Date().toISOString();
  // A lookup task's interval counts only where that task runs: with the lookup off it is a setting of nothing, and
  // it must not stretch the time after which a silent loop is called stalled. The same holds for the price task.
  const { scanIdentity: identityInterval, scanFunders: fundersInterval, scanValues: valuesInterval, scanPrice: priceInterval, ...otherIntervals } = cfg.scanner.intervals;
  const longest = Math.max(...Object.values(otherIntervals), scanner.identityOn ? identityInterval : 0, scanner.fundersOn ? fundersInterval : 0, scanner.valuesOn ? valuesInterval : 0, scanner.priceOn ? priceInterval : 0, cfg.scanner.budgetSecs) * 1000;
  const server = await startHealthServer(cfg.port, () => {
    // liveness only, as the keeper's: the loop is running and not stopping
    const staleMs = Date.now() - scanner.lastLoopAt;
    const ok = !scanner.isStopping && staleMs < Math.max(10 * 60_000, 3 * longest);
    return { ok, body: { status: scanner.isStopping ? "stopping" : ok ? "ok" : "stalled", startedAt, msSinceLoop: staleMs, scanner: publicScanner(scanner.report()) } };
  });
  const addr = server.address();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutting down", { signal });
    const clean = await scanner.stop();
    if (!clean) log.warn("a pass was still running after the shutdown timeout; exiting anyway (the slot is read again on the next start)");
    await new Promise<void>((r) => server.close(() => r()));
    await repo.close().catch((e) => log.warn("database close failed", { error: errorMessage(e) }));
    log.info("stopped");
    process.exit(clean ? 0 : 1);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { error: errorMessage(e) }));
  log.info("health endpoint listening", { port: typeof addr === "object" && addr ? addr.port : cfg.port, path: "/healthz" });

  scanner.start();
}

main().catch((e) => {
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "scanner failed to start", error: errorMessage(e) }) + "\n");
  process.exit(1);
});
