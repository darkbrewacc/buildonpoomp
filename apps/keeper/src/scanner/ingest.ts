// The coin scanner's ingest: one slot's transactions in, one database
// transaction out (docs/SCANNER.md sections 3 and 5).
//
// Two steps, both tested with a fake database:
//   1. `planSlot` (pure): `parsePumpTransaction` of @bop/sdk on every
//      transaction, then what the slot writes. A pool event carries no mint,
//      so a pool trade is given its coin from the pools the scanner knows
//      (`scan_coins.pool`, and a move to a pool read in the same slot). A
//      pool with no coin row is skipped and counted, never guessed at, and
//      so is a curve trade of a coin with no row: nothing could list it, and
//      its totals would start in the middle of the coin's life.
//   2. `applySlot`: the statements, in one database transaction. A creation
//      never rewrites a stored coin. Trades are inserted with ON CONFLICT DO
//      NOTHING, and `scan_wallets` is added to ONLY from the rows that were
//      actually inserted, so reading a transaction twice changes nothing.
//      The cursor moves in the same transaction; a slot at or below the
//      cursor is not applied at all, and a slot another source has already
//      read only moves this source's cursor (after a prune the trade rows
//      can no longer say that a slot's trades are in the totals).
//
// A slot with an event that did not decode is planned and never applied: the
// scanner holds its cursor there (scanner.ts).
//
// Three facts about a transaction ride on its rows (migration 0008): where it
// sat in its block (`txIndex`, counted by the source over every transaction
// of the block), the account that paid its network fee, and the lamports it
// moved to an address in Jito's documented list of tip accounts (`tipPaid` of
// @bop/sdk). `parsePumpTransaction` reads them once per transaction and they
// are copied here onto each of its trade rows, so the wallet totals can say
// them about a first buy. A fact the source or the node did not give is
// stored as NULL, not measured, and never as zero.
//
// The figures are the SDK's (`applyTradesToWallets`): nothing is computed
// here that the SDK does not define, and nothing is a score or a verdict.
// Nothing here signs, sends or reads a node.
import { applyTradesToWallets, parsePumpTransaction, tradePrice, type PumpTransactionEvents, type ScanCreation, type ScanPoolTrade, type TradeRecord } from "@bop/sdk";
import { tradeKey, type ScanCoinInsert, type ScanCoinRef, type ScanCoinTouch, type ScanTradeRow, type ScanTx, type ScanWalletDelta } from "../repo-scan.js";
import type { ScanSlot } from "./source.js";

/** What a slot's events refer to: the mints whose coin row matters and the pools whose coin has to be found. */
export interface SlotRefs {
  mints: string[];
  pools: string[];
}
/** Counted, never guessed at. All of them are numbers of events. */
export interface SlotSkips {
  /** Pool trades whose pool has no coin row (the coin was created before the scanner started, or was never on the curve). */
  poolTradesWithoutCoin: number;
  /** Curve trades of a coin with no creation row (the coin was created before the scanner started). Not stored, as its pool trades are not. */
  curveTradesWithoutCoin: number;
  /** Completions and moves to a pool of a coin with no creation row: there is no row to write them on. */
  eventsWithoutCoin: number;
  /** PumpSwap pools that are not a pump.fun coin's own pool, and a second pool for a coin that already has one. */
  otherPools: number;
  /** Events whose body did not decode with the vendored layout. A slot that has one is not stored (`SlotPlan.undecoded`). */
  undecoded: number;
}
/** One event that did not decode: where it is and what it should have been. Public chain data, for the log. */
export interface SlotUndecoded {
  signature: string;
  eventIndex: number;
  event: string;
}
export interface SlotPlan {
  source: string;
  slot: number;
  /** pump.fun and PumpSwap events in the slot, the ones the scanner does not read included. */
  events: number;
  coins: ScanCoinInsert[];
  completions: { mint: string; slot: number }[];
  links: { mint: string; pool: string }[];
  /** In chain order: the block's transaction order, then the event's position in its transaction. */
  trades: ScanTradeRow[];
  /** Creation slot of every coin with a row that this slot's trades touch (base58 mint -> slot). */
  createdSlots: Map<string, number>;
  skips: SlotSkips;
  /** The events of the slot that did not decode. Not empty: the slot must not be applied, or those events are lost for good. */
  undecoded: SlotUndecoded[];
  /** What the scanner may remember once the slot is stored: coins with a row, and pool to coin. */
  learned: { coins: ScanCoinRef[]; pools: [pool: string, mint: string][] };
}
export interface SlotResult {
  /** False when the slot was at or below the cursor: nothing was written. */
  applied: boolean;
  coins: number;
  trades: number;
  wallets: number;
}

/** Postgres text refuses a NUL character, and a creator can type one. Nothing else of the text is changed. */
const noNul = (s: string): string => (s.includes("\u0000") ? s.replaceAll("\u0000", "") : s);

/** Every pump.fun event of the slot, transaction by transaction. */
export function parseSlot(slot: ScanSlot): PumpTransactionEvents[] {
  return slot.transactions.map((t) => parsePumpTransaction(t.tx, t.signature));
}

/** What `planSlot` has to be told about before it can plan: asked of the scanner's memory first, then of the database. */
export function slotRefs(events: readonly PumpTransactionEvents[]): SlotRefs {
  const mints = new Set<string>();
  const pools = new Set<string>();
  for (const e of events) {
    for (const c of e.creations) mints.add(c.mint.toBase58());
    for (const t of e.trades) mints.add(t.mint.toBase58());
    for (const c of e.completions) mints.add(c.mint.toBase58());
    for (const m of e.migrations) mints.add(m.mint.toBase58());
    for (const p of e.poolCreations) if (p.canonical) mints.add(p.baseMint.toBase58());
    for (const t of e.poolTrades) pools.add(t.pool.toBase58());
  }
  return { mints: [...mints], pools: [...pools] };
}

function coinRow(c: ScanCreation, readAt: Date): ScanCoinInsert {
  return {
    mint: c.mint.toBase58(),
    name: noNul(c.name),
    symbol: noNul(c.symbol),
    uri: noNul(c.uri),
    creator: c.creator.toBase58(),
    bondingCurve: c.bondingCurve.toBase58(),
    tokenProgram: c.tokenProgram?.toBase58() ?? "",
    quoteMint: c.quoteMint.toBase58(),
    createdSlot: c.slot,
    // as the keeper's own trade rows: the block's time, and the time of reading for a block the node gave no time for
    createdAt: c.blockTime !== null ? new Date(c.blockTime * 1000) : readAt,
    createdSignature: c.signature,
    virtualTokenReserves: c.virtualTokenReserves,
    virtualQuoteReserves: c.virtualQuoteReserves,
    realTokenReserves: c.realTokenReserves,
    // the event's `user` sent the creation; its `creator` is who pump.fun records as the creator. Both are stored as read.
    creatorSender: c.user.toBase58(),
    createdTxIndex: c.txIndex,
  };
}
/** The three facts of a row's transaction, as `parsePumpTransaction` read them. */
type TxFacts = Pick<PumpTransactionEvents, "txIndex" | "feePayer" | "tip">;
function tradeRow(t: Omit<TradeRecord, "mint" | "quoteMint">, mint: string, readAt: Date, of: TxFacts): ScanTradeRow {
  return {
    mint,
    signature: t.signature,
    eventIndex: t.eventIndex,
    slot: t.slot,
    blockTime: t.blockTime !== null ? new Date(t.blockTime * 1000) : readAt,
    venue: t.venue,
    side: t.side,
    trader: t.trader?.toBase58() ?? null,
    tokenAmount: t.tokenAmount,
    quoteAmount: t.quoteAmount,
    price: tradePrice(t),
    marketCapAfter: t.marketCapAfter,
    feeProtocol: t.feeProtocol,
    feeCreator: t.feeCreator,
    feeLp: t.feeLp,
    feeBlock0: t.feeBlock0,
    feeBuyback: t.feeBuyback,
    txIndex: of.txIndex,
    feePayer: of.feePayer?.toBase58() ?? null,
    tip: of.tip,
    // a curve row's price is the curve's two virtual reserves after the trade, as the event printed them
    curveReserves: t.venue === "curve" && t.priceDen > 0n ? { virtualToken: t.priceDen, virtualQuote: t.priceNum } : null,
  };
}

/**
 * Pure: what one slot writes. `known` is every coin row the slot refers to
 * (`slotRefs`), from the scanner's memory or the database: a coin that is not
 * in it has no row.
 */
export function planSlot(source: string, slot: ScanSlot, events: readonly PumpTransactionEvents[], known: readonly ScanCoinRef[], readAt: Date = new Date()): SlotPlan {
  // copies: nothing the caller remembers changes until the slot is stored
  const coins = new Map<string, ScanCoinRef>(known.map((c) => [c.mint, { ...c }]));
  const poolOf = new Map<string, string>();
  for (const c of coins.values()) if (c.pool !== null) poolOf.set(c.pool, c.mint);
  const skips: SlotSkips = { poolTradesWithoutCoin: 0, curveTradesWithoutCoin: 0, eventsWithoutCoin: 0, otherPools: 0, undecoded: 0 };
  const plan: SlotPlan = { source, slot: slot.slot, events: 0, coins: [], completions: [], links: [], trades: [], createdSlots: new Map(), skips, undecoded: [], learned: { coins: [], pools: [] } };

  // First the coins and the pools of the whole slot, so a trade in a pool is given its coin even when the move to
  // that pool is in the same slot, or the same transaction.
  for (const e of events) {
    plan.events += e.eventCount;
    skips.undecoded += e.undecoded.length;
    for (const u of e.undecoded) plan.undecoded.push({ signature: e.signature, eventIndex: u.eventIndex, event: u.event });
    for (const c of e.creations) {
      const mint = c.mint.toBase58();
      // a coin that has a row keeps it: a second creation of a mint is never written over the first
      if (coins.has(mint)) continue;
      plan.coins.push(coinRow(c, readAt));
      coins.set(mint, { mint, createdSlot: c.slot, pool: null });
    }
  }
  const link = (mint: string, pool: string) => {
    const coin = coins.get(mint);
    if (!coin) return void (skips.eventsWithoutCoin += 1);
    if (coin.pool === pool) return;
    // one pool per coin, one coin per pool: the first one read stays
    if (coin.pool !== null || poolOf.has(pool)) return void (skips.otherPools += 1);
    coin.pool = pool;
    poolOf.set(pool, mint);
    plan.links.push({ mint, pool });
  };
  for (const e of events) {
    for (const c of e.completions) {
      const mint = c.mint.toBase58();
      if (coins.has(mint)) plan.completions.push({ mint, slot: c.slot });
      else skips.eventsWithoutCoin += 1;
    }
    for (const m of e.migrations) link(m.mint.toBase58(), m.pool.toBase58());
    for (const p of e.poolCreations) {
      if (p.canonical) link(p.baseMint.toBase58(), p.pool.toBase58());
      else skips.otherPools += 1;
    }
  }

  for (const e of events) {
    const rows: ScanTradeRow[] = [];
    for (const t of e.trades) {
      const mint = t.mint.toBase58();
      // As a pool trade of such a coin: counted, not stored. Its wallet rows would never be listed under a coin,
      // would never be pruned, and their totals would miss every buy before the scanner started.
      if (!coins.has(mint)) skips.curveTradesWithoutCoin += 1;
      else rows.push(tradeRow(t, mint, readAt, e));
    }
    for (const t of e.poolTrades as readonly ScanPoolTrade[]) {
      const mint = poolOf.get(t.pool.toBase58());
      if (mint === undefined) skips.poolTradesWithoutCoin += 1;
      else rows.push(tradeRow(t, mint, readAt, e));
    }
    rows.sort((a, b) => a.eventIndex - b.eventIndex);
    plan.trades.push(...rows);
  }
  for (const r of plan.trades) {
    const coin = coins.get(r.mint);
    if (coin) plan.createdSlots.set(r.mint, coin.createdSlot);
  }
  plan.learned.coins = [...coins.values()];
  plan.learned.pools = [...poolOf];
  return plan;
}

/**
 * Pure: what trade rows add to `scan_wallets`, by `applyTradesToWallets` of
 * @bop/sdk. Pass the rows in chain order, and only rows that were not stored
 * before.
 *
 * A first buy is written only with its slot offset. `planSlot` stores trades
 * only for coins with a creation row, so every row here has one; were a row
 * ever given without it, its wallet keeps all three first-buy fields empty,
 * because the first buy read is then not known to be the wallet's first, and
 * the four facts of that transaction stay empty with them.
 *
 * The facts of the first-buy transaction (its position in the block, its fee
 * payer, the coins bought in it, its tip) come from the row that is the first
 * buy. One that the row did not carry is null: not measured, never zero. The
 * sale slots are the lowest and the highest slot among the wallet's sales in
 * these rows, whether or not it has a first buy.
 */
export function walletDeltas(rows: readonly ScanTradeRow[], createdSlots: ReadonlyMap<string, number>): ScanWalletDelta[] {
  return applyTradesToWallets(rows, createdSlots).map((t) => {
    const measured = t.firstBuySlot !== null && t.firstBuySignature !== null && t.firstBuySlotOffset !== null && t.firstBuySlotOffset >= 0;
    return {
      mint: t.mint,
      wallet: t.wallet,
      bought: t.tokensBought,
      sold: t.tokensSold,
      buys: t.buyCount,
      sells: t.sellCount,
      firstBuySlot: measured ? t.firstBuySlot : null,
      firstBuyOffset: measured ? t.firstBuySlotOffset : null,
      firstBuySignature: measured ? t.firstBuySignature : null,
      firstBuyTxIndex: measured ? t.firstBuyTxIndex : null,
      firstBuyFeePayer: measured ? t.firstBuyFeePayer : null,
      firstBuyAmount: measured ? t.firstBuyAmount : null,
      firstBuyTip: measured ? t.firstBuyTip : null,
      firstSellSlot: t.firstSellSlot,
      lastSellSlot: t.lastSellSlot,
    };
  });
}

/** Pure: per coin, the newest slot among the rows and the newest curve row's reserves. Rows in chain order. */
export function coinTouches(rows: readonly ScanTradeRow[]): ScanCoinTouch[] {
  const out = new Map<string, ScanCoinTouch>();
  for (const r of rows) {
    let t = out.get(r.mint);
    if (!t) out.set(r.mint, (t = { mint: r.mint, lastTradeSlot: r.slot, reserves: null }));
    if (r.slot > t.lastTradeSlot) t.lastTradeSlot = r.slot;
    if (r.curveReserves && (t.reserves === null || r.slot >= t.reserves.slot)) t.reserves = { ...r.curveReserves, slot: r.slot };
  }
  return [...out.values()];
}

/**
 * Writes one planned slot inside the database transaction it is given. The
 * order matters: coins before the rows that refer to them, the wallet totals
 * from the trade rows that were new, the cursor last.
 */
export async function applySlot(t: ScanTx, plan: SlotPlan): Promise<SlotResult> {
  const at = await t.lockCursor(plan.source);
  // already read: reading a slot twice changes nothing, also after its trade rows were pruned
  if (at !== null && at >= plan.slot) return { applied: false, coins: 0, trades: 0, wallets: 0 };
  if (plan.undecoded.length > 0) throw new Error(`slot ${plan.slot} holds ${plan.undecoded.length} event(s) that did not decode and must not be stored without them`);
  // Another source has read this slot: everything of it is stored, and only this source's cursor moves. The trade
  // rows' primary key says the same while the rows are there; after a prune only the other source's range does.
  if (await t.readByAnother(plan.source, plan.slot)) {
    await t.moveCursor(plan.source, plan.slot);
    return { applied: true, coins: 0, trades: 0, wallets: 0 };
  }
  const coins = plan.coins.length > 0 ? await t.insertCoins(plan.coins) : [];
  for (const c of plan.completions) await t.setComplete(c.mint, c.slot);
  for (const l of plan.links) await t.setPool(l.mint, l.pool);
  let trades = 0;
  let wallets = 0;
  if (plan.trades.length > 0) {
    const inserted = await t.insertTrades(plan.trades);
    const fresh = plan.trades.filter((r) => inserted.has(tradeKey(r)));
    trades = fresh.length;
    if (fresh.length > 0) {
      const deltas = walletDeltas(fresh, plan.createdSlots);
      wallets = deltas.length;
      if (deltas.length > 0) await t.addWallets(deltas);
      await t.touchCoins(coinTouches(fresh));
    }
  }
  await t.moveCursor(plan.source, plan.slot);
  return { applied: true, coins: coins.length, trades, wallets };
}

/** A zeroed `SlotSkips`, and adding one to another: the scanner keeps a running count for /healthz and the log. */
export const noSkips = (): SlotSkips => ({ poolTradesWithoutCoin: 0, curveTradesWithoutCoin: 0, eventsWithoutCoin: 0, otherPools: 0, undecoded: 0 });
export function addSkips(into: SlotSkips, more: SlotSkips): void {
  for (const k of Object.keys(more) as (keyof SlotSkips)[]) into[k] += more[k];
}
