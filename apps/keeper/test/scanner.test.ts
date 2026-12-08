// The coin scanner (docs/SCANNER.md): the block follower, the ingest, the
// holders snapshots and the pruning, with a fake node and a fake database.
// Events are encoded from the vendored official IDLs, the way
// packages/sdk/test/trade.test.ts and scan.test.ts do it. No network is used,
// nothing is signed or sent, and no data is made up beyond the synthetic
// events themselves.
//
// The SQL runs against a real PostgreSQL when TEST_DATABASE_URL is set
// (bash scripts/with-test-db.sh ...): the same scenarios, the same expected
// rows. Those tests are skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import pg from "pg";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { BURN_ADDRESSES, JITO_TIP_ACCOUNTS, MAX_SUPPORTED_TRANSACTION_VERSION, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, PYTH_SOL_USD_ACCOUNTS, PYTH_SOL_USD_FEED_ID, WSOL_MINT, blockRuns, bondingCurvePda, canonicalPoolPda, launchFigures, pumpPoolAuthorityPda, sharedFeePayers, topBuyers } from "@bop/sdk";
import { loadScannerConfig, type ScannerConfig } from "../src/config.js";
import { createLogger } from "../src/log.js";
import type { PoolLike } from "../src/repo.js";
import { IDENTITY_RETIRED_WHY, IDENTITY_RETIRE_REASONS, IDENTITY_UNPRINTABLE_WHY, PgScanRepo, SCAN_CLUSTERS, tradeKey, type ScanCluster, type ScanClusterClaim, type ScanCoinInsert, type ScanCoinRef, type ScanCoinTouch, type ScanFunderAnswer, type ScanFundersDueQuery, type ScanHoldersDue, type ScanHoldersRow, type ScanIdentityAnswer, type ScanIdentityDueQuery, type ScanQuotePriceRow, type ScanRepo, type ScanTradeRow, type ScanTx, type ScanValuesDueQuery, type ScanWalletDelta, type ScanWalletValueAnswer } from "../src/repo-scan.js";
import { clusterRefusal, scanClusterOf } from "../src/scanner/guards.js";
import { SCAN_EARLY_MAX, SCAN_EARLY_SLOTS, SCAN_HOLDERS_FAILED_PAUSE_SECS, scanHolders } from "../src/scanner/holders.js";
import { applySlot, parseSlot, planSlot, slotRefs, walletDeltas } from "../src/scanner/ingest.js";
import { SCAN_STALL_ALERT_AFTER, Scanner } from "../src/scanner/scanner.js";
import { BLOCK_LIST_SPAN, BlockFollower, namesPump, unreadable, type BlockConnection, type FetchedBlock, type ScanSlot } from "../src/scanner/source.js";
import { fetchTokenAccounts } from "../src/snapshot.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const idlDir = path.resolve(here, "../../../packages/sdk/idl/pump");
const readIdl = (file: string) => JSON.parse(fs.readFileSync(path.join(idlDir, file), "utf8"));
const pk = () => Keypair.generate().publicKey;
const quiet = createLogger("error", {}, () => {});

// ---- synthetic events, encoded from the vendored IDLs ------------------------------------------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58 = (bytes: Uint8Array): string => {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out || "1";
};
const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
type Ix = { programIdIndex: number; data: string };
/** Anchor's self-CPI event instruction, encoded from the vendored IDL as pump.fun's program would write it. */
function eventIx(file: "pump.json" | "pump_amm.json", event: string, values: Record<string, unknown>): Ix {
  const idl = readIdl(file);
  const type = idl.types.find((t: { name: string }) => t.name === event);
  const filled: Record<string, unknown> = {};
  for (const f of type.type.fields as { name: string; type: unknown }[]) {
    if (f.name in values) filled[f.name] = values[f.name];
    else if (f.type === "bool") filled[f.name] = false;
    else if (f.type === "pubkey") filled[f.name] = PublicKey.default;
    else if (f.type === "string") filled[f.name] = "";
    else if (typeof f.type === "object" && f.type !== null && "vec" in (f.type as object)) filled[f.name] = [];
    else if (f.type === "u8" || f.type === "u16") filled[f.name] = 0;
    else filled[f.name] = new BN(0);
  }
  for (const k of Object.keys(values)) assert.ok(k in filled, `${event} has no field ${k} in the vendored IDL`);
  const coder = new BorshCoder({ address: idl.address, metadata: { name: idl.metadata.name, version: "0.0.0", spec: "0.1.0" }, instructions: [], accounts: [], events: [], types: idl.types.filter((t: { name: string }) => t.name === event || t.name === "Shareholder") } as never);
  const body = Buffer.from((coder.types as unknown as { encode(n: string, v: unknown): Buffer }).encode(event, filled));
  const discriminator = Buffer.from((idl.events.find((e: { name: string }) => e.name === event) as { discriminator: number[] }).discriminator);
  return { programIdIndex: file === "pump.json" ? 0 : 1, data: base58(Buffer.concat([Buffer.from(EVENT_IX_TAG), discriminator, body])) };
}
const createIx = (mint: PublicKey, more: Record<string, unknown> = {}) =>
  eventIx("pump.json", "CreateEvent", { name: "brick", symbol: "BRK", uri: "https://example.invalid/brick.json", mint, bonding_curve: bondingCurvePda(mint), token_program: TOKEN_2022_PROGRAM_ID, ...more });
const curveIx = (mint: PublicKey, user: PublicKey, isBuy: boolean, tokens: number, vq = 31, vt = 41) =>
  eventIx("pump.json", "TradeEvent", { mint, user, is_buy: isBuy, token_amount: new BN(tokens), quote_amount: new BN(500), fee: new BN(30), creator_fee: new BN(9), virtual_quote_reserves: new BN(vq), virtual_token_reserves: new BN(vt) });
const buyIx = (mint: PublicKey, user: PublicKey, tokens: number, vq?: number, vt?: number) => curveIx(mint, user, true, tokens, vq, vt);
const sellIx = (mint: PublicKey, user: PublicKey, tokens: number) => curveIx(mint, user, false, tokens);
const poolBuyIx = (pool: PublicKey, user: PublicKey, out: number) =>
  eventIx("pump_amm.json", "BuyEvent", { pool, user, base_amount_out: new BN(out), user_quote_amount_in: new BN(20), protocol_fee: new BN(2), coin_creator_fee: new BN(3), lp_fee: new BN(1), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_in_with_lp_fee: new BN(19) });
const poolSellIx = (pool: PublicKey, user: PublicKey, amount: number) =>
  eventIx("pump_amm.json", "SellEvent", { pool, user, base_amount_in: new BN(amount), user_quote_amount_out: new BN(18), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_out_without_lp_fee: new BN(19) });

/** An event cut down to its discriminator and a few bytes, as a layout this build does not know would read: no decoder takes it. */
const cutIx = (file: "pump.json" | "pump_amm.json", event: string): Ix => ({
  programIdIndex: file === "pump.json" ? 0 : 1,
  data: base58(Buffer.concat([Buffer.from(EVENT_IX_TAG), Buffer.from((readIdl(file).events.find((e: { name: string }) => e.name === event) as { discriminator: number[] }).discriminator), Buffer.alloc(10, 1)])),
});

// ---- a fake node -------------------------------------------------------------------------------
type BlockTx = FetchedBlock["transactions"][number];
const KEYS = [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
/**
 * A transaction of a block holding the given inner instructions (account 0 is pump, 1 is PumpSwap, 2 is neither).
 *
 * With `payer`, the transaction has that wallet as its first account, the one that pays the network fee, as on chain
 * (the programs follow it), and it carries balances before and after: nothing moved to a tip account unless `tip`
 * is given, which moves that many lamports to one of the accounts in Jito's documentation. Without `payer` there are
 * no balances at all, as from a node that left them out: the tip is then not measured.
 */
function blockTx(signature: string, instructions: Ix[], over: { keys?: PublicKey[]; err?: unknown; loaded?: PublicKey[]; payer?: PublicKey; tip?: number } = {}): BlockTx {
  const meta = { err: over.err ?? null, loadedAddresses: { writable: [], readonly: over.loaded ?? [] } };
  if (!over.payer) {
    const keys = over.keys ?? KEYS;
    return {
      transaction: { signatures: [signature], message: { staticAccountKeys: keys, getAccountKeys: () => ({ get: (i: number) => KEYS[i] }) } },
      meta: { ...meta, innerInstructions: [{ index: 0, instructions }] },
    } as unknown as BlockTx;
  }
  const tipAccount = new PublicKey(JITO_TIP_ACCOUNTS[signature.length % JITO_TIP_ACCOUNTS.length]!);
  const all = [over.payer, ...KEYS, ...(over.tip ? [tipAccount] : [])];
  const preBalances = all.map(() => 1_000_000);
  const postBalances = [...preBalances];
  postBalances[0] = 1_000_000 - 5_000 - (over.tip ?? 0);
  if (over.tip) postBalances[all.length - 1] = 1_000_000 + over.tip;
  return {
    transaction: { signatures: [signature], message: { staticAccountKeys: all, getAccountKeys: () => ({ get: (i: number) => all[i] }) } },
    meta: { ...meta, preBalances, postBalances, innerInstructions: [{ index: 0, instructions: instructions.map((ix) => ({ ...ix, programIdIndex: ix.programIdIndex + 1 })) }] },
  } as unknown as BlockTx;
}
/** The fee payer a `blockTx` without `payer` reads as: its first account is the program. */
const FAKE_PAYER = PUMP_PROGRAM_ID.toBase58();
class FakeChain {
  blocks = new Map<number, FetchedBlock>();
  tip = 0;
  /** Listed by getBlocks, and getBlock returns null. */
  unserved = new Set<number>();
  /** Has a block, and getBlocks leaves it out (a node that lags). */
  unlisted = new Set<number>();
  /** getBlock throws this. */
  failing = new Map<number, string>();
  delayMs = 0;
  calls = { getSlot: [] as string[], getBlocks: [] as [number, number, string][], getBlock: [] as number[], configs: [] as unknown[] };
  private last: number | null = null;
  /** Adds a block whose parent is the block added before it, and makes it the tip. */
  add(slot: number, transactions: BlockTx[] = [], blockTime: number | null = 1_764_000_000 + slot): this {
    this.blocks.set(slot, { blockTime, parentSlot: this.last ?? slot - 1, transactions });
    this.last = slot;
    this.tip = slot;
    return this;
  }
  readonly connection: BlockConnection = {
    getSlot: async (commitment) => (this.calls.getSlot.push(commitment), this.tip),
    getBlocks: async (start, end, commitment) => {
      this.calls.getBlocks.push([start, end, commitment]);
      return [...this.blocks.keys()].filter((s) => s >= start && s <= end && !this.unlisted.has(s)).sort((a, b) => a - b);
    },
    getBlock: async (slot, config) => {
      this.calls.getBlock.push(slot);
      this.calls.configs.push(config);
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      const why = this.failing.get(slot);
      if (why) throw new Error(why);
      return this.unserved.has(slot) ? null : (this.blocks.get(slot) ?? null);
    },
  };
}

// ---- a fake database: the same statements as PgScanTx, over maps -------------------------------
interface MemCoin extends Omit<ScanCoinInsert, "realTokenReserves" | "virtualTokenReserves" | "virtualQuoteReserves"> {
  virtualTokenReserves: bigint | null;
  virtualQuoteReserves: bigint | null;
  realTokenReserves: bigint | null;
  reservesSlot: number | null;
  completeSlot: number | null;
  pool: string | null;
  lastTradeSlot: number | null;
}
interface MemState {
  coins: Map<string, MemCoin>;
  trades: Map<string, ScanTradeRow>;
  wallets: Map<string, ScanWalletDelta>;
  holders: Map<string, ScanHoldersRow>;
  cursors: Map<string, number>;
  /** scan_cursors.start_slot: the slot each source started after. */
  starts: Map<string, number>;
  /** scan_cursors.cluster; null = a row written before the column. */
  clusters: Map<string, ScanCluster | null>;
  /** wallet_labels, by "address kind". */
  labels: Map<string, MemLabel>;
  /** scan_identity_checks, by address. */
  checks: Map<string, { checkedAt: Date; found: boolean }>;
  /** scan_funders and scan_wallet_values, by address. */
  funders: Map<string, ScanFunderAnswer>;
  values: Map<string, ScanWalletValueAnswer>;
  /** scan_quote_prices, by quote mint. */
  prices: Map<string, ScanQuotePriceRow>;
}
interface MemLabel {
  address: string;
  kind: "kol" | "trader";
  displayName: string;
  sourceUrl: string;
  sourceKind: "self" | "list" | "provider";
  addedBy: string;
  removedAt: Date | null;
  removedWhy: string | null;
}
/** What both databases are compared on: every column the scanner writes, as text. */
interface Dump {
  coins: Record<string, string | null>[];
  trades: Record<string, string | null>[];
  wallets: Record<string, string | null>[];
  cursors: Record<string, string>;
}
type TestRepo = ScanRepo & { dump(): Promise<Dump>; forceCursor(source: string, slot: number): Promise<void>; txs: number; lookupRows(): Promise<LookupRows>; priceRows(): Promise<PriceRow[]> };
/** Every column of `scan_quote_prices`, as text (the two times in unix seconds), by quote mint. */
type PriceRow = Record<"quote_mint" | "price" | "conf" | "expo" | "publish_time" | "posted_slot" | "read_slot" | "read_at" | "account" | "feed_id" | "cluster" | "source", string | null>;
/** Every column of the two tables the funding and the wallet value lookups write, as text, by address. */
interface LookupRows {
  funders: Record<string, string | boolean | null>[];
  values: Record<string, string | boolean | null>[];
}
const str = (v: bigint | number | null): string | null => (v === null ? null : v.toString());
/** The 0008 fields of a `ScanWalletDelta`, a `ScanTradeRow` and a `ScanHoldersRow` when nothing of them was measured. */
const NO_FACTS = { firstBuyTxIndex: null, firstBuyFeePayer: null, firstBuyAmount: null, firstBuyTip: null, firstSellSlot: null, lastSellSlot: null };
const NO_TX = { txIndex: null, feePayer: null, tip: null };
const NO_EARLY = { early: null, earlyCapped: false };
/** The 0008 columns of a dumped `scan_wallets` row: NULL (not measured) unless given. */
const facts = (over: Partial<Record<"first_buy_tx_index" | "first_buy_fee_payer" | "first_buy_amount" | "first_buy_tip" | "first_sell_slot" | "last_sell_slot", string | null>> = {}) => ({
  first_buy_tx_index: null, first_buy_fee_payer: null, first_buy_amount: null, first_buy_tip: null, first_sell_slot: null, last_sell_slot: null, ...over,
});
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

class MemScanRepo implements TestRepo {
  writable = true;
  s: MemState = { coins: new Map(), trades: new Map(), wallets: new Map(), holders: new Map(), cursors: new Map(), starts: new Map(), clusters: new Map(), labels: new Map(), checks: new Map(), funders: new Map(), values: new Map(), prices: new Map() };
  /** As PgScanRepo's: what a cursor row written here says. The scenarios run as a scanner on a local validator that has claimed the tables. */
  cluster: ScanCluster | null = "localnet";
  txs = 0;
  lookups: { mints: string[]; pools: string[] }[] = [];
  /** The next transaction fails after its statements ran: everything it did must be undone. */
  failNextTx: string | null = null;
  pruned: { before: Date; limit: number }[] = [];

  private own(source: string): void {
    if (this.cluster !== null && this.s.clusters.has(source) && this.s.clusters.get(source) !== this.cluster) throw new Error(`scan_cursors holds a row of another network than ${this.cluster} for the source "${source}": nothing is read or written`);
  }
  cursor = async (source: string) => {
    this.own(source);
    return this.s.cursors.get(source) ?? null;
  };
  claimCluster = async (cluster: ScanCluster): Promise<ScanClusterClaim> => {
    const all = [...this.s.clusters.values()];
    const others = [...new Set(all.filter((c): c is ScanCluster => c !== null && c !== cluster))].sort();
    const unrecorded = all.filter((c) => c === null).length;
    const ok = others.length === 0 && unrecorded === 0;
    if (ok) this.cluster = cluster;
    return { ok, others, unrecorded };
  };
  startCursor = async (source: string, slot: number) => {
    this.own(source);
    if (!this.s.cursors.has(source)) {
      if (this.cluster !== null && [...this.s.clusters.values()].some((c) => c !== this.cluster)) throw new Error(`scan_cursors holds a row of another network than ${this.cluster}: the starting cursor was not written`);
      this.s.cursors.set(source, slot);
      this.s.starts.set(source, slot);
      this.s.clusters.set(source, this.cluster);
    }
    return this.s.cursors.get(source)!;
  };
  forceCursor = async (source: string, slot: number) => void this.s.cursors.set(source, slot);
  lookupCoins = async (mints: readonly string[], pools: readonly string[]): Promise<ScanCoinRef[]> => {
    this.lookups.push({ mints: [...mints], pools: [...pools] });
    return [...this.s.coins.values()].filter((c) => mints.includes(c.mint) || (c.pool !== null && pools.includes(c.pool))).map((c) => ({ mint: c.mint, createdSlot: c.createdSlot, pool: c.pool }));
  };
  async tx<T>(fn: (t: ScanTx) => Promise<T>): Promise<T> {
    this.txs += 1;
    const before = structuredClone(this.s);
    try {
      const out = await fn(this.statements());
      if (this.failNextTx) {
        const why = this.failNextTx;
        this.failNextTx = null;
        throw new Error(why);
      }
      return out;
    } catch (e) {
      this.s = before;
      throw e;
    }
  }
  private statements(): ScanTx {
    const s = this.s;
    return {
      lockCursor: async (source) => s.cursors.get(source) ?? null,
      readByAnother: async (source, slot) => [...s.cursors].some(([other, at]) => other !== source && s.starts.get(other)! < slot && at >= slot),
      insertCoins: async (rows) => {
        const out: string[] = [];
        for (const r of rows) {
          if (s.coins.has(r.mint)) continue;
          assert.ok(!/\u0000/.test(r.name + r.symbol + r.uri), "PostgreSQL refuses a NUL character in text");
          s.coins.set(r.mint, { ...r, reservesSlot: r.createdSlot, completeSlot: null, pool: null, lastTradeSlot: null });
          out.push(r.mint);
        }
        return out;
      },
      setComplete: async (mint, slot) => {
        const c = s.coins.get(mint);
        if (!c || c.completeSlot !== null) return false;
        c.completeSlot = slot;
        return true;
      },
      setPool: async (mint, pool) => {
        const c = s.coins.get(mint);
        if (!c || c.pool !== null || [...s.coins.values()].some((o) => o.pool === pool)) return false;
        c.pool = pool;
        return true;
      },
      insertTrades: async (rows) => {
        const out = new Set<string>();
        for (const r of rows) {
          const key = tradeKey(r);
          if (s.trades.has(key)) continue;
          assert.ok(r.trader !== null || r.side === "boost", "only a boost row has no trader");
          s.trades.set(key, { ...r });
          out.add(key);
        }
        return out;
      },
      addWallets: async (deltas) => {
        for (const d of deltas) {
          // scan_wallets_first_buy_check and scan_wallets_first_buy_offset_check
          const set = [d.firstBuySlot, d.firstBuyOffset, d.firstBuySignature].filter((v) => v !== null).length;
          assert.ok(set === 0 || set === 3, "the three first-buy fields are written together");
          assert.ok(d.firstBuyOffset === null || d.firstBuyOffset >= 0);
          // scan_wallets_first_buy_facts_check and scan_wallets_sell_slots_check
          assert.ok(d.firstBuySlot !== null || [d.firstBuyTxIndex, d.firstBuyFeePayer, d.firstBuyAmount, d.firstBuyTip].every((v) => v === null), "a wallet with no first buy has none of its four facts");
          assert.ok(d.firstSellSlot === null || (d.lastSellSlot !== null && d.firstSellSlot <= d.lastSellSlot), "a first sale is never stored without the newest one");
          const id = `${d.mint} ${d.wallet}`;
          const w = s.wallets.get(id);
          if (!w) {
            s.wallets.set(id, { ...d });
            continue;
          }
          // as the SQL: a position that is NULL on either side does not compare, and the stored first buy stays
          const earlier = d.firstBuySlot !== null && (w.firstBuySlot === null || d.firstBuySlot < w.firstBuySlot || (d.firstBuySlot === w.firstBuySlot && d.firstBuyTxIndex !== null && w.firstBuyTxIndex !== null && d.firstBuyTxIndex < w.firstBuyTxIndex));
          const same = !earlier && d.firstBuySlot !== null && d.firstBuySlot === w.firstBuySlot && d.firstBuySignature === w.firstBuySignature;
          // LEAST and GREATEST of PostgreSQL skip NULL
          const pick = (a: number | null, b: number | null, f: (x: number, y: number) => number) => (a === null ? b : b === null ? a : f(a, b));
          // a wallet that sold before the sale slots were recorded keeps an unmeasured first sale (its count before this delta)
          const firstSaleUnmeasured = w.sells > 0 && w.firstSellSlot === null;
          w.firstSellSlot = firstSaleUnmeasured ? null : pick(w.firstSellSlot, d.firstSellSlot, Math.min);
          w.lastSellSlot = pick(w.lastSellSlot, d.lastSellSlot, Math.max);
          w.bought += d.bought;
          w.sold += d.sold;
          w.buys += d.buys;
          w.sells += d.sells;
          if (earlier) Object.assign(w, { firstBuySlot: d.firstBuySlot, firstBuyOffset: d.firstBuyOffset, firstBuySignature: d.firstBuySignature, firstBuyTxIndex: d.firstBuyTxIndex, firstBuyFeePayer: d.firstBuyFeePayer, firstBuyAmount: d.firstBuyAmount, firstBuyTip: d.firstBuyTip });
          // NULL plus anything is NULL: an amount that was not measured stays so
          else if (same) w.firstBuyAmount = w.firstBuyAmount === null || d.firstBuyAmount === null ? null : w.firstBuyAmount + d.firstBuyAmount;
        }
      },
      touchCoins: async (rows: readonly ScanCoinTouch[]) => {
        for (const r of rows) {
          const c = s.coins.get(r.mint);
          if (!c) continue;
          c.lastTradeSlot = Math.max(c.lastTradeSlot ?? r.lastTradeSlot, r.lastTradeSlot);
          if (r.reserves && (c.reservesSlot === null || c.reservesSlot <= r.reserves.slot)) Object.assign(c, { virtualTokenReserves: r.reserves.virtualToken, virtualQuoteReserves: r.reserves.virtualQuote, realTokenReserves: null, reservesSlot: r.reserves.slot });
        }
      },
      moveCursor: async (source, slot) => {
        if (!s.starts.has(source)) {
          s.starts.set(source, slot - 1);
          s.clusters.set(source, this.cluster);
        }
        s.cursors.set(source, Math.max(s.cursors.get(source) ?? slot, slot));
      },
    };
  }
  /** One source read the coin's first `slots` slots whole: it started below the creation slot and its cursor is at or past the last of them. */
  private firstSlotsRead(createdSlot: number, slots: number): boolean {
    return [...this.s.cursors].some(([source, at]) => this.s.starts.get(source)! < createdSlot && at >= createdSlot + slots - 1);
  }
  holdersDue = async (limit: number, skip: readonly string[], earlySlots: number): Promise<ScanHoldersDue[]> =>
    [...this.s.coins.values()]
      .filter((c) => {
        if (c.lastTradeSlot === null || skip.includes(c.mint)) return false;
        const h = this.s.holders.get(c.mint);
        return !h || c.lastTradeSlot > h.slot || (h.early === null && this.firstSlotsRead(c.createdSlot, earlySlots));
      })
      // no snapshot first, then the oldest snapshot; ties by the newest trade, then by address
      .sort((a, b) => (this.s.holders.get(a.mint)?.slot ?? -1) - (this.s.holders.get(b.mint)?.slot ?? -1) || b.lastTradeSlot! - a.lastTradeSlot! || byText(a.mint, b.mint))
      .slice(0, limit)
      .map((c) => ({ mint: c.mint, tokenProgram: c.tokenProgram, pool: c.pool, lastTradeSlot: c.lastTradeSlot! }));
  saveHolders = async (row: ScanHoldersRow) => {
    // scan_holders_early_check
    assert.ok(row.early === null || row.early.length <= 500, "a snapshot keeps at most 500 early wallets");
    this.s.holders.set(row.mint, row);
  };
  earlyReads: string[] = [];
  earlyWallets = async (mint: string, slots: number): Promise<string[] | null> => {
    this.earlyReads.push(mint);
    const coin = this.s.coins.get(mint);
    if (!coin || !this.firstSlotsRead(coin.createdSlot, slots)) return null;
    const out = new Set([...this.s.wallets.values()].filter((w) => w.mint === mint && w.firstBuyOffset !== null && w.firstBuyOffset < slots).map((w) => w.wallet));
    out.add(coin.creator);
    if (coin.creatorSender !== null) out.add(coin.creatorSender);
    return [...out];
  };
  labelReads = 0;
  liveLabelAddresses = async () => {
    this.labelReads += 1;
    return [...new Set([...this.s.labels.values()].filter((l) => l.removedAt === null).map((l) => l.address))];
  };
  identityDue = async (q: ScanIdentityDueQuery): Promise<string[]> => {
    if (q.limit <= 0) return [];
    const mine = (l: { addedBy: string; sourceKind: string }) => l.addedBy === "helius-identity" && l.sourceKind === "provider";
    // first the lookup's own live labels whose check is old, wherever the wallet ranks; oldest check first
    const stale = [...this.s.labels.values()]
      .filter((l) => l.kind === "kol" && mine(l) && l.removedAt === null && !q.skip.includes(l.address) && !((this.s.checks.get(l.address)?.checkedAt ?? new Date(0)) >= q.before))
      .sort((a, b) => (this.s.checks.get(a.address)?.checkedAt.getTime() ?? -1) - (this.s.checks.get(b.address)?.checkedAt.getTime() ?? -1) || byText(a.address, b.address))
      .slice(0, q.limit)
      .map((l) => l.address);
    const coins = [...this.s.holders.values()].sort((a, b) => b.slot - a.slot || byText(a.mint, b.mint)).slice(0, Math.max(0, q.coins));
    const newest = new Map<string, number>();
    for (const c of coins) {
      const buyers = [...this.s.wallets.values()].filter((w) => w.mint === c.mint && w.buys > 0).sort((a, b) => (a.bought === b.bought ? byText(a.wallet, b.wallet) : a.bought > b.bought ? -1 : 1)).slice(0, 100).map((w) => w.wallet);
      for (const address of [...c.top.map((t) => t.wallet), ...buyers]) newest.set(address, Math.max(newest.get(address) ?? c.slot, c.slot));
    }
    const fresh = [...newest]
      .filter(([address]) => {
        const k = this.s.checks.get(address);
        const own = this.s.labels.get(`${address} kol`);
        // a person's row, or the lookup's row a person removed: no answer could be written
        const stands = own && (own.addedBy !== "helius-identity" || (own.removedAt !== null && !IDENTITY_RETIRE_REASONS.includes(own.removedWhy ?? "")));
        return (!k || k.checkedAt < q.before) && !q.skip.includes(address) && !stands && !stale.includes(address);
      })
      .sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))
      .slice(0, q.limit)
      .map(([address]) => address);
    return [...stale, ...fresh].slice(0, q.limit);
  };
  saveIdentity = async (a: ScanIdentityAnswer) => {
    this.s.checks.set(a.address, { checkedAt: a.checkedAt, found: a.found });
    const id = `${a.address} kol`;
    const had = this.s.labels.get(id);
    const own = had !== undefined && had.addedBy === "helius-identity" && had.sourceKind === "provider";
    if (a.label) {
      if (had && !(own && (had.removedAt === null || IDENTITY_RETIRE_REASONS.includes(had.removedWhy ?? "")))) return { labelWritten: false, labelRetired: false };
      if (had && had.removedAt === null && had.displayName === a.label.displayName && had.sourceUrl === a.label.sourceUrl) return { labelWritten: false, labelRetired: false };
      this.s.labels.set(id, { address: a.address, kind: "kol", displayName: a.label.displayName, sourceUrl: a.label.sourceUrl, sourceKind: "provider", addedBy: "helius-identity", removedAt: null, removedWhy: null });
      return { labelWritten: true, labelRetired: false };
    }
    if (!own || had.removedAt !== null) return { labelWritten: false, labelRetired: false };
    had.removedAt = a.checkedAt;
    had.removedWhy = a.found ? IDENTITY_UNPRINTABLE_WHY : IDENTITY_RETIRED_WHY;
    return { labelWritten: false, labelRetired: true };
  };
  /** The newest `coins` snapshots of coins that have a row, as both due queries start. */
  private newestSnapshots(coins: number, needCoin: boolean): ScanHoldersRow[] {
    return [...this.s.holders.values()].filter((h) => !needCoin || this.s.coins.has(h.mint)).sort((a, b) => b.slot - a.slot || byText(a.mint, b.mint)).slice(0, Math.max(0, coins));
  }
  private liveKols(): Set<string> {
    return new Set([...this.s.labels.values()].filter((l) => l.kind === "kol" && l.removedAt === null).map((l) => l.address));
  }
  fundersDue = async (q: ScanFundersDueQuery): Promise<string[]> => {
    if (q.limit <= 0) return [];
    const kols = this.liveKols();
    const newest = new Map<string, number>();
    for (const h of this.newestSnapshots(q.coins, true)) {
      const coin = this.s.coins.get(h.mint)!;
      const wallets = [...this.s.wallets.values()].filter((w) => w.mint === h.mint);
      const cand = [
        coin.creator,
        ...(coin.creatorSender !== null ? [coin.creatorSender] : []),
        ...wallets.filter((w) => w.firstBuyOffset !== null && w.firstBuyOffset < q.earlySlots).map((w) => w.wallet),
        ...wallets.filter((w) => w.buys > 0 && kols.has(w.wallet)).map((w) => w.wallet),
        ...h.labelled.map((l) => l.wallet).filter((w) => kols.has(w)),
      ];
      for (const address of cand) newest.set(address, Math.max(newest.get(address) ?? h.slot, h.slot));
    }
    return [...newest]
      .filter(([address]) => {
        const f = this.s.funders.get(address);
        return !q.skip.includes(address) && (!f || (!f.found && f.checkedAt < q.before));
      })
      .sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))
      .slice(0, q.limit)
      .map(([address]) => address);
  };
  saveFunder = async (a: ScanFunderAnswer) => {
    // scan_funders_found_check
    if (a.found) assert.ok(a.funder !== null && a.fundedSlot !== null && a.fundedSignature !== null, "a record holds its funder, slot and signature");
    else assert.deepEqual([a.funder, a.funderName, a.funderType, a.fundedSlot, a.fundedSignature, a.funderWordsHeld], [null, null, null, null, null, false], "no record holds nothing else");
    const had = this.s.funders.get(a.address);
    if (had && had.found && !a.found) return;
    this.s.funders.set(a.address, { ...a });
  };
  valuesDue = async (q: ScanValuesDueQuery): Promise<string[]> => {
    if (q.limit <= 0) return [];
    const newest = new Map<string, number>();
    for (const h of this.newestSnapshots(q.coins, false)) for (const address of [...h.top, ...h.labelled].map((e) => e.wallet)) newest.set(address, Math.max(newest.get(address) ?? h.slot, h.slot));
    return [...newest]
      .filter(([address]) => {
        const v = this.s.values.get(address);
        return !q.skip.includes(address) && (!v || v.checkedAt < q.before);
      })
      .sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))
      .slice(0, q.limit)
      .map(([address]) => address);
  };
  saveWalletValue = async (a: ScanWalletValueAnswer) => {
    assert.match(a.totalUsd, /^\d{1,18}\.\d{2}$/, "NUMERIC(20,2), zero or more");
    this.s.values.set(a.address, { ...a });
  };
  lookupRows = async (): Promise<LookupRows> => ({
    funders: [...this.s.funders.values()].sort((a, b) => byText(a.address, b.address)).map((f) => ({
      address: f.address, at: String(Math.floor(f.checkedAt.getTime() / 1000)), found: f.found, funder: f.funder, funder_name: f.funderName, funder_type: f.funderType, funded_slot: str(f.fundedSlot), funded_signature: f.fundedSignature, funder_words_held: f.funderWordsHeld,
    })),
    values: [...this.s.values.values()].sort((a, b) => byText(a.address, b.address)).map((v) => ({ address: v.address, at: String(Math.floor(v.checkedAt.getTime() / 1000)), found: true, total_usd: v.totalUsd, complete: v.complete })),
  });
  savePrice = async (row: ScanQuotePriceRow): Promise<boolean> => {
    // the checks of scan_quote_prices: a price above 0, a confidence and slots of 0 or more, one of the four networks
    assert.ok(row.price > 0n && row.conf >= 0n && row.readSlot >= 0 && (row.postedSlot === null || row.postedSlot >= 0n), "scan_quote_prices refuses a price of 0 or less, a negative confidence and a negative slot");
    assert.ok(SCAN_CLUSTERS.includes(row.cluster), "scan_quote_prices_cluster_check");
    // as the SQL: a row is replaced only by a read with a later publish time
    const had = this.s.prices.get(row.quoteMint);
    if (had && had.publishTime >= row.publishTime) return false;
    this.s.prices.set(row.quoteMint, { ...row });
    return true;
  };
  priceRows = async (): Promise<PriceRow[]> =>
    [...this.s.prices.values()].sort((a, b) => byText(a.quoteMint, b.quoteMint)).map((p) => ({
      quote_mint: p.quoteMint, price: str(p.price), conf: str(p.conf), expo: str(p.expo), publish_time: str(p.publishTime), posted_slot: str(p.postedSlot), read_slot: str(p.readSlot),
      read_at: String(Math.floor(p.readAt.getTime() / 1000)), account: p.account, feed_id: p.feedId, cluster: p.cluster, source: "pyth",
    }));
  pruneTrades = async (before: Date, limit: number) => {
    this.pruned.push({ before, limit });
    const old = [...this.s.trades.entries()].filter(([, r]) => r.blockTime < before).sort((a, b) => a[1].blockTime.getTime() - b[1].blockTime.getTime()).slice(0, limit);
    for (const [key] of old) this.s.trades.delete(key);
    return old.length;
  };
  close = async () => {};
  async dump(): Promise<Dump> {
    return {
      coins: [...this.s.coins.values()].sort((a, b) => byText(a.mint, b.mint)).map((c) => ({
        mint: c.mint, name: c.name, symbol: c.symbol, uri: c.uri, creator: c.creator, bonding_curve: c.bondingCurve, token_program: c.tokenProgram, quote_mint: c.quoteMint,
        created_slot: str(c.createdSlot), created_at: c.createdAt.toISOString(), created_signature: c.createdSignature, complete_slot: str(c.completeSlot), pool: c.pool, last_trade_slot: str(c.lastTradeSlot),
        virtual_token_reserves: str(c.virtualTokenReserves), virtual_quote_reserves: str(c.virtualQuoteReserves), real_token_reserves: str(c.realTokenReserves), real_quote_reserves: null, reserves_slot: str(c.reservesSlot),
        creator_sender: c.creatorSender, created_tx_index: str(c.createdTxIndex),
      })),
      trades: [...this.s.trades.values()].sort((a, b) => byText(tradeKey(a), tradeKey(b))).map((t) => ({
        mint: t.mint, signature: t.signature, event_index: str(t.eventIndex), slot: str(t.slot), block_time: t.blockTime.toISOString(), venue: t.venue, side: t.side, trader: t.trader,
        token_amount: str(t.tokenAmount), quote_amount: str(t.quoteAmount), price: t.price, market_cap_after: str(t.marketCapAfter),
        fee_protocol: str(t.feeProtocol), fee_creator: str(t.feeCreator), fee_lp: str(t.feeLp), fee_block0: str(t.feeBlock0), fee_buyback: str(t.feeBuyback),
        tx_index: str(t.txIndex), fee_payer: t.feePayer,
      })),
      wallets: [...this.s.wallets.values()].sort((a, b) => byText(a.mint, b.mint) || byText(a.wallet, b.wallet)).map((w) => ({
        mint: w.mint, wallet: w.wallet, bought: str(w.bought), sold: str(w.sold), buys: str(w.buys), sells: str(w.sells),
        first_buy_slot: str(w.firstBuySlot), first_buy_offset: str(w.firstBuyOffset), first_buy_signature: w.firstBuySignature,
        first_buy_tx_index: str(w.firstBuyTxIndex), first_buy_fee_payer: w.firstBuyFeePayer, first_buy_amount: str(w.firstBuyAmount), first_buy_tip: str(w.firstBuyTip),
        first_sell_slot: str(w.firstSellSlot), last_sell_slot: str(w.lastSellSlot),
      })),
      cursors: Object.fromEntries([...this.s.cursors].map(([k, v]) => [k, v.toString()])),
    };
  }
}

const cfgOf = (over: Partial<ScannerConfig> = {}): ScannerConfig => ({ ...loadScannerConfig({ SCANNER_ENABLED: "true" }), ...over });
function scannerOn(repo: ScanRepo, chain: FakeChain, over: Partial<ScannerConfig> = {}, more: { connection?: unknown; now?: () => number; lines?: string[]; cluster?: ScanCluster } = {}): Scanner {
  const cfg = cfgOf(over);
  const log = more.lines ? createLogger("debug", {}, (l) => more.lines!.push(l)) : quiet;
  return new Scanner({ cfg, source: new BlockFollower(chain.connection, { commitment: cfg.commitment, concurrency: cfg.blockConcurrency }), repo, log, connection: (more.connection ?? {}) as Connection, cluster: more.cluster ?? "localnet", now: more.now });
}
const walletOf = (d: Dump, mint: PublicKey, wallet: PublicKey) => d.wallets.find((w) => w.mint === mint.toBase58() && w.wallet === wallet.toBase58());

// ============================================================================================
// the scenarios, written once and run against the fake and (with a database) PostgreSQL
// ============================================================================================
/** A creation with buys in its own slot, two of them in one transaction, then a buy three slots on and one twenty slots on. */
async function launchScenario(repo: TestRepo): Promise<void> {
  const [mint, creator, dev, a, b, sniper, late, seller, stranger, feeWallet] = [pk(), pk(), pk(), pk(), pk(), pk(), pk(), pk(), pk(), pk()];
  const M = mint.toBase58();
  const chain = new FakeChain().add(99);
  const scanner = scannerOn(repo, chain);

  // never run before: it starts at the newest slot and reads nothing
  const first = await scanner.scan();
  assert.deepEqual([first.started, first.blocks, first.deliveredThrough], [true, 0, 99]);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "99" });
  assert.deepEqual(chain.calls.getBlock, [], "the starting slot itself is not read");

  chain.add(100, [
    // a transaction that names no pump.fun program is never handed to the parser, and a failed one emitted nothing.
    // Both have a place in the block all the same: the creation is the block's second transaction, not its first.
    blockTx("sigOther", [buyIx(mint, stranger, 9_999)], { keys: [pk(), pk(), TOKEN_2022_PROGRAM_ID] }),
    // the node gave no balances for this one (no `payer` in the fake): its tip is not measured, which is not "no tip"
    blockTx("sigCreate", [createIx(mint, { name: "br\u0000ick", creator, user: dev, token_total_supply: new BN("1000000000000000"), virtual_token_reserves: new BN(1_073), virtual_quote_reserves: new BN(30), real_token_reserves: new BN(793) }), buyIx(mint, dev, 500)]),
    // wallet a pays the fee of the transaction that wallet b buys in as well; balances are there, and none rose on a tip account
    blockTx("sigBundle", [buyIx(mint, a, 300), buyIx(mint, b, 200)], { payer: a }),
    blockTx("sigFailed", [buyIx(mint, stranger, 9_999)], { err: { InstructionError: [0, "Custom"] } }),
  ]);
  // slots 101 and 102 were skipped by the cluster
  chain.add(103, [blockTx("sigSnipe", [buyIx(mint, sniper, 50)], { payer: feeWallet, tip: 7_500 }), blockTx("sigSell", [sellIx(mint, a, 100)]), blockTx("sigGift", [sellIx(mint, seller, 10)])]);
  chain.add(120, [blockTx("sigLate", [buyIx(mint, late, 70)]), blockTx("sigAgain", [buyIx(mint, a, 5, 77, 880)])]);

  const tick = await scanner.scan();
  assert.deepEqual([tick.started, tick.blocks, tick.transactions, tick.coins, tick.trades, tick.wallets, tick.stopped, tick.deliveredThrough], [false, 3, 7, 1, 8, 8, null, 120]);
  const d = await repo.dump();
  assert.deepEqual(d.cursors, { blocks: "120" });
  assert.deepEqual(d.coins, [{
    mint: M, name: "brick", symbol: "BRK", uri: "https://example.invalid/brick.json", creator: creator.toBase58(), bonding_curve: bondingCurvePda(mint).toBase58(), token_program: TOKEN_2022_PROGRAM_ID.toBase58(), quote_mint: WSOL_MINT.toBase58(),
    created_slot: "100", created_at: new Date((1_764_000_000 + 100) * 1000).toISOString(), created_signature: "sigCreate", complete_slot: null, pool: null, last_trade_slot: "120",
    // the newest curve trade's two virtual reserves; a trade row does not carry the real ones
    virtual_token_reserves: "880", virtual_quote_reserves: "77", real_token_reserves: null, real_quote_reserves: null, reserves_slot: "120",
    // the wallet that sent the creation (the event's `user`) is not the address pump.fun records as the creator; both are stored
    creator_sender: dev.toBase58(), created_tx_index: "1",
  }]);
  assert.equal(d.trades.length, 8);
  assert.deepEqual(d.trades.filter((t) => t.trader === stranger.toBase58()), []);
  assert.deepEqual(d.trades.find((t) => t.signature === "sigCreate"), {
    mint: M, signature: "sigCreate", event_index: "1", slot: "100", block_time: new Date((1_764_000_000 + 100) * 1000).toISOString(), venue: "curve", side: "buy", trader: dev.toBase58(),
    token_amount: "500", quote_amount: "539", price: "756097.560975609756", market_cap_after: "756097560975609", fee_protocol: "30", fee_creator: "9", fee_lp: "0", fee_block0: "0", fee_buyback: "0",
    tx_index: "1", fee_payer: FAKE_PAYER,
  });
  // every trade row carries its transaction's place in the block and its fee payer
  assert.deepEqual(
    d.trades.map((t) => [t.signature, t.slot, t.tx_index, t.fee_payer]).sort((x, y) => byText(x[0]!, y[0]!)).filter((t, i, all) => i === 0 || all[i - 1]![0] !== t[0]),
    [["sigAgain", "120", "1", FAKE_PAYER], ["sigBundle", "100", "2", a.toBase58()], ["sigCreate", "100", "1", FAKE_PAYER], ["sigGift", "103", "2", FAKE_PAYER], ["sigLate", "120", "0", FAKE_PAYER], ["sigSell", "103", "1", FAKE_PAYER], ["sigSnipe", "103", "0", feeWallet.toBase58()]],
  );
  const row = (wallet: PublicKey, bought: number, sold: number, buys: number, sells: number, firstBuy: [number, number, string] | null, more: Parameters<typeof facts>[0] = {}) => ({
    mint: M, wallet: wallet.toBase58(), bought: String(bought), sold: String(sold), buys: String(buys), sells: String(sells),
    first_buy_slot: firstBuy ? String(firstBuy[0]) : null, first_buy_offset: firstBuy ? String(firstBuy[1]) : null, first_buy_signature: firstBuy ? firstBuy[2] : null,
    ...facts(more),
  });
  const expected = [
    // its tip was not measured (the node gave no balances): NULL, never "0"
    row(dev, 500, 0, 1, 0, [100, 0, "sigCreate"], { first_buy_tx_index: "1", first_buy_fee_payer: FAKE_PAYER, first_buy_amount: "500" }),
    // the second buy, twenty slots on, adds to the total and leaves the first buy, its amount and its facts where they were
    row(a, 305, 100, 2, 1, [100, 0, "sigBundle"], { first_buy_tx_index: "2", first_buy_fee_payer: a.toBase58(), first_buy_amount: "300", first_buy_tip: "0", first_sell_slot: "103", last_sell_slot: "103" }),
    // its fee was paid by wallet a; a measured tip of nothing is "0"
    row(b, 200, 0, 1, 0, [100, 0, "sigBundle"], { first_buy_tx_index: "2", first_buy_fee_payer: a.toBase58(), first_buy_amount: "200", first_buy_tip: "0" }),
    row(sniper, 50, 0, 1, 0, [103, 3, "sigSnipe"], { first_buy_tx_index: "0", first_buy_fee_payer: feeWallet.toBase58(), first_buy_amount: "50", first_buy_tip: "7500" }),
    row(late, 70, 0, 1, 0, [120, 20, "sigLate"], { first_buy_tx_index: "0", first_buy_fee_payer: FAKE_PAYER, first_buy_amount: "70" }),
    // a wallet that only sold: its coins came some other way, and it has no first buy and none of a first buy's facts
    row(seller, 0, 10, 0, 1, null, { first_sell_slot: "103", last_sell_slot: "103" }),
  ].sort((x, y) => byText(x.wallet, y.wallet));
  assert.deepEqual(d.wallets, expected);

  // the figures of docs/SCANNER.md section 4, by the SDK's own functions over the stored rows
  const rows = d.wallets.map((w) => ({ wallet: w.wallet!, tokensBought: w.bought!, firstBuySlotOffset: w.first_buy_offset === null ? null : Number(w.first_buy_offset), firstBuySignature: w.first_buy_signature }));
  const figures = launchFigures(rows);
  assert.deepEqual(figures.launchSlot.map((r) => r.wallet), [dev, a, b].map((k) => k.toBase58()).sort(byText));
  assert.deepEqual(figures.sameTransaction.map((g) => [g.signature, g.wallets.map((r) => r.wallet)]), [["sigBundle", [a, b].map((k) => k.toBase58()).sort(byText)]]);
  assert.deepEqual(figures.snipers.map((r) => r.wallet), [sniper.toBase58()]);
  assert.deepEqual(topBuyers(rows).map((r) => r.wallet), [dev, a, b, late, sniper].map((k) => k.toBase58()));

  // ---- reading the same blocks twice changes nothing ----
  // 1. the slot is at or below the cursor: not applied at all
  const again: ScanSlot = { slot: 120, blockTime: 1_764_000_120, transactions: chain.blocks.get(120)!.transactions.map((t) => ({ signature: t.transaction.signatures[0]!, tx: { slot: 120, blockTime: 1_764_000_120, meta: t.meta, transaction: t.transaction } })) };
  const events = parseSlot(again);
  const plan = planSlot("blocks", again, events, await repo.lookupCoins(slotRefs(events).mints, []));
  assert.deepEqual(await repo.tx((t) => applySlot(t, plan)), { applied: false, coins: 0, trades: 0, wallets: 0 });
  assert.deepEqual(await repo.dump(), d);
  // 2. another source hands over the same transactions (its own cursor is behind): every row is already stored,
  //    so no wallet total moves and the coin's row is not touched
  await repo.startCursor("stream", 99);
  for (const slot of [100, 103, 120]) {
    const s: ScanSlot = { slot, blockTime: 1_764_000_000 + slot, transactions: chain.blocks.get(slot)!.transactions.filter((t) => !t.meta!.err && namesPump(t)).map((t) => ({ signature: t.transaction.signatures[0]!, tx: { slot, blockTime: 1_764_000_000 + slot, meta: t.meta, transaction: t.transaction } })) };
    const ev = parseSlot(s);
    const r = await repo.tx(async (t) => applySlot(t, planSlot("stream", s, ev, await repo.lookupCoins(slotRefs(ev).mints, []))));
    assert.deepEqual(r, { applied: true, coins: 0, trades: 0, wallets: 0 }, `slot ${slot} read again`);
  }
  assert.deepEqual(await repo.dump(), { ...d, cursors: { blocks: "120", stream: "120" } });
  // 3. the cursor is put back and a scanner with an empty memory walks the three blocks again
  await repo.forceCursor("blocks", 99);
  const reread = await scannerOn(repo, chain).scan();
  assert.deepEqual([reread.blocks, reread.coins, reread.trades, reread.wallets, reread.deliveredThrough], [3, 0, 0, 0, 120]);
  assert.deepEqual(await repo.dump(), { ...d, cursors: { blocks: "120", stream: "120" } });

  // a second creation event for a mint that has a row never rewrites it
  chain.add(130, [blockTx("sigCreate2", [createIx(mint, { name: "other", symbol: "OTH", creator: stranger, user: stranger })])]);
  const second = await scanner.scan();
  assert.deepEqual([second.blocks, second.coins, second.trades], [1, 0, 0]);
  assert.deepEqual((await repo.dump()).coins, d.coins);
}

const d0Row = (mint: string, trader: string): ScanTradeRow => ({ mint, signature: "loose", eventIndex: 0, slot: 110, blockTime: new Date(0), venue: "curve", side: "buy", trader, tokenAmount: 12n, quoteAmount: 1n, price: "1.000000000000", marketCapAfter: 1n, feeProtocol: 0n, feeCreator: 0n, feeLp: 0n, feeBlock0: 0n, feeBuyback: 0n, ...NO_TX, curveReserves: null });

/**
 * A slot read by one source, its trade rows pruned, then the same slot handed over by a second source with a cursor
 * of its own: the totals must not be added a second time. A slot below everything the first source read is new, and
 * is stored.
 */
async function prunedRereadScenario(repo: TestRepo): Promise<void> {
  const [mint, w1, w2] = [pk(), pk(), pk()];
  const chain = new FakeChain().add(10);
  const scanner = scannerOn(repo, chain);
  await scanner.scan(); // "blocks" starts after slot 10
  chain.add(11, [blockTx("rCreate", [createIx(mint)])]).add(12, [blockTx("rBuys", [buyIx(mint, w1, 4), buyIx(mint, w1, 6)])]);
  await scanner.scan();
  const before = await repo.dump();
  assert.deepEqual(walletOf(before, mint, w1), { mint: mint.toBase58(), wallet: w1.toBase58(), bought: "10", sold: "0", buys: "2", sells: "0", first_buy_slot: "12", first_buy_offset: "1", first_buy_signature: "rBuys", ...facts({ first_buy_tx_index: "0", first_buy_fee_payer: FAKE_PAYER, first_buy_amount: "10" }) }, "both buy rows of the first-buy transaction are in its amount");
  // the retention period passes: every trade row goes, the totals stay
  assert.equal(await repo.pruneTrades(new Date(Date.UTC(2100, 0, 1)), 100), 2);
  const pruned = await repo.dump();
  assert.deepEqual([pruned.trades.length, pruned.wallets], [0, before.wallets]);

  const slotOf = (n: number): ScanSlot => ({ slot: n, blockTime: 1_764_000_000 + n, transactions: chain.blocks.get(n)!.transactions.map((t) => ({ signature: t.transaction.signatures[0]!, tx: { slot: n, blockTime: 1_764_000_000 + n, meta: t.meta, transaction: t.transaction } })) });
  const apply = async (source: string, s: ScanSlot) => {
    const ev = parseSlot(s);
    return repo.tx(async (t) => applySlot(t, planSlot(source, s, ev, await repo.lookupCoins(slotRefs(ev).mints, []))));
  };
  // the same source: its own cursor refuses the slot
  assert.deepEqual(await apply("blocks", slotOf(12)), { applied: false, coins: 0, trades: 0, wallets: 0 });
  // a second source that started further back hands the same slots over: nothing is added, and its cursor moves on
  await repo.startCursor("stream", 5);
  assert.deepEqual(await apply("stream", slotOf(11)), { applied: true, coins: 0, trades: 0, wallets: 0 });
  assert.deepEqual(await apply("stream", slotOf(12)), { applied: true, coins: 0, trades: 0, wallets: 0 });
  const after = await repo.dump();
  assert.deepEqual([after.wallets, after.trades.length, after.coins, after.cursors], [before.wallets, 0, before.coins, { blocks: "12", stream: "12" }], "the totals were not added a second time, and no trade row came back");

  // a slot no source has read (below where both started) is new: an older coin's creation and first buy are stored
  const older = pk();
  await repo.startCursor("backfill", 2);
  const oldTx = blockTx("rOld", [createIx(older), buyIx(older, w2, 3)]);
  const old: ScanSlot = { slot: 4, blockTime: 1_764_000_004, transactions: [{ signature: "rOld", tx: { slot: 4, blockTime: 1_764_000_004, meta: oldTx.meta, transaction: oldTx.transaction } }] };
  assert.deepEqual(await apply("backfill", old), { applied: true, coins: 1, trades: 1, wallets: 1 });
  assert.deepEqual(walletOf(await repo.dump(), older, w2), { mint: older.toBase58(), wallet: w2.toBase58(), bought: "3", sold: "0", buys: "1", sells: "0", first_buy_slot: "4", first_buy_offset: "0", first_buy_signature: "rOld", ...facts({ first_buy_fee_payer: FAKE_PAYER, first_buy_amount: "3" }) }, "a source that does not say where a transaction sat stores no position: NULL, never 0");
  // and a slot above every cursor is stored once, by whichever source hands it over first
  chain.add(13, [blockTx("rNew", [buyIx(mint, w2, 7)])]);
  assert.deepEqual(await apply("stream", slotOf(13)), { applied: true, coins: 0, trades: 1, wallets: 1 });
  const last = await scanner.scan();
  assert.deepEqual([last.blocks, last.trades, last.wallets], [1, 0, 0]);
  assert.equal(walletOf(await repo.dump(), mint, w2)!.bought, "7");
}

/** A coin moves to its pool; trades in that pool find the coin, and trades in a pool with no coin row are counted and left out. */
async function poolScenario(repo: TestRepo): Promise<void> {
  const [mint, unlisted, w5, w6, w7, mover] = [pk(), pk(), pk(), pk(), pk(), pk()];
  const M = mint.toBase58();
  const pool = canonicalPoolPda(mint, WSOL_MINT);
  const strangerPool = pk();
  const chain = new FakeChain().add(99);
  const scanner = scannerOn(repo, chain);
  await scanner.scan();
  chain.add(100, [blockTx("pCreate", [createIx(mint)])]);
  chain.add(110, [
    // the move and the first pool trade in one transaction: the pool is known before the trade is given its coin
    blockTx("pMove", [
      eventIx("pump.json", "CompleteEvent", { user: mover, mint, bonding_curve: bondingCurvePda(mint) }),
      eventIx("pump_amm.json", "CreatePoolEvent", { index: 0, creator: pumpPoolAuthorityPda(mint), base_mint: mint, quote_mint: WSOL_MINT, pool, lp_mint: pk(), pool_base_amount: new BN(206), pool_quote_amount: new BN(85) }),
      eventIx("pump.json", "CompletePumpAmmMigrationEvent", { user: mover, mint, mint_amount: new BN(206), sol_amount: new BN(85), pool_migration_fee: new BN(3), bonding_curve: bondingCurvePda(mint), pool }),
      poolBuyIx(pool, w5, 10),
    ]),
    // a pool whose coin has no row (created before the scanner started, or never on the curve)
    blockTx("pStranger", [poolBuyIx(strangerPool, w6, 44)]),
    // a curve trade of a coin with no creation row (created before the scanner started): counted, and not stored
    blockTx("pUnlisted", [buyIx(unlisted, w7, 12)]),
  ]);
  const t1 = await scanner.scan();
  assert.deepEqual([t1.blocks, t1.coins, t1.trades, t1.wallets], [2, 1, 1, 1]);
  assert.deepEqual(t1.skips, { poolTradesWithoutCoin: 1, curveTradesWithoutCoin: 1, eventsWithoutCoin: 0, otherPools: 0, undecoded: 0 });

  // a scanner with an empty memory (a restart): the pool is found through scan_coins.pool
  chain.add(111, [
    blockTx("pSell", [poolSellIx(pool, w5, 10), eventIx("pump_amm.json", "BoostBuyAndBurnEvent", { pool, mint, base_amount_burned: new BN(5), quote_amount_in_used: new BN(90), real_quote_reserves_after: new BN(1_000), base_reserves_after: new BN(2_000) })]),
    blockTx("pStranger2", [poolSellIx(strangerPool, w6, 44)]),
    // another PumpSwap pool of the same coin is not the coin's pool
    blockTx("pSecondPool", [eventIx("pump_amm.json", "CreatePoolEvent", { index: 7, creator: w6, base_mint: mint, quote_mint: WSOL_MINT, pool: pk(), lp_mint: pk() })]),
  ]);
  const restarted = scannerOn(repo, chain);
  const t2 = await restarted.scan();
  assert.deepEqual([t2.blocks, t2.trades, t2.wallets], [1, 2, 1]);
  assert.deepEqual(t2.skips, { poolTradesWithoutCoin: 1, curveTradesWithoutCoin: 0, eventsWithoutCoin: 0, otherPools: 1, undecoded: 0 });
  assert.equal(restarted.report().totals.poolTradesWithoutCoin, 1);
  assert.equal(scanner.report().totals.poolTradesWithoutCoin, 1);

  const d = await repo.dump();
  const coin = d.coins.find((c) => c.mint === M)!;
  assert.deepEqual([coin.pool, coin.complete_slot, coin.last_trade_slot], [pool.toBase58(), "110", "111"]);
  assert.equal(d.coins.length, 1, "no coin row is made up for the pool or the coin the scanner never saw created");
  assert.deepEqual(
    d.trades.map((t) => [t.signature, t.event_index, t.mint, t.venue, t.side, t.trader, t.token_amount]).sort((x, y) => byText(`${x[0]}/${x[1]}`, `${y[0]}/${y[1]}`)),
    [
      ["pMove", "3", M, "pool", "buy", w5.toBase58(), "10"],
      ["pSell", "0", M, "pool", "sell", w5.toBase58(), "10"],
      ["pSell", "1", M, "pool", "boost", null, "5"],
    ],
    "nothing of the stranger pool is stored, and nothing of the coin the scanner never saw created",
  );
  assert.deepEqual(walletOf(d, mint, w5), { mint: M, wallet: w5.toBase58(), bought: "10", sold: "10", buys: "1", sells: "1", first_buy_slot: "110", first_buy_offset: "10", first_buy_signature: "pMove", ...facts({ first_buy_tx_index: "0", first_buy_fee_payer: FAKE_PAYER, first_buy_amount: "10", first_sell_slot: "111", last_sell_slot: "111" }) });
  // no wallet row for a coin with no row: nothing could list it, it would never be pruned, and its total would be partial
  assert.equal(walletOf(d, unlisted, w7), undefined);
  assert.equal(d.wallets.length, 1, "a boost burn has no trader and adds no wallet row");
  // were such a row ever folded, its wallet would still get no first buy: the first buy read is not known to be the first
  // ... and none of that transaction's facts (scan_wallets_first_buy_facts_check), though the row carried all of them
  const loose = walletDeltas([{ ...d0Row(unlisted.toBase58(), w7.toBase58()), txIndex: 3, feePayer: w7.toBase58(), tip: 0n }], new Map());
  assert.deepEqual([loose[0]!.bought, loose[0]!.firstBuySlot, loose[0]!.firstBuyOffset, loose[0]!.firstBuySignature], [12n, null, null, null]);
  assert.deepEqual([loose[0]!.firstBuyTxIndex, loose[0]!.firstBuyFeePayer, loose[0]!.firstBuyAmount, loose[0]!.firstBuyTip], [null, null, null, null]);
}

// ============================================================================================
// with the fake database
// ============================================================================================
test("a block with a creation and bundled buys ends as the right scan_coins and scan_wallets rows, and reading it twice changes nothing", async () => {
  await launchScenario(new MemScanRepo());
});

test("a pool trade finds its coin through the pool map; a pool with no coin row is skipped and counted, never guessed", async () => {
  const repo = new MemScanRepo();
  await poolScenario(repo);
  // the scanner asked the database only for what it did not remember
  assert.ok(repo.lookups.length > 0);
});

test("the scanner's memory of coins and pools is filled only from slots that were stored", async () => {
  const repo = new MemScanRepo();
  const mint = pk();
  const chain = new FakeChain().add(99);
  const scanner = scannerOn(repo, chain);
  await scanner.scan();
  chain.add(100, [blockTx("mCreate", [createIx(mint), buyIx(mint, pk(), 5)])]);
  repo.failNextTx = "connection terminated unexpectedly";
  assert.equal(await scanner.runTask("scan"), false, "a failed pass is recorded, not thrown");
  assert.match(scanner.status.scan.lastError ?? "", /connection terminated/);
  assert.deepEqual(await repo.dump(), { coins: [], trades: [], wallets: [], cursors: { blocks: "99" } }, "the slot's rows and its cursor move went back together");
  // the next pass reads the slot again and stores it: had the failed pass remembered the coin, the creation would be lost
  assert.equal(await scanner.runTask("scan"), true);
  const d = await repo.dump();
  assert.deepEqual([d.coins.length, d.trades.length, d.wallets.length, d.cursors.blocks], [1, 1, 1, "100"]);
  assert.equal(d.wallets[0]!.first_buy_offset, "0");
});

test("the block follower: commitment, the SDK's transaction version, skipped slots, and only transactions that name a pump.fun program", async () => {
  const chain = new FakeChain().add(10);
  const lookedUp = blockTx("viaLookup", [], { keys: [pk()], loaded: [PUMP_AMM_PROGRAM_ID] });
  chain.add(11, [blockTx("pump", []), blockTx("none", [], { keys: [pk()] }), lookedUp, blockTx("failed", [], { err: "x" })]);
  chain.add(15, []);
  assert.equal(namesPump(lookedUp), true, "a program loaded through a lookup table counts");
  const follower = new BlockFollower(chain.connection, { commitment: "finalized", concurrency: 2 });
  assert.equal(follower.name, "blocks");
  assert.equal(await follower.tip(), 15);
  assert.equal(follower.deliveredThrough(), null);
  const got: ScanSlot[] = [];
  const r = await follower.pump(10, async (s) => void got.push(s), { maxBlocks: 100, deadline: Date.now() + 60_000, stopping: () => false });
  assert.deepEqual(r, { blocks: 2, tip: 15, deliveredThrough: 15, stopped: null });
  assert.equal(follower.deliveredThrough(), 15);
  assert.deepEqual(got.map((s) => [s.slot, s.blockTime, s.transactions.map((t) => t.signature)]), [[11, 1_764_000_011, ["pump", "viaLookup"]], [15, 1_764_000_015, []]]);
  assert.deepEqual(got[0]!.transactions[0]!.tx.slot, 11);
  // the position in the block is counted over every transaction, the ones that are left out included: "none" is 1 and "failed" is 3
  assert.deepEqual(got[0]!.transactions.map((t) => t.tx.txIndex), [0, 2]);
  assert.deepEqual(chain.calls.getBlocks, [[11, 15, "finalized"]]);
  assert.deepEqual(chain.calls.getBlock, [11, 15], "slots 12 to 14 have no block and are not asked for");
  assert.deepEqual(chain.calls.configs[0], { commitment: "finalized", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION, transactionDetails: "full", rewards: false });
  assert.ok(chain.calls.getSlot.every((c) => c === "finalized"));
  // nothing new: no block is asked for
  const idle = await follower.pump(15, async () => assert.fail("nothing to deliver"), { maxBlocks: 100, deadline: Date.now() + 60_000, stopping: () => false });
  assert.deepEqual([idle.blocks, idle.deliveredThrough, idle.stopped], [0, 15, null]);
  assert.deepEqual(chain.calls.getBlock, [11, 15]);
  // a long stretch with no block at all is walked window by window, and the cursor only moves once a block is delivered
  const far = new FakeChain().add(5);
  far.add(5 + BLOCK_LIST_SPAN + 7, []);
  far.blocks.get(5 + BLOCK_LIST_SPAN + 7)!.parentSlot = 5;
  const f2 = new BlockFollower(far.connection, { commitment: "confirmed", concurrency: 1 });
  const r2 = await f2.pump(5, async () => {}, { maxBlocks: 10, deadline: Date.now() + 60_000, stopping: () => false });
  assert.deepEqual([r2.blocks, r2.deliveredThrough, r2.stopped], [1, 5 + BLOCK_LIST_SPAN + 7, null]);
  assert.deepEqual(far.calls.getBlocks.map(([from, to]) => [from, to]), [[6, 5 + BLOCK_LIST_SPAN], [6 + BLOCK_LIST_SPAN, 5 + BLOCK_LIST_SPAN + 7]]);
});

test("a missing block stops the pass without moving the cursor past it, and the next pass asks for it again", async () => {
  const repo = new MemScanRepo();
  const mint = pk();
  const chain = new FakeChain().add(99);
  const lines: string[] = [];
  // four blocks at once: the ones after the missing block were fetched too, and are still not stored
  const scanner = scannerOn(repo, chain, { blockConcurrency: 4 }, { lines });
  await scanner.scan();
  chain.add(100, [blockTx("a", [createIx(mint)])]).add(101, [blockTx("b", [buyIx(mint, pk(), 5)])]).add(102, [blockTx("c", [buyIx(mint, pk(), 6)])]).add(103, []);

  // 1. the node lists the block and does not hand it over
  chain.unserved.add(101);
  const t1 = await scanner.scan();
  assert.deepEqual([t1.blocks, t1.stopped, t1.stoppedAt, t1.deliveredThrough, t1.trades], [1, "missing_block", 101, 100, 0]);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "100" });
  assert.equal((await repo.dump()).trades.length, 0, "the block after the missing one was not stored ahead of it");
  assert.deepEqual([scanner.report().lastStop, scanner.report().stalledPasses, scanner.report().cursorSlot, scanner.report().behindSlots], ["missing_block", 1, 100, 3]);

  // 2. the node throws for it
  chain.unserved.clear();
  chain.failing.set(101, "failed to get confirmed block: Block not available for slot 101");
  const t2 = await scanner.scan();
  assert.deepEqual([t2.blocks, t2.stopped, t2.stoppedAt, t2.deliveredThrough], [0, "missing_block", 101, 100]);
  assert.match(t2.why ?? "", /Block not available/);
  assert.equal(scanner.report().stalledPasses, 2);

  // 3. the node leaves the block out of its list (it lags): the next block names it as its parent
  chain.failing.clear();
  chain.unlisted.add(101);
  const t3 = await scanner.scan();
  assert.deepEqual([t3.blocks, t3.stopped, t3.stoppedAt, t3.deliveredThrough], [0, "gap", 102, 100]);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "100" });

  // 4. a node that refuses the block as newer than this build reads is said loudly, and still nothing is skipped
  chain.unlisted.clear();
  chain.failing.set(101, "failed to get confirmed block: Transaction version (2) is not supported by the requesting client. Please try the request again with the following configuration parameter: \"maxSupportedTransactionVersion\": 2");
  const t4 = await scanner.scan();
  assert.deepEqual([t4.stopped, t4.unsupportedVersion, t4.deliveredThrough], ["missing_block", true, 100]);
  assert.ok(lines.some((l) => /ALERT: the node refused a block/.test(l)));

  // 5. served at last: read in order, nothing lost
  chain.failing.clear();
  const t5 = await scanner.scan();
  assert.deepEqual([t5.blocks, t5.stopped, t5.deliveredThrough, t5.trades], [3, null, 103, 2]);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "103" });
  assert.deepEqual([scanner.report().stalledPasses, scanner.report().behindSlots], [0, 0]);

  // a slot that never comes is an ALERT after enough passes, not a silent wait
  chain.add(104, []);
  chain.unserved.add(104);
  lines.length = 0;
  for (let i = 0; i < SCAN_STALL_ALERT_AFTER; i++) await scanner.scan();
  assert.equal(lines.filter((l) => /ALERT: the scanner cannot get past a slot/.test(l)).length, 1);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "103" });
});

test("the cap and the budget hold: a pass reads no more than its cap, stops when its time is up, and the next pass goes on from there", async () => {
  const repo = new MemScanRepo();
  const mint = pk();
  const chain = new FakeChain().add(99);
  const scanner = scannerOn(repo, chain, { maxBlocksPerTick: 3, blockConcurrency: 2 });
  await scanner.scan();
  chain.add(100, [blockTx("s100", [createIx(mint)])]);
  for (let slot = 101; slot <= 109; slot++) chain.add(slot, [blockTx(`s${slot}`, [buyIx(mint, pk(), slot)])]);
  const t1 = await scanner.scan();
  assert.deepEqual([t1.blocks, t1.stopped, t1.deliveredThrough, t1.tip], [3, "cap", 102, 109]);
  assert.deepEqual(chain.calls.getBlock, [100, 101, 102], "no block past the cap is even asked for");
  assert.deepEqual((await repo.dump()).cursors, { blocks: "102" });
  assert.equal(scanner.report().behindSlots, 7);
  const t2 = await scanner.scan();
  assert.deepEqual([t2.blocks, t2.stopped, t2.deliveredThrough], [3, "cap", 105]);

  // the time budget: the first blocks of a pass are always read, so a pass makes progress, and then it stops
  chain.delayMs = 5;
  const slow = scannerOn(repo, chain, { maxBlocksPerTick: 100, blockConcurrency: 1, budgetSecs: 0 });
  const t3 = await slow.scan();
  assert.deepEqual([t3.blocks, t3.stopped, t3.deliveredThrough], [1, "budget", 106]);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "106" });
  // with time to spare the rest is read, and every trade is there exactly once
  chain.delayMs = 0;
  const t4 = await scannerOn(repo, chain, { maxBlocksPerTick: 100 }).scan();
  assert.deepEqual([t4.blocks, t4.stopped, t4.deliveredThrough], [3, null, 109]);
  const d = await repo.dump();
  assert.deepEqual(d.trades.map((t) => t.slot).sort(), ["101", "102", "103", "104", "105", "106", "107", "108", "109"]);
  assert.equal(d.wallets.length, 9);

  // asked to stop: the pass ends before the next block
  chain.add(110, []).add(111, []);
  let stop = false;
  const f = new BlockFollower(chain.connection, { commitment: "confirmed", concurrency: 1 });
  const r = await f.pump(109, async () => void (stop = true), { maxBlocks: 100, deadline: Date.now() + 60_000, stopping: () => stop });
  assert.deepEqual([r.blocks, r.stopped, r.deliveredThrough], [1, "stopping", 110]);
});

test("slots with no pump.fun transaction cost no database transaction of their own; the cursor still passes them", async () => {
  const repo = new MemScanRepo();
  const chain = new FakeChain().add(99);
  const scanner = scannerOn(repo, chain);
  await scanner.scan();
  chain.add(100, []).add(101, [blockTx("vote", [], { keys: [pk()] })]).add(102, []);
  const before = repo.txs;
  const t = await scanner.scan();
  assert.deepEqual([t.blocks, t.transactions, t.deliveredThrough], [3, 0, 102]);
  assert.equal(repo.txs - before, 1, "one cursor move for the whole run of empty slots");
  assert.deepEqual((await repo.dump()).cursors, { blocks: "102" });
  // an empty run followed by a slot with a trade: that slot's own transaction moves the cursor past all of them
  const mint = pk();
  chain.add(103, []).add(104, [blockTx("t", [buyIx(mint, pk(), 1)])]);
  const mid = repo.txs;
  await scanner.scan();
  assert.equal(repo.txs - mid, 1);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "104" });
});

test("a database that cannot be written means nothing is read either", async () => {
  const repo = new MemScanRepo();
  repo.writable = false;
  const chain = new FakeChain().add(99).add(100, []);
  const scanner = scannerOn(repo, chain, {}, { connection: { getProgramAccounts: async () => assert.fail("no read without somewhere to write") } });
  for (const task of ["scan", "scanHolders", "scanPrune"] as const) assert.equal(await scanner.runTask(task), true);
  assert.deepEqual([chain.calls.getSlot.length, chain.calls.getBlock.length, repo.txs, repo.pruned.length], [0, 0, 0, 0]);
});

test("a slot another source has read is not added to the wallet totals again after its trade rows were pruned", async () => {
  await prunedRereadScenario(new MemScanRepo());
});

test("an event that does not decode holds the scanner at its slot with an ALERT: nothing of the slot is stored and nothing is lost", async () => {
  const repo = new MemScanRepo();
  const [mint, lost, w] = [pk(), pk(), pk()];
  const chain = new FakeChain().add(99);
  const lines: string[] = [];
  const scanner = scannerOn(repo, chain, {}, { lines });
  await scanner.scan();
  chain.add(100, [blockTx("uCreate", [createIx(mint)])]);
  // a creation in a layout this build does not read, beside a trade that reads fine, and a later slot
  chain.add(101, [blockTx("uBuy", [buyIx(mint, w, 5)]), blockTx("uCut", [cutIx("pump.json", "CreateEvent"), buyIx(lost, w, 9)])]);
  chain.add(102, [blockTx("uLater", [buyIx(mint, w, 6)])]);
  const plan101 = (() => {
    const s: ScanSlot = { slot: 101, blockTime: null, transactions: chain.blocks.get(101)!.transactions.map((t) => ({ signature: t.transaction.signatures[0]!, tx: { slot: 101, blockTime: null, meta: t.meta, transaction: t.transaction } })) };
    return planSlot("blocks", s, parseSlot(s), [{ mint: mint.toBase58(), createdSlot: 100, pool: null }]);
  })();
  assert.deepEqual(plan101.undecoded, [{ signature: "uCut", eventIndex: 0, event: "CreateEvent" }]);

  const t1 = await scanner.scan();
  assert.deepEqual([t1.blocks, t1.stopped, t1.stoppedAt, t1.deliveredThrough, t1.coins, t1.trades, t1.skips.undecoded], [1, "undecoded", 101, 100, 1, 0, 1]);
  const held = await repo.dump();
  assert.deepEqual([held.cursors, held.trades.length, held.wallets.length], [{ blocks: "100" }, 0, 0], "the cursor did not pass the slot, and its readable trade was not stored ahead of the rest");
  assert.deepEqual([scanner.report().lastStop, scanner.report().undecodedSlot, scanner.report().stalledPasses, scanner.report().cursorSlot, scanner.report().totals.undecoded], ["undecoded", 101, 1, 100, 1]);
  const alerts = () => lines.filter((l) => /ALERT: a pump\.fun event did not decode/.test(l));
  assert.equal(alerts().length, 1, "said at error level on the first pass");
  assert.match(alerts()[0]!, /"level":"error"/);
  assert.match(alerts()[0]!, /"signature":"uCut","eventIndex":0,"event":"CreateEvent"/, "the log names the event, so the slot can be looked at");
  // it is a pass that ended, not a task that failed, and it is not counted twice
  assert.equal(await scanner.runTask("scan"), true);
  assert.deepEqual([scanner.report().stalledPasses, scanner.report().totals.undecoded, (await repo.dump()).cursors.blocks], [2, 1, "100"]);
  for (let i = 2; i < SCAN_STALL_ALERT_AFTER; i++) await scanner.scan();
  assert.equal(alerts().length, 2, "and again every few passes while it lasts");
  // a plan with such an event is refused by the write itself, whoever calls it
  await assert.rejects(repo.tx((t) => applySlot(t, plan101)), /did not decode/);
  assert.equal((await repo.dump()).cursors.blocks, "100");

  // the build learns the layout (here: the node hands the event over readable): the slot is read whole, then the next
  chain.blocks.get(101)!.transactions[1] = blockTx("uCut", [createIx(lost), buyIx(lost, w, 9)]);
  const t2 = await scanner.scan();
  assert.deepEqual([t2.blocks, t2.stopped, t2.deliveredThrough, t2.coins, t2.trades], [2, null, 102, 1, 3]);
  assert.deepEqual([scanner.report().lastStop, scanner.report().undecodedSlot, scanner.report().stalledPasses], [null, null, 0]);
  const d = await repo.dump();
  assert.deepEqual(d.coins.map((c) => c.mint).sort(), [mint, lost].map((k) => k.toBase58()).sort(), "the coin whose creation did not decode has its row");
  assert.equal(walletOf(d, lost, w)!.first_buy_offset, "0");
  assert.equal(walletOf(d, mint, w)!.bought, "11");

  // a trade or a pool creation that does not decode holds the slot the same way
  chain.add(103, [blockTx("uTrade", [cutIx("pump.json", "TradeEvent")])]).add(104, [blockTx("uPool", [cutIx("pump_amm.json", "CreatePoolEvent")])]);
  const t3 = await scanner.scan();
  assert.deepEqual([t3.stopped, t3.stoppedAt], ["undecoded", 103]);
  chain.blocks.get(103)!.transactions = [];
  const t4 = await scanner.scan();
  assert.deepEqual([t4.blocks, t4.stopped, t4.stoppedAt, t4.deliveredThrough], [1, "undecoded", 104, 103]);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "103" }, "the empty slot before it was passed");
});

test("a pump.fun transaction the node returns without its metadata or its inner instructions stops the pass at its block", async () => {
  const repo = new MemScanRepo();
  const mint = pk();
  const chain = new FakeChain().add(99);
  const lines: string[] = [];
  const scanner = scannerOn(repo, chain, {}, { lines });
  await scanner.scan();
  const bare = (t: BlockTx, meta: unknown): BlockTx => ({ ...t, meta } as unknown as BlockTx);
  const good = blockTx("mBuy", [createIx(mint), buyIx(mint, pk(), 5)]);
  // what "unreadable" is, and is not
  assert.equal(unreadable(good), null);
  assert.match(unreadable(bare(good, null)) ?? "", /without its metadata/);
  assert.match(unreadable(bare(good, { ...good.meta, innerInstructions: null })) ?? "", /without its inner instructions/);
  assert.match(unreadable(bare(good, { ...good.meta, innerInstructions: undefined })) ?? "", /without its inner instructions/);
  assert.equal(unreadable(bare(good, { ...good.meta, err: "x", innerInstructions: null })), null, "a failed transaction emitted nothing, with or without the list");
  const vote = blockTx("vote", [], { keys: [pk()] });
  assert.equal(unreadable(bare(vote, null)), null, "a transaction that cannot name pump.fun does not matter");
  assert.equal(unreadable(bare(vote, { ...vote.meta, innerInstructions: null })), null);
  const viaTable = { ...bare(vote, null), transaction: { ...vote.transaction, message: { ...vote.transaction.message, addressTableLookups: [{}] } } } as unknown as BlockTx;
  assert.match(unreadable(viaTable) ?? "", /without its metadata/, "with a lookup table and no metadata, what it names is not known");

  chain.add(100, [bare(vote, null), bare(good, null)]).add(101, []);
  const t1 = await scanner.scan();
  assert.deepEqual([t1.blocks, t1.stopped, t1.stoppedAt, t1.deliveredThrough], [0, "no_metadata", 100, 99]);
  assert.match(t1.why ?? "", /without its metadata/);
  chain.blocks.get(100)!.transactions[1] = bare(good, { ...good.meta, innerInstructions: null });
  const t2 = await scanner.scan();
  assert.deepEqual([t2.blocks, t2.stopped, t2.stoppedAt, t2.deliveredThrough], [0, "no_metadata", 100, 99]);
  assert.deepEqual(await repo.dump(), { coins: [], trades: [], wallets: [], cursors: { blocks: "99" } }, "the slot does not count as read");
  assert.deepEqual([scanner.report().lastStop, scanner.report().stalledPasses], ["no_metadata", 2]);
  assert.ok(lines.some((l) => /returned without its metadata/.test(l)));
  // the node answers in full: the same block is read, nothing was lost
  chain.blocks.get(100)!.transactions[1] = good;
  const t3 = await scanner.scan();
  assert.deepEqual([t3.blocks, t3.stopped, t3.coins, t3.trades, t3.deliveredThrough], [2, null, 1, 1, 101]);
});

test("a block that does not follow the last block read, and a newest slot below the cursor, stop the pass and are said", async () => {
  // 1. the block read at the cursor's slot was dropped by the cluster: the next block names an older parent
  const repo = new MemScanRepo();
  const mint = pk();
  const chain = new FakeChain().add(99);
  const lines: string[] = [];
  const scanner = scannerOn(repo, chain, {}, { lines });
  await scanner.scan();
  chain.add(100, [blockTx("fCreate", [createIx(mint), buyIx(mint, pk(), 5)])]);
  await scanner.scan();
  chain.add(101, [blockTx("fNext", [buyIx(mint, pk(), 6)])]);
  chain.blocks.get(101)!.parentSlot = 99;
  const t1 = await scanner.scan();
  assert.deepEqual([t1.blocks, t1.stopped, t1.stoppedAt, t1.deliveredThrough, t1.trades], [0, "fork", 101, 100, 0]);
  assert.match(t1.why ?? "", /names slot 99 as its parent, not slot 100/);
  assert.deepEqual((await repo.dump()).cursors, { blocks: "100" });
  assert.deepEqual([scanner.report().lastStop, scanner.report().stalledPasses], ["fork", 1]);
  assert.equal(lines.filter((l) => /ALERT: the next block does not follow the last block the scanner read/.test(l)).length, 1);
  // between two blocks of one pass as well: the second one must name the first
  const two = new FakeChain().add(10).add(11, []).add(12, []);
  two.blocks.get(12)!.parentSlot = 10;
  const r = await new BlockFollower(two.connection, { commitment: "confirmed", concurrency: 4 }).pump(10, async () => {}, { maxBlocks: 100, deadline: Date.now() + 60_000, stopping: () => false });
  assert.deepEqual([r.blocks, r.stopped, r.stoppedAt, r.deliveredThrough], [1, "fork", 12, 11]);

  // 2. a ledger that was reset (a local validator started fresh): the newest slot is below the cursor
  const fresh = new FakeChain().add(3, [blockTx("fresh", [createIx(pk())])]);
  const repo2 = new MemScanRepo();
  await repo2.startCursor("blocks", 5_000);
  const lines2: string[] = [];
  const s2 = scannerOn(repo2, fresh, {}, { lines: lines2 });
  const t2 = await s2.scan();
  assert.deepEqual([t2.blocks, t2.stopped, t2.stoppedAt, t2.tip, t2.deliveredThrough], [0, "tip_below_cursor", 5_000, 3, 5_000]);
  assert.deepEqual([fresh.calls.getBlocks.length, fresh.calls.getBlock.length], [0, 0], "nothing is asked for");
  assert.deepEqual([s2.report().lastStop, s2.report().stalledPasses], ["tip_below_cursor", 1]);
  assert.ok(lines2.some((l) => /newest slot is below the last slot the scanner read/.test(l)));
  for (let i = 1; i < SCAN_STALL_ALERT_AFTER; i++) await s2.scan();
  assert.equal(lines2.filter((l) => /ALERT: the scanner cannot get past a slot/.test(l)).length, 1, "a wait that does not end becomes an ALERT");
  // a newest slot AT the cursor is the ordinary idle pass
  const idle = await new BlockFollower(fresh.connection, { commitment: "confirmed", concurrency: 1 }).pump(3, async () => assert.fail("nothing to deliver"), { maxBlocks: 10, deadline: Date.now() + 60_000, stopping: () => false });
  assert.deepEqual([idle.blocks, idle.stopped], [0, null]);
});

test("the holders queue starves no coin: coins that trade on every pass do not keep a quiet coin from being measured", async () => {
  const repo = new MemScanRepo();
  const hot = [pk(), pk(), pk()];
  const calm = pk();
  hot.forEach((m, i) => memCoin(repo, m, 1_000 + i));
  memCoin(repo, calm, 500); // traded a few times, then went quiet
  const node = holdersNode(new Map(), new Map());
  let now = 1_800_000_000;
  const scanner = scannerOn(repo, new FakeChain(), { holdersMaxCoinsPerTick: 2 }, { connection: node.connection, now: () => now });
  const picked: string[][] = [];
  for (let pass = 0; pass < 4; pass++) {
    const from = node.calls.programAccounts.length;
    node.state.slot = 2_000 + pass * 100;
    assert.deepEqual(await scanner.scanHolders(), { picked: 2, written: 2, failed: 0, outOfBudget: false });
    picked.push(node.calls.programAccounts.slice(from).map((c) => c.mint));
    // every hot coin trades again before the next pass, so each is due again at once
    hot.forEach((m, i) => (repo.s.coins.get(m.toBase58())!.lastTradeSlot = 2_050 + pass * 100 + i));
    now += 30;
  }
  const [h0, h1, h2] = hot.map((m) => m.toBase58());
  assert.deepEqual(picked, [
    [h2, h1], // none has a snapshot: the newest trade first
    [h0, calm.toBase58()], // the two with no snapshot, before the two that were just measured
    [h2, h1], // then the oldest snapshots
    [h0, h2], // the calm coin is not due again; the hot ones take turns
  ]);
  assert.equal(repo.s.holders.get(calm.toBase58())!.slot, 2_100, "the quiet coin has its snapshot");
});

// ---- holders snapshots ---------------------------------------------------------------------------
interface TokenAccount {
  owner: PublicKey;
  amount: bigint;
}
function holdersNode(accounts: Map<string, TokenAccount[]>, supply: Map<string, bigint>) {
  const calls = { programAccounts: [] as { program: string; mint: string; filters: number; dataSize: number | null }[], accountInfo: [] as string[] };
  const state = { fail: new Set<string>(), mintOwner: new Map<string, PublicKey>(), delayMs: 0, slot: 7_777 };
  const connection = {
    getProgramAccounts: async (program: PublicKey, cfg: { filters: ({ memcmp?: { bytes: string }; dataSize?: number })[] }) => {
      const mint = cfg.filters[0]!.memcmp!.bytes;
      calls.programAccounts.push({ program: program.toBase58(), mint, filters: cfg.filters.length, dataSize: cfg.filters.find((f) => f.dataSize !== undefined)?.dataSize ?? null });
      if (state.delayMs > 0) await new Promise((r) => setTimeout(r, state.delayMs));
      if (state.fail.has(mint)) throw new Error("429 from the node");
      return {
        context: { slot: state.slot },
        value: (accounts.get(mint) ?? []).map((r) => {
          const data = Buffer.alloc(40);
          r.owner.toBuffer().copy(data, 0);
          data.writeBigUInt64LE(r.amount, 32);
          return { pubkey: pk(), account: { data } };
        }),
      };
    },
    getTokenSupply: async (mint: PublicKey) => ({ context: { slot: state.slot }, value: { amount: (supply.get(mint.toBase58()) ?? 0n).toString(), decimals: 6 } }),
    getAccountInfo: async (key: PublicKey) => {
      calls.accountInfo.push(key.toBase58());
      const owner = state.mintOwner.get(key.toBase58());
      return owner ? { owner, data: Buffer.alloc(0), executable: false, lamports: 1 } : null;
    },
  };
  return { connection: connection as unknown as Connection, calls, state };
}
function memCoin(repo: MemScanRepo, mint: PublicKey, lastTradeSlot: number | null, over: Partial<MemCoin> = {}): void {
  repo.s.coins.set(mint.toBase58(), {
    mint: mint.toBase58(), name: "", symbol: "", uri: "", creator: pk().toBase58(), bondingCurve: bondingCurvePda(mint).toBase58(), tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58(), quoteMint: WSOL_MINT.toBase58(),
    createdSlot: 100, createdAt: new Date(0), createdSignature: "sig", creatorSender: null, createdTxIndex: null, virtualTokenReserves: null, virtualQuoteReserves: null, realTokenReserves: null, reservesSlot: null, completeSlot: null, pool: null, lastTradeSlot, ...over,
  });
}

test("the holders task picks coins that traded since their last snapshot, most recently traded first, and writes the snapshot", async () => {
  const repo = new MemScanRepo();
  const [busy, quiet1, fresh, never, classic, unnamed] = [pk(), pk(), pk(), pk(), pk(), pk()];
  const usdcPool = pk();
  memCoin(repo, busy, 900, { pool: usdcPool.toBase58() });
  memCoin(repo, quiet1, 500);
  memCoin(repo, fresh, 800);
  memCoin(repo, never, null); // no trade read: never picked
  memCoin(repo, classic, 700, { tokenProgram: TOKEN_PROGRAM_ID.toBase58() });
  memCoin(repo, unnamed, 600, { tokenProgram: "" });
  // a snapshot newer than the coin's last trade: not due
  repo.s.holders.set(fresh.toBase58(), { mint: fresh.toBase58(), slot: 800, takenAt: new Date(0), supply: 1n, holders: 0, top: [], labelled: [], ...NO_EARLY });
  // a snapshot older than the coin's last trade: due
  repo.s.holders.set(quiet1.toBase58(), { mint: quiet1.toBase58(), slot: 499, takenAt: new Date(0), supply: 1n, holders: 3, top: [], labelled: [], ...NO_EARLY });

  const [h1, h2, h3] = [pk(), pk(), pk()];
  const accounts = new Map<string, TokenAccount[]>([
    [busy.toBase58(), [
      { owner: h1, amount: 40n },
      { owner: h1, amount: 60n }, // two accounts of one wallet are one holder
      { owner: h2, amount: 100n }, // a tie: by address
      { owner: h3, amount: 7n },
      { owner: pk(), amount: 0n }, // an empty account is not a holder
      { owner: bondingCurvePda(busy), amount: 5_000n },
      { owner: usdcPool, amount: 9_000n }, // the pool the coin's move named, not the wrapped SOL one
      { owner: new PublicKey(BURN_ADDRESSES[0]!), amount: 77n },
    ]],
    [classic.toBase58(), [{ owner: h3, amount: 5n }]],
    [unnamed.toBase58(), [{ owner: h2, amount: 9n }]],
  ]);
  const node = holdersNode(accounts, new Map([[busy.toBase58(), 1_000_000n]]));
  node.state.mintOwner.set(unnamed.toBase58(), TOKEN_PROGRAM_ID);
  let now = 1_800_000_000;
  const scanner = scannerOn(repo, new FakeChain(), { holdersMaxCoinsPerTick: 2 }, { connection: node.connection, now: () => now });

  // the cap: two coins, the two most recently traded that are due (900 and 700; 800 has a fresh snapshot)
  assert.deepEqual(await scanner.scanHolders(), { picked: 2, written: 2, failed: 0, outOfBudget: false });
  assert.deepEqual(node.calls.programAccounts.map((c) => c.mint), [busy.toBase58(), classic.toBase58()]);
  const saved = repo.s.holders.get(busy.toBase58())!;
  assert.deepEqual({ ...saved, takenAt: saved.takenAt.getTime() }, {
    mint: busy.toBase58(), slot: 7_777, takenAt: 1_800_000_000_000, supply: 1_000_000n, holders: 3,
    top: [h1, h2].map((k) => k.toBase58()).sort(byText).map((wallet) => ({ wallet, amount: "100" })).concat([{ wallet: h3.toBase58(), amount: "7" }]),
    labelled: [], // wallet_labels ships empty: no labelled wallet, and never a made-up one
    // no source has read through this coin's first slots (the fake has no cursor): not measured, and never an empty list
    early: null, earlyCapped: false,
  });
  // each coin is read on its own token program; the classic program is asked with its account size
  assert.deepEqual(node.calls.programAccounts.map((c) => [c.program, c.filters, c.dataSize]), [[TOKEN_2022_PROGRAM_ID.toBase58(), 1, null], [TOKEN_PROGRAM_ID.toBase58(), 2, 165]]);
  assert.equal(repo.s.holders.get(classic.toBase58())!.holders, 1);

  // the next pass goes on down the list; a coin whose creation named no token program has its mint's owner read
  now += 30;
  assert.deepEqual(await scanner.scanHolders(), { picked: 2, written: 2, failed: 0, outOfBudget: false });
  assert.deepEqual(node.calls.programAccounts.slice(2).map((c) => [c.mint, c.program]), [[unnamed.toBase58(), TOKEN_PROGRAM_ID.toBase58()], [quiet1.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]]);
  assert.deepEqual(node.calls.accountInfo, [unnamed.toBase58()]);
  assert.equal(repo.s.holders.get(quiet1.toBase58())!.slot, 7_777, "the old snapshot was overwritten");
  // nothing traded since: nothing is read
  const reads = node.calls.programAccounts.length;
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false });
  assert.equal(node.calls.programAccounts.length, reads);
  assert.equal(repo.s.holders.has(never.toBase58()), false);
  assert.equal(scanner.report().totals.holdersSnapshots, 4);

  // a new trade makes a coin due again; a coin whose read fails waits, and does not keep the others from being read
  repo.s.coins.get(busy.toBase58())!.lastTradeSlot = 9_000;
  repo.s.coins.get(classic.toBase58())!.lastTradeSlot = 8_000;
  node.state.slot = 9_500;
  node.state.fail.add(busy.toBase58());
  assert.deepEqual(await scanner.scanHolders(), { picked: 2, written: 1, failed: 1, outOfBudget: false });
  assert.equal(repo.s.holders.get(busy.toBase58())!.slot, 7_777, "the stored snapshot stays when a read fails");
  const after = node.calls.programAccounts.length;
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false }, "the failed coin is left alone for a while");
  assert.equal(node.calls.programAccounts.length, after);
  now += SCAN_HOLDERS_FAILED_PAUSE_SECS;
  node.state.fail.clear();
  assert.deepEqual(await scanner.scanHolders(), { picked: 1, written: 1, failed: 0, outOfBudget: false });

  // a mint that is not owned by a token program is refused, never snapshotted
  const odd = pk();
  memCoin(repo, odd, 9_999, { tokenProgram: "" });
  node.state.mintOwner.set(odd.toBase58(), pk());
  assert.deepEqual(await scanner.scanHolders(), { picked: 1, written: 0, failed: 1, outOfBudget: false });
  assert.equal(repo.s.holders.has(odd.toBase58()), false);
});

test("the holders task keeps to its time budget, and the keeper's own snapshot call is what it was", async () => {
  const repo = new MemScanRepo();
  const mints = [pk(), pk(), pk()];
  mints.forEach((m, i) => memCoin(repo, m, 100 + i));
  const node = holdersNode(new Map(), new Map());
  node.state.delayMs = 5;
  const r = await scanHolders({ connection: node.connection, repo, log: quiet, maxCoinsPerTick: 3, deadline: Date.now(), stopping: () => false, now: () => 1, paused: new Map() });
  assert.deepEqual(r, { picked: 3, written: 1, failed: 0, outOfBudget: true }, "one coin is always read; the rest wait");
  // an existing caller (no token program named) still asks Token-2022 with the one filter it always sent
  const before = node.calls.programAccounts.length;
  await fetchTokenAccounts(node.connection, mints[0]!);
  assert.deepEqual(node.calls.programAccounts.slice(before).map((c) => [c.program, c.filters, c.dataSize]), [[TOKEN_2022_PROGRAM_ID.toBase58(), 1, null]]);
});

// ---- pruning -------------------------------------------------------------------------------------
test("pruning is bounded: one batch per pass, oldest first, only rows past the retention period, and scan_wallets is untouched", async () => {
  const repo = new MemScanRepo();
  const NOW = 1_800_000_000;
  const day = 86_400;
  const trade = (signature: string, ageDays: number): ScanTradeRow => ({ mint: "M", signature, eventIndex: 0, slot: 1, blockTime: new Date((NOW - ageDays * day) * 1000), venue: "curve", side: "buy", trader: "W", tokenAmount: 1n, quoteAmount: 1n, price: "1.000000000000", marketCapAfter: 1n, feeProtocol: 0n, feeCreator: 0n, feeLp: 0n, feeBlock0: 0n, feeBuyback: 0n, ...NO_TX, curveReserves: null });
  for (const [sig, age] of [["d30", 30], ["d20", 20], ["d10", 10], ["d8", 8], ["d6", 6], ["d1", 1]] as const) repo.s.trades.set(`${sig}/0`, trade(sig, age));
  repo.s.wallets.set("M W", { mint: "M", wallet: "W", bought: 6n, sold: 0n, buys: 6, sells: 0, firstBuySlot: 1, firstBuyOffset: 0, firstBuySignature: "d30", ...NO_FACTS });
  const scanner = scannerOn(repo, new FakeChain(), { tradeDays: 7, pruneBatch: 3 }, { now: () => NOW });
  assert.equal(await scanner.scanPrune(), 3);
  assert.deepEqual(repo.pruned, [{ before: new Date((NOW - 7 * day) * 1000), limit: 3 }]);
  assert.deepEqual([...repo.s.trades.keys()].sort(), ["d1/0", "d6/0", "d8/0"], "the three oldest went; one more is past the period and waits for the next pass");
  assert.equal(await scanner.scanPrune(), 1);
  assert.equal(await scanner.scanPrune(), 0);
  assert.deepEqual([...repo.s.trades.keys()].sort(), ["d1/0", "d6/0"]);
  assert.deepEqual(repo.s.wallets.get("M W"), { mint: "M", wallet: "W", bought: 6n, sold: 0n, buys: 6, sells: 0, firstBuySlot: 1, firstBuyOffset: 0, firstBuySignature: "d30", ...NO_FACTS });
  assert.equal(scanner.report().totals.prunedTrades, 4);
});

// ============================================================================================
// the SQL, against a real PostgreSQL (when TEST_DATABASE_URL is set)
// ============================================================================================
const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)";
const dbDir = path.resolve(here, "../../../packages/db");
async function withDb(fn: (db: pg.Pool) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `keeper_scanner_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: u.toString(), max: 3 });
  try {
    await pool.query(fs.readFileSync(path.join(dbDir, "schema.sql"), "utf8"));
    for (const f of fs.readdirSync(path.join(dbDir, "migrations")).filter((x) => x.endsWith(".sql")).sort()) await pool.query(fs.readFileSync(path.join(dbDir, "migrations", f), "utf8"));
    await fn(pool);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}
/** PgScanRepo with what the scenarios read back: every column the scanner writes, as text, in the fake's order. */
class PgTestRepo extends PgScanRepo implements TestRepo {
  txs = 0;
  /** The scenarios run as a scanner on a local validator that has claimed the tables; a test of the claim itself passes null. */
  constructor(
    private readonly db: pg.Pool,
    cluster: ScanCluster | null = "localnet",
  ) {
    super(db as unknown as PoolLike, cluster);
  }
  override async tx<T>(fn: (t: ScanTx) => Promise<T>): Promise<T> {
    this.txs += 1;
    return super.tx(fn);
  }
  forceCursor = async (source: string, slot: number) => void (await this.db.query("UPDATE scan_cursors SET slot = $2 WHERE source = $1", [source, slot]));
  lookupRows = async (): Promise<LookupRows> => ({
    funders: (await this.db.query(`SELECT address, extract(epoch FROM checked_at)::bigint::text AS at, found, funder, funder_name, funder_type, funded_slot::text, funded_signature, funder_words_held FROM scan_funders ORDER BY address COLLATE "C"`)).rows,
    values: (await this.db.query(`SELECT address, extract(epoch FROM checked_at)::bigint::text AS at, found, total_usd::text, complete FROM scan_wallet_values ORDER BY address COLLATE "C"`)).rows,
  });
  priceRows = async (): Promise<PriceRow[]> =>
    (
      await this.db.query(
        `SELECT quote_mint, price::text, conf::text, expo::text, extract(epoch FROM publish_time)::bigint::text AS publish_time, posted_slot::text, read_slot::text,
                extract(epoch FROM read_at)::bigint::text AS read_at, account, feed_id, cluster, source
         FROM scan_quote_prices ORDER BY quote_mint COLLATE "C"`,
      )
    ).rows;
  async dump(): Promise<Dump> {
    const iso = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;
    const coins = await this.db.query(
      `SELECT mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot::text, ${iso("created_at")}, created_signature, complete_slot::text, pool, last_trade_slot::text,
              virtual_token_reserves::text, virtual_quote_reserves::text, real_token_reserves::text, real_quote_reserves::text, reserves_slot::text,
              creator_sender, created_tx_index::text
       FROM scan_coins ORDER BY mint COLLATE "C"`,
    );
    const trades = await this.db.query(
      `SELECT mint, signature, event_index::text, slot::text, ${iso("block_time")}, venue, side, trader, token_amount::text, quote_amount::text, price::text, market_cap_after::text,
              fee_protocol::text, fee_creator::text, fee_lp::text, fee_block0::text, fee_buyback::text, tx_index::text, fee_payer
       FROM scan_trades ORDER BY (signature || '/' || event_index) COLLATE "C"`,
    );
    const wallets = await this.db.query(
      `SELECT mint, wallet, bought::text, sold::text, buys::text, sells::text, first_buy_slot::text, first_buy_offset::text, first_buy_signature,
              first_buy_tx_index::text, first_buy_fee_payer, first_buy_amount::text, first_buy_tip::text, first_sell_slot::text, last_sell_slot::text
       FROM scan_wallets ORDER BY mint COLLATE "C", wallet COLLATE "C"`,
    );
    const cursors = await this.db.query("SELECT source, slot::text FROM scan_cursors");
    return { coins: coins.rows, trades: trades.rows, wallets: wallets.rows, cursors: Object.fromEntries(cursors.rows.map((r) => [r.source, r.slot])) };
  }
}

test("SQL: the launch scenario stores the same rows in PostgreSQL, and reading it twice changes nothing", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    await repo.ping();
    await launchScenario(repo);
    // the site's own query over what the scenario stored (packages/db/migrations/README.md): the largest buyers, with no label rows
    const top = await db.query(
      `SELECT w.wallet, w.bought::text, l.display_name FROM scan_wallets w LEFT JOIN wallet_labels l ON l.address = w.wallet AND l.kind = $1 AND l.removed_at IS NULL
       WHERE w.buys > 0 ORDER BY w.bought DESC, w.wallet LIMIT 100`,
      ["kol"],
    );
    assert.deepEqual(top.rows.map((r) => [r.bought, r.display_name]), [["500", null], ["305", null], ["200", null], ["70", null], ["50", null]]);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM scan_trades")).rows[0].n, 8);
  });
});

test("SQL: a coin's row is not touched by a re-read (updated_at stays), and a failed slot leaves nothing behind", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    const mint = pk();
    const chain = new FakeChain().add(99);
    const scanner = scannerOn(repo, chain);
    await scanner.scan();
    chain.add(100, [blockTx("uCreate", [createIx(mint), buyIx(mint, pk(), 5)])]);
    await scanner.scan();
    const stamp = async () => (await db.query("SELECT updated_at::text AS u FROM scan_coins")).rows[0].u as string;
    const first = await stamp();
    await new Promise((r) => setTimeout(r, 20));
    await repo.forceCursor("blocks", 99);
    const again = await scannerOn(repo, chain).scan();
    assert.deepEqual([again.blocks, again.coins, again.trades, again.wallets], [1, 0, 0, 0]);
    assert.equal(await stamp(), first);

    // a slot whose last statement fails rolls back whole: its coin, its trades, its wallet rows and its cursor move
    const other = pk();
    chain.add(101, [blockTx("uFail", [createIx(other), buyIx(other, pk(), 7)])]);
    const before = await repo.dump();
    const s: ScanSlot = { slot: 101, blockTime: 1_764_000_101, transactions: chain.blocks.get(101)!.transactions.map((t) => ({ signature: t.transaction.signatures[0]!, tx: { slot: 101, blockTime: 1_764_000_101, meta: t.meta, transaction: t.transaction } })) };
    const plan = planSlot("blocks", s, parseSlot(s), []);
    await assert.rejects(
      repo.tx(async (t) => {
        await applySlot(t, plan);
        throw new Error("the connection dropped before COMMIT");
      }),
      /before COMMIT/,
    );
    assert.deepEqual(await repo.dump(), before);
    const ok = await scanner.scan();
    assert.deepEqual([ok.blocks, ok.coins, ok.trades, ok.wallets], [1, 1, 1, 1]);
  });
});

test("SQL: a slot another source has read is not added to scan_wallets again after its scan_trades rows were pruned", { skip }, async () => {
  await withDb(async (db) => {
    await prunedRereadScenario(new PgTestRepo(db));
    assert.deepEqual((await db.query("SELECT source, slot::text, start_slot::text FROM scan_cursors ORDER BY source")).rows, [
      { source: "backfill", slot: "4", start_slot: "2" },
      { source: "blocks", slot: "13", start_slot: "10" },
      { source: "stream", slot: "13", start_slot: "5" },
    ]);
    // a cursor row made by the first slot written says it has read that one slot
    const repo = new PgTestRepo(db);
    await repo.tx((t) => t.moveCursor("late", 40));
    assert.deepEqual((await db.query("SELECT slot::text, start_slot::text FROM scan_cursors WHERE source = 'late'")).rows, [{ slot: "40", start_slot: "39" }]);
    assert.deepEqual([await repo.tx((t) => t.readByAnother("x", 39)), await repo.tx((t) => t.readByAnother("x", 40)), await repo.tx((t) => t.readByAnother("late", 40)), await repo.tx((t) => t.readByAnother("x", 41))], [false, true, false, false]);
  });
});

test("SQL: the pool scenario: scan_coins.pool maps a pool trade to its coin, and nothing is stored for a coin with no row", { skip }, async () => {
  await withDb(async (db) => {
    await poolScenario(new PgTestRepo(db));
    // a pool belongs to one coin: a second coin is never given a pool another coin has
    const repo = new PgTestRepo(db);
    const taken = (await db.query("SELECT mint, pool FROM scan_coins WHERE pool IS NOT NULL")).rows[0] as { mint: string; pool: string };
    const second = pk().toBase58();
    await db.query(
      `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature) VALUES ($1, '', '', '', 'c', 'b', '', 'q', 1, now(), 's')`,
      [second],
    );
    assert.equal(await repo.tx((t) => t.setPool(second, taken.pool)), false);
    assert.equal(await repo.tx((t) => t.setPool(taken.mint, pk().toBase58())), false, "a coin keeps the first pool read for it");
    assert.equal(await repo.tx((t) => t.setComplete(taken.mint, 999)), false, "and its first completion slot");
    assert.deepEqual((await repo.lookupCoins([second], [taken.pool])).map((c) => c.mint).sort(), [second, taken.mint].sort());
    assert.deepEqual(await repo.lookupCoins([], []), []);
  });
});

test("SQL: the wallet upsert keeps a stored first buy unless the new one is in a strictly lower slot, and adds full u64 amounts", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    const U64 = 18_446_744_073_709_551_615n;
    const delta = (wallet: string, over: Partial<ScanWalletDelta>): ScanWalletDelta => ({ mint: "m", wallet, bought: 0n, sold: 0n, buys: 0, sells: 0, firstBuySlot: null, firstBuyOffset: null, firstBuySignature: null, ...NO_FACTS, ...over });
    const add = (rows: ScanWalletDelta[]) => repo.tx((t) => t.addWallets(rows));
    await add([delta("w", { bought: U64, buys: 1, firstBuySlot: 150, firstBuyOffset: 50, firstBuySignature: "s150" }), delta("seller", { sold: 9n, sells: 1 })]);
    await add([delta("w", { bought: U64, buys: 1, firstBuySlot: 150, firstBuyOffset: 50, firstBuySignature: "sameSlotLater" })]); // a tie: the stored one stays
    await add([delta("w", { bought: 1n, buys: 1, firstBuySlot: 160, firstBuyOffset: 60, firstBuySignature: "s160" })]); // later: stays
    await add([delta("w", { sold: 4n, sells: 1 })]); // a sell says nothing about the first buy
    await add([delta("seller", { bought: 3n, buys: 1, firstBuySlot: 170, firstBuyOffset: 70, firstBuySignature: "s170" })]); // a wallet that had only sold now buys
    const read = async () => (await repo.dump()).wallets;
    assert.deepEqual(await read(), [
      { mint: "m", wallet: "seller", bought: "3", sold: "9", buys: "1", sells: "1", first_buy_slot: "170", first_buy_offset: "70", first_buy_signature: "s170", ...facts() },
      { mint: "m", wallet: "w", bought: (U64 * 2n + 1n).toString(), sold: "4", buys: "3", sells: "1", first_buy_slot: "150", first_buy_offset: "50", first_buy_signature: "s150", ...facts() },
    ]);
    await add([delta("w", { bought: 1n, buys: 1, firstBuySlot: 140, firstBuyOffset: 40, firstBuySignature: "s140" })]); // strictly lower: all three move together
    assert.deepEqual((await read())[1], { mint: "m", wallet: "w", bought: (U64 * 2n + 2n).toString(), sold: "4", buys: "4", sells: "1", first_buy_slot: "140", first_buy_offset: "40", first_buy_signature: "s140", ...facts() });
    // the cursor never moves backwards, and a source with no row starts where it is told once
    assert.equal(await repo.startCursor("blocks", 500), 500);
    assert.equal(await repo.startCursor("blocks", 900), 500, "a cursor that is there wins");
    await repo.tx((t) => t.moveCursor("blocks", 400));
    assert.equal(await repo.cursor("blocks"), 500);
    await repo.tx((t) => t.moveCursor("blocks", 12_345_678_901));
    assert.equal(await repo.cursor("blocks"), 12_345_678_901);
    assert.equal(await repo.cursor("stream"), null);
  });
});

test("SQL: holders due, no snapshot first and then the oldest snapshot, ties by address, the overwritten snapshot row, and bounded pruning", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    const coin = (mint: string, lastTrade: number | null, pool: string | null = null, tokenProgram = "TP") =>
      db.query(
        `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature, last_trade_slot, pool)
         VALUES ($1, '', '', '', 'c', 'b', $4, 'q', 1, now(), 's', $2, $3)`,
        [mint, lastTrade, pool, tokenProgram],
      );
    // "B" sorts before "a" code unit by code unit, and after it in most locales
    await coin("a", 900);
    await coin("B", 900, "poolB");
    await coin("c", 800, null, "");
    await coin("d", 700);
    await coin("never", null);
    await repo.saveHolders({ mint: "c", slot: 800, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [{ wallet: "w", amount: "5" }], labelled: [], ...NO_EARLY }); // as new as its last trade: not due
    await repo.saveHolders({ mint: "d", slot: 650, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], ...NO_EARLY }); // older than its last trade: due
    assert.deepEqual(await repo.holdersDue(10, [], 10), [
      { mint: "B", tokenProgram: "TP", pool: "poolB", lastTradeSlot: 900 },
      { mint: "a", tokenProgram: "TP", pool: null, lastTradeSlot: 900 },
      { mint: "d", tokenProgram: "TP", pool: null, lastTradeSlot: 700 },
    ]);
    assert.deepEqual((await repo.holdersDue(1, [], 10)).map((c) => c.mint), ["B"]);
    assert.deepEqual((await repo.holdersDue(10, ["B", "d"], 10)).map((c) => c.mint), ["a"]);
    assert.deepEqual(await repo.holdersDue(0, [], 10), []);
    // one row per coin, overwritten
    const top = Array.from({ length: 100 }, (_x, i) => ({ wallet: `w${String(i).padStart(3, "0")}`, amount: String(1000 - i) }));
    await repo.saveHolders({ mint: "d", slot: 701, takenAt: new Date(1_800_000_100_000), supply: 18_446_744_073_709_551_615n, holders: 250, top, labelled: top.slice(0, 2), ...NO_EARLY });
    const row = (await db.query("SELECT slot::text, extract(epoch FROM taken_at)::bigint::text AS at, supply::text, holders, jsonb_array_length(top) AS n, top -> 0 AS first FROM scan_holders WHERE mint = 'd'")).rows;
    assert.deepEqual(row, [{ slot: "701", at: "1800000100", supply: "18446744073709551615", holders: 250, n: 100, first: { wallet: "w000", amount: "1000" } }]);
    assert.deepEqual((await db.query("SELECT labelled FROM scan_holders WHERE mint = 'd'")).rows[0]!.labelled, top.slice(0, 2), "the labelled holders are overwritten with the rest of the row");
    assert.deepEqual((await repo.holdersDue(10, [], 10)).map((c) => c.mint), ["B", "a"]);
    // a coin that was measured goes behind the ones that were not, however lately it traded; among measured coins the oldest snapshot is first
    await db.query("UPDATE scan_coins SET last_trade_slot = 99999 WHERE mint = 'd'");
    assert.deepEqual((await repo.holdersDue(10, [], 10)).map((c) => c.mint), ["B", "a", "d"]);
    assert.deepEqual((await repo.holdersDue(2, [], 10)).map((c) => c.mint), ["B", "a"], "the coin that trades all the time does not take a place from a coin with no snapshot");
    await repo.saveHolders({ mint: "a", slot: 600, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], ...NO_EARLY });
    assert.deepEqual((await repo.holdersDue(10, [], 10)).map((c) => c.mint), ["B", "a", "d"], "600 is older than 701");
    await repo.saveHolders({ mint: "a", slot: 702, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], ...NO_EARLY });
    assert.deepEqual((await repo.holdersDue(10, [], 10)).map((c) => c.mint), ["B", "d", "a"]);
    await db.query("DELETE FROM scan_holders WHERE mint = 'a'");
    await db.query("UPDATE scan_coins SET last_trade_slot = 700 WHERE mint = 'd'");
    assert.deepEqual((await repo.holdersDue(10, [], 10)).map((c) => c.mint), ["B", "a"]);

    // pruning: a bounded batch, oldest first, only rows before the cut
    const t0 = 1_800_000_000;
    const rows: ScanTradeRow[] = [30, 20, 10, 8, 6, 1].map((age) => ({ mint: "a", signature: `d${age}`, eventIndex: 0, slot: 1, blockTime: new Date((t0 - age * 86_400) * 1000), venue: "curve", side: "buy", trader: "W", tokenAmount: 1n, quoteAmount: 1n, price: "0.000000000001", marketCapAfter: 1n, feeProtocol: 0n, feeCreator: 0n, feeLp: 0n, feeBlock0: 0n, feeBuyback: 0n, ...NO_TX, curveReserves: null }));
    assert.equal((await repo.tx((t) => t.insertTrades(rows))).size, 6);
    assert.equal((await repo.tx((t) => t.insertTrades(rows))).size, 0, "a trade is stored once");
    await repo.tx((t) => t.addWallets([{ mint: "a", wallet: "W", bought: 6n, sold: 0n, buys: 6, sells: 0, firstBuySlot: 1, firstBuyOffset: 0, firstBuySignature: "d30", ...NO_FACTS }]));
    const left = async () => (await db.query(`SELECT signature FROM scan_trades ORDER BY block_time`)).rows.map((r) => r.signature);
    const cut = new Date((t0 - 7 * 86_400) * 1000);
    assert.equal(await repo.pruneTrades(cut, 3), 3);
    assert.deepEqual(await left(), ["d8", "d6", "d1"]);
    assert.equal(await repo.pruneTrades(cut, 3), 1);
    assert.equal(await repo.pruneTrades(cut, 3), 0);
    assert.equal(await repo.pruneTrades(cut, 0), 0);
    assert.deepEqual(await left(), ["d6", "d1"]);
    assert.deepEqual((await repo.dump()).wallets, [{ mint: "a", wallet: "W", bought: "6", sold: "0", buys: "6", sells: "0", first_buy_slot: "1", first_buy_offset: "0", first_buy_signature: "d30", ...facts() }]);
    // a slot at or below the cursor is not applied again even after its trade rows were pruned
    await repo.startCursor("blocks", 50);
    const pruned: ScanSlot = { slot: 1, blockTime: null, transactions: [] };
    assert.deepEqual(await repo.tx((t) => applySlot(t, { ...planSlot("blocks", pruned, [], []), trades: rows })), { applied: false, coins: 0, trades: 0, wallets: 0 });
    assert.deepEqual(await left(), ["d6", "d1"]);
  });
});

// ============================================================================================
// 0007: labelled holders, one network per database, and the identity lookup's SQL
// ============================================================================================
const memLabel = (repo: MemScanRepo, address: PublicKey | string, over: Partial<MemLabel> = {}): void => {
  const a = typeof address === "string" ? address : address.toBase58();
  const l: MemLabel = { address: a, kind: "kol", displayName: "Test label", sourceUrl: "https://example.test/one", sourceKind: "self", addedBy: "tester", removedAt: null, removedWhy: null, ...over };
  repo.s.labels.set(`${a} ${l.kind}`, l);
};

test("a holders snapshot also stores every labelled wallet that holds the coin, at any rank, read in the same slot; the labels are loaded once per pass", async () => {
  const repo = new MemScanRepo();
  const [coin, other] = [pk(), pk()];
  memCoin(repo, coin, 900);
  memCoin(repo, other, 800);
  const [kolBig, kolTiny, trader, removed, kolElsewhere, kolEmpty] = [pk(), pk(), pk(), pk(), pk(), pk()];
  // 120 plain wallets above the tiny labelled one: it is far outside the 100 largest
  const crowd = Array.from({ length: 120 }, (_x, i) => ({ owner: pk(), amount: BigInt(1_000 + i) }));
  const accounts = new Map<string, TokenAccount[]>([
    [coin.toBase58(), [
      ...crowd,
      { owner: kolBig, amount: 30_000n },
      { owner: kolBig, amount: 20_000n }, // two accounts of one wallet are one holder
      { owner: kolTiny, amount: 3n },
      { owner: trader, amount: 500n },
      { owner: removed, amount: 9_999n }, // its label was removed: not a labelled holder
      { owner: kolEmpty, amount: 0n }, // labelled and holds nothing: not listed
      { owner: bondingCurvePda(coin), amount: 5_000_000n }, // labelled or not, the curve is no holder
    ]],
    [other.toBase58(), [{ owner: pk(), amount: 5n }]],
  ]);
  memLabel(repo, kolBig);
  memLabel(repo, kolTiny, { sourceKind: "provider", addedBy: "helius-identity" });
  memLabel(repo, trader, { kind: "trader", sourceKind: "list" });
  memLabel(repo, removed, { removedAt: new Date(0), removedWhy: "asked to be removed" });
  memLabel(repo, kolElsewhere);
  memLabel(repo, kolEmpty);
  memLabel(repo, bondingCurvePda(coin));
  const node = holdersNode(accounts, new Map([[coin.toBase58(), 10_000_000n]]));
  node.state.slot = 4_242;
  const scanner = scannerOn(repo, new FakeChain(), {}, { connection: node.connection, now: () => 1_800_000_000 });
  assert.deepEqual(await scanner.scanHolders(), { picked: 2, written: 2, failed: 0, outOfBudget: false });
  assert.equal(repo.labelReads, 1, "one read of the labels for the whole pass");
  const saved = repo.s.holders.get(coin.toBase58())!;
  assert.equal(saved.slot, 4_242);
  assert.equal(saved.top.length, 100);
  assert.equal(saved.holders, 124, "the crowd, the two labelled wallets, the trader and the wallet whose label was removed");
  assert.deepEqual(saved.labelled, [
    { wallet: kolBig.toBase58(), amount: "50000" },
    { wallet: trader.toBase58(), amount: "500" },
    { wallet: kolTiny.toBase58(), amount: "3" },
  ]);
  assert.equal(saved.top.some((t) => t.wallet === kolTiny.toBase58()), false, "it is not among the 100 largest and is stored all the same");
  assert.equal(saved.top[0]!.wallet, kolBig.toBase58());
  assert.deepEqual(repo.s.holders.get(other.toBase58())!.labelled, [], "a coin no labelled wallet holds stores an empty list");
  // nothing due: the labels are not read either
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false });
  assert.equal(repo.labelReads, 1);
  // a label added later is in the next snapshot of the coin, not before
  memLabel(repo, crowd[0]!.owner);
  assert.equal(repo.s.holders.get(coin.toBase58())!.labelled.length, 3);
  repo.s.coins.get(coin.toBase58())!.lastTradeSlot = 9_000;
  node.state.slot = 9_100;
  await scanner.scanHolders();
  assert.deepEqual(repo.s.holders.get(coin.toBase58())!.labelled.map((l) => l.wallet), [kolBig.toBase58(), crowd[0]!.owner.toBase58(), trader.toBase58(), kolTiny.toBase58()]);
});

test("one database, one network: the scanner writes its cluster on its cursor row, and refuses tables that hold another network's rows", async () => {
  assert.deepEqual(["mainnet-beta", "devnet", "testnet", "local", "localnet", "unknown", ""].map(scanClusterOf), ["mainnet-beta", "devnet", "testnet", "localnet", "localnet", null, null]);
  assert.equal(clusterRefusal("devnet", { ok: true, others: [], unrecorded: 0 }), null);
  assert.match(clusterRefusal("devnet", { ok: false, others: ["mainnet-beta"], unrecorded: 0 }) ?? "", /this scanner reads devnet, and scan_cursors holds rows of mainnet-beta: .*mix two networks/);
  assert.match(clusterRefusal("mainnet-beta", { ok: false, others: [], unrecorded: 2 }) ?? "", /holds 2 row\(s\) written before the cluster was recorded/);

  // the first start writes the cluster with the starting cursor, and every later row carries it
  const repo = new MemScanRepo();
  repo.cluster = null; // nothing has claimed these tables yet
  const chain = new FakeChain().add(100).add(101, [blockTx("s1", [createIx(pk())])]);
  const main = scannerOn(repo, chain, {}, { cluster: "mainnet-beta" });
  assert.equal((await main.scan()).started, true);
  assert.deepEqual([...repo.s.clusters], [["blocks", "mainnet-beta"]]);
  assert.equal(main.report().cluster, "mainnet-beta");
  chain.add(102, [blockTx("s2", [createIx(pk())])]);
  assert.equal((await main.scan()).coins, 1);
  // a second scanner of the same network is welcome
  assert.equal((await scannerOn(repo, chain, {}, { cluster: "mainnet-beta" }).scan()).stopped, null);

  // a scanner of another network: every task that reads or writes fails, nothing is asked of the node, nothing changes
  const before = structuredClone(repo.s);
  const devChain = new FakeChain().add(500, [blockTx("d1", [createIx(pk())])]);
  const lines: string[] = [];
  const node = holdersNode(new Map(), new Map());
  const dev = scannerOn(repo, devChain, {}, { cluster: "devnet", lines, connection: node.connection });
  await assert.rejects(dev.scan(), /this scanner reads devnet, and scan_cursors holds rows of mainnet-beta/);
  await assert.rejects(dev.scanHolders(), /scan_cursors holds rows of mainnet-beta/);
  await assert.rejects(dev.ensureCluster(), /mix two networks/);
  for (const task of ["scan", "scanHolders"] as const) assert.equal(await dev.runTask(task), false, `${task} fails without throwing`);
  assert.deepEqual([devChain.calls.getSlot.length, devChain.calls.getBlock.length, node.calls.programAccounts.length], [0, 0, 0], "the other network's node is never read");
  assert.deepEqual(repo.s, before, "not a row changed");
  assert.equal(lines.filter((l) => /ALERT: the scan tables belong to another network/.test(l)).length, 1, "said at once, then not on every pass");
  assert.ok(lines.some((l) => /"others":\["mainnet-beta"\]/.test(l)));
  assert.equal(repo.cluster, "mainnet-beta", "a refused claim leaves the repo's own cluster alone");

  // a cursor row written before the cluster was recorded says nothing about its network: refused on every cluster
  for (const cluster of ["mainnet-beta", "devnet", "localnet"] as const) {
    const old = new MemScanRepo();
    old.cluster = null;
    await old.startCursor("blocks", 50);
    assert.deepEqual([...old.s.clusters], [["blocks", null]]);
    const c = new FakeChain().add(60);
    await assert.rejects(scannerOn(old, c, {}, { cluster }).scan(), /1 row\(s\) written before the cluster was recorded/);
    assert.equal(c.calls.getSlot.length, 0);
  }
  // a database that cannot be written is not asked
  const dry = new MemScanRepo();
  dry.writable = false;
  dry.s.clusters.set("blocks", "devnet");
  await scannerOn(dry, new FakeChain(), {}, { cluster: "mainnet-beta" }).ensureCluster();
});

test("SQL: the cluster claim, the starting cursor that will not be written beside another network's row, and the cluster on every cursor row", { skip }, async () => {
  await withDb(async (db) => {
    const clusters = async () => (await db.query("SELECT source, cluster FROM scan_cursors ORDER BY source")).rows;
    // two scanners start at once on empty tables: both claims pass, and only the first starting cursor is written
    const main = new PgTestRepo(db, null);
    const dev = new PgTestRepo(db, null);
    assert.deepEqual(await main.claimCluster("mainnet-beta"), { ok: true, others: [], unrecorded: 0 });
    assert.deepEqual(await dev.claimCluster("devnet"), { ok: true, others: [], unrecorded: 0 });
    assert.equal(await main.startCursor("blocks", 500), 500);
    await assert.rejects(dev.startCursor("blocks-dev", 900), /scan_cursors holds a row of another network than devnet/);
    await assert.rejects(dev.startCursor("blocks", 900), /another network than devnet for the source "blocks"/, "not even through the row that is there");
    await assert.rejects(dev.cursor("blocks"), /another network than devnet for the source "blocks"/, "and the row is not read as its own cursor");
    // so the scanner that lost the start reads nothing, although its claim had passed
    const lost = new FakeChain().add(900, [blockTx("d1", [createIx(pk())])]);
    const claimedWhileEmpty: ScanRepo = Object.assign(Object.create(dev) as ScanRepo, { claimCluster: async () => ({ ok: true, others: [], unrecorded: 0 }) });
    await assert.rejects(scannerOn(claimedWhileEmpty, lost, {}, { cluster: "devnet" }).scan(), /another network than devnet for the source "blocks"/);
    assert.deepEqual([lost.calls.getSlot.length, lost.calls.getBlock.length, (await db.query("SELECT count(*)::int AS n FROM scan_coins")).rows[0]!.n], [0, 0, 0]);
    assert.deepEqual(await clusters(), [{ source: "blocks", cluster: "mainnet-beta" }]);
    // from then on the other network's claim is refused
    assert.deepEqual(await new PgTestRepo(db, null).claimCluster("devnet"), { ok: false, others: ["mainnet-beta"], unrecorded: 0 });
    assert.deepEqual(await new PgTestRepo(db, null).claimCluster("mainnet-beta"), { ok: true, others: [], unrecorded: 0 });
    // a second source of the same network, through either way a cursor row is made
    assert.equal(await main.startCursor("stream", 600), 600);
    await main.tx((t) => t.moveCursor("backfill", 40));
    await main.tx((t) => t.moveCursor("blocks", 501));
    assert.deepEqual(await clusters(), [{ source: "backfill", cluster: "mainnet-beta" }, { source: "blocks", cluster: "mainnet-beta" }, { source: "stream", cluster: "mainnet-beta" }]);
    assert.equal(await main.startCursor("blocks", 9_999), 501, "a cursor that is there wins");
    // what the site reads
    assert.deepEqual((await db.query("SELECT DISTINCT cluster FROM scan_cursors")).rows, [{ cluster: "mainnet-beta" }]);
    // a row from before the column: nothing says its network, so no claim passes, and a claimed repo writes nothing beside it
    await db.query("INSERT INTO scan_cursors (source, slot, start_slot) VALUES ('old', 5, 5)");
    assert.deepEqual(await new PgTestRepo(db, null).claimCluster("mainnet-beta"), { ok: false, others: [], unrecorded: 1 });
    assert.deepEqual(await new PgTestRepo(db, null).claimCluster("testnet"), { ok: false, others: ["mainnet-beta"], unrecorded: 1 });
    await assert.rejects(main.startCursor("another", 700), /another network/);
  });
  // a whole scanner against PostgreSQL: the row it starts with carries its cluster
  await withDb(async (db) => {
    const repo = new PgTestRepo(db, null);
    const chain = new FakeChain().add(100);
    assert.equal((await scannerOn(repo, chain, {}, { cluster: "devnet" }).scan()).started, true);
    assert.deepEqual((await db.query("SELECT source, slot::text, start_slot::text, cluster FROM scan_cursors")).rows, [{ source: "blocks", slot: "100", start_slot: "100", cluster: "devnet" }]);
    const other = new FakeChain().add(100);
    await assert.rejects(scannerOn(new PgTestRepo(db, null), other, {}, { cluster: "mainnet-beta" }).scan(), /this scanner reads mainnet-beta, and scan_cursors holds rows of devnet/);
    assert.equal(other.calls.getSlot.length, 0);
  });
});

test("SQL: which wallets the identity lookup may be asked about, what an answer stores, and that a person's label is never written over", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    const SOURCE = "https://docs.example.test/identity";
    const at = (day: number) => new Date((1_800_000_000 + day * 86_400) * 1000);
    const wallet = (mint: string, w: string, bought: number, buys = 1) => db.query("INSERT INTO scan_wallets (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature) VALUES ($1, $2, $3, 0, $4, 0, $5, $6, $7)", [mint, w, bought, buys, buys > 0 ? 1 : null, buys > 0 ? 0 : null, buys > 0 ? "s" : null]);
    const holders = (mint: string, slot: number, top: string[]) => repo.saveHolders({ mint, slot, takenAt: at(0), supply: 1_000n, holders: top.length, ...NO_EARLY, top: top.map((w, i) => ({ wallet: w, amount: String(100 - i) })), labelled: [], ...NO_EARLY });
    const due = (over: Partial<ScanIdentityDueQuery> = {}) => repo.identityDue({ limit: 100, coins: 10, before: at(0), skip: [], ...over });
    const labels = async () => (await db.query(`SELECT address, kind, display_name, source_url, source_kind, added_by, removed_at IS NOT NULL AS removed, removed_why FROM wallet_labels ORDER BY address COLLATE "C", kind`)).rows;
    const checks = async () => (await db.query(`SELECT address, extract(epoch FROM checked_at)::bigint::text AS at, found FROM scan_identity_checks ORDER BY address COLLATE "C"`)).rows;

    // no snapshot, no candidate: a coin nobody measured is no coin view to label
    await wallet("lonely", "L1", 5);
    assert.deepEqual(await due(), []);
    // coin "new" (slot 900): holders H1, H2 and buyers B1, H1; coin "old" (slot 100): holder O1 and buyer B1
    await holders("old", 100, ["O1", "H2"]);
    await holders("new", 900, ["H1", "H2"]);
    await wallet("new", "B1", 50);
    await wallet("new", "H1", 40);
    await wallet("new", "S1", 0, 0); // only sold: not a buyer
    await wallet("old", "B1", 9);
    await wallet("old", "B0", 7);
    // newest snapshot first, ties by address; a wallet in two coins is one candidate
    assert.deepEqual(await due(), ["B1", "H1", "H2", "B0", "O1"]);
    assert.deepEqual(await due({ limit: 2 }), ["B1", "H1"]);
    assert.deepEqual(await due({ coins: 1 }), ["B1", "H1", "H2"], "only the coin with the newest snapshot");
    assert.deepEqual(await due({ skip: ["B1", "H2"] }), ["H1", "B0", "O1"]);
    assert.deepEqual([await due({ limit: 0 }), await due({ coins: 0 })], [[], []]);
    assert.deepEqual([...IDENTITY_RETIRE_REASONS], [IDENTITY_RETIRED_WHY, IDENTITY_UNPRINTABLE_WHY]);
    // only the 100 largest buyers of a coin
    for (let i = 0; i < 105; i++) await wallet("wide", `W${String(i).padStart(3, "0")}`, 1_000 - i);
    await holders("wide", 950, []);
    const wide = await due({ coins: 1, limit: 500 });
    assert.deepEqual([wide.length, wide[0], wide.at(-1)], [100, "W000", "W099"]);
    await db.query("DELETE FROM scan_holders WHERE mint = 'wide'");

    // an answer with a label: the check row and a provider label, in one transaction
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(0), found: true, label: { displayName: "Test name one", sourceUrl: SOURCE } }), { labelWritten: true, labelRetired: false });
    assert.deepEqual(await repo.saveIdentity({ address: "B1", checkedAt: at(0), found: false, label: null }), { labelWritten: false, labelRetired: false });
    assert.deepEqual(await checks(), [{ address: "B1", at: "1800000000", found: false }, { address: "H1", at: "1800000000", found: true }]);
    assert.deepEqual(await labels(), [{ address: "H1", kind: "kol", display_name: "Test name one", source_url: SOURCE, source_kind: "provider", added_by: "helius-identity", removed: false, removed_why: null }]);
    assert.deepEqual(await repo.liveLabelAddresses(), ["H1"]);
    // checked wallets are not due until the recheck time has passed them
    assert.deepEqual(await due(), ["H2", "B0", "O1"]);
    assert.deepEqual(await due({ before: at(1) }), ["H1", "B1", "H2", "B0", "O1"], "the lookup's own live label comes first");
    // the provider renames it: the lookup's own live row follows
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(30), found: true, label: { displayName: "Test name two", sourceUrl: SOURCE } }), { labelWritten: true, labelRetired: false });
    assert.equal((await labels())[0]!.display_name, "Test name two");
    // a recheck that changes nothing writes no label: the check moves, the count of labels does not
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(31), found: true, label: { displayName: "Test name two", sourceUrl: SOURCE } }), { labelWritten: false, labelRetired: false }, "the same name and source again");
    assert.equal((await checks()).find((c) => c.address === "H1")!.at, String(1_800_000_000 + 31 * 86_400));
    // A LIVE PROVIDER LABEL IS CHECKED AGAIN WHEREVER ITS WALLET RANKS: Z9 is in no snapshot and bought nothing
    await db.query("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by) VALUES ('Z9', 'kol', 'Gone from every list', $1, 'provider', 'helius-identity')", [SOURCE]);
    await db.query("INSERT INTO scan_identity_checks (address, checked_at, found) VALUES ('Z9', $1, true)", [at(-5)]);
    assert.deepEqual(await due(), ["Z9", "H2", "B0", "O1"], "its check is older than the period: it comes before every new candidate");
    assert.deepEqual(await due({ before: at(40) }), ["Z9", "H1", "B1", "H2", "B0", "O1"], "the lookup's own labels first, oldest check first, then the candidates");
    assert.deepEqual(await due({ before: at(40), limit: 2 }), ["Z9", "H1"]);
    assert.deepEqual(await due({ before: at(40), coins: 0 }), ["Z9", "H1"], "with no coin looked through they are still due");
    assert.deepEqual(await due({ before: at(40), skip: ["Z9"] }), ["H1", "B1", "H2", "B0", "O1"]);
    assert.deepEqual(await due({ before: at(-6) }), ["H2", "B0", "O1"], "checked inside the period: not due");
    assert.deepEqual(await repo.saveIdentity({ address: "Z9", checkedAt: at(32), found: false, label: null }), { labelWritten: false, labelRetired: true }, "the provider dropped it: retired, though the wallet is in no list");
    assert.deepEqual(await due({ before: at(40) }), ["H1", "B1", "H2", "B0", "O1"], "a retired label is no longer asked about for its own sake");
    await db.query("DELETE FROM wallet_labels WHERE address = 'Z9'");
    await db.query("DELETE FROM scan_identity_checks WHERE address = 'Z9'");
    // the provider still lists it, under a name that may not be printed: found stays true, the label is retired with its own reason and comes back
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(33), found: true, label: null }), { labelWritten: false, labelRetired: true });
    assert.deepEqual((await labels()).map((l) => [l.removed, l.removed_why]), [[true, IDENTITY_UNPRINTABLE_WHY]]);
    assert.equal((await checks()).find((c) => c.address === "H1")!.found, true, "found says what the provider answered, not whether a label was made");
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(34), found: true, label: { displayName: "Test name two", sourceUrl: SOURCE } }), { labelWritten: true, labelRetired: false });
    // the provider stops listing it: the label is retired with the fixed reason, and comes back when it is listed again
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(60), found: false, label: null }), { labelWritten: false, labelRetired: true });
    assert.deepEqual((await labels()).map((l) => [l.removed, l.removed_why]), [[true, IDENTITY_RETIRED_WHY]]);
    assert.deepEqual(await repo.liveLabelAddresses(), []);
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(61), found: false, label: null }), { labelWritten: false, labelRetired: false }, "retired once");
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(90), found: true, label: { displayName: "Test name two", sourceUrl: SOURCE } }), { labelWritten: true, labelRetired: false });
    assert.deepEqual((await labels()).map((l) => [l.removed, l.removed_why]), [[false, null]]);
    assert.deepEqual(await checks(), [{ address: "B1", at: "1800000000", found: false }, { address: "H1", at: String(1_800_000_000 + 90 * 86_400), found: true }]);

    // A REMOVAL A PERSON MADE STANDS: the provider listing the wallet again does not bring the label back
    await db.query("UPDATE wallet_labels SET removed_at = now(), removed_why = 'its owner asked' WHERE address = 'H1'");
    assert.deepEqual(await repo.saveIdentity({ address: "H1", checkedAt: at(120), found: true, label: { displayName: "Test name three", sourceUrl: SOURCE } }), { labelWritten: false, labelRetired: false });
    assert.deepEqual((await labels()).map((l) => [l.display_name, l.removed, l.removed_why]), [["Test name two", true, "its owner asked"]]);
    assert.equal((await checks()).find((c) => c.address === "H1")!.found, true, "the check still says what the provider answered");
    assert.deepEqual(await due({ before: at(365) }), ["B1", "H2", "B0", "O1"], "and the wallet is not asked about again: the answer could never be written");

    // A PERSON'S ROW IS NEVER WRITTEN OVER, live or removed, and such a wallet is not asked about at all
    await db.query("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by) VALUES ('H2', 'kol', 'The owner''s name', 'https://example.test/own', 'self', 'tester')");
    await db.query("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by, removed_at, removed_why) VALUES ('O1', 'kol', 'Old name', 'https://example.test/old', 'list', 'tester', now(), 'asked to be removed')");
    await db.query("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by) VALUES ('B0', 'trader', 'A trader label', 'https://example.test/t', 'list', 'tester')");
    assert.deepEqual(await due({ before: at(365) }), ["B1", "B0"], "a trader label is another kind: the wallet may still be asked about (H1's lookup label was removed by a person: not asked)");
    for (const address of ["H2", "O1"]) {
      assert.deepEqual(await repo.saveIdentity({ address, checkedAt: at(121), found: true, label: { displayName: "Provider name", sourceUrl: SOURCE } }), { labelWritten: false, labelRetired: false });
      assert.deepEqual(await repo.saveIdentity({ address, checkedAt: at(122), found: false, label: null }), { labelWritten: false, labelRetired: false });
    }
    const after = await labels();
    assert.deepEqual(after.find((l) => l.address === "H2"), { address: "H2", kind: "kol", display_name: "The owner's name", source_url: "https://example.test/own", source_kind: "self", added_by: "tester", removed: false, removed_why: null });
    assert.deepEqual(after.find((l) => l.address === "O1"), { address: "O1", kind: "kol", display_name: "Old name", source_url: "https://example.test/old", source_kind: "list", added_by: "tester", removed: true, removed_why: "asked to be removed" });
    assert.deepEqual((await repo.liveLabelAddresses()).sort(), ["B0", "H2"]);

    // a label the database refuses rolls the check back with it: nothing half stored
    const had = await checks();
    await assert.rejects(repo.saveIdentity({ address: "NEW", checkedAt: at(130), found: true, label: { displayName: "Name", sourceUrl: "http://not-https.example.test" } }), /wallet_labels_source_url_check/);
    await assert.rejects(repo.saveIdentity({ address: "NEW", checkedAt: at(130), found: true, label: { displayName: "  ", sourceUrl: SOURCE } }), /wallet_labels_display_name_check/);
    assert.deepEqual(await checks(), had);
    // no column anywhere could hold a key: the two tables the lookup writes have these columns and no other
    const cols = (await db.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_name IN ('scan_identity_checks', 'wallet_labels') ORDER BY 1")).rows.map((r) => r.c);
    assert.deepEqual(cols, ["scan_identity_checks.address", "scan_identity_checks.checked_at", "scan_identity_checks.found", "wallet_labels.added_at", "wallet_labels.added_by", "wallet_labels.address", "wallet_labels.display_name", "wallet_labels.kind", "wallet_labels.removed_at", "wallet_labels.removed_why", "wallet_labels.source_kind", "wallet_labels.source_url"]);
  });
});

// ============================================================================================
// 0008: where a transaction sat, who paid for it, the first buy in full, the sales, the early wallets
// ============================================================================================
/**
 * A creation block read through the scanner, with transactions the scanner leaves out between the ones it stores:
 * what is stored about each first buy (its place in the block, its fee payer, its coins, its tip), about the sales,
 * and that the SDK's figures can be made of the stored rows alone.
 */
async function signalsScenario(repo: TestRepo): Promise<void> {
  const [mint, dev, x, y, z, shared, twice] = [pk(), pk(), pk(), pk(), pk(), pk(), pk()];
  const M = mint.toBase58();
  const chain = new FakeChain().add(49);
  const scanner = scannerOn(repo, chain);
  await scanner.scan();
  chain.add(50, [
    blockTx("gVote", [], { keys: [pk()] }), // 0: names no pump.fun program
    blockTx("gCreate", [createIx(mint, { creator: dev, user: dev }), buyIx(mint, dev, 100)], { payer: dev }), // 1
    blockTx("gX", [buyIx(mint, x, 40)], { payer: x }), // 2
    blockTx("gY", [buyIx(mint, y, 30)], { payer: shared, tip: 9_000 }), // 3
    blockTx("gZ", [buyIx(mint, z, 20)], { payer: shared }), // 4
    blockTx("gFailed", [buyIx(mint, pk(), 1)], { err: "x", payer: pk() }), // 5: failed, and still a place in the block
    blockTx("gTwice1", [buyIx(mint, twice, 7), buyIx(mint, twice, 3)], { payer: twice }), // 6: two buy rows of one transaction
    blockTx("gTwice2", [buyIx(mint, twice, 50)], { payer: shared }), // 7: the same wallet again, later in the block
  ]);
  chain.add(51, [blockTx("gSellX", [sellIx(mint, x, 10)], { payer: x })]);
  chain.add(60, [blockTx("gSellX2", [sellIx(mint, x, 5)], { payer: x }), blockTx("gSellY", [sellIx(mint, y, 30)], { payer: y })]);
  const tick = await scanner.scan();
  assert.deepEqual([tick.blocks, tick.coins, tick.trades, tick.wallets, tick.stopped], [3, 1, 10, 8, null]);

  const d = await repo.dump();
  assert.deepEqual([d.coins[0]!.creator, d.coins[0]!.creator_sender, d.coins[0]!.created_tx_index], [dev.toBase58(), dev.toBase58(), "1"]);
  assert.deepEqual(
    d.trades.map((t) => `${t.signature}/${t.event_index} ${t.tx_index} ${t.fee_payer === shared.toBase58() ? "shared" : t.fee_payer === t.trader ? "self" : "?"}`).sort(byText),
    ["gCreate/1 1 self", "gSellX/0 0 self", "gSellX2/0 0 self", "gSellY/0 1 self", "gTwice1/0 6 self", "gTwice1/1 6 self", "gTwice2/0 7 shared", "gX/0 2 self", "gY/0 3 shared", "gZ/0 4 shared"],
  );
  const row = (wallet: PublicKey, bought: number, sold: number, buys: number, sells: number, signature: string, more: Parameters<typeof facts>[0]) => ({
    mint: M, wallet: wallet.toBase58(), bought: String(bought), sold: String(sold), buys: String(buys), sells: String(sells), first_buy_slot: "50", first_buy_offset: "0", first_buy_signature: signature, ...facts(more),
  });
  assert.deepEqual(d.wallets, [
    row(dev, 100, 0, 1, 0, "gCreate", { first_buy_tx_index: "1", first_buy_fee_payer: dev.toBase58(), first_buy_amount: "100", first_buy_tip: "0" }),
    // the first sale is the lowest slot and the newest sale the highest
    row(x, 40, 15, 1, 2, "gX", { first_buy_tx_index: "2", first_buy_fee_payer: x.toBase58(), first_buy_amount: "40", first_buy_tip: "0", first_sell_slot: "51", last_sell_slot: "60" }),
    row(y, 30, 30, 1, 1, "gY", { first_buy_tx_index: "3", first_buy_fee_payer: shared.toBase58(), first_buy_amount: "30", first_buy_tip: "9000", first_sell_slot: "60", last_sell_slot: "60" }),
    row(z, 20, 0, 1, 0, "gZ", { first_buy_tx_index: "4", first_buy_fee_payer: shared.toBase58(), first_buy_amount: "20", first_buy_tip: "0" }),
    // the first buy is the transaction lower in the block; its amount is both of its rows and nothing of the later transaction
    row(twice, 60, 0, 3, 0, "gTwice1", { first_buy_tx_index: "6", first_buy_fee_payer: twice.toBase58(), first_buy_amount: "10", first_buy_tip: "0" }),
  ].sort((a, b) => byText(a.wallet, b.wallet)));

  // the SDK's figures over the stored rows, and nothing else
  const rows = d.wallets.map((w) => ({
    wallet: w.wallet!, firstBuySlotOffset: w.first_buy_offset === null ? null : Number(w.first_buy_offset), firstBuySignature: w.first_buy_signature,
    firstBuyTxIndex: w.first_buy_tx_index === null ? null : Number(w.first_buy_tx_index), firstBuyTip: w.first_buy_tip, firstBuyFeePayer: w.first_buy_fee_payer,
  }));
  const runs = blockRuns(rows, Number(d.coins[0]!.created_tx_index));
  // positions 2, 3 and 4 follow the creation at 1 with no gap; the failed transaction at 5 ends the run, so the buy at 6 is not in it
  assert.deepEqual(runs.map((r) => [r.createdTxIndex, r.positions.map((p) => [p.txIndex, p.signature, p.wallets, p.tip]), r.tipped, r.tipUnmeasured]), [
    [1, [[2, "gX", [x.toBase58()], 0n], [3, "gY", [y.toBase58()], 9_000n], [4, "gZ", [z.toBase58()], 0n]], [3], 0],
  ]);
  // one address paid the fee of the first buys of two other wallets (the second buy of `twice` is not a first buy)
  assert.deepEqual(sharedFeePayers(rows).map((g) => [g.feePayer, g.wallets.map((w) => w.wallet), g.signatures]), [[shared.toBase58(), [y, z].map((k) => k.toBase58()).sort(byText), ["gY", "gZ"]]]);

  // reading it all again changes nothing: no amount is added twice, no sale slot moves
  await repo.forceCursor("blocks", 49);
  const again = await scannerOn(repo, chain).scan();
  assert.deepEqual([again.blocks, again.trades, again.wallets], [3, 0, 0]);
  assert.deepEqual(await repo.dump(), d);
}

/** The wallet upsert on its own: which first buy stays, what moves with it, and the sale slots. The same calls for the fake and for PostgreSQL. */
async function walletFactsScenario(repo: TestRepo): Promise<void> {
  const delta = (wallet: string, over: Partial<ScanWalletDelta>): ScanWalletDelta => ({ mint: "m", wallet, bought: 0n, sold: 0n, buys: 0, sells: 0, firstBuySlot: null, firstBuyOffset: null, firstBuySignature: null, ...NO_FACTS, ...over });
  const buy = (wallet: string, slot: number, signature: string, tokens: bigint, more: Partial<ScanWalletDelta> = {}) =>
    delta(wallet, { bought: tokens, buys: 1, firstBuySlot: slot, firstBuyOffset: slot - 100, firstBuySignature: signature, firstBuyAmount: tokens, ...more });
  const add = (...rows: ScanWalletDelta[]) => repo.tx((t) => t.addWallets(rows));
  const read = async (wallet: string) => {
    const w = (await repo.dump()).wallets.find((r) => r.wallet === wallet)!;
    return [w.first_buy_slot, w.first_buy_signature, w.first_buy_tx_index, w.first_buy_fee_payer, w.first_buy_amount, w.first_buy_tip, w.first_sell_slot, w.last_sell_slot];
  };

  // ---- the first buy ----
  await add(buy("w", 150, "s7", 10n, { firstBuyTxIndex: 7, firstBuyFeePayer: "P1", firstBuyTip: 0n }));
  assert.deepEqual(await read("w"), ["150", "s7", "7", "P1", "10", "0", null, null]);
  // the same slot, later in the block: the stored one stays, with every fact of it
  await add(buy("w", 150, "s9", 1n, { firstBuyTxIndex: 9, firstBuyFeePayer: "P9", firstBuyTip: 5n }));
  assert.deepEqual(await read("w"), ["150", "s7", "7", "P1", "10", "0", null, null]);
  // the same slot, with no position: it cannot be compared, so the stored one stays
  await add(buy("w", 150, "sNoIndex", 1n, { firstBuyFeePayer: "PX" }));
  assert.deepEqual(await read("w"), ["150", "s7", "7", "P1", "10", "0", null, null]);
  // the same slot, earlier in the block: all of it moves together, and a tip that was not measured there becomes NULL, not the older 0
  await add(buy("w", 150, "s3", 4n, { firstBuyTxIndex: 3, firstBuyFeePayer: "P2", firstBuyTip: null }));
  assert.deepEqual(await read("w"), ["150", "s3", "3", "P2", "4", null, null, null]);
  // more buy rows of the stored first-buy transaction add to its amount and change nothing else
  await add(buy("w", 150, "s3", 6n, { firstBuyTxIndex: 3, firstBuyFeePayer: "P2", firstBuyTip: null }));
  assert.deepEqual(await read("w"), ["150", "s3", "3", "P2", "10", null, null, null]);
  // a later slot: stays
  await add(buy("w", 160, "s160", 1n, { firstBuyTxIndex: 0, firstBuyFeePayer: "P3", firstBuyTip: 1n }));
  assert.deepEqual(await read("w"), ["150", "s3", "3", "P2", "10", null, null, null]);
  // a strictly lower slot from a source that does not say positions: it is the first buy, and its unmeasured facts are NULL
  await add(buy("w", 140, "s140", 2n));
  assert.deepEqual(await read("w"), ["140", "s140", null, null, "2", null, null, null]);
  // a stored first buy with no position (a row written before 0008) is not displaced by one in the same slot that has a position
  await add(buy("w", 140, "s140b", 1n, { firstBuyTxIndex: 0, firstBuyFeePayer: "P4", firstBuyTip: 0n }));
  assert.deepEqual(await read("w"), ["140", "s140", null, null, "2", null, null, null]);
  assert.deepEqual((await repo.dump()).wallets.filter((r) => r.wallet === "w").map((r) => [r.bought, r.buys]), [["26", "8"]], "every delta was added to the totals, whichever first buy stayed");

  // an amount that was not measured (a row written before 0008) stays not measured when rows of its transaction are added
  await add(buy("old", 150, "sOld", 5n, { firstBuyAmount: null }));
  await add(buy("old", 150, "sOld", 5n, { firstBuyTxIndex: 2, firstBuyFeePayer: "P5", firstBuyTip: 0n }));
  assert.deepEqual(await read("old"), ["150", "sOld", null, null, null, null, null, null]);

  // ---- the sales ----
  await add(delta("s", { sold: 1n, sells: 1, firstSellSlot: 200, lastSellSlot: 200 }));
  assert.deepEqual((await read("s")).slice(6), ["200", "200"]);
  // an older source hands over an earlier sale and a newer one in one block's worth of rows
  await add(delta("s", { sold: 2n, sells: 2, firstSellSlot: 180, lastSellSlot: 250 }));
  assert.deepEqual((await read("s")).slice(6), ["180", "250"]);
  // a buy says nothing about the sales, and a sale nothing about the first buy
  await add(buy("s", 300, "s300", 9n, { firstBuyTxIndex: 1, firstBuyFeePayer: "s", firstBuyTip: 0n }));
  await add(delta("s", { sold: 1n, sells: 1, firstSellSlot: 220, lastSellSlot: 220 }));
  assert.deepEqual(await read("s"), ["300", "s300", "1", "s", "9", "0", "180", "250"]);
  // a wallet that had sold before the sale slots were recorded: its first sale was not measured, and a later sale is not its first
  await add(delta("before", { sold: 5n, sells: 2 }));
  assert.deepEqual((await read("before")).slice(6), [null, null]);
  await add(delta("before", { sold: 1n, sells: 1, firstSellSlot: 400, lastSellSlot: 400 }));
  assert.deepEqual((await read("before")).slice(6), [null, "400"]);
  // not even a sale in a lower slot is taken for its first: what it sold before is not known to be later
  await add(delta("before", { sold: 1n, sells: 1, firstSellSlot: 90, lastSellSlot: 90 }));
  assert.deepEqual((await read("before")).slice(6), [null, "400"]);
  // a wallet that bought first and then sells for the first time gets both
  await add(buy("fresh", 150, "sF", 3n));
  await add(delta("fresh", { sold: 3n, sells: 1, firstSellSlot: 151, lastSellSlot: 151 }));
  assert.deepEqual((await read("fresh")).slice(6), ["151", "151"]);
}

test("what the ingest stores about a creation block: positions counted over every transaction, fee payers, tips, first-buy amounts and sale slots", async () => {
  await signalsScenario(new MemScanRepo());
});
test("the wallet totals keep the earliest first buy by slot and then by position in the block, with its facts, and the first and newest sale", async () => {
  await walletFactsScenario(new MemScanRepo());
});
test("SQL: what the ingest stores about a creation block is the same rows in PostgreSQL", { skip }, async () => {
  await withDb(async (db) => signalsScenario(new PgTestRepo(db)));
});
test("SQL: the wallet upsert keeps the earliest first buy by slot and then by position, with its facts, and the first and newest sale", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    await walletFactsScenario(repo);
    // what the database itself refuses, so no other writer can store it either
    const one = (over: Partial<ScanWalletDelta>): ScanWalletDelta[] => [{ mint: "m", wallet: "bad", bought: 0n, sold: 0n, buys: 0, sells: 0, firstBuySlot: null, firstBuyOffset: null, firstBuySignature: null, ...NO_FACTS, ...over }];
    await assert.rejects(repo.tx((t) => t.addWallets(one({ firstBuyTip: 0n }))), /scan_wallets_first_buy_facts_check/);
    await assert.rejects(repo.tx((t) => t.addWallets(one({ sold: 1n, sells: 1, firstSellSlot: 5 }))), /scan_wallets_sell_slots_check/);
    assert.equal((await repo.dump()).wallets.some((w) => w.wallet === "bad"), false);
  });
});

test("a planned slot carries the three facts of each transaction on its trade rows, and a source that gives no position stores none", () => {
  const [mint, dev, buyer] = [pk(), pk(), pk()];
  const tx = blockTx("fBuy", [createIx(mint, { creator: pk(), user: dev }), buyIx(mint, buyer, 9)], { payer: dev, tip: 1_234 });
  const slotOf = (txIndex?: number | null): ScanSlot => ({ slot: 7, blockTime: 1_764_000_007, transactions: [{ signature: "fBuy", tx: { slot: 7, blockTime: 1_764_000_007, ...(txIndex === undefined ? {} : { txIndex }), meta: tx.meta, transaction: tx.transaction } }] });
  const planOf = (s: ScanSlot) => planSlot("blocks", s, parseSlot(s), []);
  const known = planOf(slotOf(12));
  assert.deepEqual([known.coins[0]!.creatorSender, known.coins[0]!.createdTxIndex], [dev.toBase58(), 12]);
  assert.notEqual(known.coins[0]!.creator, known.coins[0]!.creatorSender);
  assert.deepEqual(known.trades.map((t) => [t.txIndex, t.feePayer, t.tip]), [[12, dev.toBase58(), 1_234n]]);
  assert.deepEqual(walletDeltas(known.trades, known.createdSlots).map((w) => [w.firstBuyTxIndex, w.firstBuyFeePayer, w.firstBuyAmount, w.firstBuyTip, w.firstSellSlot, w.lastSellSlot]), [[12, dev.toBase58(), 9n, 1_234n, null, null]]);
  // position 0 is a position: the first transaction of a block is not "unknown"
  assert.deepEqual(planOf(slotOf(0)).trades.map((t) => t.txIndex), [0]);
  // no position given, or one that is not a whole number from 0 up: stored as not measured, never as 0
  for (const none of [undefined, null, -1, 1.5]) {
    const plan = planOf(slotOf(none));
    assert.deepEqual([plan.coins[0]!.createdTxIndex, plan.trades[0]!.txIndex], [null, null], `txIndex ${String(none)}`);
    assert.deepEqual(walletDeltas(plan.trades, plan.createdSlots).map((w) => [w.firstBuyTxIndex, w.firstBuyFeePayer, w.firstBuyTip]), [[null, dev.toBase58(), 1_234n]]);
  }
  // a transaction with no balances: the tip is not measured, and the row says null, not 0
  const bare = blockTx("fBare", [createIx(mint), buyIx(mint, buyer, 9)]);
  const s: ScanSlot = { slot: 7, blockTime: null, transactions: [{ signature: "fBare", tx: { slot: 7, txIndex: 3, meta: bare.meta, transaction: bare.transaction } }] };
  assert.deepEqual(planOf(s).trades.map((t) => [t.txIndex, t.tip]), [[3, null]]);
});

// ---- the early wallets in a holders snapshot -----------------------------------------------------
const memWallet = (repo: MemScanRepo, mint: PublicKey, wallet: PublicKey, firstBuyOffset: number | null): void => {
  const first = firstBuyOffset === null ? { firstBuySlot: null, firstBuyOffset: null, firstBuySignature: null } : { firstBuySlot: 100 + firstBuyOffset, firstBuyOffset, firstBuySignature: `first${firstBuyOffset}` };
  repo.s.wallets.set(`${mint.toBase58()} ${wallet.toBase58()}`, { mint: mint.toBase58(), wallet: wallet.toBase58(), bought: firstBuyOffset === null ? 0n : 1n, sold: 0n, buys: firstBuyOffset === null ? 0 : 1, sells: 0, ...first, ...NO_FACTS });
};

test("a holders snapshot stores what the coin's early wallets hold, at any rank and from the same read; not measured while the scanner has not read the coin's first slots", async () => {
  assert.equal(SCAN_EARLY_SLOTS, 10);
  assert.equal(SCAN_EARLY_MAX, 500);
  const repo = new MemScanRepo();
  const [coin, quietCoin, young, other] = [pk(), pk(), pk(), pk()];
  const [creator, sender, launch, sniper9, slot10, soldOut, onlySold, gifted] = [pk(), pk(), pk(), pk(), pk(), pk(), pk(), pk()];
  memCoin(repo, coin, 900, { creator: creator.toBase58(), creatorSender: sender.toBase58() });
  memCoin(repo, quietCoin, 800);
  memCoin(repo, young, 700, { createdSlot: 995 });
  repo.s.starts.set("blocks", 50); // the one source started below every coin here
  repo.s.cursors.set("blocks", 1_000); // read through slot 1000: past slot 109 of the first two coins, short of slot 1004 of the young one
  memWallet(repo, coin, launch, 0);
  memWallet(repo, coin, sniper9, 9);
  memWallet(repo, coin, slot10, 10); // one slot too late to be an early wallet
  memWallet(repo, coin, soldOut, 3); // early, and holds nothing now
  memWallet(repo, coin, onlySold, null); // no first buy on record
  memWallet(repo, coin, bondingCurvePda(coin), 0); // whatever the rows say, the curve is no holder
  memWallet(repo, other, gifted, 0); // an early wallet of another coin
  memWallet(repo, young, launch, 0);
  const crowd = Array.from({ length: 120 }, (_x, i) => ({ owner: pk(), amount: BigInt(1_000 + i) }));
  const accounts = new Map<string, TokenAccount[]>([
    [coin.toBase58(), [
      ...crowd,
      { owner: launch, amount: 30n },
      { owner: launch, amount: 20n }, // two accounts of one wallet are one balance
      { owner: sniper9, amount: 7n }, // far outside the 100 largest, and stored all the same
      { owner: slot10, amount: 600n },
      { owner: soldOut, amount: 0n },
      { owner: onlySold, amount: 900n },
      { owner: gifted, amount: 800n },
      { owner: creator, amount: 9_000n }, // the creator has no buy on record and is looked for all the same
      { owner: sender, amount: 50n }, // and so is the wallet that sent the creation
      { owner: bondingCurvePda(coin), amount: 5_000_000n },
    ]],
    [quietCoin.toBase58(), [{ owner: pk(), amount: 5n }]],
    [young.toBase58(), [{ owner: launch, amount: 5n }]],
  ]);
  const node = holdersNode(accounts, new Map([[coin.toBase58(), 10_000_000n]]));
  node.state.slot = 4_242;
  const lines: string[] = [];
  const scanner = scannerOn(repo, new FakeChain(), {}, { connection: node.connection, now: () => 1_800_000_000, lines });
  assert.deepEqual(await scanner.scanHolders(), { picked: 3, written: 3, failed: 0, outOfBudget: false });
  assert.deepEqual(repo.earlyReads.slice().sort(byText), [coin, quietCoin, young].map((k) => k.toBase58()).sort(byText), "one query per coin");
  assert.equal(node.calls.programAccounts.length, 3, "and no further read of the node for it");
  const saved = repo.s.holders.get(coin.toBase58())!;
  assert.equal(saved.slot, 4_242);
  assert.deepEqual(saved.early, [
    { wallet: creator.toBase58(), amount: "9000" },
    { wallet: launch.toBase58(), amount: "50" },
    { wallet: sender.toBase58(), amount: "50" },
    { wallet: sniper9.toBase58(), amount: "7" },
  ].sort((a, b) => Number(b.amount) - Number(a.amount) || byText(a.wallet, b.wallet)));
  assert.equal(saved.earlyCapped, false);
  assert.equal(saved.top.some((t) => t.wallet === sniper9.toBase58()), false);
  // looked for and none holds: an empty list, which is a measurement
  assert.deepEqual([repo.s.holders.get(quietCoin.toBase58())!.early, repo.s.holders.get(quietCoin.toBase58())!.earlyCapped], [[], false]);
  // the scanner has read 6 of the young coin's first 10 slots: a wallet may still turn up, so nothing is said. The rest of its snapshot is written.
  const y = repo.s.holders.get(young.toBase58())!;
  assert.deepEqual([y.early, y.earlyCapped, y.holders, y.top], [null, false, 1, [{ wallet: launch.toBase58(), amount: "5" }]]);
  // nothing is due while the scanner is short of them: the coin did not trade again
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false });
  repo.s.cursors.set("blocks", 1_003);
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false });
  // A second source far ahead does not make them read: it started above the coin's creation slot.
  repo.s.starts.set("stream", 2_000);
  repo.s.cursors.set("stream", 9_000);
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false });
  // Once one source is past them the coin is measured once more, WITHOUT having traded again (most coins never
  // do), and that snapshot has the list.
  repo.s.cursors.set("blocks", 1_004);
  node.state.slot = 5_100;
  assert.deepEqual(await scanner.scanHolders(), { picked: 1, written: 1, failed: 0, outOfBudget: false });
  assert.deepEqual([repo.s.holders.get(young.toBase58())!.slot, repo.s.holders.get(young.toBase58())!.early], [5_100, [{ wallet: launch.toBase58(), amount: "5" }]]);
  // and it is not due for that reason again
  assert.deepEqual(await scanner.scanHolders(), { picked: 0, written: 0, failed: 0, outOfBudget: false });

  // more early wallets hold the coin than a snapshot keeps: the largest 500 are stored, the row says the list was cut, and the log says it
  const many = pk();
  memCoin(repo, many, 9_999);
  const holders = Array.from({ length: SCAN_EARLY_MAX + 2 }, (_x, i) => ({ owner: pk(), amount: BigInt(10 + i) }));
  holders.forEach((h, i) => memWallet(repo, many, h.owner, i % SCAN_EARLY_SLOTS));
  accounts.set(many.toBase58(), holders);
  assert.equal(lines.some((l) => l.includes("more early wallets hold the coin")), false);
  assert.deepEqual(await scanner.scanHolders(), { picked: 1, written: 1, failed: 0, outOfBudget: false });
  const cut = repo.s.holders.get(many.toBase58())!;
  assert.deepEqual([cut.early!.length, cut.earlyCapped, cut.early![0], cut.early![SCAN_EARLY_MAX - 1]!.amount], [SCAN_EARLY_MAX, true, { wallet: holders[SCAN_EARLY_MAX + 1]!.owner.toBase58(), amount: String(10 + SCAN_EARLY_MAX + 1) }, "12"]);
  assert.equal(lines.filter((l) => l.includes("more early wallets hold the coin")).length, 1);
});

test("SQL: a coin's early wallets in one query, not answered before its first slots were read, and the early list of a snapshot stored as NULL, empty or filled", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    const coin = (mint: string, created: number, creator: string, sender: string | null) =>
      db.query(
        `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature, creator_sender)
         VALUES ($1, '', '', '', $3, 'b', 'TP', 'q', $2, now(), 's', $4)`,
        [mint, created, creator, sender],
      );
    const wallet = (mint: string, w: string, offset: number | null, created = 100) =>
      db.query("INSERT INTO scan_wallets (mint, wallet, bought, buys, first_buy_slot, first_buy_offset, first_buy_signature) VALUES ($1, $2, 1, 1, $3, $4, $5)", [mint, w, offset === null ? null : created + offset, offset, offset === null ? null : "sig"]);
    await coin("M", 100, "creator", "sender");
    await coin("old", 100, "oldCreator", null); // a coin row written before 0008: the wallet that sent its creation is not on file
    await coin("same", 100, "both", "both");
    await coin("young", 995, "yc", "ys");
    await wallet("M", "w0", 0);
    await wallet("M", "w9", 9);
    await wallet("M", "w10", 10);
    await wallet("M", "creator", 0); // the creator bought in its own creation slot: one address, once
    await wallet("M", "noBuy", null);
    await wallet("old", "w0", 2);
    await wallet("young", "y0", 0, 995);
    const early = async (mint: string, slots = SCAN_EARLY_SLOTS) => (await repo.earlyWallets(mint, slots))?.sort(byText) ?? null;
    // no source has a cursor: nothing was read, so nothing is answered
    assert.equal(await early("M"), null);
    await repo.startCursor("blocks", 99);
    await repo.tx((t) => t.moveCursor("blocks", 108));
    assert.equal(await early("M"), null, "slot 109, the last of the coin's first 10, is not read yet");
    assert.deepEqual((await repo.holdersDue(10, [], SCAN_EARLY_SLOTS)).map((c) => c.mint), [], "no coin here has traded");
    await repo.tx((t) => t.moveCursor("blocks", 109));
    assert.deepEqual(await early("M"), ["creator", "sender", "w0", "w9"]);
    assert.deepEqual(await early("M", 1), ["creator", "sender", "w0"], "the span is the caller's");
    assert.deepEqual(await early("old"), ["oldCreator", "w0"]);
    assert.deepEqual(await early("same"), ["both"]);
    assert.equal(await early("young"), null);
    assert.equal(await early("unknown"), null, "a coin with no row");
    // A source far ahead that started above the coin's creation slot did not read the coin's first slots: the
    // furthest cursor of any source is not the test. One source must have read them whole.
    await repo.startCursor("stream", 1_004);
    assert.equal(await early("young"), null);
    await repo.tx((t) => t.moveCursor("blocks", 1_003));
    assert.equal(await early("young"), null);
    await repo.tx((t) => t.moveCursor("blocks", 1_004));
    assert.deepEqual(await early("young"), ["yc", "ys", "y0"].sort(byText));
    const plan = (await db.query("EXPLAIN SELECT w.wallet FROM scan_wallets w WHERE w.mint = 'M' AND w.first_buy_offset < 10")).rows.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(plan, /scan_wallets_(first_buy_idx|pkey)/, "the early wallets are found through an index on the coin");

    // the snapshot row: NULL is "not measured", [] is "none holds", and each snapshot overwrites the last
    const snap = (over: Partial<ScanHoldersRow>) => repo.saveHolders({ mint: "M", slot: 500, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], ...NO_EARLY, ...over });
    const stored = async () => (await db.query("SELECT early, early IS NULL AS unmeasured, early_capped FROM scan_holders WHERE mint = 'M'")).rows[0];
    await snap({});
    assert.deepEqual(await stored(), { early: null, unmeasured: true, early_capped: false });
    await snap({ early: [] });
    assert.deepEqual(await stored(), { early: [], unmeasured: false, early_capped: false });
    const list = Array.from({ length: 500 }, (_x, i) => ({ wallet: `e${String(i).padStart(3, "0")}`, amount: String(18_446_744_073_709_551_615n - BigInt(i)) }));
    await snap({ early: list, earlyCapped: true });
    const full = await stored();
    assert.deepEqual([full.early.length, full.early[0], full.early_capped], [500, { wallet: "e000", amount: "18446744073709551615" }, true]);
    await assert.rejects(snap({ early: [...list, { wallet: "one too many", amount: "1" }] }), /scan_holders_early_check/);
    await snap({ slot: 600 });
    assert.deepEqual(await stored(), { early: null, unmeasured: true, early_capped: false }, "a later snapshot that could not measure them does not keep the older list");

    // A snapshot with no early list is taken once more when one source has read the coin's first slots whole,
    // though the coin did not trade after the snapshot; one that stored the list is not.
    const due = async () => (await repo.holdersDue(10, [], SCAN_EARLY_SLOTS)).map((c) => c.mint);
    await db.query("UPDATE scan_coins SET last_trade_slot = 105 WHERE mint IN ('M', 'old')");
    await db.query("UPDATE scan_coins SET last_trade_slot = 996 WHERE mint = 'young'");
    await db.query("DELETE FROM scan_cursors WHERE source = 'stream'");
    await db.query("UPDATE scan_cursors SET slot = 1003 WHERE source = 'blocks'");
    await repo.saveHolders({ mint: "old", slot: 600, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], early: [], earlyCapped: false });
    await repo.saveHolders({ mint: "young", slot: 1_500, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], ...NO_EARLY });
    assert.deepEqual(await due(), ["M"], "M: no early list and its first slots are read. old: its list is stored. young: slot 1004 is not read yet");
    await db.query("INSERT INTO scan_cursors (source, slot, start_slot, cluster) SELECT 'stream', 9000, 2000, cluster FROM scan_cursors WHERE source = 'blocks'");
    assert.deepEqual(await due(), ["M"], "a source that started above the coin's creation slot did not read its first slots");
    await db.query("UPDATE scan_cursors SET slot = 1004 WHERE source = 'blocks'");
    assert.deepEqual(await due(), ["M", "young"], "oldest snapshot first");
    assert.deepEqual((await repo.holdersDue(10, [], 11)).map((c) => c.mint), ["M"], "the span is the caller's");
    await repo.saveHolders({ mint: "young", slot: 1_600, takenAt: new Date(1_800_000_000_000), supply: 5n, holders: 1, top: [], labelled: [], early: [], earlyCapped: false });
    await snap({ slot: 700, early: [] });
    assert.deepEqual(await due(), [], "each was taken once more, and is not due for this reason again");
  });
});

// ============================================================================================
// 0008: which wallets the funding and the wallet value lookups may be asked about, and what they store
// ============================================================================================
/**
 * Both due queries and both writes, through the repo's own calls only, so the fake and PostgreSQL are held to one
 * and the same answers. Addresses are short made-up text: nothing here is sent anywhere.
 */
async function lookupQueueScenario(repo: TestRepo): Promise<void> {
  const at = (day: number, secs = 0) => new Date((1_800_000_000 + day * 86_400 + secs) * 1000);
  const coin = (mint: string, creator: string, creatorSender: string | null): ScanCoinInsert => ({
    mint, name: "", symbol: "", uri: "", creator, bondingCurve: `curve-${mint}`, tokenProgram: "", quoteMint: "q", createdSlot: 100, createdAt: at(0), createdSignature: `created-${mint}`,
    virtualTokenReserves: 1n, virtualQuoteReserves: 1n, realTokenReserves: 1n, creatorSender, createdTxIndex: null,
  });
  /** A wallet's totals: `offset` null = it never bought (it only sold). */
  const wallet = (mint: string, w: string, offset: number | null): ScanWalletDelta =>
    offset === null
      ? { mint, wallet: w, bought: 0n, sold: 1n, buys: 0, sells: 1, firstBuySlot: null, firstBuyOffset: null, firstBuySignature: null, ...NO_FACTS, firstSellSlot: 150, lastSellSlot: 150 }
      : { mint, wallet: w, bought: 1n, sold: 0n, buys: 1, sells: 0, firstBuySlot: 100 + offset, firstBuyOffset: offset, firstBuySignature: `first-${mint}-${w}`, ...NO_FACTS };
  const holders = (mint: string, slot: number, top: string[], labelled: string[]) =>
    repo.saveHolders({ mint, slot, takenAt: at(0), supply: 1_000n, holders: top.length, top: top.map((w, i) => ({ wallet: w, amount: String(100 - i) })), labelled: labelled.map((w) => ({ wallet: w, amount: "1" })), ...NO_EARLY });
  const kol = (address: string) => repo.saveIdentity({ address, checkedAt: at(0), found: true, label: { displayName: "Test name", sourceUrl: "https://docs.example.test/identity" } });
  const funders = (over: Partial<ScanFundersDueQuery> = {}) => repo.fundersDue({ limit: 100, coins: 10, before: at(0), skip: [], earlySlots: 10, ...over });
  const values = (over: Partial<ScanValuesDueQuery> = {}) => repo.valuesDue({ limit: 100, coins: 10, before: at(0), skip: [], ...over });

  // nothing measured: nothing to ask about
  assert.deepEqual([await funders(), await values()], [[], []]);
  await repo.tx((t) => t.insertCoins([coin("new", "C1", "S1"), coin("old", "C2", null), coin("nosnap", "C3", "S3")]));
  await repo.tx((t) => t.addWallets([
    wallet("new", "E0", 0), wallet("new", "E9", 9), wallet("new", "L10", 10), wallet("new", "K1", 50), wallet("new", "K4", null), wallet("new", "KR", 60),
    wallet("old", "E0", 3), wallet("old", "O1", 2), wallet("old", "L99", 99),
    wallet("nosnap", "N1", 0),
  ]));
  for (const k of ["K1", "K2", "K3", "K4", "KR"]) await kol(k);
  // KR's label is retired: no longer a live label
  await repo.saveIdentity({ address: "KR", checkedAt: at(0), found: false, label: null });
  assert.deepEqual([await funders(), await values()], [[], []], "a coin nobody measured is no coin view: its wallets are not asked about");
  await holders("old", 100, ["T2", "T3"], []);
  // X1 is in the snapshot's labelled list under a label that is not a live kol label today
  await holders("new", 900, ["T1", "T2"], ["K2", "X1"]);
  // a snapshot with no coin row: nothing says who created it, so the funding lookup has no candidate of it
  await holders("ghost", 950, ["G1"], ["K3"]);

  // ---- funding: early buyers, the creator, the sender of the creation, live kol labels that bought or hold ----
  // newest snapshot first, ties by address; E0 is in both coins and is one candidate. L10 (slot 10) is not early,
  // K4 only sold, KR's label is retired, X1 has no live kol label, N1's coin has no snapshot.
  assert.deepEqual(await funders(), ["C1", "E0", "E9", "K1", "K2", "S1", "C2", "O1"]);
  assert.deepEqual(await funders({ limit: 2 }), ["C1", "E0"]);
  assert.deepEqual(await funders({ coins: 1 }), ["C1", "E0", "E9", "K1", "K2", "S1"], "only the coin with the newest snapshot that has a row");
  assert.deepEqual(await funders({ skip: ["C1", "K2"] }), ["E0", "E9", "K1", "S1", "C2", "O1"]);
  assert.deepEqual(await funders({ earlySlots: 3 }), ["C1", "E0", "K1", "K2", "S1", "C2", "O1"], "the early wallets are the ones the query is asked for");
  assert.deepEqual([await funders({ limit: 0 }), await funders({ coins: 0 })], [[], []]);
  // a record: never due again. No record: due again once its check is older than `before`
  const record = { found: true, funder: "F1", funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: 5, fundedSignature: "sig-c1" };
  const none = { found: false, funder: null, funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: null, fundedSignature: null };
  await repo.saveFunder({ address: "C1", checkedAt: at(0), ...record });
  await repo.saveFunder({ address: "E0", checkedAt: at(0), ...none });
  await repo.saveFunder({ address: "E9", checkedAt: at(0), ...record, funder: "F1", funderName: "An exchange", funderType: "exchange", fundedSignature: "sig-e9" });
  assert.deepEqual(await funders(), ["K1", "K2", "S1", "C2", "O1"], "checked at the edge of the period: not yet due");
  assert.deepEqual(await funders({ before: at(0, 1) }), ["E0", "K1", "K2", "S1", "C2", "O1"], "after it, the wallet with no record is asked about again; the ones with a record never");
  assert.deepEqual(await funders({ before: at(9999) }), ["E0", "K1", "K2", "S1", "C2", "O1"]);
  // the answer for E0 after the period: a record now; and "no record" never replaces a record
  await repo.saveFunder({ address: "E0", checkedAt: at(31), ...record, funder: "F2", fundedSlot: 7, fundedSignature: "sig-e0" });
  await repo.saveFunder({ address: "E0", checkedAt: at(40), ...none });
  await repo.saveFunder({ address: "O1", checkedAt: at(31), ...none });
  await repo.saveFunder({ address: "O1", checkedAt: at(32), ...none });
  // A funder the provider names in words that may not be printed: the record is stored without them and says so,
  // and its wallet is never due again, like any wallet with a record.
  await repo.saveFunder({ address: "K1", checkedAt: at(32), ...record, funder: "F3", funderType: "exchange", funderWordsHeld: true, fundedSignature: "sig-k1" });
  assert.deepEqual(await funders({ before: at(9999) }), ["K2", "S1", "C2", "O1"], "K1 has a record now");
  assert.deepEqual((await repo.lookupRows()).funders, [
    { address: "C1", at: "1800000000", found: true, funder: "F1", funder_name: null, funder_type: null, funded_slot: "5", funded_signature: "sig-c1", funder_words_held: false },
    { address: "E0", at: String(1_800_000_000 + 31 * 86_400), found: true, funder: "F2", funder_name: null, funder_type: null, funded_slot: "7", funded_signature: "sig-e0", funder_words_held: false },
    { address: "E9", at: "1800000000", found: true, funder: "F1", funder_name: "An exchange", funder_type: "exchange", funded_slot: "5", funded_signature: "sig-e9", funder_words_held: false },
    { address: "K1", at: String(1_800_000_000 + 32 * 86_400), found: true, funder: "F3", funder_name: null, funder_type: "exchange", funded_slot: "5", funded_signature: "sig-k1", funder_words_held: true },
    { address: "O1", at: String(1_800_000_000 + 32 * 86_400), found: false, funder: null, funder_name: null, funder_type: null, funded_slot: null, funded_signature: null, funder_words_held: false },
  ]);

  // ---- wallet value: the largest holders and the labelled holders of the newest snapshots ----
  assert.deepEqual(await values(), ["G1", "K3", "K2", "T1", "T2", "X1", "T3"]);
  assert.deepEqual(await values({ limit: 3 }), ["G1", "K3", "K2"]);
  assert.deepEqual(await values({ coins: 2 }), ["G1", "K3", "K2", "T1", "T2", "X1"]);
  assert.deepEqual(await values({ skip: ["G1", "T2"] }), ["K3", "K2", "T1", "X1", "T3"]);
  assert.deepEqual([await values({ limit: 0 }), await values({ coins: 0 })], [[], []]);
  await repo.saveWalletValue({ address: "T1", checkedAt: at(0), totalUsd: "10000.01", complete: true });
  await repo.saveWalletValue({ address: "G1", checkedAt: at(0), totalUsd: "0.00", complete: true });
  assert.deepEqual(await values(), ["K3", "K2", "T2", "X1", "T3"], "checked at the edge of the period: not yet due");
  assert.deepEqual(await values({ before: at(0, 1) }), ["G1", "K3", "K2", "T1", "T2", "X1", "T3"], "after the period every wallet is due again");
  // a recheck overwrites the one row: the newest figure, and whether it is whole
  await repo.saveWalletValue({ address: "T1", checkedAt: at(2), totalUsd: "123456789012345678.90", complete: false });
  assert.deepEqual((await repo.lookupRows()).values, [
    { address: "G1", at: "1800000000", found: true, total_usd: "0.00", complete: true },
    { address: "T1", at: String(1_800_000_000 + 2 * 86_400), found: true, total_usd: "123456789012345678.90", complete: false },
  ]);
}

test("which wallets the funding and the wallet value lookups may be asked about, and what an answer stores", async () => {
  await lookupQueueScenario(new MemScanRepo());
});

test("SQL: the funding and the wallet value queues and rows are the same in PostgreSQL, the checks refuse a half-written row, and no column could hold a key", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    await lookupQueueScenario(repo);
    const at = new Date(1_800_000_000_000);
    // a record without its funder, and "no record" with one, are refused by the table itself
    await assert.rejects(repo.saveFunder({ address: "BAD", checkedAt: at, found: true, funder: null, funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: 1, fundedSignature: "s" }), /scan_funders_found_check/);
    await assert.rejects(repo.saveFunder({ address: "BAD", checkedAt: at, found: false, funder: "F", funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: null, fundedSignature: null }), /scan_funders_found_check/);
    await assert.rejects(repo.saveFunder({ address: "BAD", checkedAt: at, found: false, funder: null, funderName: "A name", funderType: null, funderWordsHeld: false, fundedSlot: null, fundedSignature: null }), /scan_funders_found_check/);
    await assert.rejects(repo.saveFunder({ address: "BAD", checkedAt: at, found: false, funder: null, funderName: null, funderType: null, funderWordsHeld: true, fundedSlot: null, fundedSignature: null }), /scan_funders_found_check/);
    await assert.rejects(repo.saveWalletValue({ address: "BAD", checkedAt: at, totalUsd: "-1.00", complete: true }), /scan_wallet_values_total_usd_check/);
    await assert.rejects(repo.saveWalletValue({ address: "BAD", checkedAt: at, totalUsd: "1234567890123456789.00", complete: true }), /numeric field overflow/);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM (SELECT address FROM scan_funders WHERE address = 'BAD' UNION ALL SELECT address FROM scan_wallet_values WHERE address = 'BAD') x")).rows[0].n, 0);
    // the two tables the lookups write have these columns and no other
    const cols = (await db.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_name IN ('scan_funders', 'scan_wallet_values') ORDER BY 1")).rows.map((r) => r.c);
    assert.deepEqual(cols, [
      "scan_funders.address", "scan_funders.checked_at", "scan_funders.found", "scan_funders.funded_signature", "scan_funders.funded_slot", "scan_funders.funder", "scan_funders.funder_name", "scan_funders.funder_type", "scan_funders.funder_words_held",
      "scan_wallet_values.address", "scan_wallet_values.checked_at", "scan_wallet_values.complete", "scan_wallet_values.found", "scan_wallet_values.total_usd",
    ]);
    // the early wallets are found through the index made for them
    const plan = (await db.query("EXPLAIN SELECT w.wallet FROM scan_wallets w WHERE w.mint = 'new' AND w.first_buy_offset < 10")).rows.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(plan, /scan_wallets_first_buy_idx|scan_wallets_pkey/);
  });
});

// ============================================================================================
// the SOL/USD price (price.ts, migration 0009): two real reads of Pyth's two price feed accounts
// ============================================================================================
interface PythFixtureAccount {
  address: string;
  owner: string;
  lamports: number;
  space: number;
  executable: boolean;
  data: string;
}
/**
 * packages/sdk/test/fixtures/pyth-sol-usd.json: two real reads of Pyth's two sponsored SOL/USD accounts on
 * mainnet-beta (public chain data). Read 0 holds the receiver's account alone, read 1 both accounts in one answer.
 */
const pythReads = (JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/sdk/test/fixtures/pyth-sol-usd.json"), "utf8")) as { reads: { method: string; contextSlot: number; accounts: PythFixtureAccount[] }[] }).reads;
const [PYTH_PRIMARY, PYTH_COMPAT] = PYTH_SOL_USD_ACCOUNTS;
/** A node that answers getMultipleAccountsInfoAndContext with the accounts it serves, in the order asked for; any other address is missing. */
class PriceNode {
  calls: { keys: string[]; commitment: unknown }[] = [];
  private slot = 0;
  private accounts = new Map<string, PythFixtureAccount>();
  /** Serves read `i` of the fixture, its slot and its accounts, each account through `edit`. */
  serve(i: number, edit: (a: PythFixtureAccount) => PythFixtureAccount = (a) => a): void {
    this.slot = pythReads[i].contextSlot;
    this.accounts = new Map(pythReads[i].accounts.map((a) => [a.address, edit(a)]));
  }
  readonly connection = {
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[], commitment: unknown) => {
      this.calls.push({ keys: keys.map((k) => k.toBase58()), commitment });
      return {
        context: { slot: this.slot },
        value: keys.map((k) => {
          const a = this.accounts.get(k.toBase58());
          return a ? { data: Buffer.from(a.data, "base64"), owner: new PublicKey(a.owner), lamports: a.lamports, executable: a.executable, rentEpoch: 0 } : null;
        }),
      };
    },
  };
}

/**
 * Five passes of the price task over the two real reads: the older read alone (the other account missing), both
 * accounts together, the same answer again, the older read again, and both accounts refused. Then the same rule
 * straight on the repo.
 */
async function priceScenario(repo: TestRepo): Promise<void> {
  const W = WSOL_MINT.toBase58();
  const node = new PriceNode();
  let now = 1_796_749_362 + 20;
  const scanner = scannerOn(repo, new FakeChain(), { price: { enabled: true } }, { connection: node.connection, now: () => now, cluster: "mainnet-beta" });
  assert.equal(scanner.priceOn, true);

  // 1. the older read: the receiver's account alone, the other one missing. There is no row yet: it is written
  node.serve(0);
  assert.deepEqual(await scanner.scanPrice(), { reads: 1, refused: [{ account: PYTH_COMPAT.account, why: "missing" }], kept: { account: PYTH_PRIMARY.account, publishTime: 1_796_749_362 }, saved: true, fresh: true });
  assert.deepEqual(await repo.priceRows(), [{
    quote_mint: W, price: "5900000100", conf: "1770800", expo: "-8", publish_time: "1796749362", posted_slot: "479068872", read_slot: "479069004", read_at: String(now),
    account: PYTH_PRIMARY.account, feed_id: PYTH_SOL_USD_FEED_ID, cluster: "mainnet-beta", source: "pyth",
  }]);

  // 2. both accounts in one answer: of two valid reads the newer is kept (the Core Compatible account's, 13 seconds
  // newer than the other), and it replaces every column of the row
  now = 1_796_749_405 + 5;
  node.serve(1);
  assert.deepEqual(await scanner.scanPrice(), { reads: 1, refused: [], kept: { account: PYTH_COMPAT.account, publishTime: 1_796_749_405 }, saved: true, fresh: true });
  const newest: PriceRow = {
    quote_mint: W, price: "5893878076", conf: "1891024", expo: "-8", publish_time: "1796749405", posted_slot: "479069067", read_slot: "479069087", read_at: String(now),
    account: PYTH_COMPAT.account, feed_id: PYTH_SOL_USD_FEED_ID, cluster: "mainnet-beta", source: "pyth",
  };
  assert.deepEqual(await repo.priceRows(), [newest]);

  // 3. the same answer a minute later: a publish time only as new as the row's writes nothing, not even the read slot or time
  now += 60;
  assert.deepEqual(await scanner.scanPrice(), { reads: 1, refused: [], kept: { account: PYTH_COMPAT.account, publishTime: 1_796_749_405 }, saved: false, fresh: true });
  assert.deepEqual(await repo.priceRows(), [newest]);

  // 4. the older read again (a node that lags): an older publish time never overwrites a newer row
  node.serve(0);
  assert.deepEqual(await scanner.scanPrice(), { reads: 1, refused: [{ account: PYTH_COMPAT.account, why: "missing" }], kept: { account: PYTH_PRIMARY.account, publishTime: 1_796_749_362 }, saved: false, fresh: true });
  assert.deepEqual(await repo.priceRows(), [newest]);

  // 5. both refused: the receiver's account owned by the other receiver, the other account one byte short. Nothing is written
  node.serve(1, (a) => (a.address === PYTH_PRIMARY.account ? { ...a, owner: PYTH_COMPAT.owner } : { ...a, data: Buffer.from(a.data, "base64").subarray(0, 133).toString("base64") }));
  assert.deepEqual(await scanner.scanPrice(), { reads: 1, refused: [{ account: PYTH_PRIMARY.account, why: "wrong-owner" }, { account: PYTH_COMPAT.account, why: "wrong-length" }], kept: null, saved: false, fresh: false });
  assert.deepEqual(await repo.priceRows(), [newest]);

  // one call a pass, for both accounts in the order of PYTH_SOL_USD_ACCOUNTS, at confirmed
  assert.deepEqual(node.calls, Array.from({ length: 5 }, () => ({ keys: [PYTH_PRIMARY.account, PYTH_COMPAT.account], commitment: "confirmed" })));
  const report = scanner.report();
  assert.deepEqual([report.totals.priceReads, report.totals.priceSaved, report.totals.priceRefused], [5, 2, 4], "five calls, two rows written, four accounts refused");
  assert.deepEqual(report.price, { on: true, publishedAt: new Date(1_796_749_405 * 1000).toISOString(), missedPasses: 1, refused: ["wrong-owner", "wrong-length"] });

  // the same rule straight on the repo, with the row of pass 2
  const row: ScanQuotePriceRow = { quoteMint: W, price: 5_893_878_076n, conf: 1_891_024n, expo: -8, publishTime: 1_796_749_405n, postedSlot: 479_069_067n, readSlot: 479_069_087, readAt: new Date(now * 1000), account: PYTH_COMPAT.account, feedId: PYTH_SOL_USD_FEED_ID, cluster: "mainnet-beta" };
  assert.equal(await repo.savePrice({ ...row, readSlot: row.readSlot + 1 }), false, "an equal publish time is not newer");
  assert.equal(await repo.savePrice({ ...row, publishTime: row.publishTime - 1n }), false, "an older publish time never overwrites");
  assert.deepEqual(await repo.priceRows(), [newest]);
  // a test row one second newer (not a price anyone read) writes every column, a posted slot the read did not give included
  assert.equal(await repo.savePrice({ ...row, publishTime: row.publishTime + 1n, postedSlot: null, readSlot: row.readSlot + 2 }), true);
  assert.deepEqual(await repo.priceRows(), [{ ...newest, publish_time: "1796749406", posted_slot: null, read_slot: "479069089", read_at: String(now) }]);
}

test("the SOL/USD price: one call for both accounts a pass, the newer of two valid reads kept, a missing or refused account writing nothing, and an older or equal publish time never overwriting the row", async () => {
  await priceScenario(new MemScanRepo());
});

test("SQL: the SOL/USD price row is the same in PostgreSQL (0009): an older publish time never overwrites a newer row, the checks refuse a bad row, and savePrice writes every column of the table", { skip }, async () => {
  await withDb(async (db) => {
    const repo = new PgTestRepo(db);
    await priceScenario(repo);
    // the 0009 table has exactly the columns savePrice writes (read_at's default is never used)
    const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'scan_quote_prices' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
    assert.deepEqual(cols, ["quote_mint", "price", "conf", "expo", "publish_time", "posted_slot", "read_slot", "read_at", "account", "feed_id", "cluster", "source"]);
    // the checks refuse a bad row, even one with a later publish time, and the stored row stays as it was
    const before = await repo.priceRows();
    const later: ScanQuotePriceRow = { quoteMint: WSOL_MINT.toBase58(), price: 1n, conf: 0n, expo: -8, publishTime: 1_900_000_000n, postedSlot: 0n, readSlot: 0, readAt: new Date(1_900_000_000 * 1000), account: PYTH_PRIMARY.account, feedId: PYTH_SOL_USD_FEED_ID, cluster: "mainnet-beta" };
    const bad: [Partial<Record<keyof ScanQuotePriceRow, unknown>>, string][] = [[{ price: 0n }, "price"], [{ price: -1n }, "price"], [{ conf: -1n }, "conf"], [{ postedSlot: -1n }, "posted_slot"], [{ readSlot: -1 }, "read_slot"], [{ cluster: "mainnet" }, "cluster"]];
    for (const [change, check] of bad) await assert.rejects(repo.savePrice({ ...later, ...change } as ScanQuotePriceRow), new RegExp(`scan_quote_prices_${check}_check`), `${check} is checked`);
    assert.deepEqual(await repo.priceRows(), before, "a refused row writes nothing");
    // the widest figures Pyth stores fit NUMERIC(20,0) exactly: an i64 price and a u64 confidence
    assert.equal(await repo.savePrice({ ...later, price: 2n ** 63n - 1n, conf: 2n ** 64n - 1n }), true);
    const [widest] = await repo.priceRows();
    assert.deepEqual([widest.price, widest.conf, widest.publish_time, widest.posted_slot, widest.read_slot], ["9223372036854775807", "18446744073709551615", "1900000000", "0", "0"]);
  });
});
