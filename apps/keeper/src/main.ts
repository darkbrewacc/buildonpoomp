import { Connection } from "@solana/web3.js";
import { getPlatformState } from "@bop/sdk";
import { instanceLockName, startupVerdict } from "./guards.js";
import { lockClient, takeInstanceLock, type InstanceLock } from "./instance-lock.js";
import { Chain } from "./chain.js";
import { describeConfig, loadConfig } from "./config.js";
import { startHealthServer } from "./health.js";
import { Keeper } from "./keeper.js";
import { createLogger, errorMessage } from "./log.js";
import { DryRepo, PgRepo, type Repo } from "./repo.js";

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
  const startedAt = new Date().toISOString();
  const longest = Math.max(...Object.values(cfg.intervals)) * 1000;
  const server = await startHealthServer(cfg.port, () => {
    // the loop stamps lastLoopAt at least once a second while idle; a long task (a big snapshot) may hold it for a while
    const staleMs = Date.now() - keeper.lastLoopAt;
    const ok = !keeper.isStopping && staleMs < Math.max(10 * 60_000, 3 * longest);
    // P0.12b: the pump.fun watch is a note, never a reason to answer 503
    const u = keeper.upstreamStatus;
    return {
      ok,
      body: {
        status: keeper.isStopping ? "stopping" : ok ? "ok" : "stalled",
        dryRun: cfg.dryRun,
        startedAt,
        keeper: cfg.keeper.publicKey.toBase58(),
        programId: cfg.programId.toBase58(),
        coins: keeper.coinCount,
        msSinceLoop: staleMs,
        upstreamChanged: u?.changed ?? null,
        upstreamConfigChanged: u?.configChanged ?? null,
        upstream: u,
        // SR-06: a task that ran out of its time budget. Reported apart from liveness: a keeper working through
        // a backlog is alive, and restarting it would only start the backlog again.
        overruns: keeper.overruns,
        tasks: keeper.status,
      },
    };
  }, keeper.files);
  const addr = server.address();
  log.info("health endpoint listening", { port: typeof addr === "object" && addr ? addr.port : cfg.port, path: "/healthz", files: ["/epoch-files/<mint>/<asset>/<epoch id>.json", "/epoch-files/<mint>/index.json", "/samples/<mint>/<sample id>.bin", "/early/<mint>.json"] });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutting down", { signal });
    const clean = await keeper.stop();
    if (!clean) log.warn("a task was still running after the shutdown timeout; exiting anyway (its transaction, if any, is re-checked on the next start)");
    await new Promise<void>((r) => server.close(() => r()));
    await lock?.release();
    await repo.close().catch((e) => log.warn("database close failed", { error: errorMessage(e) }));
    log.info("stopped");
    process.exit(clean ? 0 : 1);
  };
  // without the lock another copy may start: stop rather than run beside it
  onLockLost = (why) => {
    log.error("ALERT: the instance lock was lost; stopping so that two keepers never run with the same keys", { why });
    void shutdown("lock lost");
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { error: errorMessage(e) }));

  keeper.start();
}

main().catch((e) => {
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "keeper failed to start", error: errorMessage(e) }) + "\n");
  process.exit(1);
});
