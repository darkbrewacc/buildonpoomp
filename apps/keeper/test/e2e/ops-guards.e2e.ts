// End-to-end, mainnet prep: the pieces that had only ever run in unit tests,
// against a real node (the local test bed) and a real PostgreSQL.
//
//  1. `npm run ops` as the program it is: its refusals, the platform setup, the
//     lookup table and its freeze, the admin and guardian hand-overs, a veto and
//     a guardian cancel, each built UNSIGNED by the tool, read back with
//     `explain`, signed here by local stand-in keys, sent, and checked with
//     `status`. The tool itself never sees a key: its environment is built
//     from nothing but addresses.
//  2. The keeper as a process: the cluster guard, the instance lock (a second
//     copy with the same keys, a copy with other keys, a lost lock) and
//     /healthz as it is served.
//  3. The round watcher as a process, against the chain and the keeper's own
//     file routes: a round the keeper posted, then a round it did not post,
//     which the keeper must raise as an alert and the watcher must name.
//
// Started by scripts/test-keeper.sh on its own fresh ledger. Local validator
// only: every key here is generated for the run or is a local test key, and
// the file refuses any RPC that is not on this machine.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, type VersionedTransaction } from "@solana/web3.js";
import { buildBuyTransaction, buildLaunchTransaction, createdSlotOf, fetchEarlyBuyers, getPlatformState, getRewardEpoch, getVaultState, postRewardsEpochInstruction, programDataPda, type Ctx } from "@bop/sdk";
import { Chain } from "../../src/chain.js";
import { loadConfig } from "../../src/config.js";
import { startHealthServer } from "../../src/health.js";
import { Keeper, type KeeperAlert } from "../../src/keeper.js";
import { createLogger } from "../../src/log.js";
import { upgradeAuthorityOf } from "../../src/ops.js";
import { PgRepo } from "../../src/repo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../../../..");
const KEEPER_DIR = path.resolve(here, "../..");
const TSX = path.join(KEEPER_DIR, "node_modules/.bin/tsx");
const RPC = process.env.SPIKE_RPC ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(RPC).hostname)) throw new Error(`refusing to run against non-local RPC ${RPC}`);
const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) throw new Error("TEST_DATABASE_URL is not set: run scripts/test-keeper.sh");

const loadKey = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(ROOT, ".keys", `${name}.json`), "utf8"))));
const conn = new Connection(RPC, "confirmed");
const deployer = loadKey("bop-admin"); // upgrade authority of the local deployment
const programId = loadKey("bop_vault-keypair").publicKey;
const ctx: Ctx = { connection: conn, programId };

// per-run stand-ins: none of these is a real key of anybody's
const admin = Keypair.generate();
const admin2 = Keypair.generate();
const guardian = Keypair.generate();
const guardian2 = Keypair.generate();
const rewardsKey = Keypair.generate();
const keeperKey = Keypair.generate();
const otherKeeperKey = Keypair.generate();
const treasury = Keypair.generate().publicKey;
const multisigVault = Keypair.generate(); // stands in for the Squads vault address the upgrade authority is handed to
const launcher = Keypair.generate();
const alice = Keypair.generate();
const bob = Keypair.generate();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const note = (s: string) => console.log(`      ${s}`);
const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
async function airdrop(to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
}
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => resolve(typeof a === "object" && a ? a.port : 0));
    });
  });
}

// ---- running the tools as the programs they are ---------------------------------------------
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}
/** Every child this file starts runs in a process group of its own; these are killed whole, in every way the file can end. */
const groups = new Set<ChildProcess>();
function killGroup(child: ChildProcess): void {
  try {
    if (child.pid) process.kill(-child.pid, "SIGKILL");
  } catch {
    // the whole group has already exited
  }
}
// A run stopped from outside (a time limit, Ctrl-C) never reaches `after`: kill the groups here too, then end as the
// signal would have ended this process.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(sig, () => {
    for (const c of groups) killGroup(c);
    process.exit(128 + (os.constants.signals[sig] ?? 0));
  });
}
/** A child with an environment built from nothing: PATH, HOME for node, and what the caller names. No key can leak in from this process. */
function run(script: string, args: string[], env: Record<string, string>, timeoutMs = 60_000): Promise<Ran> {
  return new Promise((resolve, reject) => {
    // A group of its own, as for the keepers below: tsx runs the script in a child of the process spawned here, so a
    // kill of the wrapper alone would leave the script running, holding the pipes open, and "close" would never come.
    const child = spawn(TSX, [script, ...args], { cwd: KEEPER_DIR, detached: true, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } });
    groups.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => killGroup(child), timeoutMs);
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
const opsEnv = (extra: Record<string, string> = {}) => ({ RPC_URL: RPC, BOP_VAULT_PROGRAM_ID: programId.toBase58(), EXPECTED_CLUSTER: "localnet", ...extra });
const ops = (args: string[], extra: Record<string, string> = {}, base = opsEnv()) => run("src/ops-main.ts", args, { ...base, ...extra });
/** The unsigned transactions a `build` printed, in order. */
const unsignedOf = (out: string): string[] => [...out.matchAll(/^unsigned transaction \(base64\): (\S+)$/gm)].map((m) => m[1]!);

/**
 * What the owner's hardware wallet or multisig would do with the tool's output: read it back offline, sign it, send
 * it. The signing happens HERE, in the test, with local stand-in keys; the tool printed bytes with no signature in them.
 */
async function signAndSend(base64: string, signers: Keypair[], expectInstruction: string): Promise<string> {
  const explained = await run("src/ops-main.ts", ["explain", base64], { BOP_VAULT_PROGRAM_ID: programId.toBase58() });
  assert.equal(explained.code, 0, explained.stderr);
  assert.match(explained.stdout, /signatures already in it: 0/, "the tool handed over a transaction nobody has signed");
  assert.match(explained.stdout, /^message sha256: [0-9a-f]{64}$/m, "the offline reading ends with the digest a second machine compares");
  assert.ok(explained.stdout.includes(expectInstruction), `the offline reading names ${expectInstruction}:\n${explained.stdout}`);
  assert.equal(/UNKNOWN PROGRAM|REFUSE TO SIGN BLIND/.test(explained.stdout), false, explained.stdout);
  for (const s of signers) assert.ok(explained.stdout.includes(s.publicKey.toBase58()), "every signer is named in the reading");
  const tx = Transaction.from(Buffer.from(base64, "base64"));
  tx.partialSign(...signers);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const r = await conn.confirmTransaction({ signature, ...(await conn.getLatestBlockhash("confirmed")) }, "confirmed");
  assert.equal(r.value.err, null, `transaction failed: ${JSON.stringify(r.value.err)}`);
  return signature;
}
/** Builds one operation with the tool, then signs and sends every transaction it printed. */
async function doOp(op: string, env: Record<string, string>, signers: Keypair[], expectInstruction: string): Promise<Ran> {
  const built = await ops(["build", op], env);
  assert.equal(built.code, 0, `${op}: ${built.stderr}`);
  assert.match(built.stdout, /Nothing was signed and nothing was sent\./);
  const txs = unsignedOf(built.stdout);
  assert.ok(txs.length >= 1, `${op} printed no transaction`);
  for (const t of txs) await signAndSend(t, signers, expectInstruction);
  return built;
}
async function sendVersioned(tx: VersionedTransaction, signers: Keypair[]) {
  tx.sign(signers);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const r = await conn.confirmTransaction({ signature, ...(await conn.getLatestBlockhash("confirmed")) }, "confirmed");
  assert.equal(r.value.err, null, `transaction failed: ${JSON.stringify(r.value.err)}`);
}

// ---- the keeper as a process -------------------------------------------------------------------
interface Proc {
  child: ChildProcess;
  lines: Record<string, unknown>[];
  exited: Promise<number | null>;
  port: number;
}
function startKeeper(env: Record<string, string>, port: number): Proc {
  // One node process with tsx loaded as a hook, as production runs one `node dist/main.js` process, so the SIGTERMs
  // below reach the keeper's own handler. Through the `tsx` command they would reach a wrapper instead, which relays
  // the signal and, if the keeper's event loop is busy for more than about 30 ms (as it is while starting), kills the
  // keeper with SIGKILL and exits 143. Still a group of its own, so every way this file ends can kill it whole.
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], { cwd: KEEPER_DIR, detached: true, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PORT: String(port), ...env } });
  groups.add(child);
  const lines: Record<string, unknown>[] = [];
  let buf = "";
  const take = (d: Buffer) => {
    buf += d.toString();
    for (;;) {
      const i = buf.indexOf("\n");
      if (i < 0) break;
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        lines.push(JSON.parse(line));
      } catch {
        lines.push({ msg: line });
      }
    }
  };
  child.stdout!.on("data", take);
  child.stderr!.on("data", take);
  const exited = new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)));
  return { child, lines, exited, port };
}
const said = (p: Proc, re: RegExp) => p.lines.some((l) => re.test(String(l.msg ?? "")) || re.test(String(l.error ?? "")) || re.test(String(l.reason ?? "")));
async function waitFor(what: string, done: () => boolean | Promise<boolean>, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}
const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, new Promise<T>((_r, rej) => setTimeout(() => rej(new Error(`timed out waiting for ${what}`)), ms))]);

let db: pg.Client;
let dbUrl: string;
let keeperEnv: Record<string, string>;
const procs: Proc[] = [];

before(async () => {
  const info = await conn.getAccountInfo(programId);
  assert.ok(info?.executable, `bop_vault is not deployed at ${programId.toBase58()}: run scripts/test-keeper.sh`);
  for (const k of [admin, admin2, guardian, guardian2, rewardsKey, keeperKey, otherKeeperKey]) await airdrop(k.publicKey, 5);
  for (const k of [launcher, alice, bob]) await airdrop(k.publicKey, 100);
  const adminDb = new pg.Client({ connectionString: DB_URL });
  await adminDb.connect();
  const dbName = `bop_ops_e2e_${Date.now()}`;
  await adminDb.query(`CREATE DATABASE ${dbName}`);
  await adminDb.end();
  const u = new URL(DB_URL);
  u.pathname = `/${dbName}`;
  dbUrl = u.toString();
  db = new pg.Client({ connectionString: dbUrl });
  await db.connect();
  const { migrate, loadMigrations } = (await import(path.join(ROOT, "packages/db/migrate.ts"))) as { migrate: (client: pg.Client, migrations: unknown[]) => Promise<{ applied: string[] }>; loadMigrations: (dir: string) => unknown[] };
  await migrate(db, loadMigrations(path.join(ROOT, "packages/db")));
  keeperEnv = {
    RPC_URL: RPC,
    DATABASE_URL: dbUrl,
    DATABASE_SSL: "false",
    KEEPER_KEYPAIR: JSON.stringify([...keeperKey.secretKey]),
    REWARDS_KEYPAIR: JSON.stringify([...rewardsKey.secretKey]),
    BOP_VAULT_PROGRAM_ID: programId.toBase58(),
    LOG_LEVEL: "info",
    // the TEST build of the program
    REWARDS_CLAIM_DELAY_SECS: "6",
    REWARDS_CLAIM_WINDOW_SECS: "900",
    MIN_COLLECT_LAMPORTS: "1000000",
    MIN_PAYOUT_LAMPORTS: "1000000",
    MIN_REWARDS_EPOCH_LAMPORTS: "5000000",
    CONFIRM_POLL_MS: "100",
  };
});

after(async () => {
  // every child this file started, and whatever it started, whether or not its wrapper has already gone
  for (const c of groups) killGroup(c);
  await db?.end().catch(() => {});
});

// ---- 1. the ops tool ---------------------------------------------------------------------------
test("ops on a real node: it refuses a wrong or missing cluster and any environment that holds a key, before it prints anything to sign", async () => {
  const wrong = await ops(["status"], { EXPECTED_CLUSTER: "devnet" });
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /REFUSED: EXPECTED_CLUSTER is devnet, but the node at RPC_URL is localnet/);
  const mainnet = await ops(["build", "veto-rewards-authority"], { EXPECTED_CLUSTER: "mainnet-beta", GUARDIAN: guardian.publicKey.toBase58() });
  assert.equal(mainnet.code, 1);
  assert.equal(unsignedOf(mainnet.stdout).length, 0, "nothing to sign was printed");
  const unset = await run("src/ops-main.ts", ["status"], { RPC_URL: RPC, BOP_VAULT_PROGRAM_ID: programId.toBase58() });
  assert.equal(unset.code, 1);
  assert.match(unset.stderr, /REFUSED: EXPECTED_CLUSTER is not set \(the node at RPC_URL is localnet\)/);
  // a key in the environment: the tool stops, whatever the key is (this one is a throwaway made for this line)
  const withKey = await ops(["status"], { KEEPER_KEYPAIR: JSON.stringify([...Keypair.generate().secretKey]) });
  assert.equal(withKey.code, 1);
  assert.match(withKey.stderr, /REFUSED: KEEPER_KEYPAIR is set: this tool builds unsigned transactions and must run in an environment that holds no key/);
  const dead = await run("src/ops-main.ts", ["status"], { ...opsEnv(), RPC_URL: "http://127.0.0.1:1" });
  assert.equal(dead.code, 1);
  assert.match(dead.stderr, /REFUSED: the node at RPC_URL did not say which cluster it is/);
  const unknownOp = await ops(["build", "drain-everything"]);
  assert.equal(unknownOp.code, 2);
  assert.equal(unsignedOf(unknownOp.stdout).length, 0);
});

test("ops status before setup: the program is there, the platform is not, and the short-time-lock TEST build is called out", async () => {
  const r = await ops(["status"], { EXPECT_UPGRADE_AUTHORITY: deployer.publicKey.toBase58() });
  assert.match(r.stdout, /cluster: local +program: /);
  assert.ok(r.stdout.includes(`upgrade authority: ${deployer.publicKey.toBase58()}`));
  assert.match(r.stdout, /program hash \(sha256 of the code without trailing zero bytes\): [0-9a-f]{64}/);
  assert.match(r.stdout, /platform: not initialised/);
  // the test bed runs the short-time-lock build, and the read-back says so: on mainnet this line is the stop sign
  assert.equal(r.code, 1);
  assert.match(r.stderr, /PROBLEM: the deployed program carries the TEST BUILD string: it was built with short time locks/);
  assert.equal((r.stderr.match(/PROBLEM:/g) ?? []).length, 1, r.stderr);
  // an expectation that is not met is a problem, and one left out is named as not checked
  const off = await ops(["status"], { EXPECT_UPGRADE_AUTHORITY: admin.publicKey.toBase58() });
  assert.match(off.stderr, new RegExp(`PROBLEM: upgrade authority is ${deployer.publicKey.toBase58()}, expected ${admin.publicKey.toBase58()}`));
  assert.match(r.stdout, /not checked: program hash/);
});

test("ops init-platform: built unsigned, read back offline, signed by the upgrade authority, and the chain then holds exactly the roles asked for", async () => {
  const roles = { UPGRADE_AUTHORITY: deployer.publicKey.toBase58(), ADMIN: admin.publicKey.toBase58(), GUARDIAN: guardian.publicKey.toBase58(), TREASURY: treasury.toBase58(), REWARDS_AUTHORITY: rewardsKey.publicKey.toBase58(), PLATFORM_FEE_BPS: "100", MIN_CLAIM_WINDOW_SECS: "259200" };
  // refusals that come before a signature: roles that must differ, and a window under the production floor
  const same = await ops(["build", "init-platform"], { ...roles, GUARDIAN: roles.ADMIN });
  assert.equal(same.code, 2);
  assert.match(same.stderr, /GUARDIAN must differ from ADMIN/);
  const short = await ops(["build", "init-platform"], { ...roles, MIN_CLAIM_WINDOW_SECS: "5" });
  assert.match(short.stderr, /MIN_CLAIM_WINDOW_SECS must be from 259200 to 31536000/);
  assert.equal(await getPlatformState(conn, { programId }), null, "nothing was sent by the refusals");

  const built = await doOp("init-platform", roles, [deployer], "initializePlatform");
  assert.match(built.stdout, /READ: This can be done once\./);
  assert.match(built.stdout, /message sha256: [0-9a-f]{64}/);
  const p = (await getPlatformState(conn, { programId }))!;
  assert.deepEqual([p.admin.toBase58(), p.guardian.toBase58(), p.treasury.toBase58(), p.rewardsAuthority.toBase58(), p.platformFeeBps, p.minClaimWindowSecs], [roles.ADMIN, roles.GUARDIAN, roles.TREASURY, roles.REWARDS_AUTHORITY, 100, 259_200n]);
  const status = await ops(["status"], { EXPECT_UPGRADE_AUTHORITY: roles.UPGRADE_AUTHORITY, EXPECT_ADMIN: roles.ADMIN, EXPECT_GUARDIAN: roles.GUARDIAN, EXPECT_TREASURY: roles.TREASURY, EXPECT_REWARDS_AUTHORITY: roles.REWARDS_AUTHORITY });
  assert.match(status.stdout, /platform fee: 100 bps +shortest claim window: 259200 s/);
  assert.equal((status.stderr.match(/PROBLEM:/g) ?? []).length, 1, `only the TEST BUILD line:\n${status.stderr}`);
  // a second init is refused by the program itself (the account exists), so a replayed transaction changes nothing
  const again = await ops(["build", "init-platform"], { ...roles, ADMIN: admin2.publicKey.toBase58() });
  const tx = Transaction.from(Buffer.from(unsignedOf(again.stdout)[0]!, "base64"));
  tx.partialSign(deployer);
  await assert.rejects(conn.sendRawTransaction(tx.serialize()));
  assert.equal((await getPlatformState(conn, { programId }))!.admin.toBase58(), roles.ADMIN);
});

let table = "";
test("ops table-create and table-freeze: the table holds what a launch needs, and after the freeze nobody can change it", async () => {
  const authority = { TABLE_AUTHORITY: deployer.publicKey.toBase58() };
  const built = await doOp("table-create", authority, [deployer], "LookupTable");
  table = /^table: (\S+)$/m.exec(built.stdout)![1]!;
  const count = Number(/^addresses: (\d+)$/m.exec(built.stdout)![1]);
  assert.ok(count >= 10, `${count} addresses`);
  // a new table's addresses are usable one slot after they were added
  const start = await conn.getSlot("confirmed");
  await waitFor("the table to activate", async () => (await conn.getSlot("confirmed")) > start + 1);
  const open = await ops(["status"], { LOOKUP_TABLE: table });
  assert.match(open.stdout, new RegExp(`lookup table: ${count} addresses, NOT frozen \\(authority ${deployer.publicKey.toBase58()}\\)`));
  assert.equal(/lacks/.test(open.stderr), false, "every address a launch needs is in it");
  const wantFrozen = await ops(["status"], { LOOKUP_TABLE: table, EXPECT_TABLE_FROZEN: "yes" });
  assert.match(wantFrozen.stderr, /PROBLEM: the lookup table is not frozen/);
  const built2 = await doOp("table-freeze", { ...authority, LOOKUP_TABLE: table }, [deployer], "FreezeLookupTable");
  assert.match(built2.stdout, /READ: Freezing cannot be undone\./);
  const frozen = await ops(["status"], { LOOKUP_TABLE: table, EXPECT_TABLE_FROZEN: "yes" });
  assert.match(frozen.stdout, new RegExp(`lookup table: ${count} addresses, frozen`));
  assert.equal(/lookup table/.test(frozen.stderr), false, frozen.stderr);
  assert.equal((await conn.getAddressLookupTable(new PublicKey(table))).value!.state.authority, undefined);
  note(`lookup table ${table}: ${count} addresses, frozen`);
});

test("ops hand-overs: a new admin in two steps, a new guardian with both signatures, and a guardian veto of a new rewards key", async () => {
  const A = admin.publicKey.toBase58();
  // admin: proposed by the admin, taken over only when the new one signs
  await doOp("update-platform", { ADMIN: A, NEW_ADMIN: admin2.publicKey.toBase58() }, [admin], "updatePlatform");
  let p = (await getPlatformState(conn, { programId }))!;
  assert.deepEqual([p.admin.toBase58(), p.pendingAdmin.toBase58()], [A, admin2.publicKey.toBase58()], "proposing moved nothing yet");
  assert.match((await ops(["status"])).stdout, new RegExp(`pending admin: ${admin2.publicKey.toBase58()}`));
  await doOp("accept-admin", { PENDING_ADMIN: admin2.publicKey.toBase58() }, [admin2], "acceptAdmin");
  p = (await getPlatformState(conn, { programId }))!;
  assert.equal(p.admin.toBase58(), admin2.publicKey.toBase58());
  // the old admin's transactions are now refused by the program
  const stale = await ops(["build", "update-platform"], { ADMIN: A, NEW_PLATFORM_FEE_BPS: "0" });
  const staleTx = Transaction.from(Buffer.from(unsignedOf(stale.stdout)[0]!, "base64"));
  staleTx.partialSign(admin);
  await assert.rejects(conn.sendRawTransaction(staleTx.serialize()));

  // guardian: one transaction, both guardians sign
  const built = await ops(["build", "set-guardian"], { GUARDIAN: guardian.publicKey.toBase58(), NEW_GUARDIAN: guardian2.publicKey.toBase58() });
  const one = unsignedOf(built.stdout)[0]!;
  const half = Transaction.from(Buffer.from(one, "base64"));
  half.partialSign(guardian);
  assert.throws(() => half.serialize(), /Signature verification failed|Missing signature/i, "the current guardian alone cannot hand the role on");
  await signAndSend(one, [guardian, guardian2], "setGuardian");
  assert.equal((await getPlatformState(conn, { programId }))!.guardian.toBase58(), guardian2.publicKey.toBase58());

  // rewards key: a change is only proposed, and the guardian can veto it
  const thief = Keypair.generate().publicKey;
  await doOp("update-platform", { ADMIN: admin2.publicKey.toBase58(), NEW_REWARDS_AUTHORITY: thief.toBase58() }, [admin2], "updatePlatform");
  p = (await getPlatformState(conn, { programId }))!;
  assert.deepEqual([p.rewardsAuthority.toBase58(), p.pendingRewardsAuthority.toBase58()], [rewardsKey.publicKey.toBase58(), thief.toBase58()], "the old key stays in force behind the time lock");
  assert.match((await ops(["status"])).stdout, new RegExp(`pending rewards authority: ${thief.toBase58()}`));
  await doOp("veto-rewards-authority", { GUARDIAN: guardian2.publicKey.toBase58() }, [guardian2], "vetoRewardsAuthority");
  p = (await getPlatformState(conn, { programId }))!;
  assert.deepEqual([p.rewardsAuthority.toBase58(), p.pendingRewardsAuthority.equals(PublicKey.default)], [rewardsKey.publicKey.toBase58(), true]);
  // the old guardian's veto no longer builds into anything the program accepts
  const old = await ops(["build", "veto-rewards-authority"], { GUARDIAN: guardian.publicKey.toBase58() });
  const oldTx = Transaction.from(Buffer.from(unsignedOf(old.stdout)[0]!, "base64"));
  oldTx.partialSign(guardian);
  await assert.rejects(conn.sendRawTransaction(oldTx.serialize()));
});

// ---- 2. the keeper as a process ----------------------------------------------------------------
test("keeper guard on a real node: a keeper told it is on devnet stops before the database is touched", async () => {
  const p = startKeeper({ ...keeperEnv, EXPECTED_CLUSTER: "devnet" }, await freePort());
  procs.push(p);
  assert.equal(await withTimeout(p.exited, 60_000, "the refused keeper to exit"), 1);
  assert.ok(said(p, /refusing to start on local: EXPECTED_CLUSTER is devnet, but the node at RPC_URL is local/), JSON.stringify(p.lines.slice(-3)));
  assert.equal(said(p, /instance lock taken|health endpoint listening/), false);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM keeper_heartbeat")).rows[0].n, 0, "it wrote nothing");
  // and one pointed at a node that does not answer signs nothing either
  const dead = startKeeper({ ...keeperEnv, RPC_URL: "http://127.0.0.1:1", EXPECTED_CLUSTER: "localnet" }, await freePort());
  procs.push(dead);
  assert.equal(await withTimeout(dead.exited, 60_000, "the keeper with no node to exit"), 1);
  assert.ok(said(dead, /did not say which cluster it is/));
});

test("instance lock on a real database: one keeper per pair of keys; a lost lock stops the keeper; /healthz says what it should and no more", async () => {
  const env = { ...keeperEnv, EXPECTED_CLUSTER: "localnet" };
  const first = startKeeper(env, await freePort());
  procs.push(first);
  await waitFor("the first keeper to listen", () => said(first, /health endpoint listening/) || first.child.exitCode !== null);
  assert.equal(first.child.exitCode, null, JSON.stringify(first.lines.slice(-3)));
  assert.ok(said(first, /cluster checked/) && said(first, /instance lock taken/));
  const held = await db.query("SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE l.locktype = 'advisory' AND a.application_name = 'bop-keeper-instance-lock' AND l.granted");
  assert.equal(held.rows[0].n, 1, "one advisory lock, on a connection of its own");

  // /healthz as served
  await waitFor("the first pass", async () => ((await (await fetch(`http://127.0.0.1:${first.port}/healthz`)).json()) as { tasks: { discover: { runs: number } } }).tasks.discover.runs >= 1);
  const health = await fetch(`http://127.0.0.1:${first.port}/healthz`);
  const text = await health.text();
  const body = JSON.parse(text);
  assert.deepEqual([health.status, body.status, body.attention, body.alerts, body.keeper, body.programId], [200, "ok", false, [], keeperKey.publicKey.toBase58(), programId.toBase58()]);
  assert.equal(text.includes("lastError"), false, "no error text field on the public route");
  assert.deepEqual(Object.keys(body.tasks.discover).sort(), ["errorCode", "failing", "lastDurationMs", "lastFinishedAt", "lastOkAt", "lastStartedAt", "runs"]);
  for (const secret of [dbUrl, "KEEPER_KEYPAIR", "REWARDS_KEYPAIR"]) assert.equal(text.includes(secret), false);

  // a second copy with the same keys against the same database: refused at start
  const second = startKeeper(env, await freePort());
  procs.push(second);
  assert.equal(await withTimeout(second.exited, 60_000, "the second keeper to exit"), 1);
  assert.ok(said(second, /another keeper is already running with these keys against this database/), JSON.stringify(second.lines.slice(-3)));
  assert.equal(said(second, /health endpoint listening/), false, "it never got as far as a task");
  assert.equal(first.child.exitCode, null, "and the first one did not notice");

  // another pair of keys is another keeper: the lock is per pair, not per database
  const other = startKeeper({ ...env, KEEPER_KEYPAIR: JSON.stringify([...otherKeeperKey.secretKey]) }, await freePort());
  procs.push(other);
  await waitFor("the keeper with other keys to listen", () => said(other, /health endpoint listening/) || other.child.exitCode !== null);
  assert.equal(other.child.exitCode, null);
  other.child.kill("SIGTERM");
  assert.equal(await withTimeout(other.exited, 60_000, "the other keeper to stop"), 0, "SIGTERM is a clean stop");

  // the lock's connection is cut (a database failover would do this): the keeper says so and stops rather than run unlocked
  await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'bop-keeper-instance-lock'");
  const code = await withTimeout(first.exited, 60_000, "the keeper that lost its lock to stop");
  assert.ok(said(first, /ALERT: the instance lock was lost; stopping so that two keepers never run with the same keys/), JSON.stringify(first.lines.slice(-5)));
  assert.ok(code === 0 || code === 1);
  // with the first one gone its lock is gone, and a new copy starts
  const third = startKeeper(env, await freePort());
  procs.push(third);
  // "health endpoint listening" is the line that says the keeper can stop cleanly; the lock is taken before it
  await waitFor("a new keeper to listen", () => said(third, /health endpoint listening/) || third.child.exitCode !== null);
  assert.equal(third.child.exitCode, null, JSON.stringify(third.lines.slice(-3)));
  assert.ok(said(third, /instance lock taken/), "the new keeper took the freed lock");
  third.child.kill("SIGTERM");
  assert.equal(await withTimeout(third.exited, 60_000, "the third keeper to stop"), 0);
  assert.ok(said(third, /^stopped$/));
});

// ---- 3. a round the keeper posted, a round it did not, the watcher and the guardian's cancel -----
test("a foreign round: the keeper raises it, the watcher names it, and the guardian cancels it with a transaction the ops tool built", async () => {
  // a plain SOL coin with a holder share, two buyers
  const mintKey = Keypair.generate();
  const mint = mintKey.publicKey;
  const key = mint.toBase58();
  const plan = await buildLaunchTransaction({
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint,
    name: "Ops E2E",
    symbol: "OPSE",
    uri: "https://example.invalid/o.json",
    mayhemMode: false,
    rules: { bonding: { buybackBurnBps: 2000, holderRewardsBps: 6000, creatorPayoutBps: 2000 }, locked: true },
    creatorPayoutWallet: Keypair.generate().publicKey,
    buyback: { maxSpend: SOL(0.2), minIntervalSeconds: 10, maxSlippageBps: 500 },
  });
  for (const t of plan.transactions) await sendVersioned(t.transaction, [launcher, mintKey]);
  for (const [who, sol] of [[alice, 6], [bob, 3]] as const) await sendVersioned((await buildBuyTransaction({ connection: conn, user: who.publicKey, mint, quoteIn: SOL(sol) })).transaction, [who]);

  // the keeper, in this process so its alerts can be read, on the same database and with the same file routes it serves
  const cfg = loadConfig({ ...keeperEnv, PORT: "0" });
  const log = createLogger("error", { service: "ops-e2e" }, () => {});
  const repo = PgRepo.connect(dbUrl, false);
  const keeper = new Keeper(cfg, new Chain({ connection: conn, programId, payer: cfg.keeper, dryRun: false, priorityFeeMicroLamports: 0, log, confirmPollMs: 100 }), repo, log);
  const files = await startHealthServer(0, () => ({ ok: true, body: {} }), keeper.files);
  const filesPort = (files.address() as net.AddressInfo).port;
  const watch = () => run("src/watch-rounds.ts", [], { WATCH_EXPECTED_CLUSTER: "localnet", WATCH_RPC_URL: RPC, WATCH_FILES_URL: `http://127.0.0.1:${filesPort}`, BOP_VAULT_PROGRAM_ID: programId.toBase58(), WATCH_MINTS: key });
  try {
    for (const t of ["discover", "index", "collect", "rewards"] as const) {
      await keeper.runTask(t);
      assert.equal(keeper.status[t].lastError, null, `task ${t}`);
    }
    const own = (await getRewardEpoch(conn, mint, 0, { programId }))!;
    assert.ok(own, "the keeper posted round 0");
    assert.deepEqual(keeper.alerts, [], "its own round is no alert");
    const clean = await watch();
    assert.equal(clean.code, 0, clean.stderr);
    assert.match(clean.stdout, /^1 coins, 1 rounds checked, 0 with problems; not looked at: 0 closed rounds, 0 older than the lookback$/m);

    // a round the keeper did not post: signed with the rewards key, as a holder of a copy of that key would
    const v = (await getVaultState(conn, mint, { programId }))!;
    const waitUntil = Number(v.lastEpochPostedAt) + 7;
    await waitFor("the program's round interval", async () => ((await conn.getBlockTime(await conn.getSlot("confirmed"))) ?? 0) >= waitUntil, 120_000);
    const total = v.rewardsAmount / 4n;
    const ix = await postRewardsEpochInstruction(ctx, { mint, rewardsAuthority: rewardsKey.publicKey, epochId: 1n, merkleRoot: new Uint8Array(32).fill(7), totalAmount: total, numLeaves: 1, claimWindowSecs: 259_200, commitment: new Uint8Array(32).fill(8), minLeafAmount: 0n });
    const tx = new Transaction({ feePayer: rewardsKey.publicKey, ...(await conn.getLatestBlockhash("confirmed")) }).add(ix);
    tx.sign(rewardsKey);
    const sig = await conn.sendRawTransaction(tx.serialize());
    assert.equal((await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash("confirmed")) }, "confirmed")).value.err, null);
    const reserved = (await getVaultState(conn, mint, { programId }))!.rewardsReservedAmount;
    assert.ok(reserved >= total);

    // the keeper's next rewards pass says so, with a fixed code, and /healthz would show `attention`
    await keeper.runTask("discover");
    await keeper.runTask("rewards");
    const raised: readonly KeeperAlert[] = keeper.alerts;
    assert.deepEqual(raised.map((a) => [a.code, a.mint, a.asset, a.epochId]), [["foreign_round", key, 0, "1"]]);
    // and the independent watcher names it without the keeper's help
    const alarmed = await watch();
    assert.equal(alarmed.code, 1);
    assert.match(alarmed.stderr, new RegExp(`^ALERT ${key} fee round 1: this round is on chain and has no published file`, "m"));
    assert.equal(/fee round 0/.test(alarmed.stderr), false, "the keeper's own round still passes");

    // the guardian's answer: cancel-round, built unsigned, signed by the guardian alone
    const before = (await getVaultState(conn, mint, { programId }))!;
    await doOp("cancel-round", { GUARDIAN: guardian2.publicKey.toBase58(), MINT: key, ROUND_PAYER: rewardsKey.publicKey.toBase58(), ASSET: "0", EPOCH_ID: "1" }, [guardian2], "cancelRewardsEpoch");
    assert.equal(await getRewardEpoch(conn, mint, 1, { programId }), null, "the round is gone");
    const after = (await getVaultState(conn, mint, { programId }))!;
    assert.equal(after.rewardsAmount - before.rewardsAmount, total, "everything it held is back in the holder bucket");
    assert.equal(before.rewardsReservedAmount - after.rewardsReservedAmount, total);
    assert.ok(await getRewardEpoch(conn, mint, 0, { programId }), "the keeper's own round is untouched");
    // a key that is not the guardian cannot cancel: the same transaction built for the old guardian is refused by the program
    const notGuardian = await ops(["build", "cancel-round"], { GUARDIAN: guardian.publicKey.toBase58(), MINT: key, ROUND_PAYER: rewardsKey.publicKey.toBase58(), ASSET: "0", EPOCH_ID: "0" });
    const bad = Transaction.from(Buffer.from(unsignedOf(notGuardian.stdout)[0]!, "base64"));
    bad.partialSign(guardian);
    await assert.rejects(conn.sendRawTransaction(bad.serialize()));
    note(`foreign round of ${total} lamports raised by the keeper, named by the watcher, cancelled by the guardian`);

    // SR-06 on a real node: the coin's first slots read block by block are the buys the address history gives
    const created = (await createdSlotOf(conn, mint))!;
    assert.ok(created, "the curve says when the coin was made");
    const windowSlots = 150;
    await waitFor("the window to be final", async () => BigInt(await conn.getSlot("finalized")) > created.slot + BigInt(windowSlots), 300_000);
    const want = { programId, mint, createdSlot: created.slot, windowSlots };
    const fromHistory = await fetchEarlyBuyers(conn, { ...want, blocks: "never" });
    const fromBlocks = await fetchEarlyBuyers(conn, { ...want, blocks: "only" });
    assert.deepEqual(fromBlocks, fromHistory);
    assert.deepEqual(fromBlocks.map((b) => b.wallet).sort(), [alice.publicKey.toBase58(), bob.publicKey.toBase58()].sort(), "both buyers, and nobody else");
    // a history cut short at one page falls back to the blocks by itself
    assert.deepEqual(await fetchEarlyBuyers(conn, { ...want, maxSignatures: 1 }), fromHistory);
    note(`early window of ${windowSlots} slots: ${fromBlocks.length} buyers, the same from blocks as from the address history`);
  } finally {
    await new Promise<void>((r) => files.close(() => r()));
    await repo.close().catch(() => {});
  }
});

// last: after this the local deployer can no longer upgrade the program on this ledger
test("ops set-upgrade-authority: typed twice, signed by the current authority only, and read back from the program data account", async () => {
  const next = multisigVault.publicKey.toBase58();
  const once = await ops(["build", "set-upgrade-authority"], { UPGRADE_AUTHORITY: deployer.publicKey.toBase58(), NEW_UPGRADE_AUTHORITY: next });
  assert.equal(once.code, 2);
  assert.match(once.stderr, /type the new authority a second time in NEW_UPGRADE_AUTHORITY_AGAIN/);
  const built = await doOp("set-upgrade-authority", { UPGRADE_AUTHORITY: deployer.publicKey.toBase58(), NEW_UPGRADE_AUTHORITY: next, NEW_UPGRADE_AUTHORITY_AGAIN: next }, [deployer], "SetAuthority");
  assert.match(built.stdout, /READ: The new authority does not sign this transaction/);
  const data = (await conn.getAccountInfo(programDataPda(programId)))!.data;
  assert.equal(upgradeAuthorityOf(data)?.toBase58(), next);
  const status = await ops(["status"], { EXPECT_UPGRADE_AUTHORITY: next, EXPECT_ADMIN: admin2.publicKey.toBase58(), EXPECT_GUARDIAN: guardian2.publicKey.toBase58(), EXPECT_TREASURY: treasury.toBase58(), EXPECT_REWARDS_AUTHORITY: rewardsKey.publicKey.toBase58(), LOOKUP_TABLE: table, EXPECT_TABLE_FROZEN: "yes" });
  assert.equal((status.stderr.match(/PROBLEM:/g) ?? []).length, 1, `only the TEST BUILD line is left:\n${status.stderr}`);
  assert.equal(/not checked: (upgrade authority|admin|guardian|treasury|rewards authority)/.test(status.stdout), false);
});
