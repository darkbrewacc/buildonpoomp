// The coin scanner's switches (docs/SCANNER.md): off by default, its settings
// and their validation, the mainnet guard, that it runs with no key, and that
// a failure inside it stays inside it. No network, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, type Connection } from "@solana/web3.js";
import { describeConfig, loadConfig, loadScannerConfig, loadScannerServiceConfig } from "../src/config.js";
import { KEEPER_MAINNET_APPROVAL_PHRASE } from "../src/guards.js";
import { healthSnapshot, publicScanner } from "../src/health.js";
import { createLogger } from "../src/log.js";
import type { ScanRepo } from "../src/repo-scan.js";
import { scannerVerdict } from "../src/scanner/guards.js";
import { SCANNER_TASKS, Scanner } from "../src/scanner/scanner.js";
import type { ScanSource } from "../src/scanner/source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const kp = Keypair.generate();
const base = { RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db", KEEPER_KEYPAIR: JSON.stringify([...kp.secretKey]), BOP_VAULT_PROGRAM_ID: Keypair.generate().publicKey.toBase58() };
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOCAL = Keypair.generate().publicKey.toBase58();

test("the scanner is off by default, and its settings have defaults that are validated either way", () => {
  const c = loadConfig(base);
  assert.equal(c.scanner.enabled, false);
  assert.deepEqual(c.scanner, {
    enabled: false,
    commitment: "confirmed",
    intervals: { scan: 2, scanHolders: 30, scanIdentity: 300, scanFunders: 300, scanValues: 300, scanPrice: 60, scanPrune: 60 },
    maxBlocksPerTick: 60,
    blockConcurrency: 4,
    budgetSecs: 120,
    holdersMaxCoinsPerTick: 5,
    tradeDays: 7,
    pruneBatch: 20_000,
    identity: { enabled: false, recheckDays: 30, maxRequestsPerTick: 10, maxCoinsPerTick: 20 },
    funders: { enabled: false, recheckDays: 30, maxRequestsPerTick: 10, maxCoinsPerTick: 20 },
    values: { enabled: false, recheckHours: 24, maxRequestsPerTick: 10, maxCoinsPerTick: 20 },
    price: { enabled: false },
  }, "the owner's decision of 2026-12-09 (spec S2.2) adds the SOL/USD price task: its interval (60 seconds) and its switch, off by default; every other default is as it was");
  assert.equal(c.scannerIdentityKey, null);
  // what is logged at start says only that it is off
  assert.deepEqual(describeConfig(c).scanner, { enabled: false });
  for (const off of ["", "false", "0", "no", "off"]) assert.equal(loadScannerConfig({ SCANNER_ENABLED: off }).enabled, false);
  for (const on of ["true", "1", "yes", "on", "TRUE"]) assert.equal(loadScannerConfig({ SCANNER_ENABLED: on }).enabled, true);
  assert.throws(() => loadScannerConfig({ SCANNER_ENABLED: "maybe" }), /SCANNER_ENABLED/);
  // A typing mistake in a scanner setting never keeps the keeper from starting, with the scanner off or asked for:
  // the keeper's own loader gives a scanner that is off, with its defaults, and keeps the reason for the log.
  for (const [name, bad] of [["SCANNER_TRADE_DAYS", "soon"], ["SCANNER_COMMITMENT", "processed"], ["SCANNER_INTERVAL_SECS", "0"], ["SCANNER_ENABLED", "maybe"], ["SCANNER_RPC_URL", "ftp://rpc.example.invalid/?api-key=abc123"]] as const) {
    for (const asked of [{}, { SCANNER_ENABLED: "true" }]) {
      const typo = loadConfig({ ...base, ...asked, [name]: bad });
      assert.deepEqual(typo.scanner, c.scanner, `${name}=${bad}: the scanner is off, with its defaults`);
      assert.match(typo.scannerConfigError ?? "", new RegExp(name));
      assert.equal(typo.scannerRpcUrl, null);
      assert.deepEqual(describeConfig(typo).scanner, { enabled: false, configError: typo.scannerConfigError }, "and what is logged at start says why");
      assert.equal(JSON.stringify(describeConfig(typo)).includes("abc123"), false, "a mistyped URL is not repeated: it may carry a key");
      // everything of the keeper's own is what it is without the mistake
      assert.deepEqual({ ...typo, scannerConfigError: null, keeper: null, rewardsKey: null, sampleMasterSecret: null }, { ...c, keeper: null, rewardsKey: null, sampleMasterSecret: null });
    }
  }
  assert.deepEqual([c.scannerConfigError, c.scannerRpcUrl], [null, null]);
  // the scanner's own service has nothing else to run: there the mistake still stops the start
  assert.throws(() => loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db", SCANNER_TRADE_DAYS: "soon" }), /SCANNER_TRADE_DAYS/);
  // a mistake in a setting of the keeper's own stops it, as before
  assert.throws(() => loadConfig({ ...base, TASK_BUDGET_SECS: "0" }), /TASK_BUDGET_SECS/);

  const on = loadConfig({ ...base, SCANNER_ENABLED: "true", SCANNER_COMMITMENT: "Finalized", SCANNER_INTERVAL_SECS: "5", SCANNER_HOLDERS_INTERVAL_SECS: "90", SCANNER_PRUNE_INTERVAL_SECS: "600", SCANNER_MAX_BLOCKS_PER_TICK: "200", SCANNER_BLOCK_CONCURRENCY: "8", TASK_BUDGET_SECS: "30", SCANNER_HOLDERS_MAX_COINS_PER_TICK: "2", SCANNER_TRADE_DAYS: "30", SCANNER_PRUNE_BATCH: "500" });
  assert.deepEqual(on.scanner, { enabled: true, commitment: "finalized", intervals: { scan: 5, scanHolders: 90, scanIdentity: 300, scanFunders: 300, scanValues: 300, scanPrice: 60, scanPrune: 600 }, maxBlocksPerTick: 200, blockConcurrency: 8, budgetSecs: 30, holdersMaxCoinsPerTick: 2, tradeDays: 30, pruneBatch: 500, identity: { enabled: false, recheckDays: 30, maxRequestsPerTick: 10, maxCoinsPerTick: 20 }, funders: { enabled: false, recheckDays: 30, maxRequestsPerTick: 10, maxCoinsPerTick: 20 }, values: { enabled: false, recheckHours: 24, maxRequestsPerTick: 10, maxCoinsPerTick: 20 }, price: { enabled: false } }, "the owner's decision of 2026-12-09 (spec S2.2) adds the SOL/USD price task: its default interval and its switch, off, beside the settings given");
  assert.equal(on.taskBudgetSecs, 30, "the scanner's budget is the keeper's own TASK_BUDGET_SECS");
  assert.deepEqual(describeConfig(on).scanner, on.scanner);

  // SCANNER_RPC_URL: a node of the scanner's own. Only its host is ever logged.
  const own = loadConfig({ ...base, SCANNER_ENABLED: "true", SCANNER_RPC_URL: "https://scan.example.invalid/v1?api-key=abc123" });
  assert.deepEqual([own.scannerRpcUrl, own.rpcUrl, own.scannerConfigError], ["https://scan.example.invalid/v1?api-key=abc123", base.RPC_URL, null]);
  assert.deepEqual(describeConfig(own).scanner, { ...own.scanner, rpcHost: "scan.example.invalid" });
  assert.equal(JSON.stringify(describeConfig(own)).includes("abc123"), false);
  assert.equal("rpcUrl" in own.scanner, false, "the scanner's settings are logged whole, so the URL is not among them");
  // as a service of its own it reads through SCANNER_RPC_URL when that is set, and needs no RPC_URL then
  assert.equal(loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899", SCANNER_RPC_URL: "http://127.0.0.1:28899", DATABASE_URL: "postgres://u@h/db" }).rpcUrl, "http://127.0.0.1:28899");
  assert.equal(loadScannerServiceConfig({ SCANNER_RPC_URL: "http://127.0.0.1:28899", DATABASE_URL: "postgres://u@h/db" }).rpcUrl, "http://127.0.0.1:28899");
  assert.throws(() => loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899", SCANNER_RPC_URL: "ws://x", DATABASE_URL: "postgres://u@h/db" }), /SCANNER_RPC_URL must be an http\(s\) URL$/);

  for (const [name, bad] of [
    ["SCANNER_COMMITMENT", "processed"],
    ["SCANNER_COMMITMENT", "recent"],
    ["SCANNER_INTERVAL_SECS", "0"],
    ["SCANNER_INTERVAL_SECS", "1.5"],
    ["SCANNER_HOLDERS_INTERVAL_SECS", "0"],
    ["SCANNER_PRUNE_INTERVAL_SECS", "-1"],
    ["SCANNER_MAX_BLOCKS_PER_TICK", "0"],
    ["SCANNER_MAX_BLOCKS_PER_TICK", "10001"],
    ["SCANNER_BLOCK_CONCURRENCY", "0"],
    ["SCANNER_BLOCK_CONCURRENCY", "33"],
    ["SCANNER_HOLDERS_MAX_COINS_PER_TICK", "0"],
    ["SCANNER_TRADE_DAYS", "0"],
    ["SCANNER_TRADE_DAYS", "3651"],
    ["SCANNER_PRUNE_BATCH", "0"],
    ["SCANNER_PRUNE_BATCH", "many"],
  ] as const) {
    assert.throws(() => loadScannerConfig({ [name]: bad }), new RegExp(name), `${name}=${bad}`);
  }
});

test("the scanner runs with no key: its own service reads none, and its code holds, signs and sends nothing", () => {
  // as a service of its own: a node, the database, the SCANNER_* settings. No KEEPER_KEYPAIR, no program id.
  const s = loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db", SCANNER_ENABLED: "true" });
  assert.deepEqual(Object.keys(s).sort(), ["databaseSsl", "databaseUrl", "identityKey", "logLevel", "port", "rpcUrl", "scanner"]);
  assert.equal(s.scanner.enabled, true);
  // a keypair in the environment is not read: a broken one would throw if it were
  assert.equal(loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db", KEEPER_KEYPAIR: "not-a-key", REWARDS_KEYPAIR: "not-a-key" }).scanner.enabled, false);
  assert.throws(() => loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899" }), /DATABASE_URL/, "there is no dry run of the scanner: with nowhere to write it does not start");
  assert.throws(() => loadScannerServiceConfig({ DATABASE_URL: "postgres://u@h/db" }), /RPC_URL/);
  assert.throws(() => loadScannerServiceConfig({ RPC_URL: "ftp://x", DATABASE_URL: "postgres://u@h/db" }), /RPC_URL/);
  assert.throws(() => loadScannerServiceConfig({ RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db", PUMP_PROGRAM_ID: Keypair.generate().publicKey.toBase58() }), /PUMP_PROGRAM_ID/);

  // the scanner's own files: no keypair type, no signing, no sending, and nothing of the keeper's transaction sender
  const files = [...fs.readdirSync(path.resolve(here, "../src/scanner")).map((f) => path.resolve(here, "../src/scanner", f)), path.resolve(here, "../src/repo-scan.ts")];
  assert.ok(files.length >= 6);
  for (const file of files) {
    const code = fs.readFileSync(file, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    for (const banned of [/\bKeypair\b/, /parseKeypair/, /secretKey/, /sendTransaction|sendRawTransaction|sendAndConfirm/, /\.sign\(|partialSign/, /\bChain\b/, /simulateTransaction/, /requestAirdrop/]) {
      assert.equal(banned.test(code), false, `${path.basename(file)} must not use ${banned}`);
    }
  }
});

test("the scanner refuses mainnet without the keeper's own approval, and any cluster the node does not name", () => {
  const https = { rpcUrl: "https://rpc.example.invalid" };
  // a local validator and devnet need no approval
  assert.deepEqual(scannerVerdict({ rpcUrl: "http://127.0.0.1:18899" }, {}, LOCAL), { cluster: "local", refusals: [] });
  assert.deepEqual(scannerVerdict(https, { EXPECTED_CLUSTER: "devnet" }, DEVNET), { cluster: "devnet", refusals: [] });
  // the node did not answer: nothing is read
  assert.match(scannerVerdict(https, {}, null).refusals.join(), /did not say which cluster/);
  // EXPECTED_CLUSTER is checked on every cluster
  assert.match(scannerVerdict(https, { EXPECTED_CLUSTER: "devnet" }, LOCAL).refusals.join(), /EXPECTED_CLUSTER is devnet, but the node at RPC_URL is local/);
  assert.match(scannerVerdict(https, { EXPECTED_CLUSTER: "main" }, DEVNET).refusals.join(), /EXPECTED_CLUSTER must be one of/);

  // mainnet: every reason at once
  const bare = scannerVerdict({ rpcUrl: "http://rpc.example.invalid" }, {}, MAINNET);
  assert.equal(bare.cluster, "mainnet-beta");
  assert.equal(bare.refusals.length, 3);
  assert.match(bare.refusals.join("; "), /EXPECTED_CLUSTER is not mainnet-beta.*KEEPER_MAINNET_APPROVED is not set to the approval phrase.*RPC_URL must be https/);
  const approved = { EXPECTED_CLUSTER: "mainnet-beta", KEEPER_MAINNET_APPROVED: KEEPER_MAINNET_APPROVAL_PHRASE };
  assert.deepEqual(scannerVerdict(https, approved, MAINNET), { cluster: "mainnet-beta", refusals: [] });
  for (const wrong of ["", "true", "yes", KEEPER_MAINNET_APPROVAL_PHRASE.toUpperCase(), `${KEEPER_MAINNET_APPROVAL_PHRASE}!`]) {
    assert.match(scannerVerdict(https, { ...approved, KEEPER_MAINNET_APPROVED: wrong }, MAINNET).refusals.join(), /KEEPER_MAINNET_APPROVED/, `"${wrong}" is not the phrase`);
  }
  assert.match(scannerVerdict(https, { KEEPER_MAINNET_APPROVED: KEEPER_MAINNET_APPROVAL_PHRASE }, MAINNET).refusals.join(), /EXPECTED_CLUSTER is not mainnet-beta/);
  assert.match(scannerVerdict({ rpcUrl: "http://rpc.example.invalid" }, approved, MAINNET).refusals.join(), /https/);
  // SCANNER_ENABLED is no approval
  assert.equal(scannerVerdict(https, { SCANNER_ENABLED: "true", EXPECTED_CLUSTER: "mainnet-beta" }, MAINNET).refusals.length, 1);

  // a node of the scanner's own (SCANNER_RPC_URL inside the keeper) passes the same guard under its own name, and must be the keeper's cluster
  const own = { rpcUrl: "https://scan.example.invalid", rpcUrlName: "SCANNER_RPC_URL" };
  assert.deepEqual(scannerVerdict(own, { EXPECTED_CLUSTER: "devnet" }, DEVNET, DEVNET), { cluster: "devnet", refusals: [] });
  assert.deepEqual(scannerVerdict(own, approved, MAINNET, MAINNET), { cluster: "mainnet-beta", refusals: [] });
  assert.match(scannerVerdict(own, {}, DEVNET, LOCAL).refusals.join(), /the node at SCANNER_RPC_URL is devnet, which is not the cluster the keeper's own RPC_URL is on \(local\)/);
  assert.match(scannerVerdict(own, approved, MAINNET, DEVNET).refusals.join(), /not the cluster the keeper's own RPC_URL is on \(devnet\)/, "an approved keeper on devnet does not get a scanner on mainnet");
  assert.match(scannerVerdict(own, {}, LOCAL, Keypair.generate().publicKey.toBase58()).refusals.join(), /not the cluster/, "two local ledgers are two clusters");
  assert.match(scannerVerdict(own, {}, LOCAL, null).refusals.join(), /not the cluster/);
  assert.match(scannerVerdict(own, {}, null, DEVNET).refusals.join(), /the node at SCANNER_RPC_URL did not say which cluster/);
  const bareOwn = scannerVerdict({ rpcUrl: "http://scan.example.invalid", rpcUrlName: "SCANNER_RPC_URL" }, {}, MAINNET, MAINNET).refusals.join("; ");
  assert.match(bareOwn, /the node at SCANNER_RPC_URL is mainnet-beta and EXPECTED_CLUSTER is not mainnet-beta.*KEEPER_MAINNET_APPROVED.*SCANNER_RPC_URL must be https/);
});

test("a failure inside the scanner stays inside it: the task is marked failing, nothing is thrown, and /healthz carries no error text", async () => {
  const secretish = 'connect ECONNREFUSED 10.0.0.7:5432 password authentication failed for user "bop" https://rpc.example/?api-key=abc123';
  const broken = { writable: true, claimCluster: async () => ({ ok: true, others: [], unrecorded: 0 }), cursor: async () => Promise.reject(new Error(secretish)), holdersDue: async () => Promise.reject(new Error(secretish)), pruneTrades: async () => Promise.reject(new Error("relation \"scan_trades\" does not exist")) } as unknown as ScanRepo;
  const source: ScanSource = { name: "blocks", tip: async () => 1, deliveredThrough: () => null, pump: async () => assert.fail("the cursor read failed first") };
  const lines: string[] = [];
  const scanner = new Scanner({ cfg: loadScannerConfig({ SCANNER_ENABLED: "true" }), source, repo: broken, log: createLogger("error", {}, (l) => lines.push(l)), connection: {} as Connection, cluster: "localnet" });
  // the three provider lookups are off (no switch, no key), and so is the SOL/USD price (no switch): those tasks do nothing, so they cannot fail
  for (const task of SCANNER_TASKS) assert.equal(await scanner.runTask(task), task === "scanIdentity" || task === "scanFunders" || task === "scanValues" || task === "scanPrice", `${task} fails without throwing (the owner's decision of 2026-12-09 (spec S2.2) adds the SOL/USD price task, which reads nothing without its switch)`);
  assert.equal(lines.filter((l) => /scanner task failed/.test(l)).length, 3);
  assert.deepEqual(SCANNER_TASKS, ["scan", "scanHolders", "scanIdentity", "scanFunders", "scanValues", "scanPrice", "scanPrune"], "the owner's decision of 2026-12-09 (spec S2.2) adds the SOL/USD price task, run before the pruning");
  assert.equal(scanner.status.scan.lastError, secretish, "the text is kept for the operator's log");

  // on the keeper's /healthz: a note, never a reason for a 503, and never the error's text
  const ran = { runs: 1, lastStartedAt: null, lastFinishedAt: null, lastOkAt: null, lastError: null, lastDurationMs: 1 };
  const input = { stopping: false, staleMs: 500, longestIntervalMs: 60_000, dryRun: false, startedAt: "2026-12-08T00:00:00.000Z", keeper: "KEEPER", programId: "PROGRAM", coins: 0, upstream: null, overruns: {}, alerts: [], tasks: { index: ran } };
  assert.equal(healthSnapshot(input).body.scanner, null, "off: the field says so");
  const snap = healthSnapshot({ ...input, scanner: scanner.report() });
  assert.deepEqual([snap.ok, snap.body.status, snap.body.attention], [true, "ok", false]);
  const text = JSON.stringify(snap.body);
  for (const leak of ["api-key", "abc123", "10.0.0.7", "password", "rpc.example", "scan_trades"]) assert.equal(text.includes(leak), false, `the body must not carry "${leak}"`);
  const body = snap.body.scanner as { source: string; commitment: string; cursorSlot: number | null; behindSlots: number | null; stalledPasses: number; tasks: Record<string, { failing: boolean; errorCode: string | null; runs: number }> };
  assert.deepEqual([body.source, body.commitment, body.cursorSlot, body.behindSlots, body.stalledPasses], ["blocks", "confirmed", null, null, 0]);
  assert.deepEqual(Object.keys(body.tasks), ["scan", "scanHolders", "scanIdentity", "scanFunders", "scanValues", "scanPrice", "scanPrune"], "the owner's decision of 2026-12-09 (spec S2.2) adds the SOL/USD price task: one more task on /healthz, by its name only");
  assert.deepEqual([body.tasks.scan!.failing, body.tasks.scan!.errorCode, body.tasks.scan!.runs], [true, "rpc", 1]);
  assert.deepEqual([body.tasks.scanPrune!.failing, body.tasks.scanPrune!.errorCode], [true, "database"]);
  assert.equal("lastError" in body.tasks.scan!, false);
  assert.equal(publicScanner(null), null);

  // the loop: a scanner whose every pass fails keeps running until it is stopped, and stops cleanly
  scanner.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(scanner.isStopping, false);
  assert.equal(await scanner.stop(2_000), true);
  assert.ok(scanner.status.scan.runs >= 2);
});
