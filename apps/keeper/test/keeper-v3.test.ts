// WP16, the keeper's version 3 work: the heartbeat, who sent each event, the
// new event kinds, the hold that lapsed and the claim link past its deadline
// (one crank each), the payout that leaves a held slot alone, the dev lock's
// release, the stall fallbacks, the accrual reset after a stall release, and
// the two new public files.
//
// Two halves.
//  1. Always run: the real Keeper over a fake cluster (accounts encoded with
//     the program's own coder, so the SDK decodes them as it would on chain), a
//     fake chain that records what was simulated and what was sent, and a
//     database fake that records the writes. Nothing here can reach a network.
//  2. Run when TEST_DATABASE_URL is set (bash scripts/with-test-db.sh ...): the
//     real PgRepo against a throwaway PostgreSQL with every migration applied,
//     because "the accruals are zeroed in the same transaction" is a statement
//     about SQL. Skipped otherwise, and the skip says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import pg from "pg";
import { Keypair, PublicKey, SystemProgram, type AccountInfo, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  BPF_UPGRADEABLE_LOADER_ID,
  HELD_STATUS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_LAYOUT,
  PUMP_PROGRAM_ID,
  REWARDS_STALL_FLOOR_LAMPORTS,
  TRIAL_COMMIT_WINDOW_SECS,
  TRIAL_STATE,
  WSOL_MINT,
  bondingCurvePda,
  claimKeyHash,
  getProgram,
  getVaultState,
  heldSharePda,
  inboxPda,
  platformPda,
  programDataPda,
  tokenAta,
  vaultPda,
  type VaultEvent,
} from "@bop/sdk";
import { NOTICE, classifyAddresses, clusterLabel, feePayerOf, readCreatedSlot, readUpgradeRecord, type Chain, type TxResult } from "../src/chain.js";
import { loadConfig } from "../src/config.js";
import { Keeper, TASKS, eventToRow } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { DryRepo, PgRepo, platformKeyChanges, platformKeys, type ClaimRow, type EventRow, type HeldShareRow, type NewEpoch, type PlatformRow, type PoolLike, type Queryable, type Repo } from "../src/repo.js";
import { main as crankMain } from "../src/crank-main.js";
import { earlyRound } from "../src/tasks/early.js";

const k = () => Keypair.generate().publicKey;
const PROGRAM = k();
const KEEPER = Keypair.generate();
const NOW = 1_800_000_000;
const env = { RPC_URL: "http://127.0.0.1:1", DATABASE_URL: "postgres://u@h/db", KEEPER_KEYPAIR: JSON.stringify([...KEEPER.secretKey]), BOP_VAULT_PROGRAM_ID: PROGRAM.toBase58() };
const quiet = createLogger("error", {}, () => {});

// ---- accounts, encoded the way the program writes them ---------------------------------
const anchor = getProgram({} as unknown as Connection, PROGRAM);
const coder = anchor.coder.accounts as unknown as { size(n: string): number; accountDiscriminator(n: string): Buffer; decode(n: string, b: Buffer): any; accountLayouts: Map<string, { layout: { encode(v: unknown, b: Buffer): number } }> };
type Acc = AccountInfo<Buffer>;
/** The account with every field zero, decoded, ready to have fields set. */
function blank(name: string): any {
  const b = Buffer.alloc(coder.size(name));
  coder.accountDiscriminator(name).copy(b);
  return coder.decode(name, b);
}
async function encoded(name: string, raw: unknown): Promise<Acc> {
  // the coder's own `encode` writes into a 1000-byte buffer, and a Vault is 1030: use its layout directly
  const body = Buffer.alloc(4096);
  const len = coder.accountLayouts.get(name)!.layout.encode(raw, body);
  const data = Buffer.alloc(Math.max(coder.size(name), 8 + len));
  coder.accountDiscriminator(name).copy(data, 0);
  body.copy(data, 8, 0, len);
  return { owner: PROGRAM, data, executable: false, lamports: 1_000_000, rentEpoch: 0 };
}
const bn = (n: number | bigint) => new BN(n.toString());
/** The log lines of a transaction in which the program emitted one event (discriminator, then the fields in Borsh). */
function eventLogs(name: string, data: unknown): string[] {
  const ev = (anchor.idl.events ?? []).find((e) => e.name.toLowerCase() === name.toLowerCase());
  if (!ev) throw new Error(`no event ${name} in the IDL`);
  const body = (anchor.coder.types as unknown as { encode(n: string, d: unknown): Buffer }).encode(ev.name, data);
  const bytes = Buffer.concat([Buffer.from(ev.discriminator), body]);
  return [`Program ${PROGRAM.toBase58()} invoke [1]`, `Program data: ${bytes.toString("base64")}`, `Program ${PROGRAM.toBase58()} success`];
}
const wallet = (): Acc => ({ owner: SystemProgram.programId, data: Buffer.alloc(0), executable: false, lamports: 1, rentEpoch: 0 });

/** A bound SOL vault with a 50 / 30 / 20 split and whatever `edit` sets on top. */
async function vaultAccount(mint: PublicKey, edit: (raw: any) => void = () => {}): Promise<Acc> {
  const raw = blank("vault");
  raw.mint = mint;
  raw.authority = k();
  raw.creatorWallet = k();
  raw.createdAt = bn(NOW - 86_400);
  raw.active = true;
  raw.quoteMint = WSOL_MINT;
  raw.quoteTokenProgram = TOKEN_PROGRAM_ID;
  raw.quoteKind = 0;
  raw.quoteDecimals = 9;
  raw.seed = bn(30_000_000_000n);
  raw.platformFeeBps = 100;
  for (const sp of raw.splits) Object.assign(sp, { buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, reserveBps: 0 });
  raw.buybackMaxSpend = bn(1_000_000_000n);
  raw.buybackMinIntervalSecs = bn(60);
  raw.nextEpoch = bn(1);
  raw.nextDevEpoch = bn(1);
  edit(raw);
  return encoded("vault", raw);
}
function setTeam(raw: any, members: { wallet: PublicKey; bps: number; owed?: bigint }[]) {
  raw.teamLen = members.length;
  members.forEach((m, i) => {
    raw.team[i] = { wallet: m.wallet, bps: m.bps };
    raw.teamOwed[i] = bn(m.owed ?? 0n);
  });
}
async function heldShareAccount(mint: PublicKey, slot: number, o: { status: number; deadline: number; wallet?: PublicKey }): Promise<Acc> {
  const raw = blank("heldShare");
  Object.assign(raw, { vault: vaultPda(PROGRAM, mint), mint, payer: k(), claimKeyHash: Array.from(claimKeyHash(k())), wallet: o.wallet ?? PublicKey.default, slot, kind: 1, status: o.status, deadlineTs: bn(o.deadline), createdAt: bn(NOW - 1000), claimedAt: bn(o.wallet ? NOW - 5 : 0) });
  return encoded("heldShare", raw);
}
async function platformAccount(over: Record<string, unknown> = {}): Promise<Acc> {
  const raw = blank("platform");
  Object.assign(raw, { admin: k(), guardian: k(), treasury: k(), rewardsAuthority: KEEPER.publicKey, platformFeeBps: 100, minClaimWindowSecs: bn(5), allowedQuoteKinds: 3, ...over });
  return encoded("platform", raw);
}
/** A Token-2022 account of `mint`: enough of it for the holder snapshot (mint, owner, amount). */
function tokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint): Acc {
  const d = Buffer.alloc(165);
  mint.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  return { owner: TOKEN_2022_PROGRAM_ID, data: d, executable: false, lamports: 2_039_280, rentEpoch: 0 };
}

// ---- the cluster: reads accounts, and has no method that could send anything -------------
class FakeConn {
  accounts = new Map<string, Acc>();
  signatures = new Map<string, { signature: string; slot: number; err: unknown; blockTime?: number }[]>();
  transactions = new Map<string, unknown>();
  slot = 5_000;
  /** SR-12: the slot a lagging node would answer a holder snapshot from, and every minimum slot it was asked for. */
  gpaSlot: number | null = null;
  minContextSlots: number[] = [];
  time = NOW;
  put(key: PublicKey, a: Acc): this {
    this.accounts.set(key.toBase58(), a);
    return this;
  }
  private get(key: PublicKey): Acc | null {
    return this.accounts.get(key.toBase58()) ?? null;
  }
  async getAccountInfo(key: PublicKey) {
    return this.get(key);
  }
  async getAccountInfoAndContext(key: PublicKey) {
    return { context: { slot: this.slot }, value: this.get(key) };
  }
  async getMultipleAccountsInfo(keys: PublicKey[]) {
    return keys.map((x) => this.get(x));
  }
  async getMultipleAccountsInfoAndContext(keys: PublicKey[]) {
    return { context: { slot: this.slot }, value: keys.map((x) => this.get(x)) };
  }
  async getProgramAccounts(owner: PublicKey, cfg: { filters?: { memcmp?: { offset: number; bytes: string }; dataSize?: number }[]; dataSlice?: { offset: number; length: number }; withContext?: boolean; minContextSlot?: number } = {}) {
    const out: { pubkey: PublicKey; account: Acc }[] = [];
    for (const [key, a] of this.accounts) {
      if (!a.owner.equals(owner)) continue;
      const ok = (cfg.filters ?? []).every((f) => (f.dataSize !== undefined ? a.data.length === f.dataSize : f.memcmp ? memcmpBs58(a.data, f.memcmp) : true));
      if (!ok) continue;
      out.push({ pubkey: new PublicKey(key), account: cfg.dataSlice ? { ...a, data: a.data.subarray(cfg.dataSlice.offset, cfg.dataSlice.offset + cfg.dataSlice.length) } : a });
    }
    if (cfg.minContextSlot !== undefined) this.minContextSlots.push(cfg.minContextSlot);
    return cfg.withContext ? { context: { slot: this.gpaSlot ?? this.slot }, value: out } : out;
  }
  async getSlot() {
    return this.slot;
  }
  blockHeight = 4_000;
  async getBlockHeight() {
    return this.blockHeight;
  }
  async getBlockTime() {
    return this.time;
  }
  async getGenesisHash() {
    return "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
  }
  async getBalance() {
    return 10_000_000_000;
  }
  rent = 890_880;
  async getMinimumBalanceForRentExemption() {
    return this.rent;
  }
  async getSignaturesForAddress(key: PublicKey, o: { until?: string; before?: string } = {}) {
    // newest first, like a node; `until` is exclusive
    const all = [...(this.signatures.get(key.toBase58()) ?? [])].reverse();
    const from = o.before ? all.findIndex((x) => x.signature === o.before) + 1 : 0;
    const to = o.until ? all.findIndex((x) => x.signature === o.until) : -1;
    return all.slice(from, to === -1 ? undefined : to);
  }
  async getTransaction(signature: string) {
    return this.transactions.get(signature) ?? null;
  }
}
/** An 8-byte discriminator filter (Anchor's `all()`): the bytes are base58 of fewer than 32 bytes. */
function memcmpBs58(data: Buffer, f: { offset: number; bytes: string }): boolean {
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of f.bytes) n = n * 58n + BigInt(ALPHABET.indexOf(ch));
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of f.bytes) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  return data.subarray(f.offset, f.offset + bytes.length).equals(Buffer.from(bytes));
}

// ---- the chain: records what was simulated and what was sent -----------------------------
const ixName = (ix: TransactionInstruction): string => (ix.programId.equals(PROGRAM) ? ((anchor.coder.instruction as unknown as { decode(d: Buffer): { name: string } | null }).decode(ix.data)?.name ?? "?") : ix.programId.toBase58());
function fakeChain(conn: FakeConn, o: { failSim?: string[]; simLogs?: string[]; dryRun?: boolean; onSend?: (label: string) => void | Promise<void>; sendResult?: (label: string, names: string[], ixs: TransactionInstruction[]) => Partial<TxResult> | undefined } = {}) {
  const sent: { label: string; names: string[] }[] = [];
  const simulated: string[][] = [];
  let n = 0;
  const result = (ok: boolean, sim: boolean): TxResult => ({ ok, simulated: sim, signature: sim ? null : `sent-${++n}`, slot: conn.slot, logs: ok ? [] : (o.simLogs ?? []), events: [], error: ok ? null : "simulation failed", errorCode: null });
  const chain = {
    connection: conn as unknown as Connection,
    programId: PROGRAM,
    payer: KEEPER,
    dryRun: !!o.dryRun,
    sent,
    simulated,
    now: async () => conn.time,
    size: async () => 100,
    simulate: async (ixs: TransactionInstruction[]) => {
      const names = ixs.map(ixName);
      simulated.push(names);
      return result(!names.some((x) => (o.failSim ?? []).includes(x)), true);
    },
    send: async (label: string, ixs: TransactionInstruction[]) => {
      if (o.dryRun) return result(true, true);
      const names = ixs.map(ixName);
      sent.push({ label, names });
      await o.onSend?.(label);
      const over = o.sendResult?.(label, names, ixs);
      return over ? { ...result(over.ok ?? false, false), ...over } : result(true, false);
    },
  };
  return chain as typeof chain & Chain;
}

// ---- the database: records the writes ------------------------------------------------------
class MemRepo {
  writable = true;
  calls: [string, ...unknown[]][] = [];
  accruals = new Map<string, bigint>();
  resets: string[] = [];
  readLog: string[] = [];
  epochFiles: { asset: 0 | 1; epochId: bigint; commitment: string }[] = [];
  earlyFile: { commitment: string; body: string } | null = null;
  coinRows = new Map<string, { createdSlot: bigint | null }>();
  private note(name: string, ...args: unknown[]) {
    this.calls.push([name, ...args]);
  }
  of(name: string): unknown[][] {
    return this.calls.filter((c) => c[0] === name).map((c) => c.slice(1));
  }
  async listCoins() {
    return [...this.coinRows].map(([mint, r]) => ({ mint, name: "n", lastIndexedSignature: null, active: true, graduated: false, unsupportedReason: null, createdSlot: r.createdSlot }));
  }
  async upsertCoin(v: { mint: PublicKey }) {
    if (!this.coinRows.has(v.mint.toBase58())) this.coinRows.set(v.mint.toBase58(), { createdSlot: null });
  }
  async upsertMilestones() {}
  async setCoinMetadata() {}
  async recordRun(r: unknown) {
    this.note("recordRun", r);
  }
  async heartbeat(task: string, keeper: string, phase: string, error?: string | null) {
    this.note("heartbeat", task, keeper, phase, error ?? null);
  }
  async savePlatformState(p: PlatformRow) {
    this.note("savePlatformState", p);
    return 0;
  }
  async upsertHeldShares(mint: string, rows: readonly HeldShareRow[]) {
    this.note("upsertHeldShares", mint, rows);
  }
  async setCreatedSlot(mint: string, slot: bigint, source: string) {
    this.note("setCreatedSlot", mint, slot, source);
    this.coinRows.set(mint, { createdSlot: slot });
  }
  async pendingResets() {
    return this.resets;
  }
  async getAccruals() {
    return this.accruals;
  }
  openEpochs: unknown[] = [];
  async listOpenEpochs() {
    return this.openEpochs;
  }
  periodRows: unknown[] = [];
  sampleRows: { id: string; periodIdx: bigint | null }[] = [];
  sampleBodies = new Map<string, Uint8Array>();
  async listSamplePeriods() {
    this.readLog.push("listSamplePeriods");
    return this.periodRows;
  }
  async listSamples() {
    this.readLog.push("listSamples");
    return this.sampleRows;
  }
  async insertSample(row: unknown) {
    this.note("insertSample", row);
  }
  async createPendingEpoch(e: NewEpoch, claims: ClaimRow[], accrualsAfter: Map<string, bigint> | null, file: { commitment: string; body: string } | null) {
    this.note("createPendingEpoch", e, claims, accrualsAfter, file);
  }
  unclaimed: ClaimRow[] = [];
  async listUnclaimed() {
    return this.unclaimed;
  }
  async markClaimed() {}
  async confirmEpoch(mint: string, asset: number, epochId: bigint) {
    this.note("confirmEpoch", mint, asset, epochId);
  }
  async abandonEpoch(mint: string, asset: number, epochId: bigint) {
    this.note("abandonEpoch", mint, asset, epochId);
  }
  async indexBatch(mint: string, events: EventRow[], cursor?: { signature: string; slot: number }) {
    this.note("indexBatch", events, mint, cursor);
    return events.length;
  }
  async listEpochFiles() {
    return this.epochFiles;
  }
  async getEarlyFile() {
    return this.earlyFile;
  }
  async getEpochFile() {
    return null;
  }
  async getSampleBody(_mint: string, id: string) {
    return this.sampleBodies.get(id) ?? null;
  }
  async pendingFeeCandidates() {
    return [];
  }
}
const asRepo = (r: MemRepo) => r as unknown as Repo;

/** A cluster with the platform account and one program record, plus whatever the test adds. */
async function cluster(platform: Record<string, unknown> = {}): Promise<FakeConn> {
  const conn = new FakeConn();
  conn.put(platformPda(PROGRAM), await platformAccount(platform));
  return conn;
}
const labels = (chain: { sent: { label: string }[] }) => chain.sent.map((s) => s.label);

// ============================================================================================
// 1. always run
// ============================================================================================

test("the task list after version 3, in the order one pass runs it", () => {
  assert.deepEqual([...TASKS], ["discover", "index", "trades", "early", "collect", "buyback", "payout", "sampling", "milestones", "rewards", "claims", "holders", "stall", "upstream"]);
  const c = loadConfig(env);
  assert.deepEqual([c.intervals.early, c.intervals.holders, c.intervals.stall], [30, 120, 3600]);
  for (const t of TASKS) assert.ok(c.intervals[t] >= 1, `${t} has an interval`);
});

test("new kinds: every version 3 event lands in one of the five new kinds with the amount that moved", () => {
  const mint = k();
  const ev = (name: string, data: Record<string, unknown>): VaultEvent => ({ name, index: 0, data: { mint, ...data } as VaultEvent["data"] });
  const row = (name: string, data: Record<string, unknown>) => eventToRow(ev(name, data), "sig", 9, 1_700_000_000, "PAYER");
  assert.deepEqual([row("StalledRewardsReleased", { amount: 70n, dueSince: 1n, stallSecs: 20 }).kind, row("StalledRewardsReleased", { amount: 70n }).lamports], ["stalled_release", 70n]);
  const burn = row("StalledDevTokensBurned", { milestoneIndex: 1, tokens: 500n });
  assert.deepEqual([burn.kind, burn.tokensBurned, burn.lamports], ["dev_stall_burn", 500n, null]);
  assert.equal(row("DevTokensReleased", { amount: 5n, creatorWallet: k() }).kind, "dev_release");
  assert.deepEqual([row("TrialStarted", { endTs: 5n, commitByTs: 9n }).kind, row("TrialStarted", {}).lamports], ["trial", null]);
  assert.deepEqual([row("TrialCommitted", { released: 11n, teamLen: 2, at: 3n }).kind, row("TrialCommitted", { released: 11n }).lamports], ["trial", 11n]);
  assert.deepEqual([row("TrialForfeited", { amount: 12n, reason: 1, at: 3n }).kind, row("TrialForfeited", { amount: 12n }).lamports], ["trial", 12n]);
  for (const name of ["HeldShareRegistered", "HeldShareClaimed", "HeldShareExpired", "HeldShareClosed"]) assert.equal(row(name, { slot: 1 }).kind, "held_share");
  assert.equal(row("HeldShareExpired", { slot: 1, moved: 44n }).lamports, 44n);
  // the moment a coin latches already has a row (Graduated): the dev clock starting in the same transaction is not a second one
  assert.equal(row("DevVestingStarted", { startTs: 1n }).kind, "other");
  // the old kinds are where they were
  assert.equal(row("FeesCollected", { amount: 3n }).kind, "collect");
});

test("fee payer: every event row carries the wallet that sent its transaction, and nothing about the claim key is stored", () => {
  const mint = k();
  const claimKey = k();
  const hash = claimKeyHash(claimKey);
  const held = k();
  const r = eventToRow({ name: "HeldShareRegistered", index: 2, data: { mint, slot: 3, heldShare: held, claimKeyHash: hash, deadlineTs: 99n } }, "sig", 1, null, "SENDER");
  assert.equal(r.feePayer, "SENDER");
  assert.deepEqual(Object.keys(r.data).sort(), ["deadlineTs", "heldShare", "mint", "slot"]);
  const text = JSON.stringify(r);
  assert.ok(!text.includes(claimKey.toBase58()) && !text.includes(Buffer.from(hash).toString("hex")), "not even the claim key's hash");
  // an older SDK copy names the same bytes claimKey: dropped the same way
  const old = eventToRow({ name: "HeldShareRegistered", index: 2, data: { mint, slot: 3, heldShare: held, claimKey, deadlineTs: 99n } }, "sig", 1, null, "SENDER");
  assert.deepEqual(Object.keys(old.data).sort(), ["deadlineTs", "heldShare", "mint", "slot"]);
  assert.equal(eventToRow({ name: "FeesCollected", index: 0, data: { mint, amount: 1n } }, "s", 1, null).feePayer, null, "unknown stays unknown: the site then prints nothing");

  const payer = k();
  assert.equal(feePayerOf({ transaction: { message: { staticAccountKeys: [payer, k()] } } }), payer.toBase58(), "a versioned message");
  assert.equal(feePayerOf({ transaction: { message: { accountKeys: [payer] } } }), payer.toBase58(), "a legacy message");
  assert.equal(feePayerOf(null), null);
  assert.equal(feePayerOf({ transaction: { message: {} } }), null);
});

test("fee payer: the index task reads it from each transaction and hands it to the database with the event", async () => {
  const mint = k();
  const conn = await cluster();
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint));
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  const stranger = k();
  // a real event, encoded by the program's own coder, in a transaction a stranger paid for
  const logs = eventLogs("heldShareExpired", { mint, slot: 2, moved: bn(77) });
  conn.signatures.set(vaultPda(PROGRAM, mint).toBase58(), [{ signature: "tx-1", slot: 42, err: null, blockTime: NOW }]);
  conn.transactions.set("tx-1", { slot: 42, blockTime: NOW, meta: { logMessages: logs }, transaction: { message: { staticAccountKeys: [stranger, vaultPda(PROGRAM, mint)] } } });
  await keeper.runTask("index");
  const rows = repo.of("indexBatch").flatMap((c) => c[0] as EventRow[]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.eventName, rows[0]!.kind, rows[0]!.feePayer, rows[0]!.lamports], ["HeldShareExpired", "held_share", stranger.toBase58(), 77n]);
});

test("heartbeat: every task writes when it started and how it ended, with the fee wallet it ran as, and never fails because of it", async () => {
  const conn = await cluster();
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  assert.equal(await keeper.runTask("holders"), true);
  assert.deepEqual(repo.of("heartbeat"), [
    ["holders", KEEPER.publicKey.toBase58(), "start", null],
    ["holders", KEEPER.publicKey.toBase58(), "ok", null],
  ]);
  // a task that throws: started, then the error (and its text), never "ok"
  const broken = new MemRepo();
  (broken as unknown as { listCoins: () => Promise<never> }).listCoins = async () => {
    throw new Error("database down");
  };
  const k2 = new Keeper(loadConfig(env), fakeChain(conn), asRepo(broken), quiet);
  assert.equal(await k2.runTask("index"), false);
  assert.deepEqual(broken.of("heartbeat").map((h) => [h[0], h[2], h[3]]), [["index", "start", null], ["index", "error", "database down"]]);
  // a heartbeat that cannot be written is not a reason for the task to fail
  const mute = new MemRepo();
  (mute as unknown as { heartbeat: () => Promise<never> }).heartbeat = async () => {
    throw new Error("no such table");
  };
  assert.equal(await new Keeper(loadConfig(env), fakeChain(conn), asRepo(mute), quiet).runTask("early"), true);
  // DRY_RUN writes nothing at all
  const inner = new MemRepo();
  await new Keeper(loadConfig({ ...env, DRY_RUN: "true" }), fakeChain(conn, { dryRun: true }), new DryRepo(asRepo(inner)), quiet).runTask("holders");
  assert.deepEqual(inner.of("heartbeat"), []);
});

test("heartbeat: one statement whatever the phase, and a phase only moves its own column", async () => {
  const log: { text: string; params: unknown[] }[] = [];
  const query = async (text: string, params: unknown[] = []) => {
    log.push({ text, params });
    return { rows: [], rowCount: 0 };
  };
  const pool: PoolLike = { query, connect: async () => ({ query, release: () => {} }) as Queryable & { release(): void }, end: async () => {} };
  const repo = new PgRepo(pool);
  await repo.heartbeat("collect", "KEEPER", "start");
  await repo.heartbeat("collect", "KEEPER", "error", "x".repeat(900));
  assert.equal(log.length, 2);
  assert.match(log[0]!.text, /INSERT INTO keeper_heartbeat/);
  assert.match(log[0]!.text, /last_ok_at\s+= COALESCE\(EXCLUDED\.last_ok_at, keeper_heartbeat\.last_ok_at\)/, "a start does not erase the last good finish");
  assert.deepEqual(log[0]!.params, ["collect", "KEEPER", "start", null]);
  assert.equal((log[1]!.params[3] as string).length, 500, "a long error is cut, not stored whole");
});

test("discover sends one settle_trial for a hold whose collect window has passed, and one expire_held_share for a claim link past its deadline", async () => {
  const [lapsed, linkDue, linkOpen, running] = [k(), k(), k(), k()];
  const conn = await cluster();
  // a hold that ran out and that the creator did not collect in time
  conn.put(vaultPda(PROGRAM, lapsed), await vaultAccount(lapsed, (r) => Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - TRIAL_COMMIT_WINDOW_SECS - 1), trialEscrowAmount: bn(9_000_000) })));
  // a hold still inside its collect window: the creator's call, nobody else's
  conn.put(vaultPda(PROGRAM, running), await vaultAccount(running, (r) => Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - 10) })));
  // a team slot held for a claim link, past its deadline
  const dueShare = heldSharePda(PROGRAM, linkDue, 1);
  conn.put(vaultPda(PROGRAM, linkDue), await vaultAccount(linkDue, (r) => setTeam(r, [{ wallet: k(), bps: 6000 }, { wallet: dueShare, bps: 4000, owed: 5_000_000n }])));
  conn.put(dueShare, await heldShareAccount(linkDue, 1, { status: HELD_STATUS.open, deadline: NOW - 1 }));
  // and one whose link can still be used
  const openShare = heldSharePda(PROGRAM, linkOpen, 0);
  conn.put(vaultPda(PROGRAM, linkOpen), await vaultAccount(linkOpen, (r) => setTeam(r, [{ wallet: openShare, bps: 10_000 }])));
  conn.put(openShare, await heldShareAccount(linkOpen, 0, { status: HELD_STATUS.open, deadline: NOW + 86_400 }));

  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  assert.equal(await keeper.runTask("discover"), true);
  assert.deepEqual(labels(chain).sort(), ["expire_held_share", "settle_trial"], "one of each, and nothing for the two that are not due");
  assert.deepEqual(chain.sent.map((s) => s.names).sort(), [["expireHeldShare"], ["settleTrial"]]);
  assert.ok(chain.simulated.some((s) => s[0] === "settleTrial") && chain.simulated.some((s) => s[0] === "expireHeldShare"), "both were simulated before they were sent");
  // the database hears about both held slots, and that the due one is now closed off
  const held = new Map(repo.of("upsertHeldShares").map((c) => [c[0] as string, c[1] as HeldShareRow[]]));
  assert.deepEqual(held.get(linkDue.toBase58()), [{ idx: 1, address: dueShare.toBase58(), status: "expired", deadline: NOW - 1, wallet: null, claimedAt: null }]);
  assert.deepEqual(held.get(linkOpen.toBase58()), [{ idx: 0, address: openShare.toBase58(), status: "open", deadline: NOW + 86_400, wallet: null, claimedAt: null }]);
  assert.equal(held.size, 2, "a coin with no held slot writes no held rows");
  assert.ok(!JSON.stringify(repo.calls, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes("claimKey"), "nothing about a claim key reaches the database");
});

test("discover: a crank somebody else already sent fails in simulation and is simply not sent (no error row, nothing paid)", async () => {
  const mint = k();
  const conn = await cluster();
  const share = heldSharePda(PROGRAM, mint, 0);
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    setTeam(r, [{ wallet: share, bps: 10_000 }]);
    Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - TRIAL_COMMIT_WINDOW_SECS - 1) });
  }));
  conn.put(share, await heldShareAccount(mint, 0, { status: HELD_STATUS.open, deadline: NOW - 1 }));
  const repo = new MemRepo();
  const chain = fakeChain(conn, { failSim: ["settleTrial", "expireHeldShare"] });
  assert.equal(await new Keeper(loadConfig(env), chain, asRepo(repo), quiet).runTask("discover"), true);
  assert.deepEqual(chain.sent, []);
  assert.deepEqual(repo.of("recordRun"), [], "a lost race is not an error");
  assert.equal((repo.of("upsertHeldShares")[0]![1] as HeldShareRow[])[0]!.status, "open", "and the row says what the chain says, not what we hoped");
});

test("discover: held shares that do not read are an ALERT and a row of their own; the rest of the coin's discover runs, nothing is expired, and payout still leaves the slot alone", async () => {
  const mint = k();
  const alice = k();
  const conn = await cluster();
  const share = heldSharePda(PROGRAM, mint, 1);
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => setTeam(r, [{ wallet: alice, bps: 5000, owed: 20_000_000n }, { wallet: share, bps: 5000, owed: 20_000_000n }])));
  // an account of the program at the held address that is not a HeldShare: what a keeper built from another SDK than the program's sees
  conn.put(share, { owner: PROGRAM, data: Buffer.alloc(260), executable: false, lamports: 1_000_000, rentEpoch: 0 });
  // a curve that carries its creation slot, so the rest of discover has something to write
  const curve = Buffer.alloc(PUMP_LAYOUT.bondingCurve.size);
  inboxPda(PROGRAM, mint).toBuffer().copy(curve, PUMP_LAYOUT.bondingCurve.creator);
  curve.writeBigUInt64LE(30_000_000_000n, PUMP_LAYOUT.bondingCurve.seed);
  curve.writeBigUInt64LE(1234n, PUMP_LAYOUT.bondingCurve.createdAtSlot);
  conn.put(bondingCurvePda(mint), { owner: PUMP_PROGRAM_ID, data: curve, executable: false, lamports: 1, rentEpoch: 0 });
  const lines: string[] = [];
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), createLogger("error", {}, (line) => lines.push(line)));
  assert.equal(await keeper.runTask("discover"), true);
  assert.deepEqual(chain.sent, [], "nothing is expired or sent");
  const runs = repo.of("recordRun").map((c) => c[0] as { task: string; mint: string; status: string; error: string });
  assert.deepEqual(runs.map((r) => [r.task, r.mint, r.status]), [["read_held_shares", mint.toBase58(), "error"]], "one row, under its own label: not a failed discover, which would hold up the site's cleanup of unused uploads");
  assert.ok(runs[0]!.error.startsWith(`the held share of slot 1 (${share.toBase58()}) does not read as a HeldShare of this program`), runs[0]!.error);
  const logged = lines.map((l) => JSON.parse(l) as { msg: string; mint?: string });
  assert.deepEqual(logged.map((l) => [l.msg.startsWith("ALERT: this keeper's SDK and the program disagree about this coin's held shares"), l.mint]), [[true, mint.toBase58()]], "one error line, an ALERT that names the coin");
  // the rest of the coin's discover ran
  assert.ok(repo.coinRows.has(mint.toBase58()), "the coin row is written");
  assert.deepEqual(repo.of("setCreatedSlot"), [[mint.toBase58(), 1234n, "curve"]], "and its creation slot");
  assert.deepEqual(repo.of("upsertHeldShares"), [], "and nothing about the shares");
  // payout takes the held slots from the vault, not from the share: still nothing for slot 1
  assert.equal(await keeper.runTask("payout"), true);
  assert.deepEqual(labels(chain), ["pay_team_member"]);
  const paid = repo.of("recordRun").map((c) => c[0] as { task: string; detail?: { index?: number } });
  assert.deepEqual(paid.filter((r) => r.task === "pay_team_member").map((r) => r.detail?.index), [0]);
});

test("discover: a node that fails the held read is one more failure, not an ALERT; nothing about the shares is written that pass, and the next pass reads again", async () => {
  const mint = k();
  const conn = await cluster();
  const share = heldSharePda(PROGRAM, mint, 0);
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => setTeam(r, [{ wallet: share, bps: 10_000 }])));
  // a share past its deadline: a pass that reads it closes it off
  conn.put(share, await heldShareAccount(mint, 0, { status: HELD_STATUS.open, deadline: NOW - 1 }));
  const read = conn.getMultipleAccountsInfo.bind(conn);
  conn.getMultipleAccountsInfo = async (keys: PublicKey[]) => {
    if (keys.some((x) => x.equals(share))) throw new Error("503 Service Unavailable");
    return read(keys);
  };
  const lines: string[] = [];
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), createLogger("error", {}, (line) => lines.push(line)));
  assert.equal(await keeper.runTask("discover"), true);
  assert.deepEqual(chain.sent, [], "nothing is expired, though the share is due");
  const runs = repo.of("recordRun").map((c) => c[0] as { task: string; mint: string; status: string; error: string });
  assert.deepEqual(runs.map((r) => [r.task, r.mint, r.status]), [["read_held_shares", mint.toBase58(), "error"]]);
  assert.match(runs[0]!.error, /503 Service Unavailable/);
  const logged = lines.map((l) => JSON.parse(l) as { msg: string; mint?: string });
  assert.deepEqual(logged.map((l) => [l.msg.startsWith("this coin's held shares could not be read from the node"), l.mint]), [[true, mint.toBase58()]], "one plain error line that names the coin");
  assert.ok(!logged.some((l) => l.msg.startsWith("ALERT")), "and no ALERT: a node failure is not a person's job");
  assert.ok(repo.coinRows.has(mint.toBase58()), "the coin row is written");
  assert.deepEqual(repo.of("upsertHeldShares"), [], "and nothing about the shares");
  // the next pass reads again: the node answers, and the share past its deadline is closed off as usual
  conn.getMultipleAccountsInfo = read;
  assert.equal(await keeper.runTask("discover"), true);
  assert.deepEqual(labels(chain), ["expire_held_share"]);
  assert.equal((repo.of("upsertHeldShares")[0]![1] as HeldShareRow[])[0]!.status, "expired");
});

test("discover in DRY_RUN sends nothing for the new cranks either", async () => {
  const mint = k();
  const conn = await cluster();
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - TRIAL_COMMIT_WINDOW_SECS - 1) })));
  const chain = fakeChain(conn, { dryRun: true });
  const inner = new MemRepo();
  assert.equal(await new Keeper(loadConfig({ ...env, DRY_RUN: "true" }), chain, new DryRepo(asRepo(inner)), quiet).runTask("discover"), true);
  assert.deepEqual(chain.sent, []);
  assert.deepEqual(inner.calls.filter((c) => !["listCoins"].includes(c[0])), [], "and writes nothing");
});

test("discover writes the platform account, who can replace the program, and what kind of account each address is", async () => {
  const [admin, guardian, treasury, upgrader, pendingAdmin] = [k(), k(), k(), k(), k()];
  const conn = await cluster({ admin, guardian, treasury, pendingAdmin, rewardsAuthorityEffectiveAt: bn(0) });
  conn.put(admin, wallet());
  conn.put(treasury, { ...wallet(), owner: k(), data: Buffer.alloc(8) }); // a multisig's account, say
  conn.put(upgrader, { ...wallet(), executable: true, owner: BPF_UPGRADEABLE_LOADER_ID });
  // the program itself: upgradeable, last deployed at slot 777, by `upgrader`
  conn.put(PROGRAM, { owner: BPF_UPGRADEABLE_LOADER_ID, data: Buffer.alloc(36), executable: true, lamports: 1, rentEpoch: 0 });
  const pd = Buffer.alloc(45 + 16);
  pd.writeUInt32LE(3, 0);
  pd.writeBigUInt64LE(777n, 4);
  pd[12] = 1;
  upgrader.toBuffer().copy(pd, 13);
  conn.put(programDataPda(PROGRAM), { owner: BPF_UPGRADEABLE_LOADER_ID, data: pd, executable: false, lamports: 1, rentEpoch: 0 });

  const repo = new MemRepo();
  const chain = fakeChain(conn);
  await new Keeper(loadConfig(env), chain, asRepo(repo), quiet).runTask("discover");
  const rows = repo.of("savePlatformState");
  assert.equal(rows.length, 1, "one row per pass");
  const p = rows[0]![0] as PlatformRow;
  assert.deepEqual(
    [p.programId, p.admin, p.pendingAdmin, p.guardian, p.treasury, p.rewardsAuthority, p.pendingRewardsAuthority, p.rewardsAuthorityEffectiveAt, p.platformFeeBps, p.minClaimWindowSecs, p.allowedQuoteKinds],
    [PROGRAM.toBase58(), admin.toBase58(), pendingAdmin.toBase58(), guardian.toBase58(), treasury.toBase58(), KEEPER.publicKey.toBase58(), null, null, 100, 5n, 3],
  );
  assert.deepEqual([p.upgradeAuthority, p.upgradeAuthorityKnown, p.programLastDeployedSlot, p.readSlot], [upgrader.toBase58(), true, 777n, conn.slot]);
  assert.deepEqual(p.keyKinds, { [admin.toBase58()]: "wallet", [pendingAdmin.toBase58()]: "missing", [guardian.toBase58()]: "missing", [KEEPER.publicKey.toBase58()]: "missing", [treasury.toBase58()]: "program_account", [upgrader.toBase58()]: "program" });
  assert.deepEqual(chain.sent, [], "reading the platform sends nothing");
});

test("the upgrade record: frozen, immutable loader, unreadable. Nothing is claimed that was not read", async () => {
  const conn = new FakeConn();
  const [frozen, old, gone, odd] = [k(), k(), k(), k()];
  const pd = Buffer.alloc(45);
  pd.writeUInt32LE(3, 0);
  pd.writeBigUInt64LE(12n, 4); // option byte 0: no authority
  conn.put(frozen, { owner: BPF_UPGRADEABLE_LOADER_ID, data: Buffer.alloc(36), executable: true, lamports: 1, rentEpoch: 0 }).put(programDataPda(frozen), { owner: BPF_UPGRADEABLE_LOADER_ID, data: pd, executable: false, lamports: 1, rentEpoch: 0 });
  conn.put(old, { owner: new PublicKey("BPFLoader2111111111111111111111111111111111"), data: Buffer.alloc(8), executable: true, lamports: 1, rentEpoch: 0 });
  conn.put(odd, { owner: k(), data: Buffer.alloc(8), executable: true, lamports: 1, rentEpoch: 0 });
  const c = conn as unknown as Connection;
  assert.deepEqual(await readUpgradeRecord(c, frozen), { known: true, authority: null, lastDeployedSlot: 12n });
  assert.deepEqual(await readUpgradeRecord(c, old), { known: true, authority: null, lastDeployedSlot: null });
  assert.deepEqual(await readUpgradeRecord(c, gone), { known: false, authority: null, lastDeployedSlot: null });
  assert.deepEqual(await readUpgradeRecord(c, odd), { known: false, authority: null, lastDeployedSlot: null }, "a loader this code does not know is not called immutable");
  assert.deepEqual(await classifyAddresses(c, [frozen.toBase58(), gone.toBase58(), gone.toBase58()]), { [frozen.toBase58()]: "program", [gone.toBase58()]: "missing" });
});

test("platform keys: a change is one history row per role, and an upgrade key that could not be read is not a change", () => {
  const base = { admin: "A", pendingAdmin: null, guardian: "G", rewardsAuthority: "R", pendingRewardsAuthority: null, treasury: "T", upgradeAuthority: "U" };
  const before = platformKeys(base);
  assert.deepEqual(platformKeyChanges(before, platformKeys(base), true), []);
  assert.deepEqual(platformKeyChanges(before, platformKeys({ ...base, admin: "A2", pendingAdmin: "A3" }), true), [
    { role: "admin", oldAddress: "A", newAddress: "A2" },
    { role: "pending_admin", oldAddress: null, newAddress: "A3" },
  ]);
  assert.deepEqual(platformKeyChanges(before, platformKeys({ ...base, upgradeAuthority: null }), false), [], "not read is not the same as frozen");
  assert.deepEqual(platformKeyChanges(before, platformKeys({ ...base, upgradeAuthority: null }), true), [{ role: "upgrade_authority", oldAddress: "U", newAddress: null }], "read and gone: the program was frozen");
});

test("the creation slot: from the curve when it carries one, else the one transaction the mint signed, and never a guess", async () => {
  const mint = k();
  const conn = new FakeConn();
  const c = conn as unknown as Connection;
  assert.deepEqual(await readCreatedSlot(c, mint, 4321n), { slot: 4321n, source: "curve" });
  // somebody sent dust to the mint's address before the coin existed: that transaction names the mint but the mint did not sign it
  conn.signatures.set(mint.toBase58(), [
    { signature: "dust", slot: 90, err: null },
    { signature: "failed", slot: 95, err: { e: 1 } },
    { signature: "create", slot: 100, err: null },
    { signature: "buy", slot: 101, err: null },
  ]);
  const tx = (slot: number, keys: PublicKey[], signers: number) => ({ slot, meta: { err: null }, transaction: { message: { staticAccountKeys: keys, header: { numRequiredSignatures: signers } } } });
  conn.transactions.set("dust", tx(90, [k(), mint], 1));
  conn.transactions.set("create", tx(100, [k(), mint, k()], 2));
  conn.transactions.set("buy", tx(101, [k(), mint], 1));
  assert.deepEqual(await readCreatedSlot(c, mint, 0n), { slot: 100n, source: "create_tx" });
  assert.equal(await readCreatedSlot(c, k(), 0n), null, "no history, no slot");
});

test("payout skips an open held slot, pays the wallets that exist, and releases the dev lock in half-percent steps", async () => {
  const mint = k();
  const conn = await cluster();
  const alice = k();
  const share = heldSharePda(PROGRAM, mint, 1);
  let creator = PublicKey.default;
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    setTeam(r, [{ wallet: alice, bps: 5000, owed: 20_000_000n }, { wallet: share, bps: 5000, owed: 20_000_000n }]);
    creator = r.creatorWallet;
    // a dev lock half way through its vesting: 500,000 of 1,000,000 can go to the creator
    Object.assign(r, { devBuyDone: true, devLockStartTs: bn(NOW - 1000), devCliffSecs: bn(0), devVestingSecs: bn(2000), devLockedTokens: bn(1_000_000), devReleasedTokens: bn(0) });
  }));
  conn.put(share, await heldShareAccount(mint, 1, { status: HELD_STATUS.open, deadline: NOW + 86_400 }));
  conn.put(tokenAta(mint, creator), tokenAccount(mint, creator, 0n));
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  assert.deepEqual(chain.sent, [], "the link is not due, so discover leaves it alone");
  assert.equal(await keeper.runTask("payout"), true);
  assert.deepEqual(labels(chain), ["pay_team_member", "release_dev_tokens"], "one payout, to the member with a wallet; none to the held slot, though it is owed the same");
  const paid = repo.of("recordRun").map((c) => c[0] as { task: string; detail?: { index?: number } });
  assert.deepEqual(paid.filter((r) => r.task === "pay_team_member").map((r) => r.detail?.index), [0]);
  assert.ok(chain.simulated.some((s) => s[0] === "releaseDevTokens"), "the release is simulated first");

  // a creator with no token account for the coin: the keeper pays nobody's rent, so nothing is released
  const other = k();
  const conn2 = await cluster();
  conn2.put(vaultPda(PROGRAM, other), await vaultAccount(other, (r) => Object.assign(r, { devBuyDone: true, devLockStartTs: bn(NOW - 1000), devVestingSecs: bn(2000), devLockedTokens: bn(1_000_000) })));
  const chain2 = fakeChain(conn2);
  const k2 = new Keeper(loadConfig(env), chain2, asRepo(new MemRepo()), quiet);
  await k2.runTask("discover");
  await k2.runTask("payout");
  assert.deepEqual(chain2.sent, []);

  // under one step (0.5 percent of the creator's portion): wait, unless the schedule has run out
  for (const [vestedSecs, vesting, released, want] of [[9, 2000, 0, []], [3000, 2000, 999_000, ["release_dev_tokens"]], [3000, 2000, 1_000_000, []]] as const) {
    const m3 = k();
    const conn3 = await cluster();
    let cw = PublicKey.default;
    conn3.put(vaultPda(PROGRAM, m3), await vaultAccount(m3, (r) => {
      cw = r.creatorWallet;
      Object.assign(r, { devBuyDone: true, devLockStartTs: bn(NOW - vestedSecs), devVestingSecs: bn(vesting), devLockedTokens: bn(1_000_000), devReleasedTokens: bn(released) });
    }));
    conn3.put(tokenAta(m3, cw), tokenAccount(m3, cw, 0n));
    const chain3 = fakeChain(conn3);
    const k3 = new Keeper(loadConfig(env), chain3, asRepo(new MemRepo()), quiet);
    await k3.runTask("discover");
    await k3.runTask("payout");
    assert.deepEqual(labels(chain3), want, `vested ${vestedSecs}s of ${vesting}s, ${released} already released`);
  }
});

test("payout: a vesting-from-graduation lock releases nothing before the coin has graduated", async () => {
  const mint = k();
  const conn = await cluster();
  let cw = PublicKey.default;
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    cw = r.creatorWallet;
    Object.assign(r, { devBuyDone: true, devVestStart: 1, devLockStartTs: bn(NOW - 50_000), devVestingSecs: bn(2000), devLockedTokens: bn(1_000_000) });
  }));
  conn.put(tokenAta(mint, cw), tokenAccount(mint, cw, 0n));
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(new MemRepo()), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("payout");
  assert.deepEqual(chain.sent, [], "however old the coin is, the clock has not started");
});

/** A one-snapshot coin with a holder bucket above the keeper's threshold and two holders, 60 / 40. */
async function rewardsCoin(conn: FakeConn, edit: (raw: any) => void = () => {}) {
  const mint = k();
  const [alice, bob] = [k(), k()];
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    Object.assign(r, { rewardsAmount: bn(100_000_000), loyaltyMode: 0 });
    edit(r);
  }));
  conn.put(k(), tokenAccount(mint, alice, 600_000_000n)).put(k(), tokenAccount(mint, bob, 400_000_000n));
  return { mint, alice: alice.toBase58(), bob: bob.toBase58() };
}
type Pending = [NewEpoch, ClaimRow[], Map<string, bigint> | null, { commitment: string; body: string }];

test("accruals present, stall release indexed: the next round plans from zero and carries the marker", async () => {
  const conn = await cluster();
  const { mint, alice, bob } = await rewardsCoin(conn, (r) => Object.assign(r, { rewardsStallSecs: 30 * 86_400 }));
  const repo = new MemRepo();
  // what the table would hold had the indexer NOT zeroed it: the round must not lean on that
  repo.accruals = new Map([[alice, 40_000_000n], [k().toBase58(), 7_000_000n]]);
  repo.resets = ["RELEASE-SIG-1", "RELEASE-SIG-2"];
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("rewards"), true);
  assert.deepEqual(labels(chain), ["post_rewards_epoch"]);
  const [epoch, claims, accrualsAfter, file] = repo.of("createPendingEpoch")[0] as Pending;
  assert.equal(epoch.resetSignature, "RELEASE-SIG-2", "the row names the newest release");
  const f = JSON.parse(file.body);
  assert.equal(f.version, 3, "every round is written as version 3, which carries version 2's marker");
  assert.deepEqual(f.resets, [{ kind: "stall_release", signature: "RELEASE-SIG-1" }, { kind: "stall_release", signature: "RELEASE-SIG-2" }]);
  assert.deepEqual(f.accrualsBefore, {}, "planned from zero");
  assert.equal(f.early, undefined);
  assert.ok(f.weights.every((w: Record<string, unknown>) => !("countable" in w)), "no early rule, no countable column");
  // 100,000,000 shared 60 / 40 with nothing carried in: alice is owed 60, bob 40; the cap pays half of each
  const byHolder = new Map(claims.map((c) => [c.holder, c.amount]));
  assert.deepEqual([byHolder.get(alice), byHolder.get(bob)], [30_000_000n, 20_000_000n]);
  assert.deepEqual([accrualsAfter!.get(alice), accrualsAfter!.get(bob), accrualsAfter!.size], [30_000_000n, 20_000_000n, 2], "and what is carried forward is this round's own remainder, not the old 40 and 7");

  // the same coin without a release: version 1, written exactly as before, and the stored accruals count
  const conn2 = await cluster();
  const c2 = await rewardsCoin(conn2);
  const repo2 = new MemRepo();
  repo2.accruals = new Map([[c2.alice, 10_000_000n]]);
  const keeper2 = new Keeper(loadConfig(env), fakeChain(conn2), asRepo(repo2), quiet);
  await keeper2.runTask("discover");
  await keeper2.runTask("rewards");
  const [epoch2, , , file2] = repo2.of("createPendingEpoch")[0] as Pending;
  const f2 = JSON.parse(file2.body);
  assert.deepEqual([f2.version, "resets" in f2, "early" in f2, epoch2.resetSignature ?? null], [3, false, false, null]);
  assert.deepEqual(f2.accrualsBefore, { [c2.alice]: "10000000" });
  assert.deepEqual(Object.keys(f2).sort(), ["accrualsAfter", "accrualsBefore", "asset", "bucket", "epoch", "epochId", "excludedOwners", "excludedReasons", "excludedTokenAccounts", "leaves", "lookback", "loyaltyBoostBps", "loyaltyLookbackSecs", "loyaltyMode", "merkleRoot", "milestoneIndex", "minEligibleBalance", "minLeaf", "mint", "offCurveAllowed", "periods", "previous", "programId", "quoteMint", "samples", "vault", "version", "weights", "window", "windowStartSlot"], "a plain round has these keys and no others");
});

test("rewards on a stall-rule coin first brings the event index up to now, so a release that just landed is seen before the round is planned", async () => {
  const conn = await cluster();
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { rewardsStallSecs: 30 * 86_400 }));
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  const vault = vaultPda(PROGRAM, mint);
  conn.signatures.set(vault.toBase58(), [{ signature: "release-tx", slot: 77, err: null, blockTime: NOW }]);
  conn.transactions.set("release-tx", { slot: 77, blockTime: NOW, meta: { logMessages: eventLogs("stalledRewardsReleased", { mint, amount: bn(100_000_000), dueSince: bn(NOW - 10), stallSecs: 30 * 86_400 }) }, transaction: { message: { staticAccountKeys: [k()] } } });
  await keeper.runTask("rewards");
  const order = repo.calls.map((c) => c[0]).filter((n) => n === "indexBatch" || n === "createPendingEpoch");
  assert.deepEqual(order, ["indexBatch", "createPendingEpoch"], "indexed first, planned second");
  const indexed = repo.of("indexBatch")[0]![0] as EventRow[];
  assert.deepEqual([indexed[0]!.eventName, indexed[0]!.kind, indexed[0]!.lamports], ["StalledRewardsReleased", "stalled_release", 100_000_000n]);
});

test("a coin with the early rule gets no round until the early-window reader says it can be cut, and no snapshot is kept for a round that waits", async () => {
  const conn = await cluster();
  await rewardsCoin(conn, (r) => Object.assign(r, { sniperWindowSlots: 5 }));
  const repo = new MemRepo();
  const lines: string[] = [];
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), createLogger("info", {}, (l) => lines.push(l)));
  await keeper.runTask("discover");
  await keeper.runTask("rewards");
  await keeper.runTask("rewards");
  assert.deepEqual(chain.sent, []);
  assert.deepEqual([repo.of("createPendingEpoch").length, repo.of("insertSample").length], [0, 0]);
  assert.equal(lines.map((l) => JSON.parse(l)).filter((r) => /early rule/.test(r.msg)).length, 1, "said once, not every pass");
  // the reader itself with no database behind it: never "ready" with made-up weights
  const g = await earlyRound({} as never, { mint: "m", windowSlots: 5, window: [], lookback: [], boostBps: 0 });
  assert.equal(g.ready, false);
});

test("stall: the two fallbacks are sent when the program's clock says they are due, with an ALERT, and not a second earlier", async () => {
  const [due, early, off, small] = [k(), k(), k(), k()];
  const conn = await cluster();
  const stall = 30 * 86_400;
  conn.put(vaultPda(PROGRAM, due), await vaultAccount(due, (r) => Object.assign(r, { rewardsStallSecs: stall, rewardsDueSince: bn(NOW - stall), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS) })));
  conn.put(vaultPda(PROGRAM, early), await vaultAccount(early, (r) => Object.assign(r, { rewardsStallSecs: stall, rewardsDueSince: bn(NOW - stall + 1), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS) })));
  conn.put(vaultPda(PROGRAM, off), await vaultAccount(off, (r) => Object.assign(r, { rewardsStallSecs: 0, rewardsDueSince: bn(NOW - 10 * stall), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS) })));
  conn.put(vaultPda(PROGRAM, small), await vaultAccount(small, (r) => Object.assign(r, { rewardsStallSecs: stall, rewardsDueSince: bn(NOW - 2 * stall), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS - 1n) })));
  const lines: string[] = [];
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), createLogger("error", {}, (l) => lines.push(l)));
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("stall"), true);
  assert.deepEqual(chain.sent, [{ label: "release_stalled_rewards", names: ["releaseStalledRewards"] }]);
  const run = repo.of("recordRun").map((c) => c[0] as { task: string; mint: string }).find((r) => r.task === "release_stalled_rewards");
  assert.equal(run?.mint, due.toBase58(), "only the coin whose period has run out with the bucket at the floor");
  const alerts = lines.map((l) => JSON.parse(l)).filter((r) => /^ALERT/.test(r.msg));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].mint, due.toBase58());
});

test("collect_amm's fallback route is taken only on a PumpSwap error, only while the pool still names the inbox, and only for a threshold's worth", async () => {
  const mint = k();
  const conn = await cluster();
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => Object.assign(r, { graduated: true })));
  const vault = (await getVaultState(conn as unknown as Connection, mint, { programId: PROGRAM }))!;
  const inbox = inboxPda(PROGRAM, mint);
  const coin = (waiting: bigint, creator: PublicKey) => ({ mint, vault, milestones: null, market: { pool: { coinCreator: creator, creatorFeesWaiting: waiting } } });
  const failed = (logs: string[]): TxResult => ({ ok: false, simulated: true, signature: null, slot: 1, logs, events: [], error: "x", errorCode: null });
  const ammFailure = [`Program ${PROGRAM.toBase58()} invoke [1]`, `Program ${PUMP_AMM_PROGRAM_ID.toBase58()} invoke [2]`, `Program ${PUMP_AMM_PROGRAM_ID.toBase58()} failed: custom program error: 0x17c1`, `Program ${PROGRAM.toBase58()} failed: custom program error: 0x17c1`];
  const vaultFailure = [`Program ${PROGRAM.toBase58()} invoke [1]`, `Program ${PROGRAM.toBase58()} failed: custom program error: 0x1771`];
  const run = async (c: unknown, logs: string[]) => {
    const chain = fakeChain(conn);
    const keeper = new Keeper(loadConfig(env), chain, asRepo(new MemRepo()), quiet);
    await (keeper as unknown as { collectAmmFallback(c: unknown, f: TxResult, min: bigint): Promise<void> }).collectAmmFallback(c, failed(logs), 5_000_000n);
    return chain;
  };
  const taken = await run(coin(6_000_000n, inbox), ammFailure);
  assert.deepEqual(labels(taken), ["collect_amm_fallback", "unwrap_quote"], "pump.fun's own route to the inbox, then the vault's own booking");
  assert.equal(taken.sent[0]!.names.filter((n) => n === PUMP_AMM_PROGRAM_ID.toBase58()).length, 2, "PumpSwap's sweep and collect_coin_creator_fee, and no vault instruction beside them");
  assert.deepEqual(taken.sent[1]!.names, ["unwrapQuote"]);
  assert.deepEqual((await run(coin(6_000_000n, inbox), vaultFailure)).sent, [], "the vault's own refusal is not a reason to go around the vault");
  assert.deepEqual((await run(coin(6_000_000n, inbox), [])).sent, [], "nor is a failure nobody can name");
  assert.deepEqual((await run(coin(6_000_000n, k()), ammFailure)).sent, [], "a pool that names another creator pays somebody else: leave it");
  assert.deepEqual((await run(coin(4_999_999n, inbox), ammFailure)).sent, [], "under the threshold it is not worth a token account's rent");
});

test("discover never sends latch_graduation while the latching collect simulates fine, nor while a creator fee is parked on the curve", async () => {
  const scenario = async (o: { collectFails: boolean; parked: bigint }) => {
    const mint = k();
    const conn = await cluster();
    conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => Object.assign(r, { completionNotedAt: bn(NOW - 4000) })));
    const curve = Buffer.alloc(PUMP_LAYOUT.bondingCurve.size);
    curve[PUMP_LAYOUT.bondingCurve.complete] = 1;
    inboxPda(PROGRAM, mint).toBuffer().copy(curve, PUMP_LAYOUT.bondingCurve.creator);
    curve.writeBigUInt64LE(30_000_000_000n, PUMP_LAYOUT.bondingCurve.seed);
    curve.writeBigUInt64LE(o.parked, PUMP_LAYOUT.bondingCurve.creatorFee);
    curve.writeBigUInt64LE(1234n, PUMP_LAYOUT.bondingCurve.createdAtSlot);
    conn.put(bondingCurvePda(mint), { owner: PUMP_PROGRAM_ID, data: curve, executable: false, lamports: 1, rentEpoch: 0 });
    const repo = new MemRepo();
    const chain = fakeChain(conn, { failSim: o.collectFails ? ["collect"] : [] });
    await new Keeper(loadConfig({ ...env, MIGRATE_GRADUATED: "false" }), chain, asRepo(repo), quiet).runTask("discover");
    return { sent: labels(chain), repo, mint };
  };
  const fine = await scenario({ collectFails: false, parked: 5n });
  assert.deepEqual(fine.sent, ["collect"], "the collect works: it latches, and the fallback is not touched");
  assert.deepEqual((await scenario({ collectFails: true, parked: 5n })).sent, [], "the collect fails and a fee is parked: the program would refuse the latch, so it is not sent");
  assert.deepEqual((await scenario({ collectFails: true, parked: 0n })).sent, ["latch_graduation"], "the collect fails and nothing is parked: the fallback, after its wait");
  // and the curve's own creation slot is recorded once, with where it came from
  assert.deepEqual(fine.repo.of("setCreatedSlot"), [[fine.mint.toBase58(), 1234n, "curve"]]);
});

test("the two new public files carry the cluster and the notice", async () => {
  const conn = await cluster();
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  const mint = k().toBase58();
  repo.epochFiles = [{ asset: 0, epochId: 1n, commitment: "aa" }, { asset: 1, epochId: 3n, commitment: "bb" }];
  const index = await keeper.files(`/epoch-files/${mint}/index.json`);
  assert.ok(index && typeof index.body === "string");
  assert.deepEqual(JSON.parse(index.body as string), {
    cluster: "devnet",
    notice: "Not affiliated with pump.fun",
    mint,
    files: [
      { asset: 0, epochId: "1", commitment: "aa", path: `/epoch-files/${mint}/0/1.json` },
      { asset: 1, epochId: "3", commitment: "bb", path: `/epoch-files/${mint}/1/3.json` },
    ],
  });
  assert.equal(index.cacheControl, "public, max-age=30", "a list that grows is not cached for a year");
  assert.equal(await keeper.files(`/early/${mint}.json`), null, "no window file yet is a 404, not an empty file");
  repo.earlyFile = { commitment: "cc", body: '{"buyers":[],"windowSlots":5}' };
  const early = await keeper.files(`/early/${mint}.json`);
  assert.deepEqual(JSON.parse(early!.body as string), { cluster: "devnet", notice: "Not affiliated with pump.fun", mint, commitment: "cc", file: { buyers: [], windowSlots: 5 } });
  assert.equal(await keeper.files("/early/not-a-mint.json"), null);
  assert.equal(await keeper.files(`/epoch-files/${mint}/2/1.json`), null, "the old routes are as strict as before");
  assert.equal(NOTICE, "Not affiliated with pump.fun");
  // the cluster's name comes from its genesis hash and is never guessed upward
  assert.deepEqual([clusterLabel("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"), clusterLabel("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"), clusterLabel("something-else"), clusterLabel(null)], ["mainnet-beta", "devnet", "local", "unknown"]);
});

test("bop-crank without a keypair refuses, names nobody it is not, and sends nothing", () => {
  const out: string[] = [];
  assert.equal(crankMain(["--rpc", "http://127.0.0.1:1"], (l) => out.push(l)), 1, "not a success: nobody should think a crank is running");
  assert.equal(crankMain(["--help"], () => {}), 0);
  assert.ok(out.includes("Not affiliated with pump.fun"));
  assert.match(out.join("\n"), /sends nothing/);
});

// ============================================================================================
// 2. the SQL, against a real PostgreSQL (when TEST_DATABASE_URL is set)
// ============================================================================================
const url = process.env.TEST_DATABASE_URL;
const hex = (c: string) => c.repeat(64);
const skip = url ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)";
const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/db");

/** A fresh database with schema.sql and every migration applied, dropped afterwards. */
async function withDb(fn: (repo: PgRepo, db: pg.Pool) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `keeper_v3_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: u.toString(), max: 3 });
  try {
    await pool.query(fs.readFileSync(path.join(dbDir, "schema.sql"), "utf8"));
    for (const f of fs.readdirSync(path.join(dbDir, "migrations")).filter((x) => x.endsWith(".sql")).sort()) await pool.query(fs.readFileSync(path.join(dbDir, "migrations", f), "utf8"));
    await fn(new PgRepo(pool as unknown as PoolLike), pool);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}
/** A coin row written by the keeper's own upsert, from a vault decoded by the SDK. */
async function storeCoin(repo: PgRepo, edit: (raw: any) => void = () => {}) {
  const mint = k();
  const conn = new FakeConn().put(vaultPda(PROGRAM, mint), await vaultAccount(mint, edit));
  const vault = (await getVaultState(conn as unknown as Connection, mint, { programId: PROGRAM }))!;
  await repo.upsertCoin(vault, { curveComplete: false, graduated: false, unsupportedReason: null });
  return { mint: mint.toBase58(), vault };
}
const event = (name: string, kind: EventRow["kind"], signature: string, slot: number, data: Record<string, unknown>, over: Partial<EventRow> = {}): EventRow => ({ signature, eventIndex: 0, eventName: name, kind, slot, blockTime: NOW, lamports: null, tokensBought: null, tokensBurned: null, data, feePayer: "PAYER", ...over });
const epoch = (mint: string, epochId: bigint, resetSignature: string | null): NewEpoch => ({ mint, asset: 0, epochId, epochAddress: `E${epochId}`, merkleRoot: "0".repeat(64), totalAmount: 10n, numLeaves: 1, claimWindowSecs: 60, snapshotSlot: 1, commitment: hex("c"), weighting: 0, minLeafAmount: 1n, milestoneIdx: null, resetSignature });

test("SQL: the coin row carries every version 3 rule, and a version 2 vault reads as every rule off", { skip }, async () => {
  await withDb(async (repo, db) => {
    const v3 = await storeCoin(repo, (r) => Object.assign(r, { rewardsStallSecs: 2_592_000, rewardsDueSince: bn(NOW - 5), stallAnchorTs: bn(NOW - 9), sniperWindowSlots: 12, trialSecs: 259_200, trialState: 1, trialEndTs: bn(NOW + 100), trialEscrowAmount: bn(4242), devVestStart: 1, heldExpired: 0b101 }));
    const v2 = await storeCoin(repo);
    const cols = "rewards_stall_secs::int AS a, extract(epoch from rewards_due_since)::int AS b, extract(epoch from stall_anchor)::int AS c, sniper_window_slots AS d, trial_secs AS e, trial_state AS f, extract(epoch from trial_end)::int AS g, trial_escrow_lamports::text AS h, dev_vest_start AS i, held_expired AS j";
    assert.deepEqual((await db.query(`SELECT ${cols} FROM coins WHERE mint = $1`, [v3.mint])).rows[0], { a: 2_592_000, b: NOW - 5, c: NOW - 9, d: 12, e: 259_200, f: 1, g: NOW + 100, h: "4242", i: 1, j: 5 });
    assert.deepEqual((await db.query(`SELECT ${cols} FROM coins WHERE mint = $1`, [v2.mint])).rows[0], { a: 0, b: null, c: null, d: 0, e: 0, f: 0, g: null, h: "0", i: 0, j: 0 });
    // the creation slot is written once and never replaced
    assert.equal((await repo.listCoins()).find((c) => c.mint === v3.mint)!.createdSlot, null);
    await repo.setCreatedSlot(v3.mint, 1234n, "create_tx");
    await repo.setCreatedSlot(v3.mint, 9999n, "curve");
    assert.equal((await repo.listCoins()).find((c) => c.mint === v3.mint)!.createdSlot, 1234n);
    assert.deepEqual((await db.query("SELECT created_slot::text AS s, created_slot_source AS src FROM coins WHERE mint = $1", [v3.mint])).rows[0], { s: "1234", src: "create_tx" });
  });
});

test("SQL: the heartbeat is one row per task, and each phase keeps what the others wrote", { skip }, async () => {
  await withDb(async (repo, db) => {
    await repo.heartbeat("collect", "K1", "start");
    await repo.heartbeat("collect", "K1", "error", "boom");
    await repo.heartbeat("collect", "K2", "start");
    await repo.heartbeat("collect", "K2", "ok");
    await repo.heartbeat("stall", "K2", "ok");
    const rows = (await db.query("SELECT task, keeper, last_started_at IS NOT NULL AS started, last_ok_at IS NOT NULL AS ok, last_error_at IS NOT NULL AS failed, last_error FROM keeper_heartbeat ORDER BY task")).rows;
    assert.deepEqual(rows, [
      { task: "collect", keeper: "K2", started: true, ok: true, failed: true, last_error: "boom" },
      { task: "stall", keeper: "K2", started: false, ok: true, failed: false, last_error: null },
    ]);
  });
});

test("SQL: a changed admin appends one history row, and not a second one on the next pass", { skip }, async () => {
  await withDb(async (repo, db) => {
    const base: PlatformRow = { programId: "PROG", admin: "A", pendingAdmin: null, guardian: "G", rewardsAuthority: "R", pendingRewardsAuthority: null, rewardsAuthorityEffectiveAt: null, treasury: "T", platformFeeBps: 100, minClaimWindowSecs: 3600n, allowedQuoteKinds: 3, upgradeAuthority: "U", upgradeAuthorityKnown: true, programLastDeployedSlot: 50n, keyKinds: { A: "wallet" }, readSlot: 10 };
    assert.equal(await repo.savePlatformState(base), 0, "the first reading is not a change");
    assert.equal(await repo.savePlatformState({ ...base, readSlot: 11 }), 0);
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", readSlot: 12 }), 1);
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", readSlot: 13 }), 0, "not two");
    // an upgrade record that could not be read this pass: nothing is recorded and the stored key stays
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", upgradeAuthority: null, upgradeAuthorityKnown: false, programLastDeployedSlot: null, readSlot: 14 }), 0);
    assert.deepEqual((await db.query("SELECT admin, upgrade_authority, upgrade_authority_known, program_last_deployed_slot::text AS slot, read_slot::int AS read_slot, key_kinds FROM platform_state WHERE program_id = 'PROG'")).rows[0], { admin: "A2", upgrade_authority: "U", upgrade_authority_known: true, slot: "50", read_slot: 14, key_kinds: { A: "wallet" } });
    // the program was frozen: read, and gone
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", upgradeAuthority: null, programLastDeployedSlot: 60n, readSlot: 15 }), 1);
    assert.deepEqual((await db.query("SELECT role, old_address, new_address, seen_slot::int AS seen_slot FROM platform_key_changes ORDER BY id")).rows, [
      { role: "admin", old_address: "A", new_address: "A2", seen_slot: 12 },
      { role: "upgrade_authority", old_address: "U", new_address: null, seen_slot: 15 },
    ]);
  });
});

test("SQL: events are stored with their fee payer under the new kinds, and a held share's row follows its events", { skip }, async () => {
  await withDb(async (repo, db) => {
    const { mint } = await storeCoin(repo);
    const held = k().toBase58();
    const who = k().toBase58();
    const batch: EventRow[] = [
      event("HeldShareRegistered", "held_share", "s1", 1, { slot: 2, heldShare: held, deadlineTs: String(NOW + 500) }),
      event("TrialStarted", "trial", "s2", 2, {}),
      event("DevTokensReleased", "dev_release", "s3", 3, {}, { feePayer: null }),
      event("StalledDevTokensBurned", "dev_stall_burn", "s4", 4, {}, { tokensBurned: 9n }),
    ];
    assert.equal(await repo.indexBatch(mint, batch, { signature: "s4", slot: 4 }), 4);
    assert.deepEqual((await db.query("SELECT kind, fee_payer FROM vault_events WHERE mint = $1 ORDER BY slot", [mint])).rows, [
      { kind: "held_share", fee_payer: "PAYER" },
      { kind: "trial", fee_payer: "PAYER" },
      { kind: "dev_release", fee_payer: null },
      { kind: "dev_stall_burn", fee_payer: "PAYER" },
    ]);
    const share = async () => (await db.query("SELECT idx, address, status, extract(epoch from deadline)::int AS deadline, wallet, moved_amount::text AS moved, register_signature AS reg, claim_signature AS claim, expire_signature AS exp FROM held_shares WHERE mint = $1", [mint])).rows;
    assert.deepEqual(await share(), [{ idx: 2, address: held, status: "open", deadline: NOW + 500, wallet: null, moved: null, reg: "s1", claim: null, exp: null }]);
    // what discover reads from the account agrees and changes nothing that an event wrote
    await repo.upsertHeldShares(mint, [{ idx: 2, address: held, status: "open", deadline: NOW + 500, wallet: null, claimedAt: null }]);
    assert.equal((await share())[0].reg, "s1");
    await repo.indexBatch(mint, [event("HeldShareClaimed", "held_share", "s5", 5, { slot: 2, wallet: who })], { signature: "s5", slot: 5 });
    assert.deepEqual((await share()).map((r) => [r.status, r.wallet, r.claim]), [["claimed", who, "s5"]]);
    // a stale "open" from a read that raced the event never takes the claim back
    await repo.upsertHeldShares(mint, [{ idx: 2, address: held, status: "open", deadline: NOW + 500, wallet: null, claimedAt: null }]);
    assert.deepEqual((await share()).map((r) => [r.status, r.wallet]), [["claimed", who]]);

    // a second slot that runs out instead
    const other = k().toBase58();
    await repo.upsertHeldShares(mint, [{ idx: 0, address: other, status: "open", deadline: NOW - 1, wallet: null, claimedAt: null }]);
    await repo.indexBatch(mint, [event("HeldShareExpired", "held_share", "s6", 6, { slot: 0, moved: "5000" }, { lamports: 5000n })], { signature: "s6", slot: 6 });
    assert.deepEqual((await share()).filter((r) => r.idx === 0).map((r) => [r.status, r.moved, r.exp, r.reg]), [["expired", "5000", "s6", null]]);
    // the same batch again changes nothing (events are stored once, effects applied once)
    assert.equal(await repo.indexBatch(mint, batch, { signature: "s6", slot: 6 }), 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM vault_events WHERE mint = $1", [mint])).rows[0].n, 6);
  });
});

test("SQL: a stall release zeroes the accruals in the transaction that stores it, and the next round carries its signature", { skip }, async () => {
  await withDb(async (repo, db) => {
    const { mint } = await storeCoin(repo);
    const other = await storeCoin(repo);
    const [alice, bob] = [k().toBase58(), k().toBase58()];
    // round 1 leaves alice and bob with accruals
    await repo.createPendingEpoch(epoch(mint, 1n, null), [], new Map([[alice, 700n], [bob, 300n]]), { commitment: hex("c"), body: "{}" });
    await repo.confirmEpoch(mint, 0, 1n, { signature: "post-1", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    await repo.createPendingEpoch(epoch(other.mint, 1n, null), [], new Map([[alice, 55n]]), null);
    await repo.confirmEpoch(other.mint, 0, 1n, { signature: "post-o", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    assert.deepEqual([...(await repo.getAccruals(mint))].sort(), [[alice, 700n], [bob, 300n]].sort(), "accruals present");
    assert.deepEqual(await repo.pendingResets(mint), []);

    // round 2 is staged and not confirmed when the release lands
    await repo.createPendingEpoch(epoch(mint, 2n, null), [], new Map([[alice, 900n]]), null);
    const release = event("StalledRewardsReleased", "stalled_release", "release-1", 50, { amount: "1000" }, { lamports: 1000n });
    assert.equal(await repo.indexBatch(mint, [release], { signature: "release-1", slot: 50 }), 1);
    assert.equal((await repo.getAccruals(mint)).size, 0, "zero, at once");
    assert.deepEqual([...(await repo.getAccruals(other.mint))], [[alice, 55n]], "another coin's accruals are not touched");
    // even if the staged round confirms afterwards, what it staged is zero too
    await repo.confirmEpoch(mint, 0, 2n, { signature: "post-2", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    assert.equal((await repo.getAccruals(mint)).size, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM reward_accruals WHERE mint = $1", [mint])).rows[0].n, 0, "no row is left behind");

    // the next round finds the marker ...
    assert.deepEqual(await repo.pendingResets(mint), ["release-1"]);
    await repo.createPendingEpoch(epoch(mint, 3n, "release-1"), [], new Map([[bob, 10n]]), null);
    assert.deepEqual(await repo.pendingResets(mint), [], "... and once a round carries it, it is spent");
    assert.equal((await db.query("SELECT reset_signature FROM reward_epochs WHERE mint = $1 AND epoch_id = 3", [mint])).rows[0].reset_signature, "release-1");
    // a round that never landed gives the marker back to the next attempt
    await repo.abandonEpoch(mint, 0, 3n);
    assert.deepEqual(await repo.pendingResets(mint), ["release-1"]);
    await repo.createPendingEpoch(epoch(mint, 3n, "release-1"), [], new Map([[bob, 10n]]), null);
    await repo.confirmEpoch(mint, 0, 3n, { signature: "post-3", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    assert.deepEqual([...(await repo.getAccruals(mint))], [[bob, 10n]], "accruals start again from that round");
    // a second release later is a new marker; the first stays spent
    await repo.indexBatch(mint, [{ ...release, signature: "release-2", slot: 90 }], { signature: "release-2", slot: 90 });
    assert.deepEqual(await repo.pendingResets(mint), ["release-2"]);
    assert.equal((await repo.getAccruals(mint)).size, 0);
    // storing the same release twice does not zero anything twice (nothing to observe but the count)
    assert.equal(await repo.indexBatch(mint, [{ ...release, signature: "release-2", slot: 90 }], { signature: "release-2", slot: 90 }), 0);
  });
});

test("SQL: the epoch file index lists every published file of a coin, and the early file reads back", { skip }, async () => {
  await withDb(async (repo, db) => {
    const { mint } = await storeCoin(repo);
    await repo.createPendingEpoch(epoch(mint, 1n, null), [], null, { commitment: hex("1"), body: "{}" });
    await repo.createPendingEpoch({ ...epoch(mint, 1n, null), asset: 1, epochAddress: "D1" }, [], null, { commitment: hex("d"), body: "{}" });
    await repo.createPendingEpoch(epoch(mint, 2n, null), [], null, { commitment: hex("2"), body: "{}" });
    assert.deepEqual(await repo.listEpochFiles(mint), [{ asset: 0, epochId: 1n, commitment: hex("1") }, { asset: 0, epochId: 2n, commitment: hex("2") }, { asset: 1, epochId: 1n, commitment: hex("d") }]);
    assert.equal(await repo.getEarlyFile(mint), null);
    await db.query("INSERT INTO early_files (mint, commitment, body) VALUES ($1, $2, '{\"a\":1}')", [mint, hex("e")]);
    assert.deepEqual(await repo.getEarlyFile(mint), { commitment: hex("e"), body: '{"a":1}' });
  });
});

// ---- SR-02: owners no key can spend from are never holders ----------------------------------------
test("SR-02: a pool authority with no account of its own is kept out of the round, the file says why, and an allowed one is paid", async () => {
  const venue = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL"; // Raydium CPMM's authority: off the curve, System-owned on mainnet
  const derived = PublicKey.findProgramAddressSync([Buffer.from("some-locker")], k())[0]; // any other program-derived owner, with no account
  const run = async (extraEnv: Record<string, string>) => {
    const conn = await cluster();
    const { mint, alice, bob } = await rewardsCoin(conn);
    // neither owner has an account, so the old "is its account owned by a program" test let both through
    conn.put(k(), tokenAccount(mint, new PublicKey(venue), 5_000_000_000n)).put(k(), tokenAccount(mint, derived, 3_000_000_000n));
    const repo = new MemRepo();
    const chain = fakeChain(conn);
    const keeper = new Keeper(loadConfig({ ...env, ...extraEnv }), chain, asRepo(repo), quiet);
    await keeper.runTask("discover");
    assert.equal(await keeper.runTask("rewards"), true);
    const [, claims, , file] = repo.of("createPendingEpoch")[0] as Pending;
    return { f: JSON.parse(file.body), claims, alice, bob };
  };
  const plain = await run({});
  assert.equal(plain.f.version, 3);
  assert.deepEqual(plain.claims.map((c) => c.holder).sort(), [plain.alice, plain.bob].sort(), "only the two wallets are paid");
  assert.deepEqual(plain.claims.map((c) => c.amount).sort(), [20_000_000n, 30_000_000n], "and they share the round 60 / 40, as if the pool were not there");
  assert.equal(plain.f.excludedReasons[venue], "venue");
  assert.equal(plain.f.excludedReasons[derived.toBase58()], "off-curve");
  assert.deepEqual(Object.keys(plain.f.excludedReasons).sort(), [...plain.f.excludedOwners].sort(), "one reason per excluded owner");
  assert.deepEqual(plain.f.offCurveAllowed, []);
  // the operator can let a derived owner in by name (a multisig vault a team really controls), and the file says so
  const allowed = await run({ ALLOWED_OFFCURVE_HOLDERS: derived.toBase58() });
  assert.ok(allowed.claims.some((c) => c.holder === derived.toBase58()));
  assert.deepEqual(allowed.f.offCurveAllowed, [derived.toBase58()]);
  assert.equal(allowed.f.excludedReasons[derived.toBase58()], undefined);
  // a wallet address needs no allowance, and one address cannot be both excluded and allowed
  assert.throws(() => loadConfig({ ...env, ALLOWED_OFFCURVE_HOLDERS: plain.alice }), /ordinary wallet address/);
  assert.throws(() => loadConfig({ ...env, ALLOWED_OFFCURVE_HOLDERS: derived.toBase58(), EXCLUDED_HOLDERS: derived.toBase58() }), /both/);
});

// ---- SR-04 / SR-16 / M2: the independent round watcher ---------------------------------------------
test("the round watcher passes a round the keeper posted, and names a forged file, a missing file and a broken chain", async () => {
  const { watchRounds, formatReport, loadWatchConfig, exitCodeOf, watchedCluster } = await import("../src/watch-rounds.js");
  const { encodeSampleFile, epochFileCommitment, fromHex, canonicalJson } = await import("@bop/sdk");
  const conn = await cluster();
  const { mint, alice, bob } = await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(0) }));
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("rewards");
  const [row, , , file] = repo.of("createPendingEpoch")[0] as Pending;
  const f = JSON.parse(file.body);
  assert.equal(f.epochId, "0");
  assert.deepEqual([f.version, f.previous, f.accrualsAfter], [3, null, { [alice]: "30000000", [bob]: "20000000" }], "a coin's first round: nothing before it; a round pays at most half the bucket, so the other half stays owed");
  // what the keeper's public routes would serve, and what the chain would hold once the round landed
  const sample = encodeSampleFile(new Map([[alice, 600_000_000n], [bob, 400_000_000n]]));
  const published = new Map<string, string>([[`/epoch-files/${mint.toBase58()}/0/0.json`, file.body]]);
  const onChain = new Map<string, { commitment: Uint8Array; merkleRoot: Uint8Array }>([["0", { commitment: fromHex(row.commitment!), merkleRoot: fromHex(row.merkleRoot) }]]);
  const deps = (over: Partial<Parameters<typeof watchRounds>[0]> = {}) => ({
    programId: PROGRAM,
    vaults: async () => [{ mint, nextEpoch: BigInt(onChain.size), nextDevEpoch: 0n, sniperWindowSlots: 0 }],
    epoch: async (_m: PublicKey, asset: 0 | 1, id: bigint) => (asset === 0 ? onChain.get(id.toString()) ?? null : null),
    fetchText: async (p: string) => published.get(p) ?? null,
    fetchBytes: async () => sample,
    // what the round's posted event says the vault's holder bucket was before the round (SR-04, the program half)
    bucketBefore: async () => BigInt(f.bucket),
    ...over,
  });
  const clean = await watchRounds(deps());
  assert.deepEqual([clean.coins, clean.roundsChecked, clean.findings, clean.notes], [1, 1, [], []]);
  assert.deepEqual(formatReport(clean), ["1 coins, 1 rounds checked, 0 with problems; not looked at: 0 closed rounds, 0 older than the lookback"]);
  assert.equal(exitCodeOf(clean), 0);

  // review 4: a run that looked at nothing is not green. No vault at all, or a watched coin with no vault
  const nothing = await watchRounds(deps({ vaults: async () => [] }));
  assert.deepEqual([nothing.roundsChecked, nothing.findings.length, exitCodeOf(nothing)], [0, 0, 1]);
  assert.match(formatReport(nothing)[1]!, /^ALERT nothing to rely on: no vault was found/);
  const stranger = k().toBase58();
  const partly = await watchRounds(deps({ wantedMints: [mint.toBase58(), stranger] }));
  assert.deepEqual([partly.roundsChecked, exitCodeOf(partly)], [1, 1]);
  assert.deepEqual(partly.coverage, [`${stranger} is in WATCH_MINTS and has no vault under this program on this cluster: its rounds were not checked`]);
  // what was skipped is counted: a closed round, and ids older than the lookback
  const skipped = await watchRounds(deps({ vaults: async () => [{ mint, nextEpoch: 5n, nextDevEpoch: 0n, sniperWindowSlots: 0 }], lookback: 3 }));
  assert.deepEqual([skipped.roundsChecked, skipped.closedSkipped, skipped.belowLookback], [0, 3, 2]);

  // review 5: the file must be the file of the round being checked. The same file served for a dev-token round is refused
  const wrongKind = await watchRounds(deps({ vaults: async () => [{ mint, nextEpoch: 0n, nextDevEpoch: 1n, sniperWindowSlots: 0 }], epoch: async (_m: PublicKey, asset: 0 | 1) => (asset === 1 ? onChain.get("0")! : null), fetchText: async () => file.body }));
  assert.ok(wrongKind.findings[0]!.problems.includes("the file says it is a fee round, and the round checked is a dev-token round"), wrongKind.findings[0]!.problems.join(" | "));
  // review 6: on a program that never wrote older files, a version 3 file passes and the floor is handed on
  assert.deepEqual((await watchRounds(deps({ minVersion: 3 }))).findings, []);

  // a file that shares out more than the chain held before the round is a finding
  const short = await watchRounds(deps({ bucketBefore: async () => BigInt(f.bucket) - 1n }));
  assert.deepEqual(short.findings.map((x) => x.problems), [[`the file shares out a bucket of ${f.bucket} and the chain held ${BigInt(f.bucket) - 1n} before the round`]]);
  // an event that cannot be read (null, a throw, no reader at all) is said, never passed over in silence
  for (const over of [{ bucketBefore: async () => null }, { bucketBefore: async () => { throw new Error("node down"); } }, { bucketBefore: undefined }]) {
    const unread = await watchRounds(deps(over));
    assert.deepEqual(unread.findings, []);
    assert.deepEqual(unread.notes.map((x) => x.notChecked), [["the file's bucket was not compared with the chain: the round's posted event was not given"]]);
    // review 7: where every round carries the field, the same unread event is a finding and the run is red
    const strict = await watchRounds(deps({ ...over, requireBucket: true }));
    assert.equal(exitCodeOf(strict), 1);
    assert.match(strict.findings[0]!.problems[0]!, /^the round's posted event could not be read/);
  }
  assert.deepEqual((await watchRounds(deps({ requireBucket: true }))).findings, [], "a read event passes under the strict setting");

  // a round on chain that nobody published a file for: what a round posted with a stolen key looks like
  onChain.set("1", { commitment: new Uint8Array(32).fill(7), merkleRoot: new Uint8Array(32).fill(8) });
  const foreign = await watchRounds(deps());
  assert.equal(foreign.roundsChecked, 2);
  assert.deepEqual(foreign.findings.map((x) => [x.epochId, x.problems.length]), [["1", 1]]);
  assert.match(formatReport(foreign)[1]!, /^ALERT \S+ fee round 1: this round is on chain and has no published file/);

  // a published file that pays somebody the samples do not: it no longer hashes to the chain's commitment, and does not recompute
  const forged = { ...f, leaves: f.leaves.map((l: { amount: string }, i: number) => (i === 0 ? { ...l, amount: "1" } : l)) };
  published.set(`/epoch-files/${mint.toBase58()}/0/1.json`, canonicalJson(forged));
  const bad = (await watchRounds(deps())).findings.find((x) => x.epochId === "1")!;
  assert.ok(bad.problems.includes("the published file does not hash to the commitment the round carries on chain"));
  assert.ok(bad.problems.includes("the leaves are not what the weights give"));

  // a round 1 that is internally sound but claims accruals round 0 never closed with (SR-04's forgery)
  const next = { ...f, epochId: "1", previous: { epochId: "0", commitment: row.commitment }, accrualsBefore: { [alice]: "5" } };
  const nextText = canonicalJson(next);
  published.set(`/epoch-files/${mint.toBase58()}/0/1.json`, nextText);
  onChain.set("1", { commitment: epochFileCommitment(nextText), merkleRoot: fromHex(f.merkleRoot) });
  const chained = (await watchRounds(deps())).findings.find((x) => x.epochId === "1")!;
  assert.ok(chained.problems.some((p) => /^the opening accruals are not what round 0 closed with/.test(p)), chained.problems.join(" | "));

  // the files being unreachable is a finding, never a quiet pass
  const down = await watchRounds(deps({ fetchText: async () => { throw new Error("connection refused"); } }));
  assert.equal(down.findings.length, 2);
  assert.match(down.findings[0]!.problems[0]!, /could not be fetched: connection refused/);

  // the watcher's own configuration: read-only, https, and never a key
  const base = { WATCH_RPC_URL: "https://rpc.example", WATCH_FILES_URL: "https://files.example/", BOP_VAULT_PROGRAM_ID: PROGRAM.toBase58(), WATCH_EXPECTED_CLUSTER: "devnet" };
  // the cluster the watcher expects is required, and is compared with the node's genesis hash before anything is read
  assert.throws(() => loadWatchConfig({ ...base, WATCH_EXPECTED_CLUSTER: "" }), /WATCH_EXPECTED_CLUSTER is not set/);
  assert.throws(() => loadWatchConfig({ ...base, WATCH_EXPECTED_CLUSTER: "mainnet" }), /must be one of localnet, devnet, mainnet-beta/);
  assert.deepEqual([watchedCluster("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"), watchedCluster("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"), watchedCluster("somethingelse"), watchedCluster(null)], ["devnet", "mainnet-beta", "localnet", "unknown"]);
  assert.deepEqual([loadWatchConfig(base).minVersion, loadWatchConfig(base).requireBucket], [undefined, false]);
  assert.deepEqual([loadWatchConfig({ ...base, WATCH_MIN_FILE_VERSION: "3", WATCH_REQUIRE_BUCKET: "yes" }).minVersion, loadWatchConfig({ ...base, WATCH_REQUIRE_BUCKET: "yes" }).requireBucket], [3, true]);
  assert.throws(() => loadWatchConfig({ ...base, WATCH_REQUIRE_BUCKET: "true" }), /must be yes or no/);
  assert.equal(loadWatchConfig(base).filesUrl, "https://files.example");
  assert.equal(loadWatchConfig({ ...base, WATCH_RPC_URL: "http://127.0.0.1:8999" }).lookback, 8);
  assert.throws(() => loadWatchConfig({ ...base, WATCH_RPC_URL: "http://rpc.example" }), /must be https/);
  assert.throws(() => loadWatchConfig({ ...base, REWARDS_KEYPAIR: "[1,2,3]" }), /must never hold a key/);
  assert.throws(() => loadWatchConfig({ ...base, WATCH_FILES_URL: "" }), /WATCH_FILES_URL is not set/);
});

// ---- SR-06: cheap address spam cannot hold the loop -------------------------------------------------
test("SR-06: a transaction that names many vaults is fetched once in a pass, not once per vault", async () => {
  const conn = await cluster();
  const one = await rewardsCoin(conn);
  const two = await rewardsCoin(conn);
  // the same 40 transactions name both vaults, and one more names only the second
  const shared = Array.from({ length: 40 }, (_x, i) => ({ signature: `both-${String(i).padStart(2, "0")}`, slot: 100 + i, err: null, blockTime: NOW }));
  const own = { signature: "only-two", slot: 200, err: null, blockTime: NOW };
  conn.signatures.set(vaultPda(PROGRAM, one.mint).toBase58(), shared);
  conn.signatures.set(vaultPda(PROGRAM, two.mint).toBase58(), [...shared, own]);
  for (const s of [...shared, own]) conn.transactions.set(s.signature, { slot: s.slot, blockTime: NOW, meta: { logMessages: [] }, transaction: { message: { staticAccountKeys: [k()] } } });
  const read: string[] = [];
  const realGet = conn.getTransaction.bind(conn);
  conn.getTransaction = async (signature: string) => {
    read.push(signature);
    return realGet(signature);
  };
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("index");
  assert.equal(read.length, 41, "40 shared transactions read once, plus the one only the second vault has");
  assert.equal(new Set(read).size, 41);
  // both cursors still moved past everything each vault was named in
  const cursors = repo.of("indexBatch").map((c) => [c[1], (c[2] as { signature: string }).signature]);
  assert.ok(cursors.some(([m, sig]) => m === one.mint.toBase58() && sig === "both-39"), JSON.stringify(cursors));
  assert.ok(cursors.some(([m, sig]) => m === two.mint.toBase58() && sig === "only-two"), JSON.stringify(cursors));
  // nothing is kept between passes: the next pass (the fake repo hands back no cursor) reads them all again, once each
  read.length = 0;
  await keeper.runTask("index");
  assert.equal(read.length, 41);
});

test("SR-06: the event index reads a bounded number of transactions per pass, and a round waits for an index that has not caught up", async () => {
  const conn = await cluster();
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { rewardsStallSecs: 30 * 86_400 }));
  const vault = vaultPda(PROGRAM, mint).toBase58();
  // 60 transactions that name the vault and carry no event of ours: what 0.0003 SOL of spam looks like
  const spam = Array.from({ length: 60 }, (_x, i) => ({ signature: `spam-${String(i).padStart(2, "0")}`, slot: 100 + i, err: null, blockTime: NOW }));
  conn.signatures.set(vault, spam);
  const read: string[] = [];
  for (const s of spam) conn.transactions.set(s.signature, { slot: s.slot, blockTime: NOW, meta: { logMessages: [] }, transaction: { message: { staticAccountKeys: [k()] } } });
  const realGet = conn.getTransaction.bind(conn);
  conn.getTransaction = async (signature: string) => {
    read.push(signature);
    return realGet(signature);
  };
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig({ ...env, MAX_INDEX_TX_PER_TICK: "25" }), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("index");
  assert.deepEqual(read, spam.slice(0, 25).map((s) => s.signature), "one pass reads the 25 oldest and stops");
  // the rewards task brings a stall-rule coin's index up to now first; with a backlog left it posts nothing rather than plan from a stale index
  // (a keeper of its own, so nothing the index pass above read is still in hand: the bound is what is measured)
  read.length = 0;
  const keeperB = new Keeper(loadConfig({ ...env, MAX_INDEX_TX_PER_TICK: "25" }), chain, asRepo(repo), quiet);
  await keeperB.runTask("discover");
  assert.equal(await keeperB.runTask("rewards"), true);
  assert.equal(read.length, 25);
  assert.deepEqual([labels(chain), repo.of("createPendingEpoch").length], [[], 0], "no round while the index is behind");
  // with room for the whole history the same coin gets its round
  const repo3 = new MemRepo();
  const chain3 = fakeChain(conn);
  const keeper3 = new Keeper(loadConfig(env), chain3, asRepo(repo3), quiet);
  await keeper3.runTask("discover");
  await keeper3.runTask("rewards");
  assert.deepEqual(labels(chain3), ["post_rewards_epoch"]);
});

test("SR-16 with SR-06: a stall-rule coin whose index has a backlog still gets the alert for a round this keeper did not post", async () => {
  const conn = await cluster();
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { rewardsStallSecs: 30 * 86_400, nextEpoch: bn(1), nextDevEpoch: bn(0), lastEpochPostedAt: bn(NOW) }));
  const key = mint.toBase58();
  const theirs = await epochAccount(mint, 0n, { root: 8 });
  conn.put(theirs.address, theirs.acc);
  const vault = vaultPda(PROGRAM, mint).toBase58();
  const spam = Array.from({ length: 60 }, (_x, i) => ({ signature: `late-${String(i).padStart(2, "0")}`, slot: 100 + i, err: null, blockTime: NOW }));
  conn.signatures.set(vault, spam);
  for (const s of spam) conn.transactions.set(s.signature, { slot: s.slot, blockTime: NOW, meta: { logMessages: [] }, transaction: { message: { staticAccountKeys: [k()] } } });
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig({ ...env, MAX_INDEX_TX_PER_TICK: "25" }), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("rewards"), true);
  assert.deepEqual(keeper.alerts.map((a) => [a.code, a.mint, a.asset, a.epochId]), [["foreign_round", key, 0, "0"]], "the backlog holds back the planning, not the alert");
  assert.deepEqual([labels(chain), repo.of("createPendingEpoch").length], [[], 0]);
});

test("SR-06: a task that uses up its time budget stops, says so apart from liveness, and starts its next pass with the coins it did not reach", async () => {
  const conn = await cluster();
  const [a, b] = [k(), k()];
  for (const m of [a, b]) conn.put(vaultPda(PROGRAM, m), await vaultAccount(m));
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig({ ...env, TASK_BUDGET_SECS: "1" }), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  const order = [...repo.coinRows.keys()];
  assert.equal(order.length, 2);
  const visited: string[] = [];
  let slow = true;
  for (const m of [a, b]) {
    conn.signatures.set(vaultPda(PROGRAM, m).toBase58(), [{ signature: `tx-${m.toBase58()}`, slot: 7, err: null, blockTime: NOW }]);
    conn.transactions.set(`tx-${m.toBase58()}`, { slot: 7, blockTime: NOW, meta: { logMessages: [] }, transaction: { message: { staticAccountKeys: [k()] } } });
  }
  const realGet = conn.getTransaction.bind(conn);
  conn.getTransaction = async (signature: string) => {
    visited.push(signature.slice(3));
    // the first coin of the first pass takes longer than the whole budget
    if (slow) {
      slow = false;
      await new Promise((r) => setTimeout(r, 1_100));
    }
    return realGet(signature);
  };
  const before = keeper.lastLoopAt;
  assert.equal(await keeper.runTask("index"), true, "running out of budget is not a failed task");
  assert.equal(visited.length, 1, "the second coin was not reached");
  assert.deepEqual([keeper.overruns.index?.count, keeper.overruns.index?.coinsLeft], [1, 1]);
  assert.ok(keeper.lastLoopAt >= before, "the loop kept saying it is alive");
  const first = visited[0]!;
  await keeper.runTask("index");
  assert.equal(visited[1] !== first, true, "the next pass starts with the coin the last one did not reach");
  assert.equal(visited.length, 3, "and then goes round to the first again");
  assert.equal(keeper.overruns.index?.count, 1, "a pass that fits its budget adds no overrun");
});

// ---- SR-16 / SR-10: rounds this keeper did not post, and rounds it gives up on -----------------------
/** A reward epoch account as the program writes it. */
async function epochAccount(mint: PublicKey, epochId: bigint, o: { root?: number; commitment?: Uint8Array; asset?: 0 | 1 } = {}): Promise<{ address: PublicKey; acc: Acc }> {
  const { epochAddress } = await import("@bop/sdk");
  // the account ends in a byte vector (the claim bitmap), which `blank` leaves no room to decode
  const zero = Buffer.alloc(coder.size("rewardEpoch") + 64);
  coder.accountDiscriminator("rewardEpoch").copy(zero);
  const raw = coder.decode("rewardEpoch", zero);
  Object.assign(raw, { claimedBitmap: Buffer.alloc(1), vault: vaultPda(PROGRAM, mint), epochId: bn(epochId), asset: o.asset ?? 0, merkleRoot: [...new Uint8Array(32).fill(o.root ?? 9)], totalAmount: bn(50_000_000), numLeaves: 2, postedAt: bn(NOW - 60), claimStart: bn(NOW + 5), expiresAt: bn(NOW + 86_400), payer: k(), commitment: [...(o.commitment ?? new Uint8Array(32).fill(3))] });
  return { address: epochAddress(PROGRAM, mint, epochId, o.asset ?? 0), acc: await encoded("rewardEpoch", raw) };
}

test("SR-16: a round on chain that this keeper holds no file for is an alert with a fixed code, raised once", async () => {
  const conn = await cluster();
  // next_epoch is 2: rounds 0 and 1 exist. This keeper posted round 0 (it has the file); round 1 is somebody else's.
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(2), nextDevEpoch: bn(0), lastEpochPostedAt: bn(NOW) }));
  const key = mint.toBase58();
  const mine = await epochAccount(mint, 0n, { commitment: new Uint8Array(32).fill(1) });
  const theirs = await epochAccount(mint, 1n, { root: 8 });
  conn.put(mine.address, mine.acc).put(theirs.address, theirs.acc);
  const repo = new MemRepo();
  repo.epochFiles = [{ asset: 0, epochId: 0n, commitment: "01".repeat(32) }];
  const lines: { level: string; msg: string }[] = [];
  const log = createLogger("error", {}, (l) => lines.push(JSON.parse(l)));
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), log);
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("rewards"), true);
  assert.deepEqual(keeper.alerts.map((a) => [a.code, a.mint, a.asset, a.epochId]), [["foreign_round", key, 0, "1"]]);
  assert.equal(lines.filter((l) => /^ALERT: a reward round is on chain that this keeper did not post/.test(l.msg)).length, 1);
  assert.deepEqual(labels(chain), [], "the foreign round was posted a moment ago, so this keeper's own round is not due");
  // a second pass compares nothing again and adds nothing
  await keeper.runTask("rewards");
  assert.equal(keeper.alerts.length, 1);

  // a file of this keeper's whose commitment is not what the chain holds under that id: also a finding
  const conn2 = await cluster();
  const c2 = await rewardsCoin(conn2, (r) => Object.assign(r, { nextEpoch: bn(1), nextDevEpoch: bn(0), lastEpochPostedAt: bn(NOW) }));
  const other = await epochAccount(c2.mint, 0n, { commitment: new Uint8Array(32).fill(7) });
  conn2.put(other.address, other.acc);
  const repo2 = new MemRepo();
  repo2.epochFiles = [{ asset: 0, epochId: 0n, commitment: "01".repeat(32) }];
  const keeper2 = new Keeper(loadConfig(env), fakeChain(conn2), asRepo(repo2), quiet);
  await keeper2.runTask("discover");
  await keeper2.runTask("rewards");
  assert.deepEqual(keeper2.alerts.map((a) => [a.code, a.epochId]), [["round_mismatch", "0"]]);

  // an id that was used and closed with no record here (a round posted and expired or cancelled while nobody looked)
  const conn3 = await cluster();
  await rewardsCoin(conn3, (r) => Object.assign(r, { nextEpoch: bn(1), nextDevEpoch: bn(0), lastEpochPostedAt: bn(NOW) }));
  const keeper3 = new Keeper(loadConfig(env), fakeChain(conn3), asRepo(new MemRepo()), quiet);
  await keeper3.runTask("discover");
  await keeper3.runTask("rewards");
  assert.deepEqual(keeper3.alerts.map((a) => a.code), ["round_closed_unseen"]);
});

test("SR-10: a round that failed to send is given up only when it can no longer land", async () => {
  const { postCannotLand } = await import("../src/keeper.js");
  // the rule itself
  assert.equal(postCannotLand({ ok: false, signature: "S", error: '{"InstructionError":[2,{"Custom":6001}]}' }), true, "executed and failed: a signature runs once");
  assert.equal(postCannotLand({ ok: false, signature: null, error: "Simulation failed. " }), true, "refused by the node's preflight before it was forwarded");
  assert.equal(postCannotLand({ ok: false, signature: "S", error: "timed out waiting for confirmation (the transaction may still land until its blockhash expires)" }), false);
  assert.equal(postCannotLand({ ok: false, signature: "S", error: "blockhash expired before the transaction confirmed" }), false, "one node's count of the height is not the chain's");
  assert.equal(postCannotLand({ ok: false, signature: null, error: "fetch failed" }), false, "a transport error after the node may have forwarded it");

  const run = async (result: Partial<TxResult>) => {
    const conn = await cluster();
    const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(0), nextDevEpoch: bn(0) }));
    const repo = new MemRepo();
    const chain = fakeChain(conn, { sendResult: (label) => (label === "post_rewards_epoch" ? result : undefined) });
    const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
    await keeper.runTask("discover");
    await keeper.runTask("rewards");
    return { conn, mint, repo, chain, keeper };
  };
  // failed on chain: abandoned at once, as before
  const failed = await run({ ok: false, signature: "S1", error: '{"InstructionError":[2,{"Custom":6001}]}' });
  assert.equal(failed.repo.of("abandonEpoch").length, 1);

  // timed out with 150 blocks of validity left: the row stays pending and no second round is cut over it
  const late = await run({ ok: false, signature: "S2", error: "timed out waiting for confirmation (the transaction may still land until its blockhash expires)", lastValidBlockHeight: 4_150 });
  assert.equal(late.repo.of("abandonEpoch").length, 0, "not given up while it can still land");
  const [row] = late.repo.of("createPendingEpoch")[0] as Pending;
  late.repo.openEpochs = [{ ...row, status: "pending", createdAt: Math.floor(Date.now() / 1000) - 10_000, claimStart: null, expiresAt: null, postSignature: null }];
  await late.keeper.runTask("rewards");
  assert.equal(late.repo.of("abandonEpoch").length, 0, "an old row is not enough while the blockhash is still valid at finalized");
  assert.equal(late.repo.of("createPendingEpoch").length, 1, "and nothing new is posted over a round that may still land");
  // once the finalized height has passed the blockhash's last valid one, and the account is still not there, it is given up
  late.conn.blockHeight = 4_151;
  await late.keeper.runTask("rewards");
  assert.equal(late.repo.of("abandonEpoch").length, 1);

  // the same round landing late is confirmed, not abandoned
  const landed = await run({ ok: false, signature: "S3", error: "blockhash expired before the transaction confirmed", lastValidBlockHeight: 4_150 });
  const [row3] = landed.repo.of("createPendingEpoch")[0] as Pending;
  landed.repo.openEpochs = [{ ...row3, status: "pending", createdAt: Math.floor(Date.now() / 1000), claimStart: null, expiresAt: null, postSignature: null }];
  const { fromHex } = await import("@bop/sdk");
  const there = await epochAccount(landed.mint, 0n, { commitment: fromHex(row3.commitment!) });
  const raw = coder.decode("rewardEpoch", there.acc.data);
  raw.merkleRoot = [...fromHex(row3.merkleRoot)];
  landed.conn.put(there.address, await encoded("rewardEpoch", raw));
  await landed.keeper.runTask("rewards");
  // (the fake vault still says next_epoch 0, so the pass goes on to cut the same round again and finds it there too)
  assert.ok(landed.repo.of("confirmEpoch").length >= 1);
  assert.equal(landed.repo.of("abandonEpoch").length, 0);
});

// ---- SR-11 / SR-12 / SR-15: balance samples -----------------------------------------------------------
test("SR-12: a holder snapshot names the slot it must be read at, and one read below it is not stored and posts nothing", async () => {
  const conn = await cluster();
  await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(0), nextDevEpoch: bn(0) }));
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  // the node that serves the big read is 40 slots behind the one that named the slot
  conn.gpaSlot = conn.slot - 40;
  await keeper.runTask("rewards");
  assert.deepEqual(conn.minContextSlots, [conn.slot], "the node was told the earliest slot it may answer from");
  assert.deepEqual([repo.of("insertSample").length, repo.of("createPendingEpoch").length, labels(chain)], [0, 0, []], "a stale answer is refused: no sample, no round");
  assert.ok((repo.of("recordRun") as [{ error?: string }][]).some(([r]) => /below the slot asked for/.test(r.error ?? "")), "and the pass says why");
  // the same pass against a node that has caught up
  conn.gpaSlot = null;
  await keeper.runTask("rewards");
  assert.deepEqual([repo.of("insertSample").length, labels(chain)], [1, ["post_rewards_epoch"]]);
});

test("SR-11: a second attempt at a one-snapshot round stores its snapshot under a new id and names that id in its file", async () => {
  const conn = await cluster();
  await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(4), nextDevEpoch: bn(0) }));
  const repo = new MemRepo();
  repo.epochFiles = [0n, 1n, 2n, 3n].map((epochId) => ({ asset: 0 as const, epochId, commitment: "00".repeat(32) }));
  // an earlier attempt at round 4 stored its snapshot, and the round never landed
  repo.sampleRows = [{ id: "cut-0-4", periodIdx: null }];
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("rewards");
  const [stored] = repo.of("insertSample")[0] as [{ id: string }];
  assert.equal(stored.id, `cut-0-4-s${conn.slot}`, "never the id whose published file already holds other balances");
  const [, , , file] = repo.of("createPendingEpoch")[0] as Pending;
  const f = JSON.parse(file.body);
  assert.deepEqual([f.window, f.lookback, f.samples.map((x: { id: string }) => x.id), f.samples[0].path.endsWith(`/${stored.id}.bin`)], [[stored.id], [stored.id], [stored.id], true]);
  assert.match(stored.id, /^[a-z0-9-]{1,40}$/, "an id the public sample route serves");
  // a first attempt keeps the plain id
  const conn2 = await cluster();
  await rewardsCoin(conn2, (r) => Object.assign(r, { nextEpoch: bn(0), nextDevEpoch: bn(0) }));
  const repo2 = new MemRepo();
  const keeper2 = new Keeper(loadConfig(env), fakeChain(conn2), asRepo(repo2), quiet);
  await keeper2.runTask("discover");
  await keeper2.runTask("rewards");
  assert.equal((repo2.of("insertSample")[0] as [{ id: string }])[0].id, "cut-0-0");
});

test("SR-15: a sample of a sampling period is served only once its period is revealed, and 'not yet' looks like 'not there'", async () => {
  const conn = await cluster();
  const mint = k().toBase58();
  const repo = new MemRepo();
  repo.sampleRows = [{ id: "p3-0", periodIdx: 3n }, { id: "p2-1", periodIdx: 2n }, { id: "cut-0-7", periodIdx: null }];
  for (const s of repo.sampleRows) repo.sampleBodies.set(s.id, new Uint8Array([1, 2, 3]));
  repo.periodRows = [{ idx: 2n, status: "revealed" }, { idx: 3n, status: "open" }];
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  const get = (id: string) => keeper.files(`/samples/${mint}/${id}.bin`);
  assert.equal(await get("p3-0"), null, "the open period's sample is not there for anybody yet");
  assert.equal(await get("p9-9"), null, "exactly like a sample that does not exist");
  // review 30: and by the same work, so the two answers cannot be told apart by what the keeper had to read
  const reads = async (id: string) => {
    repo.readLog.length = 0;
    await get(id);
    return [...repo.readLog].sort();
  };
  assert.deepEqual(await reads("p9-9"), await reads("p3-0"));
  assert.deepEqual(await reads("p9-9"), ["listSamplePeriods", "listSamples"]);
  assert.deepEqual((await get("p2-1"))?.body, new Uint8Array([1, 2, 3]), "a revealed period's sample is public");
  assert.deepEqual((await get("cut-0-7"))?.body, new Uint8Array([1, 2, 3]), "a round's own snapshot belongs to no period");
  // an abandoned period never reveals, so its samples stay private
  repo.periodRows = [{ idx: 2n, status: "revealed" }, { idx: 3n, status: "abandoned" }];
  assert.equal(await get("p3-0"), null);
  repo.periodRows = [{ idx: 2n, status: "revealed" }, { idx: 3n, status: "revealed" }];
  assert.ok(await get("p3-0"), "and it appears with the reveal");
});

// ---- SR-13: one failing claim --------------------------------------------------------------------------
test("SR-13: one claim that cannot pass no longer blocks its batch: the others are paid one by one and the bad one waits", async () => {
  const conn = await cluster();
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(1), nextDevEpoch: bn(0) }));
  const ep = await epochAccount(mint, 0n);
  const raw = coder.decode("rewardEpoch", ep.acc.data);
  Object.assign(raw, { numLeaves: 3, claimStart: bn(NOW - 10), claimedBitmap: Buffer.alloc(1) });
  conn.put(ep.address, await encoded("rewardEpoch", raw));
  const repo = new MemRepo();
  repo.epochFiles = [{ asset: 0, epochId: 0n, commitment: "03".repeat(32) }];
  repo.openEpochs = [{ mint: mint.toBase58(), asset: 0, epochId: 0n, status: "posted", claimStart: NOW - 10, expiresAt: NOW + 86_400, merkleRoot: "09".repeat(32) }];
  repo.unclaimed = [0, 1, 2].map((leafIndex) => ({ leafIndex, holder: k().toBase58(), amount: 1_000_000n, proof: [] }));
  const leavesOf = (ixs: TransactionInstruction[]) => ixs.map((ix) => (anchor.coder.instruction as unknown as { decode(d: Buffer): { data: { index: number } } | null }).decode(ix.data)!.data.index);
  const attempts: number[][] = [];
  // leaf 1 can never pass (say its wallet was closed and the amount is under the rent floor): any transaction holding it fails
  const chain = fakeChain(conn, {
    sendResult: (label, _names, ixs) => {
      if (label !== "claim_reward") return undefined;
      const leaves = leavesOf(ixs);
      attempts.push(leaves);
      return leaves.includes(1) ? { ok: false, signature: null, error: "Simulation failed. " } : undefined;
    },
  });
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("claims"), true);
  assert.deepEqual(attempts, [[0, 1, 2], [0], [1], [2]], "the batch fails once, then every claim goes on its own");
  // the next pass leaves the bad leaf alone and does not pay for its failure again
  repo.unclaimed = repo.unclaimed.filter((x) => x.leafIndex === 1);
  attempts.length = 0;
  await keeper.runTask("claims");
  assert.deepEqual(attempts, [], "the failing claim is backing off; nothing is sent for it this pass");
  // a new unclaimed leaf beside it is still paid at once
  repo.unclaimed = [...repo.unclaimed, { leafIndex: 2, holder: k().toBase58(), amount: 1_000_000n, proof: [] }];
  await keeper.runTask("claims");
  assert.deepEqual(attempts, [[2]]);
});

test("SR-13: a batch that timed out is not a claim that cannot pass: nothing is split and nothing is made to wait", async () => {
  const conn = await cluster();
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(1), nextDevEpoch: bn(0) }));
  const ep = await epochAccount(mint, 0n);
  const raw = coder.decode("rewardEpoch", ep.acc.data);
  Object.assign(raw, { numLeaves: 3, claimStart: bn(NOW - 10), claimedBitmap: Buffer.alloc(1) });
  conn.put(ep.address, await encoded("rewardEpoch", raw));
  const repo = new MemRepo();
  repo.epochFiles = [{ asset: 0, epochId: 0n, commitment: "03".repeat(32) }];
  repo.openEpochs = [{ mint: mint.toBase58(), asset: 0, epochId: 0n, status: "posted", claimStart: NOW - 10, expiresAt: NOW + 86_400, merkleRoot: "09".repeat(32) }];
  repo.unclaimed = [0, 1, 2].map((leafIndex) => ({ leafIndex, holder: k().toBase58(), amount: 1_000_000n, proof: [] }));
  const leavesOf = (ixs: TransactionInstruction[]) => ixs.map((ix) => (anchor.coder.instruction as unknown as { decode(d: Buffer): { data: { index: number } } | null }).decode(ix.data)!.data.index);
  const attempts: number[][] = [];
  let down = true;
  const chain = fakeChain(conn, {
    sendResult: (label, _names, ixs) => {
      if (label !== "claim_reward") return undefined;
      attempts.push(leavesOf(ixs));
      return down ? { ok: false, signature: null, error: "confirmation timed out" } : undefined;
    },
  });
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("claims");
  assert.deepEqual(attempts, [[0, 1, 2]], "the node did not answer: the batch is not taken apart");
  // the node is back: the very next pass sends the same batch, with no wait on any leaf
  down = false;
  attempts.length = 0;
  await keeper.runTask("claims");
  assert.deepEqual(attempts, [[0, 1, 2]]);
});

// ---- SR-19: rent is the cluster's, read on every pass --------------------------------------------------
test("SR-19: the smallest reward leaf is the cluster's rent as read on that pass, not a constant and not a cached figure", async () => {
  const conn = await cluster();
  // a third holder whose share (0.05% of 0.05 SOL = 25,000 lamports) is under any rent floor
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { nextEpoch: bn(0), nextDevEpoch: bn(0), rewardsAmount: bn(100_000_000) }));
  const small = k();
  conn.put(k(), tokenAccount(mint, small, 8_000_000n)); // 0.79% of supply: 0.79 of 50,000,000 = 396,825 lamports this round
  const post = async () => {
    const repo = new MemRepo();
    const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
    await keeper.runTask("discover");
    await keeper.runTask("rewards");
    return { keeper, repo, f: JSON.parse((repo.of("createPendingEpoch")[0] as Pending)[3].body) };
  };
  conn.rent = 650_240; // what mainnet read on 2026-12-02
  const low = await post();
  assert.equal(low.f.minLeaf, "650240");
  assert.equal(low.f.leaves.some((l: { holder: string }) => l.holder === small.toBase58()), false, "396,825 is under 650,240: owed, not paid");
  conn.rent = 300_000;
  assert.equal((await post()).f.minLeaf, "300000");
  // the same keeper sees a change between two passes: nothing is cached
  conn.rent = 1_000_000;
  await low.keeper.runTask("rewards");
  const again = JSON.parse((low.repo.of("createPendingEpoch")[1] as Pending)[3].body);
  assert.equal(again.minLeaf, "1000000");
});
