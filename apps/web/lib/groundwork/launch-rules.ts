// The pulse index's launch facts: what the chain says about the first ten slots of a pump.fun coin (about four seconds
// for an older coin and about two now: a slot took about 0.4 s and takes about 0.216 s since). Pure: transactions in,
// facts out. The reading is in lib/groundwork/launch.ts, every sentence a visitor reads is
// in the copy deck, and nothing here enters the score. The facts are about the launch and never change.
//
// The rule, exactly:
//   creation     the first successful transaction that holds pump.fun's own create instruction for this coin and curve
//   window       the creation's slot up to the ninth slot after it
//   buyer        a wallet whose balance of the coin rose in a successful transaction in which the curve's balance fell.
//                A transaction that moves the coin to its pool is skipped; the curve, the pool and its helpers, the burn
//                addresses and pump.fun's own Mayhem agent are never buyers
//   creator      the wallet the create instruction names as its user, the one it records as the creator, and the one
//                that paid for the creation: one wallet nearly always, one party when they differ
//   bundled      buyers other than the creator whose first buy was in the creation's slot. `together` of them shared a
//                transaction or a fee payer with another buyer (the creator included) in that slot
//   snipers      buyers other than the creator whose first buy was in slots 1 to 9 after it
//   shares       coins bought in the window, whatever was sold since, over the supply the creation minted. Coins sold
//                back and bought again count for both buyers, so shares can add up to more than the curve sells
//   whole curve  the curve sold every coin it had for sale inside the window: neither count is given then, because a
//                migration service or one party's own wallets look the same as strangers do
// What it cannot see: a wallet is not a person; a stranger's bot can land in the creation's slot; whether transactions
// were sent as one bundle is not on the chain. It is a timing rule and no proof of intent, and it says nothing about
// who holds the coin now.
//
// Buys are read from balances, not from trade events: the event's layout changed over the years and @bop/sdk's
// decoder finds no buy on most coins from before 2026.
//
// Nothing is guessed. The curve's balance after one transaction must be its balance before the next one; when it is
// not, a transaction is missing and the answer is `failed`, never a count that is too low.
import { PublicKey } from "@solana/web3.js";
import { base58Decode, base58Encode } from "../base58";

/** Raised when the rule changes, so stored facts made by an older one can be told apart. 2: a share too small for two decimals is 0.01, never 0. */
export const LAUNCH_RULES_VERSION = 2;
/** The smallest share stored for coins that were bought. 0 says that nothing was. */
const LEAST_PCT = 0.01;
/** The window's last slot, counted from the creation's slot (0). */
export const LAUNCH_LAST_OFFSET = 9;

/**
 * Why a launch is not known. `no-creation`: the creation was not found. `incomplete`: a page or a transaction is
 * missing or does not fit the ones around it. `too-busy`: more pages or transactions than one read may ask for.
 * `no-answer`: the node did not answer, or answered with an error.
 */
export type LaunchFailure = "no-creation" | "incomplete" | "too-busy" | "no-answer";

/** A coin's launch as it is stored. It holds no wallet address. Percents are of the supply minted at creation, two decimals; 0 only when nothing was bought. */
export type LaunchFacts =
  | {
      state: "measured";
      rules: number;
      /** When the coin was created (the block's own time) and in which slot. */
      createdAt: string;
      slot: number;
      creatorBuyPct: number;
      /** First buy in the creation's slot. `together`: how many of them shared a transaction or a fee payer. */
      bundled: { wallets: number; pct: number; together: number };
      /** First buy in slots 1 to 9 after the creation. */
      snipers: { wallets: number; pct: number };
      readAt: string;
    }
  | { state: "wholeCurve"; rules: number; createdAt: string; slot: number; creatorBuyPct: number; /** The slot, counted from the creation's, in which the last coin for sale was bought. */ soldOutAfter: number; readAt: string }
  | { state: "failed"; rules: number; reason: LaunchFailure; readAt: string };

// ---- addresses ----------------------------------------------------------------------------------------------------

const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const PUMP_KEY = new PublicKey(PUMP);
const AMM_KEY = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const WSOL_KEY = new PublicKey("So11111111111111111111111111111111111111112");
const MAYHEM_AGENT = "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s";
const BURN = ["1nc1nerator11111111111111111111111111111111", "11111111111111111111111111111111"];
const seed = (text: string) => new TextEncoder().encode(text);
const pda = (seeds: Uint8Array[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];

/** The address of the coin's bonding curve on pump.fun. */
export const curveOf = (mint: string): string => pda([seed("bonding-curve"), new PublicKey(mint).toBytes()], PUMP_KEY).toBase58();

/** Addresses that can hold the coin and are nobody's wallet: the curve, the pool, its two helpers, the burn addresses, the Mayhem agent. */
export function notBuyers(mint: string): Set<string> {
  const m = new PublicKey(mint).toBytes();
  const authority = pda([seed("pool-authority"), m], PUMP_KEY);
  const pool = pda([seed("pool"), new Uint8Array([0, 0]), authority.toBytes(), m, WSOL_KEY.toBytes()], AMM_KEY);
  return new Set([curveOf(mint), authority.toBase58(), pool.toBase58(), pda([seed("boost_vault"), pool.toBytes()], AMM_KEY).toBase58(), MAYHEM_AGENT, ...BURN]);
}

// ---- one transaction ----------------------------------------------------------------------------------------------

/** What the rule reads of one successful transaction. */
export type LaunchTx = {
  signature: string;
  slot: number;
  blockTime: number | null;
  payer: string;
  /** Balances of the coin by owner, before and after, in base units. An owner that has no account of it is absent. */
  before: Map<string, bigint>;
  after: Map<string, bigint>;
  /** Set when the transaction holds pump.fun's create instruction for this coin: the wallets it names. */
  creators: string[] | null;
  /** True when it moves the coin from its curve to a pool. */
  migrates: boolean;
};

type Json = Record<string, unknown>;
const record = (v: unknown): Json => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string");

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
/** The first eight bytes of the three pump.fun instructions the rule looks for. `user`: where each create names its user. */
const CREATE: Record<string, { user: number }> = { "181ec828051c0777": { user: 7 }, d6904cec5f8b31b4: { user: 5 } };
const MIGRATE = "9beae792ec9ea21e";

/** The creator a create instruction records, read after its three strings (each a four byte length and that many bytes). Older ones record none. */
function recordedCreator(data: Uint8Array): string | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  for (let i = 0; i < 3; i++) {
    if (at + 4 > data.length) return null;
    at += 4 + view.getUint32(at, true);
  }
  return at + 32 <= data.length ? base58Encode(data.subarray(at, at + 32)) : null;
}

/**
 * A node's `getTransaction` answer (encoding "json") as the rule needs it, or null when it is not a whole answer: no
 * status, no balances, or a balance of the coin with no owner named. A failed transaction is null too.
 */
export function parseLaunchTx(answer: unknown, signature: string, mint: string, curve: string): LaunchTx | null {
  const tx = record(answer);
  const meta = record(tx.meta);
  const message = record(record(tx.transaction).message);
  const loaded = record(meta.loadedAddresses);
  const keys = [...strings(message.accountKeys), ...strings(loaded.writable), ...strings(loaded.readonly)];
  if (typeof tx.slot !== "number" || meta.err !== null || keys.length === 0) return null;
  if (!Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances)) return null;

  const balances = (rows: unknown[]): Map<string, bigint> | null => {
    const out = new Map<string, bigint>();
    for (const row of rows.map(record)) {
      if (row.mint !== mint) continue;
      const amount = record(row.uiTokenAmount).amount;
      if (typeof row.owner !== "string" || typeof amount !== "string" || !/^\d{1,20}$/.test(amount)) return null;
      out.set(row.owner, (out.get(row.owner) ?? BigInt(0)) + BigInt(amount));
    }
    return out;
  };
  const before = balances(meta.preTokenBalances);
  const after = balances(meta.postTokenBalances);
  if (!before || !after) return null;

  let creators: string[] | null = null;
  let migrates = strings(meta.logMessages).some((line) => /^Program log: Instruction: Migrate/i.test(line));
  const instructions = [...list(message.instructions), ...list(meta.innerInstructions).flatMap((inner) => list(record(inner).instructions))];
  for (const ix of instructions.map(record)) {
    if (typeof ix.programIdIndex !== "number" || keys[ix.programIdIndex] !== PUMP || typeof ix.data !== "string") continue;
    const data = base58Decode(ix.data);
    if (!data || data.length < 8) continue;
    const kind = hex(data.subarray(0, 8));
    if (kind === MIGRATE) migrates = true;
    const create = CREATE[kind];
    if (!create) continue;
    const accounts = list(ix.accounts).map((i) => (typeof i === "number" ? keys[i] : undefined));
    if (accounts[0] !== mint || accounts[2] !== curve) continue;
    const named = [accounts[create.user], recordedCreator(data), keys[0]].filter((a): a is string => typeof a === "string");
    creators = [...new Set(named)];
  }
  return { signature, slot: tx.slot, blockTime: typeof tx.blockTime === "number" ? tx.blockTime : null, payer: keys[0], before, after, creators, migrates };
}

// ---- the rule -----------------------------------------------------------------------------------------------------

/** Of the billion coins a curve is given, the 206.9 million it keeps for the pool. At this balance it has sold out. */
const KEPT_FOR_POOL = BigInt("206900000000000");
const ZERO = BigInt(0);

/** Facts, or the one reason there are none. The caller adds when it read them. */
export type Measured =
  | Omit<Extract<LaunchFacts, { state: "measured" }>, "readAt">
  | Omit<Extract<LaunchFacts, { state: "wholeCurve" }>, "readAt">
  | Omit<Extract<LaunchFacts, { state: "failed" }>, "readAt">;

const failed = (reason: LaunchFailure): Measured => ({ state: "failed", rules: LAUNCH_RULES_VERSION, reason });

/**
 * The launch from its transactions: `txs[0]` is the creation, and the rest are every other successful transaction on
 * the curve in the window, oldest first.
 */
export function measureLaunch(mint: string, txs: readonly LaunchTx[]): Measured {
  const creation = txs[0];
  if (!creation?.creators || creation.blockTime === null) return failed("no-creation");
  const curve = curveOf(mint);
  const skip = notBuyers(mint);
  const creators = new Set(creation.creators);
  const supply = [...creation.after.values()].reduce((sum, n) => sum + n, ZERO);
  if (supply <= ZERO || !creation.after.has(curve)) return failed("incomplete");

  type Buyer = { offset: number; bought: bigint; signatures: Set<string>; payers: Set<string> };
  const buyers = new Map<string, Buyer>();
  // The creation mints the supply to the curve, so what the curve lacks after it was bought in it.
  let left = creation.before.get(curve) ?? supply - (creation.after.get(MAYHEM_AGENT) ?? ZERO);
  let soldOutAfter: number | null = null;
  for (const tx of txs) {
    const offset = tx.slot - creation.slot;
    if (offset < 0 || offset > LAUNCH_LAST_OFFSET) return failed("incomplete");
    const after = tx.after.get(curve);
    // A transaction that does not hold the curve's coin account moved nothing in or out of it.
    if (after === undefined && !tx.before.has(curve)) continue;
    if (tx !== creation && tx.before.get(curve) !== left) return failed("incomplete");
    const fell = (after ?? ZERO) < left;
    left = after ?? ZERO;
    if (left <= KEPT_FOR_POOL && soldOutAfter === null) soldOutAfter = offset;
    if (!fell || tx.migrates) continue;
    for (const [owner, amount] of tx.after) {
      const gained = amount - (tx.before.get(owner) ?? ZERO);
      if (gained <= ZERO || skip.has(owner)) continue;
      const buyer = buyers.get(owner) ?? { offset, bought: ZERO, signatures: new Set(), payers: new Set() };
      buyer.bought += gained;
      if (offset === 0) {
        buyer.signatures.add(tx.signature);
        buyer.payers.add(tx.payer);
      }
      buyers.set(owner, buyer);
    }
  }

  const pct = (group: Buyer[]) => {
    const bought = group.reduce((sum, b) => sum + b.bought, ZERO);
    const exact = Number((bought * BigInt(1_000_000)) / supply) / 10_000;
    return bought === ZERO ? 0 : Math.max(LEAST_PCT, Math.round(exact * 100) / 100);
  };
  const all = [...buyers];
  const creatorBuyPct = pct(all.filter(([w]) => creators.has(w)).map(([, b]) => b));
  const head = { rules: LAUNCH_RULES_VERSION, createdAt: new Date(creation.blockTime * 1000).toISOString(), slot: creation.slot, creatorBuyPct };
  if (soldOutAfter !== null) return { state: "wholeCurve", ...head, soldOutAfter };

  const others = all.filter(([w]) => !creators.has(w)).map(([, b]) => b);
  const bundled = others.filter((b) => b.offset === 0);
  const snipers = others.filter((b) => b.offset > 0);
  const inSlot = all.map(([, b]) => b).filter((b) => b.offset === 0);
  const shares = (b: Buyer) => inSlot.some((o) => o !== b && ([...b.signatures].some((s) => o.signatures.has(s)) || [...b.payers].some((p) => o.payers.has(p))));
  return {
    state: "measured",
    ...head,
    bundled: { wallets: bundled.length, pct: pct(bundled), together: bundled.filter(shares).length },
    snipers: { wallets: snipers.length, pct: pct(snipers) },
  };
}

// ---- reading facts back -------------------------------------------------------------------------------------------

/**
 * Stored facts (a file or a database column) checked field by field, or null when they are not launch facts. Facts of
 * version 1 come back as version 2 has them: it rounded a tiny share to 0, so a group with wallets in it gets the least
 * share. A creator's 0 of that version says either thing, so those facts are null: not measured, and to be read again. (A
 * whole curve is kept: its creator's share is printed nowhere.)
 */
export function parseLaunchFacts(value: unknown): LaunchFacts | null {
  const v = record(value);
  const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;
  const share = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const date = (s: unknown): s is string => typeof s === "string" && Number.isFinite(Date.parse(s));
  if (!count(v.rules) || !date(v.readAt)) return null;
  const first = v.rules === 1;
  const rules = first ? LAUNCH_RULES_VERSION : v.rules;
  const { readAt } = v as { readAt: string };
  if (v.state === "failed") {
    const reason = (["no-creation", "incomplete", "too-busy", "no-answer"] as const).find((r) => r === v.reason);
    return reason ? { state: "failed", rules, reason, readAt } : null;
  }
  if (!date(v.createdAt) || !count(v.slot) || !share(v.creatorBuyPct)) return null;
  const head = { rules, createdAt: v.createdAt, slot: v.slot, creatorBuyPct: v.creatorBuyPct };
  if (v.state === "wholeCurve") return count(v.soldOutAfter) ? { state: "wholeCurve", ...head, soldOutAfter: v.soldOutAfter, readAt } : null;
  if (v.state !== "measured") return null;
  const b = record(v.bundled);
  const s = record(v.snipers);
  if (!count(b.wallets) || !share(b.pct) || !count(b.together) || !count(s.wallets) || !share(s.pct)) return null;
  if (first && v.creatorBuyPct === 0) return null;
  const least = (wallets: number, pct: number) => (first && wallets > 0 ? Math.max(LEAST_PCT, pct) : pct);
  return { state: "measured", ...head, bundled: { wallets: b.wallets, pct: least(b.wallets, b.pct), together: b.together }, snipers: { wallets: s.wallets, pct: least(s.wallets, s.pct) }, readAt };
}
