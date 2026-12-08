// The coin scanner's reading side (docs/SCANNER.md).
//
// The vault keeper follows the coins launched here, one coin at a time, and
// `parseTradeEvents` needs the coin's mint in advance. The scanner follows
// pump.fun itself, so it cannot know the mint first: `parsePumpTransaction`
// reads one fetched transaction and returns every pump.fun and PumpSwap event
// in it, for all coins at once.
//
// Three parts:
//   1. `parsePumpTransaction`: creations, curve trades, completions, moves to
//      a pool, pool creations and pool trades of one transaction. Pool events
//      carry no mint, so pool trades come back keyed by their pool and the
//      caller maps pool to coin.
//   2. the figures of docs/SCANNER.md section 4, as pure functions over rows:
//      `applyTradesToWallets`, `topBuyers`, `launchFigures`, `holdersTop`.
//      They print what was read and its rule, never a score or a verdict.
//      (The figures that compare wallets with each other are in `signals.ts`.)
//   3. `scanExcludedOwners`: who holds a coin without being a holder, for a
//      coin with no vault.
//
// Nothing here signs, sends or reads a node: every function is pure, and the
// transaction is fetched by the caller. Amounts are bigint base units (the
// row functions also take the decimal strings a NUMERIC column gives back);
// nothing is a float.
//
// A wallet is a wallet, not a person. "First buy" here goes by the `user` of
// pump.fun's own trade event, which is what `scan_wallets` is built from; the
// early-buy rule of `early.ts` goes by balance changes instead, so the two
// can differ for a buy whose coins land in someone else's account.
import { utils } from "@coral-xyz/anchor";
import { PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { BURN_ADDRESSES, LAUNCH_SLOT_SPAN, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, SNIPER_DISPLAY_SLOTS, WSOL_MINT } from "./constants.js";
import { PUMP_DISCRIMINATORS } from "./generated/pump-layout.js";
import { bondingCurvePda, boostVaultAuthorityPda, canonicalPoolPda, pumpPoolAuthorityPda } from "./pda.js";
import { PUMP_AMM_EVENT_IDL, PUMP_EVENT_IDL, decodePumpAmmScanEvent, decodePumpScanEvent, type DecodedPumpEvent } from "./pump-events.js";
import { type TradeRecord, parseTradeEvents } from "./trade.js";

// ---- one transaction ---------------------------------------------------------------------------
/**
 * What `parsePumpTransaction` reads of a transaction. A `getTransaction`
 * answer fits as it is. An entry of a `getBlock` answer carries no slot and no
 * time of its own: pass `{ slot, blockTime: block.blockTime, meta, transaction }`.
 */
export type ScanTransaction = Pick<VersionedTransactionResponse, "slot" | "meta"> & {
  blockTime?: number | null;
  /**
   * Position of the transaction in its block, counted from 0 over EVERY
   * transaction as the node lists the block (votes and failed ones included).
   * Only the caller that read the whole block knows it; leave it out, or pass
   * null, when it is not known (a `getTransaction` answer does not carry it).
   */
  txIndex?: number | null;
  transaction: Pick<VersionedTransactionResponse["transaction"], "message">;
};

/** What every event of a transaction carries. `eventIndex` counts the pump.fun and PumpSwap events of the transaction in the order the node lists them, the same count `parseTradeEvents` writes into `TradeRecord.eventIndex`, so (signature, eventIndex) names one event for good. */
export interface ScanEventCommon {
  signature: string;
  eventIndex: number;
  slot: number;
  /** Unix seconds; null when the node did not report a block time. */
  blockTime: number | null;
  /** `ScanTransaction.txIndex` of the transaction the event is in; null = not known, never 0. */
  txIndex: number | null;
}

/** A coin was created (`CreateEvent`). The texts are whatever the creator typed: never trusted, never rendered as markup. */
export interface ScanCreation extends ScanEventCommon {
  mint: PublicKey;
  name: string;
  symbol: string;
  uri: string;
  /** The coin's creator as pump.fun records it (the address its creator fees accrue to). */
  creator: PublicKey;
  /** The wallet that sent the create. */
  user: PublicKey;
  bondingCurve: PublicKey;
  /** The token program the mint lives in; null when the event carries the zero key. */
  tokenProgram: PublicKey | null;
  /** Wrapped SOL when the event carries the zero key, which is how the curve writes a SOL coin. */
  quoteMint: PublicKey;
  tokenTotalSupply: bigint;
  /** The curve's reserves at creation. `virtualQuoteReserves` is `virtual_quote_reserves`, or `virtual_sol_reserves` when that is 0. */
  virtualTokenReserves: bigint;
  virtualQuoteReserves: bigint;
  realTokenReserves: bigint;
}

/** A coin's curve filled (`CompleteEvent`). The coin is not in a pool yet: see `ScanMigration`. */
export interface ScanCompletion extends ScanEventCommon {
  mint: PublicKey;
  /** The wallet whose buy filled the curve. */
  user: PublicKey;
  bondingCurve: PublicKey;
  quoteMint: PublicKey;
}

/** A filled curve was moved to its PumpSwap pool (`CompletePumpAmmMigrationEvent`). */
export interface ScanMigration extends ScanEventCommon {
  mint: PublicKey;
  /** The wallet that sent the migration. */
  user: PublicKey;
  bondingCurve: PublicKey;
  pool: PublicKey;
  quoteMint: PublicKey;
  /** Coins moved into the pool (`mint_amount`). */
  tokenAmount: bigint;
  /** Quote units moved into the pool (`sol_amount`: the IDL keeps the old name for an amount in the coin's quote mint). */
  quoteAmount: bigint;
  poolMigrationFee: bigint;
}

/** A PumpSwap pool was created (`CreatePoolEvent`). PumpSwap pools exist for coins that never were on pump.fun's curve too. */
export interface ScanPoolCreation extends ScanEventCommon {
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  /** The pool's creator; pump.fun's pool authority for a coin that came off the curve. */
  creator: PublicKey;
  coinCreator: PublicKey;
  /** The pool's index under its creator. */
  index: number;
  lpMint: PublicKey;
  /** What the pool held once created. */
  baseAmount: bigint;
  quoteAmount: bigint;
  /** True when `pool` is `canonicalPoolPda(baseMint, quoteMint)`: the pool a pump.fun coin graduates into. */
  canonical: boolean;
}

/** A trade or a boost burn in a PumpSwap pool. The event names the pool and not the coin, so the row has no `mint` and no `quoteMint`: `poolTradeRecord` adds them once the caller knows the pool's coin. */
export type ScanPoolTrade = Omit<TradeRecord, "mint" | "quoteMint"> & { pool: PublicKey };

/** An event the scanner reads by its discriminator but whose body did not decode (a layout older or newer than the vendored IDL). It is counted here, never guessed at. */
export interface ScanUndecoded {
  eventIndex: number;
  program: "pump" | "pumpAmm";
  event: string;
}

/** Every pump.fun and PumpSwap event of one transaction. Each list is in event order. */
export interface PumpTransactionEvents {
  signature: string;
  /** null when no transaction was given. */
  slot: number | null;
  blockTime: number | null;
  /** pump.fun and PumpSwap events in the transaction, the ones this file does not read included. */
  eventCount: number;
  /** `ScanTransaction.txIndex` as it was given; null = not known, never 0. */
  txIndex: number | null;
  /** The account that paid the transaction's network fee (its first account key); null when no transaction was given or it failed. */
  feePayer: PublicKey | null;
  /** `tipPaid` of the transaction: lamports it moved to an address in `JITO_TIP_ACCOUNTS`. 0 = none; null = not measured. */
  tip: bigint | null;
  creations: ScanCreation[];
  /** Curve trades of every coin in the transaction, as `parseTradeEvents` builds them (venue `"curve"` or `"curve-completion"`). */
  trades: TradeRecord[];
  completions: ScanCompletion[];
  migrations: ScanMigration[];
  poolCreations: ScanPoolCreation[];
  poolTrades: ScanPoolTrade[];
  undecoded: ScanUndecoded[];
}

// Anchor emits an event as a self-CPI whose data is this tag, then the event's
// own 8-byte discriminator, then its Borsh body (the same reading as trade.ts).
const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const disc = (bytes: readonly number[]) => Uint8Array.from(bytes);
const D = {
  trade: disc(PUMP_DISCRIMINATORS.pump.events.TradeEvent),
  postComplete: disc(PUMP_DISCRIMINATORS.pump.events.PostCompleteBuyEvent),
  create: disc(PUMP_DISCRIMINATORS.pump.events.CreateEvent),
  complete: disc(PUMP_DISCRIMINATORS.pump.events.CompleteEvent),
  migration: disc(PUMP_DISCRIMINATORS.pump.events.CompletePumpAmmMigrationEvent),
  buy: disc(PUMP_DISCRIMINATORS.pumpAmm.events.BuyEvent),
  sell: disc(PUMP_DISCRIMINATORS.pumpAmm.events.SellEvent),
  boost: disc(PUMP_DISCRIMINATORS.pumpAmm.events.BoostBuyAndBurnEvent),
  createPool: disc(PUMP_DISCRIMINATORS.pumpAmm.events.CreatePoolEvent),
};

// Where a trade event keeps the key that says whose trade it is. Computed from
// the vendored definitions, never typed in: every field before the key has a
// fixed size, and the walk throws if an upgrade ever puts a string or a list
// in front of it.
const FIXED_SIZE: Readonly<Record<string, number>> = { bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16, pubkey: 32 };
type IdlPart = { types: readonly { name: string; type: { fields: readonly { name: string; type: unknown }[] } }[] };
function keyOffset(part: IdlPart, event: string, fieldName: string): number {
  const type = part.types.find((t) => t.name === event);
  if (!type) throw new Error(`no ${event} in the vendored event definitions`);
  let offset = 0;
  for (const f of type.type.fields) {
    if (f.name === fieldName) return offset;
    const size = typeof f.type === "string" ? FIXED_SIZE[f.type] : undefined;
    if (size === undefined) throw new Error(`${event}.${f.name} comes before ${fieldName} and has no fixed size`);
    offset += size;
  }
  throw new Error(`${event} has no field ${fieldName}`);
}
let keyOffsets: { trade: number; postComplete: number; buy: number; sell: number; boost: number } | null = null;
const offsets = () =>
  (keyOffsets ??= {
    trade: keyOffset(PUMP_EVENT_IDL, "TradeEvent", "mint"),
    postComplete: keyOffset(PUMP_EVENT_IDL, "PostCompleteBuyEvent", "mint"),
    buy: keyOffset(PUMP_AMM_EVENT_IDL, "BuyEvent", "pool"),
    sell: keyOffset(PUMP_AMM_EVENT_IDL, "SellEvent", "pool"),
    boost: keyOffset(PUMP_AMM_EVENT_IDL, "BoostBuyAndBurnEvent", "pool"),
  });
/** The 32 bytes at `offset` of an event body as a key; null when the body is too short. */
const keyAt = (body: Uint8Array, offset: number): PublicKey | null => (body.length >= offset + 32 ? new PublicKey(body.subarray(offset, offset + 32)) : null);

type EventFields = Readonly<Record<string, unknown>>;
const num = (d: EventFields, name: string): bigint => BigInt((d[name] as { toString(): string }).toString());
const key = (d: EventFields, name: string): PublicKey => d[name] as PublicKey;
const text = (d: EventFields, name: string): string => String(d[name]);
/** The curve stores the zero key for a SOL coin. */
const quoteMintOf = (d: EventFields): PublicKey => (key(d, "quote_mint").equals(PublicKey.default) ? WSOL_MINT : key(d, "quote_mint"));

function creationOf(d: EventFields, common: ScanEventCommon): ScanCreation {
  const tokenProgram = key(d, "token_program");
  const virtualQuote = num(d, "virtual_quote_reserves");
  return {
    ...common,
    mint: key(d, "mint"),
    name: text(d, "name"),
    symbol: text(d, "symbol"),
    uri: text(d, "uri"),
    creator: key(d, "creator"),
    user: key(d, "user"),
    bondingCurve: key(d, "bonding_curve"),
    tokenProgram: tokenProgram.equals(PublicKey.default) ? null : tokenProgram,
    quoteMint: quoteMintOf(d),
    tokenTotalSupply: num(d, "token_total_supply"),
    virtualTokenReserves: num(d, "virtual_token_reserves"),
    virtualQuoteReserves: virtualQuote > 0n ? virtualQuote : num(d, "virtual_sol_reserves"),
    realTokenReserves: num(d, "real_token_reserves"),
  };
}
const completionOf = (d: EventFields, common: ScanEventCommon): ScanCompletion => ({
  ...common,
  mint: key(d, "mint"),
  user: key(d, "user"),
  bondingCurve: key(d, "bonding_curve"),
  quoteMint: quoteMintOf(d),
});
const migrationOf = (d: EventFields, common: ScanEventCommon): ScanMigration => ({
  ...common,
  mint: key(d, "mint"),
  user: key(d, "user"),
  bondingCurve: key(d, "bonding_curve"),
  pool: key(d, "pool"),
  quoteMint: quoteMintOf(d),
  tokenAmount: num(d, "mint_amount"),
  quoteAmount: num(d, "sol_amount"),
  poolMigrationFee: num(d, "pool_migration_fee"),
});
function poolCreationOf(d: EventFields, common: ScanEventCommon): ScanPoolCreation {
  const pool = key(d, "pool");
  const baseMint = key(d, "base_mint");
  const quoteMint = key(d, "quote_mint");
  return {
    ...common,
    pool,
    baseMint,
    quoteMint,
    creator: key(d, "creator"),
    coinCreator: key(d, "coin_creator"),
    index: Number(d.index),
    lpMint: key(d, "lp_mint"),
    baseAmount: num(d, "pool_base_amount"),
    quoteAmount: num(d, "pool_quote_amount"),
    canonical: canonicalPoolPda(baseMint, quoteMint).equals(pool),
  };
}

const emptyEvents = (signature: string, slot: number | null, blockTime: number | null, txIndex: number | null = null): PumpTransactionEvents => ({
  signature,
  slot,
  blockTime,
  eventCount: 0,
  txIndex,
  feePayer: null,
  tip: null,
  creations: [],
  trades: [],
  completions: [],
  migrations: [],
  poolCreations: [],
  poolTrades: [],
  undecoded: [],
});
const byEventIndex = (a: { eventIndex: number }, b: { eventIndex: number }) => a.eventIndex - b.eventIndex;

// ---- a tip to an address Jito's documentation lists ---------------------------------------------
/**
 * The 8 tip accounts in Jito's documentation, as the response example of its
 * `getTipAccounts` method lists them (docs.jito.wtf/lowlatencytxnsend, the Jito documentation page "Low Latency Transaction Send",
 * read on 2026-12-08; the page says they "have remained constant").
 *
 * What a transfer to one of them says, and all it says: the transaction paid
 * a tip to Jito's block engine. That is how many ordinary single transactions
 * are sent, so it says nothing about a group of transactions on its own, and
 * of a group sent together only one transaction needs to carry the tip.
 * Other senders have tip accounts of their own that are not in this list.
 */
export const JITO_TIP_ACCOUNTS: readonly string[] = [
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
];
const TIP_ACCOUNTS: ReadonlySet<string> = new Set(JITO_TIP_ACCOUNTS);

/**
 * Pure: lamports one fetched transaction moved to the addresses of
 * `JITO_TIP_ACCOUNTS`, measured as the rise of each such account's balance
 * over the transaction (`meta.postBalances` minus `meta.preBalances`), summed.
 * The accounts are looked for among the transaction's own keys and among the
 * ones its lookup tables loaded, so a tip paid from inside a program counts
 * as one paid by a top-level transfer does. A balance that fell adds nothing.
 *
 * 0n = the transaction moved nothing to any of them. null = NOT MEASURED: no
 * transaction, no metadata, balance lists that are missing or do not line up
 * with the keys, or a failed transaction (it moved nothing but its fee).
 */
export function tipPaid(tx: Pick<ScanTransaction, "meta" | "transaction"> | null): bigint | null {
  if (!tx?.meta || tx.meta.err) return null;
  const pre = tx.meta.preBalances;
  const post = tx.meta.postBalances;
  if (!Array.isArray(pre) || !Array.isArray(post) || pre.length === 0 || pre.length !== post.length) return null;
  let keys: { get(index: number): PublicKey | undefined };
  try {
    keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
  } catch {
    return null;
  }
  let tip = 0n;
  for (let i = 0; i < pre.length; i++) {
    const k = keys.get(i);
    // a balance with no key: the lists do not line up, so nothing here can be trusted
    if (!k) return null;
    if (!TIP_ACCOUNTS.has(k.toBase58())) continue;
    const a = pre[i];
    const b = post[i];
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
    if (b! > a!) tip += BigInt(b!) - BigInt(a!);
  }
  return tip;
}

/**
 * Every pump.fun and PumpSwap event of one fetched transaction, for all coins
 * in it (docs/SCANNER.md section 5). The transaction must be fetched with its
 * metadata (the events are inner instructions) and may be legacy or versioned,
 * version 1 included. A failed transaction, or none, gives empty lists.
 *
 * Trade rows are built by `parseTradeEvents` itself, so a scanner row and a
 * keeper row of the same event are equal field for field, the older decoder's
 * fallback included. This function finds the coins and pools the transaction
 * trades (by the key at its fixed place in each trade event) and asks
 * `parseTradeEvents` for each; a transaction with one coin costs one call.
 *
 * Reading the same transaction again gives the same events with the same
 * indexes: nothing depends on anything but the transaction.
 *
 * Three facts about the transaction itself ride along, for the caller to
 * write beside each row: `txIndex` (as given in `tx.txIndex`), `feePayer`
 * (its first account key) and `tip` (`tipPaid`). The trade rows themselves
 * stay what `parseTradeEvents` builds, so they carry none of the three.
 */
export function parsePumpTransaction(tx: ScanTransaction | null, signature: string): PumpTransactionEvents {
  if (!tx) return emptyEvents(signature, null, null);
  const txIndex = typeof tx.txIndex === "number" && Number.isInteger(tx.txIndex) && tx.txIndex >= 0 ? tx.txIndex : null;
  const out = emptyEvents(signature, tx.slot, tx.blockTime ?? null, txIndex);
  if (!tx.meta || tx.meta.err) return out;
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
  out.feePayer = keys.get(0) ?? null;
  out.tip = tipPaid(tx);
  const at = offsets();
  // insertion order, so the first coin and the first pool share the first call below
  const mints = new Map<string, PublicKey>();
  const pools = new Map<string, PublicKey>();
  const tradeEvents: ScanUndecoded[] = [];
  let index = 0;
  for (const group of tx.meta.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      const program = keys.get(ix.programIdIndex);
      if (!program) continue;
      const isPump = program.equals(PUMP_PROGRAM_ID);
      const isAmm = program.equals(PUMP_AMM_PROGRAM_ID);
      if (!isPump && !isAmm) continue;
      let data: Uint8Array;
      try {
        data = utils.bytes.bs58.decode(ix.data);
      } catch {
        continue;
      }
      if (data.length < 16 || !eq(data.subarray(0, 8), EVENT_IX_TAG)) continue;
      const payload = data.subarray(8); // the event's own discriminator, then its body
      const d = payload.subarray(0, 8);
      const body = payload.subarray(8);
      // counted exactly as parseTradeEvents counts, so the two agree on every index
      const eventIndex = index++;
      const common: ScanEventCommon = { signature, eventIndex, slot: tx.slot, blockTime: tx.blockTime ?? null, txIndex };
      const trade = (event: string, into: Map<string, PublicKey>, offset: number) => {
        const k = keyAt(body, offset);
        tradeEvents.push({ eventIndex, program: isPump ? "pump" : "pumpAmm", event });
        if (k) into.set(k.toBase58(), k);
      };
      const scan = (event: string, build: (decoded: DecodedPumpEvent<string>) => void) => {
        try {
          const decoded = isPump ? decodePumpScanEvent(payload) : decodePumpAmmScanEvent(payload);
          if (decoded?.name === event) return build(decoded);
        } catch {
          // a body shorter than the vendored layout: reported below, never guessed at
        }
        out.undecoded.push({ eventIndex, program: isPump ? "pump" : "pumpAmm", event });
      };
      if (isPump) {
        if (eq(d, D.trade)) trade("TradeEvent", mints, at.trade);
        else if (eq(d, D.postComplete)) trade("PostCompleteBuyEvent", mints, at.postComplete);
        else if (eq(d, D.create)) scan("CreateEvent", (e) => out.creations.push(creationOf(e.data, common)));
        else if (eq(d, D.complete)) scan("CompleteEvent", (e) => out.completions.push(completionOf(e.data, common)));
        else if (eq(d, D.migration)) scan("CompletePumpAmmMigrationEvent", (e) => out.migrations.push(migrationOf(e.data, common)));
      } else {
        if (eq(d, D.buy)) trade("BuyEvent", pools, at.buy);
        else if (eq(d, D.sell)) trade("SellEvent", pools, at.sell);
        else if (eq(d, D.boost)) trade("BoostBuyAndBurnEvent", pools, at.boost);
        else if (eq(d, D.createPool)) scan("CreatePoolEvent", (e) => out.poolCreations.push(poolCreationOf(e.data, common)));
      }
    }
  }
  out.eventCount = index;

  // One call per coin, each carrying one of the pools along. A call past the
  // last coin filters on the zero key, and its curve rows are dropped: a coin
  // whose mint is the zero key, if one could exist, already has its own call.
  const mintList = [...mints.values()];
  const poolList = [...pools.values()];
  const full = tx as VersionedTransactionResponse;
  for (let i = 0; i < Math.max(mintList.length, poolList.length); i++) {
    const pool = poolList[i];
    for (const row of parseTradeEvents(full, signature, { mint: mintList[i] ?? PublicKey.default, pool })) {
      if (row.venue === "pool") {
        if (!pool) continue;
        const { mint: _mint, quoteMint: _quoteMint, ...rest } = row;
        out.poolTrades.push({ ...rest, pool });
      } else if (i < mintList.length) {
        out.trades.push(row);
      }
    }
  }
  out.trades.sort(byEventIndex);
  out.poolTrades.sort(byEventIndex);
  const read = new Set([...out.trades, ...out.poolTrades].map((r) => r.eventIndex));
  for (const e of tradeEvents) if (!read.has(e.eventIndex)) out.undecoded.push(e);
  out.undecoded.sort(byEventIndex);
  return out;
}

/** A pool trade as a full `TradeRecord`, once the caller knows which coin trades in the pool (from `ScanPoolCreation`, `ScanMigration` or its own table). */
export function poolTradeRecord(row: ScanPoolTrade, mint: PublicKey, quoteMint: PublicKey = WSOL_MINT): TradeRecord {
  const { pool: _pool, ...rest } = row;
  return { ...rest, mint, quoteMint };
}

// ---- the figures -------------------------------------------------------------------------------
type Address = PublicKey | string;
const str = (a: Address): string => (typeof a === "string" ? a : a.toBase58());
const amount = (v: bigint | string): bigint => (typeof v === "bigint" ? v : BigInt(v));
/** Ties are broken the way `holderBreakdown` breaks them: by the address as text, code unit by code unit (in SQL: `COLLATE "C"`). */
const byAddress = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The part of a trade row the wallet totals are built from. A `TradeRecord` fits, and so does a row read back from the database. */
export interface ScanTradeInput {
  mint: Address;
  trader: Address | null;
  side: "buy" | "sell" | "boost";
  venue?: "curve" | "curve-completion" | "pool";
  tokenAmount: bigint | string;
  slot: number | bigint;
  signature: string;
  /** Position of the event among pump.fun's events of its transaction (`TradeRecord.eventIndex`). Left out or null = not known. */
  eventIndex?: number | null;
  /** Position of the transaction in its block (`PumpTransactionEvents.txIndex`). Left out or null = not known. */
  txIndex?: number | null;
  /** The account that paid the transaction's network fee (`PumpTransactionEvents.feePayer`). Left out or null = not known. */
  feePayer?: Address | null;
  /** Lamports the transaction moved to an address in `JITO_TIP_ACCOUNTS` (`PumpTransactionEvents.tip`). 0 = none; left out or null = not measured. */
  tip?: bigint | string | null;
}

/** What one wallet did in one coin, from the trade rows that were read (a `scan_wallets` row). */
export interface ScanWalletTotals {
  mint: string;
  wallet: string;
  /** Coin base units the wallet bought and sold, over every venue. */
  tokensBought: bigint;
  tokensSold: bigint;
  /** A buy that fills the curve is two rows (its curve part and its `"curve-completion"` part) and counts once. */
  buyCount: number;
  sellCount: number;
  /** The wallet's first buy among the rows read; null when it only sold (its coins came by transfer, or were bought before the scanner started). */
  firstBuySlot: number | null;
  firstBuySignature: string | null;
  /** `firstBuySlot` minus the coin's creation slot (0 = the creation slot); null when there is no first buy or the creation slot is not known. */
  firstBuySlotOffset: number | null;
  // The next four describe the transaction named by `firstBuySignature`. null = NOT MEASURED (no first buy, the row
  // did not carry the figure, or the total was built before these fields existed). It never means zero.
  /** Position of the first-buy transaction in its block. */
  firstBuyTxIndex: number | null;
  /** The account that paid the first-buy transaction's network fee. It can be the wallet itself. */
  firstBuyFeePayer: string | null;
  /** Coin base units the wallet bought in its first-buy transaction, over every buy row of that transaction (a buy that fills the curve is two rows). */
  firstBuyAmount: bigint | null;
  /** Lamports the first-buy transaction moved to an address in `JITO_TIP_ACCOUNTS`. 0n = none. */
  firstBuyTip: bigint | null;
  /** The slot of the wallet's first sale among the rows read; null when it sold nothing, or when it sold before this field existed (then `sellCount` is above 0 and the first sale is not measured). */
  firstSellSlot: number | null;
  /** The slot of the wallet's newest sale among the rows read; null when none was read with this field. */
  lastSellSlot: number | null;
}
/** The fields `ScanWalletTotals` gained with migration 0008. */
type ScanWalletSignalKey = "firstBuyTxIndex" | "firstBuyFeePayer" | "firstBuyAmount" | "firstBuyTip" | "firstSellSlot" | "lastSellSlot";
/** A total to continue from. One built before the newer fields existed fits: a field left out reads as null, not measured. */
export type ScanWalletPrior = Omit<ScanWalletTotals, ScanWalletSignalKey> & Partial<Pick<ScanWalletTotals, ScanWalletSignalKey>>;

/**
 * Pure: folds trade rows into totals per coin and wallet.
 *
 * Pass the rows in chain order (the order a block follower reads them in). The
 * first buy is the buy in the lowest slot. Of two buys in one slot the one
 * lower by (`txIndex`, `eventIndex`) wins when both rows carry a `txIndex`;
 * when either does not, the one given first wins, because nothing else in a
 * row says which came first in a block. Rows without a trader (a boost burn)
 * are skipped.
 *
 * The first buy's own facts (`firstBuyTxIndex`, `firstBuyFeePayer`,
 * `firstBuyTip`) are copied from the row that is the first buy, and
 * `firstBuyAmount` adds up every buy row of that same transaction. The sale
 * slots are the lowest and the highest slot among the sell rows.
 *
 * `createdSlots` maps a mint to the slot its `ScanCreation` was read in.
 * `prior` continues from totals built earlier: the same rows must not be given
 * twice (the scanner folds only the rows it actually inserted). A total
 * carried in through `prior` keeps the slot offset it came with when
 * `createdSlots` does not name its coin: a caller may pass only the creation
 * slots of the coins in the new rows. A prior total keeps what was not
 * measured as not measured: a first buy that stays the first keeps its null
 * facts, and a wallet that had sold before `firstSellSlot` existed
 * (`sellCount` above 0, `firstSellSlot` null) keeps a null first sale, since
 * a later sale is not its first.
 *
 * The result is sorted by mint, then wallet.
 */
export function applyTradesToWallets(
  rows: Iterable<ScanTradeInput>,
  createdSlots: ReadonlyMap<string, number | bigint> = new Map(),
  prior: Iterable<ScanWalletPrior> = [],
): ScanWalletTotals[] {
  const totals = new Map<string, ScanWalletTotals>();
  // the first buy and offset each prior total came with: together they say the coin's creation slot
  const carried = new Map<string, { slot: number; offset: number }>();
  // the event index of each first buy found in THIS fold (a prior total does not say its own)
  const firstEvent = new Map<string, number | null>();
  // wallets whose first sale was before the field existed
  const firstSaleUnmeasured = new Set<string>();
  for (const p of prior) {
    const id = `${p.mint} ${p.wallet}`;
    const t: ScanWalletTotals = {
      ...p,
      firstBuyTxIndex: p.firstBuyTxIndex ?? null,
      firstBuyFeePayer: p.firstBuyFeePayer ?? null,
      firstBuyAmount: p.firstBuyAmount ?? null,
      firstBuyTip: p.firstBuyTip ?? null,
      firstSellSlot: p.firstSellSlot ?? null,
      lastSellSlot: p.lastSellSlot ?? null,
    };
    totals.set(id, t);
    if (t.firstBuySlot !== null && t.firstBuySlotOffset !== null) carried.set(id, { slot: t.firstBuySlot, offset: t.firstBuySlotOffset });
    if (t.sellCount > 0 && t.firstSellSlot === null) firstSaleUnmeasured.add(id);
  }
  const index = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
  for (const r of rows) {
    if (r.trader === null || (r.side !== "buy" && r.side !== "sell")) continue;
    const mint = str(r.mint);
    const wallet = str(r.trader);
    const id = `${mint} ${wallet}`;
    let t = totals.get(id);
    if (!t) {
      t = {
        mint,
        wallet,
        tokensBought: 0n,
        tokensSold: 0n,
        buyCount: 0,
        sellCount: 0,
        firstBuySlot: null,
        firstBuySignature: null,
        firstBuySlotOffset: null,
        firstBuyTxIndex: null,
        firstBuyFeePayer: null,
        firstBuyAmount: null,
        firstBuyTip: null,
        firstSellSlot: null,
        lastSellSlot: null,
      };
      totals.set(id, t);
    }
    const tokens = amount(r.tokenAmount);
    const slot = Number(r.slot);
    if (r.side === "sell") {
      t.tokensSold += tokens;
      t.sellCount += 1;
      if (!firstSaleUnmeasured.has(id) && (t.firstSellSlot === null || slot < t.firstSellSlot)) t.firstSellSlot = slot;
      if (t.lastSellSlot === null || slot > t.lastSellSlot) t.lastSellSlot = slot;
      continue;
    }
    t.tokensBought += tokens;
    if (r.venue !== "curve-completion") t.buyCount += 1;
    if (t.firstBuySlot !== null && r.signature === t.firstBuySignature) {
      // one more buy row of the first-buy transaction itself
      if (t.firstBuyAmount !== null) t.firstBuyAmount += tokens;
      continue;
    }
    const txIndex = index(r.txIndex);
    const eventIndex = index(r.eventIndex);
    let earlier = t.firstBuySlot === null || slot < t.firstBuySlot;
    if (!earlier && slot === t.firstBuySlot && txIndex !== null && t.firstBuyTxIndex !== null) {
      const was = firstEvent.get(id) ?? null;
      earlier = txIndex < t.firstBuyTxIndex || (txIndex === t.firstBuyTxIndex && eventIndex !== null && was !== null && eventIndex < was);
    }
    if (!earlier) continue;
    t.firstBuySlot = slot;
    t.firstBuySignature = r.signature;
    t.firstBuyTxIndex = txIndex;
    t.firstBuyFeePayer = r.feePayer === undefined || r.feePayer === null ? null : str(r.feePayer);
    t.firstBuyAmount = tokens;
    t.firstBuyTip = r.tip === undefined || r.tip === null ? null : amount(r.tip);
    firstEvent.set(id, eventIndex);
  }
  for (const [id, t] of totals) {
    const created = createdSlots.get(t.mint);
    if (t.firstBuySlot === null) t.firstBuySlotOffset = null;
    else if (created !== undefined) t.firstBuySlotOffset = t.firstBuySlot - Number(created);
    else {
      // The creation slot was not given again. A prior offset stays, moved with the first buy when this fold
      // found an earlier one; a wallet with no prior offset has none.
      const was = carried.get(id);
      t.firstBuySlotOffset = was ? was.offset + (t.firstBuySlot - was.slot) : null;
    }
  }
  return [...totals.values()].sort((a, b) => byAddress(a.mint, b.mint) || byAddress(a.wallet, b.wallet));
}

/**
 * Pure: the wallets of ONE coin that bought the most coins, largest first,
 * ties by address. Ranked by coins bought since the first row read, not by
 * what a wallet holds now and not by what it paid. A wallet that bought
 * nothing is never listed.
 */
export function topBuyers<T extends { wallet: string; tokensBought: bigint | string }>(rows: Iterable<T>, limit = 100): T[] {
  return [...rows]
    .map((row) => ({ row, bought: amount(row.tokensBought) }))
    .filter((x) => x.bought > 0n)
    .sort((a, b) => (a.bought === b.bought ? byAddress(a.row.wallet, b.row.wallet) : a.bought > b.bought ? -1 : 1))
    .slice(0, Math.max(0, limit))
    .map((x) => x.row);
}

/** The launch figures of one coin (docs/SCANNER.md section 4). Lists of wallets with the rule that put them there; nothing here says what a wallet is or meant. */
export interface LaunchFigures<T> {
  /** Wallets whose first buy was in the slot the coin was created in (slot offset below `LAUNCH_SLOT_SPAN`), by address. */
  launchSlot: T[];
  /** Of those, every group of two or more whose first buy is one and the same transaction: largest group first, ties by signature; wallets by address. */
  sameTransaction: { signature: string; wallets: T[] }[];
  /** Wallets whose first buy was after the creation slot and inside the first `SNIPER_DISPLAY_SLOTS` slots (offsets 1 to 9), by offset, then address. */
  snipers: T[];
}

/**
 * Pure: the launch figures from the wallet rows of ONE coin. A row with no
 * first buy, or with no slot offset (the creation slot is not known), is in
 * no list. `exclude` leaves owners out the way `holderBreakdown` does.
 *
 * Buys sent as several transactions side by side in one block, one account
 * paying the fee of several buyers, and wallets with the same first funder
 * are measured in `signals.ts` (`blockRuns`, `sharedFeePayers`,
 * `funderGroups`), each by its own rule.
 */
export function launchFigures<T extends { wallet: string; firstBuySlotOffset: number | null; firstBuySignature: string | null }>(
  rows: Iterable<T>,
  exclude: ReadonlySet<string> = new Set(),
): LaunchFigures<T> {
  const launchSlot: T[] = [];
  const snipers: T[] = [];
  for (const r of rows) {
    const offset = r.firstBuySlotOffset;
    if (offset === null || offset < 0 || exclude.has(r.wallet)) continue;
    if (offset < LAUNCH_SLOT_SPAN) launchSlot.push(r);
    else if (offset < SNIPER_DISPLAY_SLOTS) snipers.push(r);
  }
  launchSlot.sort((a, b) => byAddress(a.wallet, b.wallet));
  snipers.sort((a, b) => a.firstBuySlotOffset! - b.firstBuySlotOffset! || byAddress(a.wallet, b.wallet));
  const bySignature = new Map<string, T[]>();
  for (const r of launchSlot) {
    if (r.firstBuySignature === null) continue;
    const group = bySignature.get(r.firstBuySignature);
    if (group) group.push(r);
    else bySignature.set(r.firstBuySignature, [r]);
  }
  const sameTransaction = [...bySignature]
    .filter(([, wallets]) => wallets.length >= 2)
    .map(([signature, wallets]) => ({ signature, wallets }))
    .sort((a, b) => b.wallets.length - a.wallets.length || byAddress(a.signature, b.signature));
  return { launchSlot, sameTransaction, snipers };
}

/** The holders figures of a snapshot: how many wallets hold more than zero, and the largest of them. */
export interface HoldersTop {
  holders: number;
  /** Largest first, ties by address. */
  top: { wallet: string; tokens: bigint }[];
}

/**
 * Pure: the holders count and the largest holders from balances already summed
 * per owner (an owner's token accounts added together, as `holderBreakdown`
 * adds them). An owner in `excludedOwners` or with nothing is not a holder.
 * An owner given twice is added up.
 */
export function holdersTop(balancesByOwner: Iterable<readonly [string, bigint | string]>, excludedOwners: Iterable<string> = [], limit = 100): HoldersTop {
  const excluded = excludedOwners instanceof Set ? (excludedOwners as ReadonlySet<string>) : new Set(excludedOwners);
  const balances = new Map<string, bigint>();
  for (const [owner, value] of balancesByOwner) {
    const tokens = amount(value);
    if (tokens <= 0n || excluded.has(owner)) continue;
    balances.set(owner, (balances.get(owner) ?? 0n) + tokens);
  }
  const top = [...balances]
    .sort((a, b) => (a[1] === b[1] ? byAddress(a[0], b[0]) : a[1] > b[1] ? -1 : 1))
    .slice(0, Math.max(0, limit))
    .map(([wallet, tokens]) => ({ wallet, tokens }));
  return { holders: balances.size, top };
}

// ---- who is not a holder -----------------------------------------------------------------------
/**
 * Owners that hold a coin without being holders, for a coin with no vault:
 * pump.fun's bonding curve, its pool authority, the coin's PumpSwap pool and
 * that pool's boost vault authority, and the burn addresses. The same list as
 * `earlyExemptOwners` without the vault's accounts.
 *
 * `pool` defaults to the canonical pool against wrapped SOL: pass the pool of
 * `ScanMigration` for a coin with another quote mint. Sorted by address.
 */
export function scanExcludedOwners(mint: Address, pool?: Address): string[] {
  const m = typeof mint === "string" ? new PublicKey(mint) : mint;
  const p = pool === undefined ? canonicalPoolPda(m, WSOL_MINT) : typeof pool === "string" ? new PublicKey(pool) : pool;
  const out = new Set<string>([bondingCurvePda(m).toBase58(), pumpPoolAuthorityPda(m).toBase58(), p.toBase58(), boostVaultAuthorityPda(p).toBase58(), ...BURN_ADDRESSES]);
  return [...out].sort(byAddress);
}
