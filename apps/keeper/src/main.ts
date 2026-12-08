import { Connection } from "@solana/web3.js";
import { getPlatformState } from "@bop/sdk";
import { instanceLockName, startupVerdict } from "./guards.js";
import { lockClient, takeInstanceLock, type InstanceLock } from "./instance-lock.js";
import { Chain } from "./chain.js";
import { describeConfig, hostOf, loadConfig, scannerWantsKey } from "./config.js";
import { healthSnapshot, startHealthServer } from "./health.js";
import { Keeper } from "./keeper.js";
import { createLogger, errorMessage } from "./log.js";
import { DryRepo, PgRepo, type Repo } from "./repo.js";
import { PgScanRepo } from "./repo-scan.js";
import { clusterRefusal, scanClusterOf, scannerVerdict } from "./scanner/guards.js";
import type { IdentityFetch } from "./scanner/identity.js";
import { Scanner } from "./scanner/scanner.js";
import { BlockFollower } from "./scanner/source.js";

async function main(): Promise<void> {
  const cfg = loadConfig();
  const log = createLogger(cfg.logLevel, { service: "bop-keeper" });
  log.info("starting", describeConfig(cfg));
  if (cfg.dryRun) log.warn("DRY_RUN is on: transactions are simulated, never sent, and nothing is written to the database");

  const connection = new Connection(cfg.rpcUrl, { commitment: "confirmed" });
  // KF8: which cluster is this really, and may this configuration run on it? Decided before the database is
  // touched and before anything could be signed. Mainnet needs the owner's approval phrase and more (guards.ts).
  const genesisHash = await connection.getGenesisHash().catch(() => null);
  const platform = genesisHash ? await getPlatformState(connection, { programId: cfg.programId }).catch(() => null) : null;
  const verdict = startupVerdict(cfg, process.env, { genesisHash, platform });
  for (const w of verdict.warnings) log.warn(w, { cluster: verdict.cluster });
  if (verdict.refusals.length > 0) {
    for (const r of verdict.refusals) log.error("refusing to start", { cluster: verdict.cluster, reason: r });
    throw new Error(`refusing to start on ${verdict.cluster}: ${verdict.refusals.join("; ")}`);
  }
  log.info("cluster checked", { cluster: verdict.cluster });
  const pg = cfg.databaseUrl ? PgRepo.connect(cfg.databaseUrl, cfg.databaseSsl) : null;
  const repo: Repo = cfg.dryRun ? new DryRepo(pg) : (pg as PgRepo);
  await repo.ping();
  // KF9: one keeper per pair of keys. A dry run signs nothing and takes no lock.
  let lock: InstanceLock | null = null;
  let onLockLost: (why: string) => void = () => {};
  if (!cfg.dryRun && cfg.databaseUrl && genesisHash) {
    lock = await takeInstanceLock(lockClient(cfg.databaseUrl, cfg.databaseSsl), instanceLockName(genesisHash, cfg.programId, cfg.keeper.publicKey, cfg.rewardsKey.publicKey), (why) => onLockLost(why));
    if (!lock) throw new Error("another keeper is already running with these keys against this database (the instance lock is held). Two keepers with the same keys race each other, so this one stops. If the other one is gone, its lock goes with its database connection: wait a moment and start again.");
    log.info("instance lock taken");
  }

  const chain = new Chain({ connection, programId: cfg.programId, payer: cfg.keeper, dryRun: cfg.dryRun, priorityFeeMicroLamports: cfg.priorityFeeMicroLamports, log, confirmPollMs: cfg.confirmPollMs });
  const balance = BigInt(await connection.getBalance(cfg.keeper.publicKey, "confirmed"));
  if (balance < cfg.minKeeperBalanceLamports) log.warn("keeper balance is low", { balance, wanted: cfg.minKeeperBalanceLamports });
  // The rewards key pays the rent of every reward round it posts. When it is a wallet of its own it needs SOL of its
  // own: a dry one posts nothing, and on a coin with the stall rule that ends with the holders' money going to the burn.
  if (!cfg.rewardsKey.publicKey.equals(cfg.keeper.publicKey)) {
    const rewardsBalance = BigInt(await connection.getBalance(cfg.rewardsKey.publicKey, "confirmed"));
    if (rewardsBalance < cfg.minKeeperBalanceLamports) log.warn("rewards key balance is low: it pays the rent of every reward round it posts", { rewardsKey: cfg.rewardsKey.publicKey.toBase58(), balance: rewardsBalance, wanted: cfg.minKeeperBalanceLamports });
  }

  const keeper = new Keeper(cfg, chain, repo, log);
  // The coin scanner (docs/SCANNER.md): off unless SCANNER_ENABLED=true. It is given a connection and SQL of its
  // own, never the keys or `chain`, and it runs in a loop of its own. Whatever goes wrong while it is set up, or
  // later inside it, is logged and the keeper carries on without it. A wrong SCANNER_* setting is one of those.
  let scanner: Scanner | null = null;
  let scanRepo: PgScanRepo | null = null;
  if (cfg.scannerConfigError) log.child({ part: "scanner" }).error("a scanner setting is wrong: the scanner stays off and the keeper runs without it", { error: cfg.scannerConfigError });
  if (cfg.scanner.enabled) {
    const slog = log.child({ part: "scanner" });
    try {
      if (cfg.dryRun || !cfg.databaseUrl) slog.warn("SCANNER_ENABLED is set, but a dry run writes nothing: the scanner stays off");
      else {
        // A Connection of the scanner's own, never the keeper's object: its block reads are many and large, and a
        // rate limit answered to them must not make a crank's read wait behind their retries. With SCANNER_RPC_URL
        // it is a node of its own as well, which is what keeps the two apart for good: on one URL they still share
        // that plan's rate limit (README, "The coin scanner").
        const own = cfg.scannerRpcUrl !== null;
        const scanConnection = new Connection(cfg.scannerRpcUrl ?? cfg.rpcUrl, { commitment: cfg.scanner.commitment });
        const scanGenesis = own ? await scanConnection.getGenesisHash().catch(() => null) : genesisHash;
        const sv = own ? scannerVerdict({ rpcUrl: cfg.scannerRpcUrl!, rpcUrlName: "SCANNER_RPC_URL" }, process.env, scanGenesis, genesisHash) : scannerVerdict(cfg, process.env, scanGenesis);
        if (sv.refusals.length > 0) for (const r of sv.refusals) slog.error("the scanner stays off", { cluster: sv.cluster, reason: r });
        else {
          const scanCluster = scanClusterOf(sv.cluster);
          if (scanCluster === null) throw new Error(`"${sv.cluster}" is not a cluster the scan tables can name`);
          scanRepo = PgScanRepo.connect(cfg.databaseUrl, cfg.databaseSsl);
          await scanRepo.ping();
          // One database, one network: a cursor row of another cluster means these tables hold another network's coins.
          const mixed = clusterRefusal(scanCluster, await scanRepo.claimCluster(scanCluster));
          if (mixed !== null) throw new Error(mixed);
          // The provider lookups (identity, funding, wallet value): each only with its switch, a key, and mainnet-beta.
          // Node's own fetch and nothing else.
          const identityFetch: IdentityFetch = (url, init) => fetch(url, init);
          const wanted = scannerWantsKey(cfg.scanner);
          const identity = wanted && cfg.scannerIdentityKey ? { fetch: identityFetch, key: cfg.scannerIdentityKey } : null;
          if (wanted && !cfg.scannerIdentityKey) slog.warn("a provider lookup is switched on (SCANNER_IDENTITY_ENABLED, SCANNER_FUNDERS_ENABLED or SCANNER_VALUES_ENABLED) and HELIUS_API_KEY is not set: no lookup is made");
          else if (identity && scanCluster !== "mainnet-beta") slog.warn("the provider lookups are for mainnet-beta wallets: none is made on this cluster", { cluster: scanCluster });
          scanner = new Scanner({ cfg: cfg.scanner, source: new BlockFollower(scanConnection, { commitment: cfg.scanner.commitment, concurrency: cfg.scanner.blockConcurrency }), repo: scanRepo, log: slog, connection: scanConnection, cluster: scanCluster, identity });
          // The SOL/USD price: with its switch, and on mainnet-beta only, through the scanner's own connection. No key.
          if (cfg.scanner.price.enabled && !scanner.priceOn) slog.warn("SCANNER_PRICE_ENABLED is set, and the SOL/USD price is read on mainnet-beta only: none is read on this cluster", { cluster: scanCluster });
          slog.info("scanner on", { cluster: sv.cluster, rpcHost: hostOf(cfg.scannerRpcUrl ?? cfg.rpcUrl), ownNode: own, ...cfg.scanner });
          if (!own && sv.cluster !== "local") slog.warn("the scanner reads through the keeper's own RPC_URL and shares its rate limit with the cranks; on a public cluster give it SCANNER_RPC_URL, or run it as a service of its own (src/scanner/main.ts)");
        }
      }
    } catch (e) {
      slog.error("the scanner could not be set up and stays off", { error: errorMessage(e) });
      await scanRepo?.close().catch(() => {});
      scanner = null;
      scanRepo = null;
    }
  }
  const startedAt = new Date().toISOString();
  const longest = Math.max(...Object.values(cfg.intervals)) * 1000;
  const server = await startHealthServer(
    cfg.port,
    // the loop stamps lastLoopAt at least once a second while idle; a long task (a big snapshot) may hold it for a while
    () => healthSnapshot({ stopping: keeper.isStopping, staleMs: Date.now() - keeper.lastLoopAt, longestIntervalMs: longest, dryRun: cfg.dryRun, startedAt, keeper: cfg.keeper.publicKey.toBase58(), programId: cfg.programId.toBase58(), coins: keeper.coinCount, upstream: keeper.upstreamStatus, overruns: keeper.overruns, alerts: keeper.alerts, tasks: keeper.status, scanner: scanner?.report() ?? null }),
    keeper.files,
  );
  const addr = server.address();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutting down", { signal });
    // the scanner is asked first, so both wind down at once; it sends nothing, so a pass cut short is simply read again
    const scanStopped = scanner?.stop();
    const clean = await keeper.stop();
    if (!clean) log.warn("a task was still running after the shutdown timeout; exiting anyway (its transaction, if any, is re-checked on the next start)");
    if (scanStopped && !(await scanStopped)) log.warn("the scanner was still in a pass after the shutdown timeout; exiting anyway (it reads the slot again on the next start)");
    await new Promise<void>((r) => server.close(() => r()));
    await lock?.release();
    await scanRepo?.close().catch((e) => log.warn("scanner database close failed", { error: errorMessage(e) }));
    await repo.close().catch((e) => log.warn("database close failed", { error: errorMessage(e) }));
    log.info("stopped");
    process.exit(clean ? 0 : 1);
  };
  // without the lock another copy may start: stop rather than run beside it
  onLockLost = (why) => {
    log.error("ALERT: the instance lock was lost; stopping so that two keepers never run with the same keys", { why });
    void shutdown("lock lost");
  };
  // a loss that came while the handler above was not in place yet (the start-up reads between taking the lock and
  // here) was only recorded: act on it now, before the loop starts
  const early = lock?.lostWhy();
  if (early) {
    onLockLost(early);
    return;
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { error: errorMessage(e) }));
  // Said only now, with the signal handlers in place: whoever waits for this line before sending SIGTERM (a
  // supervisor, a test) gets a clean stop. Said earlier, a signal in the gap ended the process with no "stopped".
  log.info("health endpoint listening", { port: typeof addr === "object" && addr ? addr.port : cfg.port, path: "/healthz", files: ["/epoch-files/<mint>/<asset>/<epoch id>.json", "/epoch-files/<mint>/index.json", "/samples/<mint>/<sample id>.bin", "/early/<mint>.json"] });

  keeper.start();
  scanner?.start();
}

main().catch((e) => {
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "keeper failed to start", error: errorMessage(e) }) + "\n");
  process.exit(1);
});
