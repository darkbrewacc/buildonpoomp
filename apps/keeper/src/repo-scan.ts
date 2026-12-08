// The coin scanner's SQL (docs/SCANNER.md; tables of 0006_scanner.sql, 0007_scanner_labels.sql, 0008_scanner_signals.sql
// and 0009_scanner_prices.sql).
//
// `Repo` (repo.ts) is the vault keeper's SQL. The scanner writes other tables
// (`scan_coins`, `scan_trades`, `scan_wallets`, `scan_holders`,
// `scan_cursors`, `scan_identity_checks`, `scan_funders`, `scan_wallet_values`, `scan_quote_prices`, and
// `wallet_labels` rows of the identity lookup) and reads none of the keeper's, so its queries live here,
// behind `ScanRepo`, and the scanner can be tested with a fake.
//
// HOW A BLOCK IS WRITTEN: `ScanRepo.tx` opens one database transaction and
// hands out `ScanTx`, a handful of single statements. The order they run in,
// and the rule that `scan_wallets` is updated only from the trade rows that
// were actually inserted, is `applySlot` in `scanner/ingest.ts`, so the fake
// of the tests and PostgreSQL run the same steps. Everything of one block,
// the cursor move included, commits together or not at all.
//
// `PgScanRepo.connect` opens a small pool of its own. The scanner then never
// waits for, and never holds up, the connections the keeper's cranks use.
//
// Nothing here is ever sent to the chain. No key, no secret, nothing about a
// person: addresses, slots and amounts that are public on chain. Names,
// symbols and links are text typed by strangers and are only ever passed as
// query parameters.
import pg from "pg";
import { HELIUS_IDENTITY_ADDED_BY } from "@bop/sdk";
import type { PoolLike, Queryable } from "./repo.js";

/** `scan_cursors.cluster`: the network a source reads, as the scanner's guard names it (a local validator is `localnet`). */
export const SCAN_CLUSTERS = ["mainnet-beta", "devnet", "testnet", "localnet"] as const;
export type ScanCluster = (typeof SCAN_CLUSTERS)[number];
/** What `scan_cursors` says about the network before a scanner writes to it. */
export interface ScanClusterClaim {
  /** True when every row is of the cluster asked about, or there is no row. */
  ok: boolean;
  /** The other clusters that have a row. */
  others: string[];
  /** Rows with no cluster: written before 0007, so nothing says which network they read. */
  unrecorded: number;
}
/** `wallet_labels.removed_why` of a provider label the provider stopped listing. Such a label comes back when the provider lists it again; a label removed for any other reason never does. */
export const IDENTITY_RETIRED_WHY = "the provider no longer lists it";
/** `wallet_labels.removed_why` of a provider label whose name, as the provider now gives it, does not pass the label rules. It comes back the same way, when a name that passes is answered. */
export const IDENTITY_UNPRINTABLE_WHY = "the provider's name for it does not pass the label rules";
/** The reasons only the lookup writes. A person's removal never carries one (`removedWhyProblem` in labels.ts refuses them), so a person's removal is never taken for a retirement and undone. */
export const IDENTITY_RETIRE_REASONS: readonly string[] = [IDENTITY_RETIRED_WHY, IDENTITY_UNPRINTABLE_WHY];
/** Which wallets a pass of the identity task may ask about. */
export interface ScanIdentityDueQuery {
  /** Most addresses handed back. */
  limit: number;
  /** The coins looked through, newest holders snapshot first. */
  coins: number;
  /** An address checked at or after this time is not due. */
  before: Date;
  /** Addresses left out (a request about them failed a short while ago). */
  skip: readonly string[];
}
/** One answer of the identity lookup, as it is stored. Nothing else of the answer is kept. */
export interface ScanIdentityAnswer {
  address: string;
  checkedAt: Date;
  /** True when the answer listed the address as a "Key Opinion Leader": what `scan_identity_checks.found` says, whether or not a label could be made of it. */
  found: boolean;
  /** The label the answer makes; null when the provider has no entry, does not list the address as a "Key Opinion Leader", or names it with a name that does not pass the label rules (`found` true). */
  label: { displayName: string; sourceUrl: string } | null;
}

/** Which wallets a pass of the funding task may ask about. */
export interface ScanFundersDueQuery {
  /** Most addresses handed back. */
  limit: number;
  /** The coins looked through, newest holders snapshot first. */
  coins: number;
  /** A wallet the provider had no record for is due again when it was asked before this time. A wallet with a record never is. */
  before: Date;
  /** Addresses left out (a request about them failed a short while ago). */
  skip: readonly string[];
  /** A wallet whose first buy of the coin was in its first this-many slots is a candidate (`SCAN_EARLY_SLOTS`). */
  earlySlots: number;
}
/** One answer of the funding lookup, as `scan_funders` stores it. Nothing else of the answer is kept. */
export interface ScanFunderAnswer {
  address: string;
  checkedAt: Date;
  /** False: the provider has no funding record for the address (never "never funded"); the five fields below are then null, and `funderWordsHeld` false. */
  found: boolean;
  funder: string | null;
  /** The provider's own name and type for the funder; null when it has none, or when the text may not be printed (`funderWordsHeld`). */
  funderName: string | null;
  funderType: string | null;
  /** True: the provider gave a name or a type that is not stored. The funder is still one the provider names. */
  funderWordsHeld: boolean;
  fundedSlot: number | null;
  fundedSignature: string | null;
}
/** Which wallets a pass of the wallet value task may ask about. */
export interface ScanValuesDueQuery {
  limit: number;
  coins: number;
  /** A wallet asked about at or after this time is not due. */
  before: Date;
  skip: readonly string[];
}
/** One answer of the balances lookup, as `scan_wallet_values` stores it (`found` is true): one figure, and whether it is whole. */
export interface ScanWalletValueAnswer {
  address: string;
  checkedAt: Date;
  /** US dollars with two decimal places, as text. */
  totalUsd: string;
  /** False: the wallet has more valued holdings than the page that was read, so `totalUsd` is a floor. */
  complete: boolean;
}

/**
 * One SOL/USD read, as `scan_quote_prices` stores it (migration 0009): Pyth's integers as Pyth stores them, never a
 * float. A price in US dollars is `price` x 10^`expo` per whole quote token.
 */
export interface ScanQuotePriceRow {
  /** The quote token priced: the wrapped SOL mint. One row per quote mint. */
  quoteMint: string;
  /** US dollars per whole quote token, in units of 10^`expo` (an i64; above 0, as the table's check says). */
  price: bigint;
  /** Pyth's confidence interval, in the same units (a u64). */
  conf: bigint;
  /** The exponent of `price` and `conf` (SOL/USD: -8). */
  expo: number;
  /** When Pyth priced it, unix seconds. The row is replaced only by a read with a later one. */
  publishTime: bigint;
  /** The slot the update was posted to the account in; null = the read did not give it. */
  postedSlot: bigint | null;
  /** The slot of the node's answer the price was read from. */
  readSlot: number;
  /** When the scanner read it. */
  readAt: Date;
  /** The price feed account it was read from. */
  account: string;
  /** The feed id that account carried, as 64 hex digits. */
  feedId: string;
  /** The network it was read on. */
  cluster: ScanCluster;
}

/** What the scanner needs to know about a coin it has a row for. */
export interface ScanCoinRef {
  mint: string;
  createdSlot: number;
  /** Null until a move to a pool was read. */
  pool: string | null;
}
/** A `scan_coins` row as the creation event gives it. */
export interface ScanCoinInsert {
  mint: string;
  name: string;
  symbol: string;
  uri: string;
  creator: string;
  bondingCurve: string;
  /** Empty text when the creation event carried the zero key: the event did not say, and nothing is put in its place. */
  tokenProgram: string;
  quoteMint: string;
  createdSlot: number;
  createdAt: Date;
  createdSignature: string;
  virtualTokenReserves: bigint;
  virtualQuoteReserves: bigint;
  realTokenReserves: bigint;
  /** The wallet that sent the creation (the `user` of the creation event). It can differ from `creator`. */
  creatorSender: string | null;
  /** Position of the creation transaction in its block, counted over every transaction of the block; null = the source did not say, never 0. */
  createdTxIndex: number | null;
}
/** A `scan_trades` row. */
export interface ScanTradeRow {
  mint: string;
  signature: string;
  eventIndex: number;
  slot: number;
  blockTime: Date;
  venue: "curve" | "curve-completion" | "pool";
  side: "buy" | "sell" | "boost";
  /** Null only on a boost row. */
  trader: string | null;
  tokenAmount: bigint;
  quoteAmount: bigint;
  /** Quote units per whole coin after the trade, as `tradePrice` of @bop/sdk writes it. */
  price: string;
  marketCapAfter: bigint;
  feeProtocol: bigint;
  feeCreator: bigint;
  feeLp: bigint;
  feeBlock0: bigint;
  feeBuyback: bigint;
  /** Position of the row's transaction in its block, counted over every transaction of the block; null = the source did not say, never 0. */
  txIndex: number | null;
  /** The account that paid the transaction's network fee (its first account key); null = not known. */
  feePayer: string | null;
  /**
   * Not a column of `scan_trades`: lamports the row's transaction moved to an address in `JITO_TIP_ACCOUNTS` of
   * @bop/sdk (`tipPaid`). 0 = none, null = not measured. It goes to the wallet's row when the row is its first buy.
   */
  tip: bigint | null;
  /** Not a column of `scan_trades`: the curve's virtual reserves after the trade, on a curve row that printed them. They go to the coin's row. */
  curveReserves: { virtualToken: bigint; virtualQuote: bigint } | null;
}
/**
 * What one block adds to a coin and wallet's `scan_wallets` row. The three
 * first-buy fields are all null or all set. The four facts of the first-buy
 * transaction (`firstBuyTxIndex` to `firstBuyTip`) are null whenever those
 * three are, and each may be null beside them: null is NOT MEASURED, never
 * zero. `firstSellSlot` and `lastSellSlot` are both set when the block held a
 * sale of the wallet's and both null when it held none.
 */
export interface ScanWalletDelta {
  mint: string;
  wallet: string;
  bought: bigint;
  sold: bigint;
  buys: number;
  sells: number;
  firstBuySlot: number | null;
  firstBuyOffset: number | null;
  firstBuySignature: string | null;
  /** Position of the first-buy transaction in its block. */
  firstBuyTxIndex: number | null;
  /** The account that paid the first-buy transaction's network fee. */
  firstBuyFeePayer: string | null;
  /** Coin base units the wallet bought in its first-buy transaction, over every buy row of it. */
  firstBuyAmount: bigint | null;
  /** Lamports the first-buy transaction moved to an address in `JITO_TIP_ACCOUNTS`. 0n = none. */
  firstBuyTip: bigint | null;
  /** The lowest slot among the wallet's sales in the block's rows. */
  firstSellSlot: number | null;
  /** The highest slot among them. */
  lastSellSlot: number | null;
}
/** What the newly stored trades of one block say about a coin's own row. */
export interface ScanCoinTouch {
  mint: string;
  /** Slot of the newest of those trades. */
  lastTradeSlot: number;
  /** The newest curve trade's reserves, and its slot; null when none of the trades carried them. */
  reserves: { virtualToken: bigint; virtualQuote: bigint; slot: number } | null;
}
/** A coin that traded after its last holders snapshot (or has none). */
export interface ScanHoldersDue {
  mint: string;
  tokenProgram: string;
  pool: string | null;
  lastTradeSlot: number;
}
/** One `scan_holders` row. */
export interface ScanHoldersRow {
  mint: string;
  slot: number;
  takenAt: Date;
  supply: bigint;
  holders: number;
  /** At most 100, largest first, ties by address. */
  top: { wallet: string; amount: string }[];
  /** The labelled wallets that held more than zero in the same read, at any rank: at most 500, largest first, ties by address. */
  labelled: { wallet: string; amount: string }[];
  /**
   * The coin's early wallets (`ScanRepo.earlyWallets`) that held more than zero in the same read, at any rank: at
   * most 500, largest first, ties by address. An empty list: they were looked for and none held the coin. Null: NOT
   * MEASURED (the scanner had not read the coin's first slots when the snapshot was taken).
   */
  early: { wallet: string; amount: string }[] | null;
  /** True when more early wallets held the coin than `early` keeps: the list is then the largest of them, and a sum over it is a floor. */
  earlyCapped: boolean;
}

/** The statements of one block, inside one database transaction. */
export interface ScanTx {
  /** Takes the source's cursor row for the length of the transaction and gives its slot; null when the source has no row. */
  lockCursor(source: string): Promise<number | null>;
  /**
   * True when a source other than `source` has already read `slot`: the slot is above the slot that source started
   * after and at or below its cursor. Every slot in that range was stored whole, so it is not stored again. This is
   * what keeps the wallet totals right once the slot's `scan_trades` rows were pruned and can no longer say so.
   */
  readByAnother(source: string, slot: number): Promise<boolean>;
  /** Inserts creation rows. A coin that already has a row keeps it untouched. Returns the mints that were new. */
  insertCoins(rows: readonly ScanCoinInsert[]): Promise<string[]>;
  /** Sets `complete_slot` on a coin that has none. False when nothing changed. */
  setComplete(mint: string, slot: number): Promise<boolean>;
  /** Sets `pool` on a coin that has none, unless another coin already has that pool. False when nothing changed. */
  setPool(mint: string, pool: string): Promise<boolean>;
  /** Inserts trade rows; a row that is already stored is left as it is. Returns `tradeKey` of the rows that were new. */
  insertTrades(rows: readonly ScanTradeRow[]): Promise<Set<string>>;
  /**
   * Adds to `scan_wallets`. A stored first buy is kept unless the new one is earlier: in a strictly lower slot, or
   * in the same slot at a lower position in the block when both positions are known. The first buy's facts are
   * replaced with it, all together. Further buy rows of the stored first-buy transaction add to its amount when
   * that amount was measured. The first sale is the lowest slot and the newest sale the highest; a wallet that
   * sold before the sale slots were recorded keeps an unmeasured first sale.
   */
  addWallets(deltas: readonly ScanWalletDelta[]): Promise<void>;
  /** Moves `last_trade_slot` and the reserves of coins that have a row; never backwards. */
  touchCoins(rows: readonly ScanCoinTouch[]): Promise<void>;
  /** Moves the source's cursor; never backwards. A source with no row gets one that says it has read this one slot. */
  moveCursor(source: string, slot: number): Promise<void>;
}

export interface ScanRepo {
  /** False when nothing can be written: the scanner then reads nothing either. */
  readonly writable: boolean;
  /** The last slot fully read from `source`; null when it has never run. After `claimCluster` it throws when the source's row says another network. */
  cursor(source: string): Promise<number | null>;
  /**
   * Says whether `scan_cursors` is of `cluster` and nothing else. When it is, every cursor row this object writes
   * from then on carries `cluster`. A scanner calls it once, before it reads or writes anything else, and does not
   * go on when the answer is not ok: the coins of two networks would end up in one list.
   */
  claimCluster(cluster: ScanCluster): Promise<ScanClusterClaim>;
  /**
   * Writes the starting cursor of a source that has none (it has read nothing at or below `slot`), and gives back
   * the cursor it now has (a row that was already there wins). After `claimCluster` it throws instead of writing
   * when a row of another cluster has appeared since.
   */
  startCursor(source: string, slot: number): Promise<number>;
  /** The coins with a row among `mints`, and the coins whose pool is one of `pools`. */
  lookupCoins(mints: readonly string[], pools: readonly string[]): Promise<ScanCoinRef[]>;
  /** One database transaction: everything `fn` does commits together, or nothing does. */
  tx<T>(fn: (t: ScanTx) => Promise<T>): Promise<T>;
  /**
   * Coins that traded since their last holders snapshot. Coins with no snapshot come first, then the coin whose
   * snapshot is oldest (by its slot); ties by the newest trade, then by address. A coin that was just measured
   * goes to the back, so a few coins that trade all the time cannot hold every place. `skip` leaves coins out.
   *
   * One more coin is due, once: a coin whose snapshot stored no early list (`early` NULL: it was taken before a
   * source had read through the coin's first `earlySlots` slots, or before migration 0008) is due again as soon as
   * one source has read those slots whole, whether or not it traded since. Most coins stop trading within minutes,
   * and without this their early wallets were never measured. The test is the one `earlyWallets` makes, so the
   * snapshot that follows stores the list and the coin is not due for this reason again.
   */
  holdersDue(limit: number, skip: readonly string[], earlySlots: number): Promise<ScanHoldersDue[]>;
  /** Overwrites the coin's one `scan_holders` row. */
  saveHolders(row: ScanHoldersRow): Promise<void>;
  /**
   * The coin's early wallets, in one query: every wallet whose first buy of the coin was in its first `slots` slots
   * (`scan_wallets.first_buy_offset` below `slots`), the coin's creator, and the wallet that sent its creation when
   * that is on file. No order, no address twice.
   *
   * Null when the list cannot be complete yet: the coin has no row, or no one source has read the coin's first
   * `slots` slots whole (a source that started below the creation slot and whose cursor is at or past creation
   * slot + `slots` - 1), so a wallet may still turn up. A snapshot then stores "not measured", never a short list.
   * The furthest cursor of any source is not enough: a second source can be far ahead of the one that is still
   * reading the coin's first slots.
   */
  earlyWallets(mint: string, slots: number): Promise<string[] | null>;
  /** Every address with a live `wallet_labels` row, of any kind. */
  liveLabelAddresses(): Promise<string[]>;
  /**
   * Addresses the identity lookup may be asked about, in two parts. First, every address with a live label the
   * lookup itself wrote whose last check is older than `before`, wherever the wallet now ranks, oldest check
   * first: a label the provider has dropped is retired even when its wallet left every list. Then the 100 largest
   * holders and the 100 largest buyers of the coins whose holders snapshot is newest, that were never checked or
   * were last checked before `before`, newest snapshot first, ties by address. An address somebody else labelled
   * as a KOL (a row not written by the lookup, live or removed), or whose lookup label a person removed, is never
   * asked about: that row stands whatever a provider says, so the answer could not be written.
   */
  identityDue(q: ScanIdentityDueQuery): Promise<string[]>;
  /**
   * Stores one answer in one database transaction: the `scan_identity_checks` row, and the label. A label is
   * written or renamed only where the lookup's own live row is, where there is none, or where its own row was
   * retired because the provider had stopped listing the address; a row a person added or removed is never
   * touched. With no label in the answer, the lookup's own live row is retired with `IDENTITY_RETIRED_WHY`
   * (`IDENTITY_UNPRINTABLE_WHY` when the answer still lists the address, under a name that may not be printed).
   * `labelWritten` is true only when a row was added, brought back, or changed its name or source.
   */
  saveIdentity(answer: ScanIdentityAnswer): Promise<{ labelWritten: boolean; labelRetired: boolean }>;
  /**
   * Addresses the funding lookup may be asked about. For the coins whose holders snapshot is newest: every wallet
   * whose first buy of the coin was in its first `earlySlots` slots, the coin's creator, the wallet that sent its
   * creation when that is on file, and every wallet with a live `kol` label that bought the coin or is among the
   * snapshot's labelled holders. Of those, the ones with no `scan_funders` row, and the ones the provider had no
   * record for when asked before `before`. A wallet with a record on file is never due again. Newest snapshot
   * first, ties by address; an address in several coins is one candidate.
   */
  fundersDue(q: ScanFundersDueQuery): Promise<string[]>;
  /** Writes the address's one `scan_funders` row. A row that holds a funder is never written over by "no record". */
  saveFunder(answer: ScanFunderAnswer): Promise<void>;
  /**
   * Addresses the balances lookup may be asked about: the 100 largest holders (`top`) and the labelled holders of
   * the coins whose holders snapshot is newest, that have no `scan_wallet_values` row or one from before `before`.
   * Newest snapshot first, ties by address; an address in several coins is one candidate.
   */
  valuesDue(q: ScanValuesDueQuery): Promise<string[]>;
  /** Overwrites the address's one `scan_wallet_values` row. */
  saveWalletValue(answer: ScanWalletValueAnswer): Promise<void>;
  /**
   * Writes the quote mint's one `scan_quote_prices` row when there is none, or when the stored row's publish time is
   * older than `row.publishTime`. A price never goes back in time: a read Pyth published at the same moment or
   * earlier (the same price read again, a node that answers from an older slot, a second scanner) writes nothing.
   * True when the row was written. One statement of its own, not part of a block's transaction (`ScanTx`).
   */
  savePrice(row: ScanQuotePriceRow): Promise<boolean>;
  /** Deletes at most `limit` `scan_trades` rows with a block time before `before`, oldest first. Returns how many went. */
  pruneTrades(before: Date, limit: number): Promise<number>;
  close(): Promise<void>;
}

/** Names one trade event for good: its transaction and its position among the pump.fun events of that transaction. */
export const tradeKey = (r: { signature: string; eventIndex: number }): string => `${r.signature}/${r.eventIndex}`;

const num = (v: unknown): number => Number(v);
const text = (b: bigint): string => b.toString();
/** Rows per statement: a block of a busy cluster can hold thousands of trades, and one statement's arrays stay small. */
const CHUNK = 1000;
function* chunks<T>(rows: readonly T[]): Generator<readonly T[]> {
  for (let i = 0; i < rows.length; i += CHUNK) yield rows.slice(i, i + CHUNK);
}

/** `ScanTx` on one PostgreSQL connection that has a transaction open. */
export class PgScanTx implements ScanTx {
  /** `cluster`: what a cursor row made here says about its network; null when the repo made no claim. */
  constructor(
    private readonly c: Queryable,
    private readonly cluster: ScanCluster | null = null,
  ) {}

  async lockCursor(source: string): Promise<number | null> {
    const r = await this.c.query("SELECT slot FROM scan_cursors WHERE source = $1 FOR UPDATE", [source]);
    return r.rows[0] ? num(r.rows[0].slot) : null;
  }

  async readByAnother(source: string, slot: number): Promise<boolean> {
    const r = await this.c.query("SELECT 1 FROM scan_cursors WHERE source <> $1 AND start_slot < $2::bigint AND slot >= $2::bigint LIMIT 1", [source, slot]);
    return r.rows.length > 0;
  }

  async insertCoins(rows: readonly ScanCoinInsert[]): Promise<string[]> {
    const out: string[] = [];
    for (const part of chunks(rows)) {
      // ON CONFLICT DO NOTHING: a coin is created once on chain, so a second creation row for a mint is the same
      // event read again (or something that is not that coin's creation), and the stored row is never rewritten
      const r = await this.c.query(
        `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature,
                                 virtual_token_reserves, virtual_quote_reserves, real_token_reserves, reserves_slot, creator_sender, created_tx_index)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::bigint[], $10::timestamptz[], $11::text[],
                              $12::numeric[], $13::numeric[], $14::numeric[], $9::bigint[], $15::text[], $16::int[])
         ON CONFLICT (mint) DO NOTHING RETURNING mint`,
        [
          part.map((x) => x.mint),
          part.map((x) => x.name),
          part.map((x) => x.symbol),
          part.map((x) => x.uri),
          part.map((x) => x.creator),
          part.map((x) => x.bondingCurve),
          part.map((x) => x.tokenProgram),
          part.map((x) => x.quoteMint),
          part.map((x) => x.createdSlot),
          part.map((x) => x.createdAt.toISOString()),
          part.map((x) => x.createdSignature),
          part.map((x) => text(x.virtualTokenReserves)),
          part.map((x) => text(x.virtualQuoteReserves)),
          part.map((x) => text(x.realTokenReserves)),
          part.map((x) => x.creatorSender),
          part.map((x) => x.createdTxIndex),
        ],
      );
      for (const x of r.rows) out.push(x.mint as string);
    }
    return out;
  }

  async setComplete(mint: string, slot: number): Promise<boolean> {
    const r = await this.c.query("UPDATE scan_coins SET complete_slot = $2, updated_at = now() WHERE mint = $1 AND complete_slot IS NULL", [mint, slot]);
    return (r.rowCount ?? 0) > 0;
  }

  async setPool(mint: string, pool: string): Promise<boolean> {
    // a pool belongs to one coin (scan_coins_pool_idx): a pool another coin already has is left with that coin
    const r = await this.c.query("UPDATE scan_coins SET pool = $2, updated_at = now() WHERE mint = $1 AND pool IS NULL AND NOT EXISTS (SELECT 1 FROM scan_coins o WHERE o.pool = $2)", [mint, pool]);
    return (r.rowCount ?? 0) > 0;
  }

  async insertTrades(rows: readonly ScanTradeRow[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const part of chunks(rows)) {
      const r = await this.c.query(
        `INSERT INTO scan_trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after,
                                  fee_protocol, fee_creator, fee_lp, fee_block0, fee_buyback, tx_index, fee_payer)
         SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::bigint[], $5::timestamptz[], $6::text[], $7::text[], $8::text[], $9::numeric[], $10::numeric[], $11::numeric[], $12::numeric[],
                              $13::numeric[], $14::numeric[], $15::numeric[], $16::numeric[], $17::numeric[], $18::int[], $19::text[])
         ON CONFLICT (signature, event_index) DO NOTHING RETURNING signature, event_index`,
        [
          part.map((x) => x.mint),
          part.map((x) => x.signature),
          part.map((x) => x.eventIndex),
          part.map((x) => x.slot),
          part.map((x) => x.blockTime.toISOString()),
          part.map((x) => x.venue),
          part.map((x) => x.side),
          part.map((x) => x.trader),
          part.map((x) => text(x.tokenAmount)),
          part.map((x) => text(x.quoteAmount)),
          part.map((x) => x.price),
          part.map((x) => text(x.marketCapAfter)),
          part.map((x) => text(x.feeProtocol)),
          part.map((x) => text(x.feeCreator)),
          part.map((x) => text(x.feeLp)),
          part.map((x) => text(x.feeBlock0)),
          part.map((x) => text(x.feeBuyback)),
          part.map((x) => x.txIndex),
          part.map((x) => x.feePayer),
        ],
      );
      for (const x of r.rows) out.add(tradeKey({ signature: x.signature as string, eventIndex: num(x.event_index) }));
    }
    return out;
  }

  async addWallets(deltas: readonly ScanWalletDelta[]): Promise<void> {
    // EARLIER: the new first buy takes the place of the stored one. It does when there is none stored, when it is in
    // a strictly lower slot (it never is while blocks are read in chain order; a second source reading older slots
    // is the case this is for), or in the same slot at a lower position in the block. A position that is NULL on
    // either side compares as NULL, which is not true: the stored first buy then stays, as it did before 0008.
    const EARLIER = `EXCLUDED.first_buy_slot IS NOT NULL AND (w.first_buy_slot IS NULL OR EXCLUDED.first_buy_slot < w.first_buy_slot
             OR (EXCLUDED.first_buy_slot = w.first_buy_slot AND EXCLUDED.first_buy_tx_index < w.first_buy_tx_index))`;
    // SAME: more buy rows of the very transaction that is stored as the first buy (rows of one transaction are
    // stored with their slot, so this is not expected; were it to happen, the amount must not stay short).
    const SAME = `EXCLUDED.first_buy_slot = w.first_buy_slot AND EXCLUDED.first_buy_signature = w.first_buy_signature`;
    const first = (column: string) => `${column} = CASE WHEN ${EARLIER} THEN EXCLUDED.${column} ELSE w.${column} END`;
    for (const part of chunks(deltas)) {
      // The three first-buy columns are always written together (scan_wallets_first_buy_check wants all of them or
      // none), and the four facts of that transaction with them: a fact the new first buy did not measure becomes
      // NULL, never the older transaction's figure. An amount that was not measured (a row written before 0008)
      // stays NULL when rows are added to it: NULL plus anything is NULL.
      // The sale slots: Postgres' LEAST and GREATEST skip NULL, which is right for a wallet that has not sold. A
      // wallet that sold before 0008 has sells > 0 and no first sale on file; a later sale is not its first, so
      // its first_sell_slot stays NULL (w.sells is the count before this statement adds to it).
      await this.c.query(
        `INSERT INTO scan_wallets AS w (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature,
                                        first_buy_tx_index, first_buy_fee_payer, first_buy_amount, first_buy_tip, first_sell_slot, last_sell_slot)
         SELECT * FROM unnest($1::text[], $2::text[], $3::numeric[], $4::numeric[], $5::int[], $6::int[], $7::bigint[], $8::bigint[], $9::text[],
                              $10::int[], $11::text[], $12::numeric[], $13::numeric[], $14::bigint[], $15::bigint[])
         ON CONFLICT (mint, wallet) DO UPDATE SET
           bought = w.bought + EXCLUDED.bought, sold = w.sold + EXCLUDED.sold, buys = w.buys + EXCLUDED.buys, sells = w.sells + EXCLUDED.sells,
           ${first("first_buy_slot")},
           ${first("first_buy_offset")},
           ${first("first_buy_signature")},
           ${first("first_buy_tx_index")},
           ${first("first_buy_fee_payer")},
           ${first("first_buy_tip")},
           first_buy_amount = CASE WHEN ${EARLIER} THEN EXCLUDED.first_buy_amount WHEN ${SAME} THEN w.first_buy_amount + EXCLUDED.first_buy_amount ELSE w.first_buy_amount END,
           first_sell_slot = CASE WHEN w.sells > 0 AND w.first_sell_slot IS NULL THEN NULL ELSE LEAST(w.first_sell_slot, EXCLUDED.first_sell_slot) END,
           last_sell_slot = GREATEST(w.last_sell_slot, EXCLUDED.last_sell_slot)`,
        [
          part.map((x) => x.mint),
          part.map((x) => x.wallet),
          part.map((x) => text(x.bought)),
          part.map((x) => text(x.sold)),
          part.map((x) => x.buys),
          part.map((x) => x.sells),
          part.map((x) => x.firstBuySlot),
          part.map((x) => x.firstBuyOffset),
          part.map((x) => x.firstBuySignature),
          part.map((x) => x.firstBuyTxIndex),
          part.map((x) => x.firstBuyFeePayer),
          part.map((x) => (x.firstBuyAmount === null ? null : text(x.firstBuyAmount))),
          part.map((x) => (x.firstBuyTip === null ? null : text(x.firstBuyTip))),
          part.map((x) => x.firstSellSlot),
          part.map((x) => x.lastSellSlot),
        ],
      );
    }
  }

  async touchCoins(rows: readonly ScanCoinTouch[]): Promise<void> {
    for (const part of chunks(rows)) {
      await this.c.query(
        `UPDATE scan_coins c SET last_trade_slot = GREATEST(coalesce(c.last_trade_slot, v.slot), v.slot), updated_at = now()
         FROM unnest($1::text[], $2::bigint[]) AS v(mint, slot) WHERE c.mint = v.mint`,
        [part.map((x) => x.mint), part.map((x) => x.lastTradeSlot)],
      );
      const withReserves = part.filter((x) => x.reserves !== null);
      if (withReserves.length === 0) continue;
      // A trade row carries the curve's two virtual reserves and not its real ones, so the real ones go back to
      // NULL ("that event did not carry the figure") instead of staying at what an older event said.
      await this.c.query(
        `UPDATE scan_coins c SET virtual_token_reserves = v.vt, virtual_quote_reserves = v.vq, real_token_reserves = NULL, real_quote_reserves = NULL, reserves_slot = v.slot, updated_at = now()
         FROM unnest($1::text[], $2::numeric[], $3::numeric[], $4::bigint[]) AS v(mint, vt, vq, slot)
         WHERE c.mint = v.mint AND (c.reserves_slot IS NULL OR c.reserves_slot <= v.slot)`,
        [withReserves.map((x) => x.mint), withReserves.map((x) => text(x.reserves!.virtualToken)), withReserves.map((x) => text(x.reserves!.virtualQuote)), withReserves.map((x) => x.reserves!.slot)],
      );
    }
  }

  async moveCursor(source: string, slot: number): Promise<void> {
    await this.c.query(
      // a row made here has read this one slot and nothing below it; a row that is there keeps its start_slot
      "INSERT INTO scan_cursors (source, slot, start_slot, cluster) VALUES ($1, $2::bigint, $2::bigint - 1, $3) ON CONFLICT (source) DO UPDATE SET slot = GREATEST(scan_cursors.slot, EXCLUDED.slot), updated_at = now()",
      [source, slot, this.cluster],
    );
  }
}

/** Held for the length of the transaction that writes a source's first cursor row, so two scanners that start at once on an empty table cannot each write their own network. Arbitrary, fixed. */
const CLUSTER_LOCK_KEY = 4_207_190_012;


/**
 * SQL, true when one source has read the first `slots` slots of the coin `c` whole: it started below the coin's
 * creation slot and its cursor is at or past creation slot + slots - 1. The same range test `readByAnother` makes
 * (a source reads the slots above its start, up to its cursor). `param` is the placeholder that holds `slots`.
 */
const firstSlotsRead = (param: string): string =>
  `EXISTS (SELECT 1 FROM scan_cursors s WHERE s.start_slot < c.created_slot AND s.slot >= c.created_slot + ${param}::bigint - 1)`;
export class PgScanRepo implements ScanRepo {
  readonly writable = true;
  /** Set by `claimCluster` (a test may hand it in); every cursor row written after it carries it. */
  private cluster: ScanCluster | null;
  constructor(
    private readonly pool: PoolLike,
    cluster: ScanCluster | null = null,
  ) {
    this.cluster = cluster;
  }

  /** A pool of the scanner's own. `ssl`: false for none, otherwise whether the server certificate must verify. */
  static connect(url: string, ssl: false | { rejectUnauthorized: boolean }): PgScanRepo {
    const pool = new pg.Pool({ connectionString: url, max: 3, ssl: ssl === false ? undefined : ssl });
    // an idle client erroring must not crash the process
    pool.on("error", () => {});
    return new PgScanRepo(pool as unknown as PoolLike);
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  /** After a claim, a row of this source that says another network (or none) is refused: read on, and two networks' coins would be one list. */
  private own(source: string, row: { cluster: unknown }): void {
    if (this.cluster !== null && row.cluster !== this.cluster) throw new Error(`scan_cursors holds a row of another network than ${this.cluster} for the source "${source}": nothing is read or written`);
  }

  async cursor(source: string): Promise<number | null> {
    const r = await this.pool.query("SELECT slot, cluster FROM scan_cursors WHERE source = $1", [source]);
    if (!r.rows[0]) return null;
    // checked on every pass: two scanners that started at once on empty tables both passed their claim
    this.own(source, r.rows[0]);
    return num(r.rows[0].slot);
  }

  async claimCluster(cluster: ScanCluster): Promise<ScanClusterClaim> {
    const r = await this.pool.query("SELECT cluster, count(*)::int AS n FROM scan_cursors GROUP BY cluster");
    const others = r.rows.filter((x) => x.cluster !== null && x.cluster !== cluster).map((x) => x.cluster as string).sort();
    const unrecorded = r.rows.filter((x) => x.cluster === null).reduce((n, x) => n + num(x.n), 0);
    const ok = others.length === 0 && unrecorded === 0;
    if (ok) this.cluster = cluster;
    return { ok, others, unrecorded };
  }

  async startCursor(source: string, slot: number): Promise<number> {
    const cluster = this.cluster;
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock($1)", [CLUSTER_LOCK_KEY]);
      // with a claimed cluster the row is written only while no row says another network (or says none)
      await c.query(
        `INSERT INTO scan_cursors (source, slot, start_slot, cluster)
         SELECT $1, $2::bigint, $2::bigint, $3::text
          WHERE $3::text IS NULL OR NOT EXISTS (SELECT 1 FROM scan_cursors WHERE cluster IS DISTINCT FROM $3::text)
         ON CONFLICT (source) DO NOTHING`,
        [source, slot, cluster],
      );
      const r = await c.query("SELECT slot, cluster FROM scan_cursors WHERE source = $1", [source]);
      await c.query("COMMIT");
      if (r.rows[0]) {
        this.own(source, r.rows[0]);
        return num(r.rows[0].slot);
      }
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    throw new Error(`scan_cursors holds a row of another network than ${cluster}: the starting cursor was not written`);
  }

  async lookupCoins(mints: readonly string[], pools: readonly string[]): Promise<ScanCoinRef[]> {
    if (mints.length === 0 && pools.length === 0) return [];
    const r = await this.pool.query("SELECT mint, created_slot, pool FROM scan_coins WHERE mint = ANY($1::text[]) OR pool = ANY($2::text[])", [[...mints], [...pools]]);
    return r.rows.map((x) => ({ mint: x.mint as string, createdSlot: num(x.created_slot), pool: (x.pool as string | null) ?? null }));
  }

  async tx<T>(fn: (t: ScanTx) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(new PgScanTx(c, this.cluster));
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async holdersDue(limit: number, skip: readonly string[], earlySlots: number): Promise<ScanHoldersDue[]> {
    if (limit <= 0) return [];
    // No snapshot first (NULLS FIRST), then the oldest snapshot: ordered by the newest trade alone, the coins that
    // trade every few slots were due again on every pass and took every place, and a coin that went quiet was never
    // measured. No index serves this order: the coins that are due are sorted on each pass.
    // COLLATE "C": ties by address as the SDK breaks them, code unit by code unit.
    // The last OR: a snapshot that stored no early list is taken once more when the coin's first slots are read
    // whole (FIRST_SLOTS_READ, the test earlyWallets makes), even when the coin never traded again.
    const r = await this.pool.query(
      `SELECT c.mint, c.token_program, c.pool, c.last_trade_slot
       FROM scan_coins c LEFT JOIN scan_holders h ON h.mint = c.mint
       WHERE c.last_trade_slot IS NOT NULL AND c.mint <> ALL($2::text[])
         AND (h.mint IS NULL OR c.last_trade_slot > h.slot OR (h.early IS NULL AND ${firstSlotsRead("$3")}))
       ORDER BY h.slot ASC NULLS FIRST, c.last_trade_slot DESC, c.mint COLLATE "C" LIMIT $1`,
      [limit, [...skip], earlySlots],
    );
    return r.rows.map((x) => ({ mint: x.mint as string, tokenProgram: x.token_program as string, pool: (x.pool as string | null) ?? null, lastTradeSlot: num(x.last_trade_slot) }));
  }

  async saveHolders(row: ScanHoldersRow): Promise<void> {
    await this.pool.query(
      // early: SQL NULL when it was not measured, and '[]' when it was looked for and nobody held; the row is
      // overwritten whole, so a snapshot never keeps the early list of an older read
      `INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top, labelled, early, early_capped) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9)
       ON CONFLICT (mint) DO UPDATE SET slot = EXCLUDED.slot, taken_at = EXCLUDED.taken_at, supply = EXCLUDED.supply, holders = EXCLUDED.holders, top = EXCLUDED.top, labelled = EXCLUDED.labelled,
             early = EXCLUDED.early, early_capped = EXCLUDED.early_capped`,
      [row.mint, row.slot, row.takenAt, text(row.supply), row.holders, JSON.stringify(row.top), JSON.stringify(row.labelled), row.early === null ? null : JSON.stringify(row.early), row.earlyCapped],
    );
  }

  async earlyWallets(mint: string, slots: number): Promise<string[] | null> {
    // One statement. The wallets are found through scan_wallets_first_buy_idx (mint, first_buy_offset). `read`:
    // one source read the coin's first slots whole (firstSlotsRead). Two sources that each read a part of them
    // do not count: the list is then not measured, which is the safe side.
    const r = await this.pool.query(
      `SELECT c.creator, c.creator_sender,
              ${firstSlotsRead("$2")} AS read,
              ARRAY(SELECT w.wallet FROM scan_wallets w WHERE w.mint = c.mint AND w.first_buy_offset < $2::bigint) AS wallets
         FROM scan_coins c WHERE c.mint = $1`,
      [mint, slots],
    );
    const x = r.rows[0];
    if (!x || x.read !== true) return null;
    const out = new Set<string>(x.wallets as string[]);
    out.add(x.creator as string);
    if (x.creator_sender !== null) out.add(x.creator_sender as string);
    return [...out];
  }

  async liveLabelAddresses(): Promise<string[]> {
    const r = await this.pool.query("SELECT DISTINCT address FROM wallet_labels WHERE removed_at IS NULL");
    return r.rows.map((x) => x.address as string);
  }

  async identityDue(q: ScanIdentityDueQuery): Promise<string[]> {
    if (q.limit <= 0) return [];
    // `stale`: the lookup's own live labels whose check is older than the recheck period, wherever the wallet ranks
    // today. Without them a label the provider dropped stayed live for as long as its wallet was outside every list.
    // `fresh`: the buyers are read through scan_wallets_bought_idx, in the order the coin view lists them. An address
    // in several coins is one candidate, placed by the newest of their snapshots. `mine` is a lookup label a person
    // removed: no answer about it could ever be written, so it is not asked about.
    const r = await this.pool.query(
      `WITH stale AS (
              SELECT l.address, k.checked_at FROM wallet_labels l LEFT JOIN scan_identity_checks k ON k.address = l.address
               WHERE l.kind = 'kol' AND l.added_by = $5 AND l.source_kind = 'provider' AND l.removed_at IS NULL
                 AND (k.address IS NULL OR k.checked_at < $2) AND l.address <> ALL($4::text[])
               ORDER BY k.checked_at ASC NULLS FIRST, l.address COLLATE "C" LIMIT $3),
            coins AS (SELECT mint, slot, top FROM scan_holders ORDER BY slot DESC, mint COLLATE "C" LIMIT $1),
            cand AS (
              SELECT e.value ->> 'wallet' AS address, c.slot FROM coins c CROSS JOIN LATERAL jsonb_array_elements(c.top) AS e(value)
              UNION ALL
              SELECT b.wallet, c.slot FROM coins c CROSS JOIN LATERAL
                (SELECT w.wallet FROM scan_wallets w WHERE w.mint = c.mint AND w.buys > 0 ORDER BY w.bought DESC, w.wallet LIMIT 100) b
            ),
            fresh AS (
              SELECT cand.address, max(cand.slot) AS slot FROM cand LEFT JOIN scan_identity_checks k ON k.address = cand.address
               WHERE cand.address IS NOT NULL AND (k.address IS NULL OR k.checked_at < $2) AND cand.address <> ALL($4::text[])
                 AND NOT EXISTS (SELECT 1 FROM wallet_labels l WHERE l.address = cand.address AND l.kind = 'kol' AND l.added_by <> $5)
                 AND NOT EXISTS (SELECT 1 FROM wallet_labels mine WHERE mine.address = cand.address AND mine.kind = 'kol' AND mine.added_by = $5
                                    AND mine.removed_at IS NOT NULL AND (mine.removed_why IS NULL OR mine.removed_why <> ALL($6::text[])))
                 AND NOT EXISTS (SELECT 1 FROM stale s WHERE s.address = cand.address)
               GROUP BY cand.address ORDER BY max(cand.slot) DESC, cand.address COLLATE "C" LIMIT $3)
       SELECT u.address FROM (
                SELECT address, 0 AS part, row_number() OVER (ORDER BY checked_at ASC NULLS FIRST, address COLLATE "C") AS n FROM stale
                UNION ALL
                SELECT address, 1 AS part, row_number() OVER (ORDER BY slot DESC, address COLLATE "C") AS n FROM fresh) u
        ORDER BY u.part, u.n LIMIT $3`,
      [Math.max(0, q.coins), q.before, q.limit, [...q.skip], HELIUS_IDENTITY_ADDED_BY, [...IDENTITY_RETIRE_REASONS]],
    );
    return r.rows.map((x) => x.address as string);
  }

  async saveIdentity(answer: ScanIdentityAnswer): Promise<{ labelWritten: boolean; labelRetired: boolean }> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "INSERT INTO scan_identity_checks (address, checked_at, found) VALUES ($1, $2, $3) ON CONFLICT (address) DO UPDATE SET checked_at = EXCLUDED.checked_at, found = EXCLUDED.found",
        [answer.address, answer.checkedAt, answer.found],
      );
      let labelWritten = false;
      let labelRetired = false;
      if (answer.label) {
        // A label brought back takes the time it came back as `added_at`, as an import's --restore does: the site
        // compares that time with a holders snapshot's to say which labels the snapshot could not have looked for.
        // The WHERE is what keeps a person's row, and a removal a person made, from ever being written over. Its
        // last line leaves a live row that already says the same alone, so a recheck that changes nothing counts as nothing.
        const r = await c.query(
          `INSERT INTO wallet_labels AS l (address, kind, display_name, source_url, source_kind, added_at, added_by)
           VALUES ($1, 'kol', $2, $3, 'provider', $4, $5)
           ON CONFLICT (address, kind) DO UPDATE SET display_name = EXCLUDED.display_name, source_url = EXCLUDED.source_url, removed_at = NULL, removed_why = NULL,
                 added_at = CASE WHEN l.removed_at IS NOT NULL THEN EXCLUDED.added_at ELSE l.added_at END
            WHERE l.added_by = $5 AND l.source_kind = 'provider' AND (l.removed_at IS NULL OR l.removed_why = ANY($6::text[]))
              AND (l.removed_at IS NOT NULL OR l.display_name IS DISTINCT FROM EXCLUDED.display_name OR l.source_url IS DISTINCT FROM EXCLUDED.source_url)`,
          [answer.address, answer.label.displayName, answer.label.sourceUrl, answer.checkedAt, HELIUS_IDENTITY_ADDED_BY, [...IDENTITY_RETIRE_REASONS]],
        );
        labelWritten = (r.rowCount ?? 0) > 0;
      } else {
        const r = await c.query(
          "UPDATE wallet_labels SET removed_at = $2, removed_why = $4 WHERE address = $1 AND kind = 'kol' AND added_by = $3 AND source_kind = 'provider' AND removed_at IS NULL",
          [answer.address, answer.checkedAt, HELIUS_IDENTITY_ADDED_BY, answer.found ? IDENTITY_UNPRINTABLE_WHY : IDENTITY_RETIRED_WHY],
        );
        labelRetired = (r.rowCount ?? 0) > 0;
      }
      await c.query("COMMIT");
      return { labelWritten, labelRetired };
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async fundersDue(q: ScanFundersDueQuery): Promise<string[]> {
    if (q.limit <= 0) return [];
    // `coins`: the newest snapshots of coins that have a row. `cand`: the coin's early wallets through
    // scan_wallets_first_buy_idx (mint, first_buy_offset), its creator and the sender of its creation (NULL on a
    // coin stored before 0008), and the live kol labels among its buyers (the primary key of scan_wallets, one
    // probe per label) and among the snapshot's labelled holders (`top` and `labelled` are arrays by the table's own
    // checks). A wallet with a record is never due; one the
    // provider had no record for is due again once its check is older than `before`.
    const r = await this.pool.query(
      `WITH coins AS (
              SELECT h.mint, h.slot, h.labelled, c.creator, c.creator_sender FROM scan_holders h JOIN scan_coins c ON c.mint = h.mint
               ORDER BY h.slot DESC, h.mint COLLATE "C" LIMIT $1),
            kols AS (SELECT DISTINCT address FROM wallet_labels WHERE kind = 'kol' AND removed_at IS NULL),
            cand AS (
              SELECT c.creator AS address, c.slot FROM coins c
              UNION ALL
              SELECT c.creator_sender, c.slot FROM coins c WHERE c.creator_sender IS NOT NULL
              UNION ALL
              SELECT w.wallet, c.slot FROM coins c JOIN scan_wallets w ON w.mint = c.mint AND w.first_buy_offset < $5::bigint
              UNION ALL
              SELECT w.wallet, c.slot FROM coins c CROSS JOIN kols k JOIN scan_wallets w ON w.mint = c.mint AND w.wallet = k.address AND w.buys > 0
              UNION ALL
              SELECT e.value ->> 'wallet', c.slot FROM coins c
                CROSS JOIN LATERAL jsonb_array_elements(c.labelled) AS e(value)
                JOIN kols k ON k.address = e.value ->> 'wallet'
            )
       SELECT cand.address FROM cand LEFT JOIN scan_funders f ON f.address = cand.address
        WHERE cand.address IS NOT NULL AND cand.address <> ALL($4::text[]) AND (f.address IS NULL OR (NOT f.found AND f.checked_at < $2))
        GROUP BY cand.address ORDER BY max(cand.slot) DESC, cand.address COLLATE "C" LIMIT $3`,
      [Math.max(0, q.coins), q.before, q.limit, [...q.skip], q.earlySlots],
    );
    return r.rows.map((x) => x.address as string);
  }

  async saveFunder(a: ScanFunderAnswer): Promise<void> {
    // the WHERE: a funding source does not change, so "no record" never replaces a record
    await this.pool.query(
      `INSERT INTO scan_funders AS f (address, checked_at, found, funder, funder_name, funder_type, funded_slot, funded_signature, funder_words_held) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (address) DO UPDATE SET checked_at = EXCLUDED.checked_at, found = EXCLUDED.found, funder = EXCLUDED.funder, funder_name = EXCLUDED.funder_name,
             funder_type = EXCLUDED.funder_type, funded_slot = EXCLUDED.funded_slot, funded_signature = EXCLUDED.funded_signature, funder_words_held = EXCLUDED.funder_words_held
        WHERE EXCLUDED.found OR NOT f.found`,
      [a.address, a.checkedAt, a.found, a.funder, a.funderName, a.funderType, a.fundedSlot, a.fundedSignature, a.funderWordsHeld],
    );
  }

  async valuesDue(q: ScanValuesDueQuery): Promise<string[]> {
    if (q.limit <= 0) return [];
    const r = await this.pool.query(
      `WITH coins AS (SELECT mint, slot, top, labelled FROM scan_holders ORDER BY slot DESC, mint COLLATE "C" LIMIT $1),
            cand AS (
              SELECT e.value ->> 'wallet' AS address, c.slot FROM coins c
                CROSS JOIN LATERAL jsonb_array_elements(c.top) AS e(value)
              UNION ALL
              SELECT e.value ->> 'wallet', c.slot FROM coins c
                CROSS JOIN LATERAL jsonb_array_elements(c.labelled) AS e(value)
            )
       SELECT cand.address FROM cand LEFT JOIN scan_wallet_values v ON v.address = cand.address
        WHERE cand.address IS NOT NULL AND cand.address <> ALL($4::text[]) AND (v.address IS NULL OR v.checked_at < $2)
        GROUP BY cand.address ORDER BY max(cand.slot) DESC, cand.address COLLATE "C" LIMIT $3`,
      [Math.max(0, q.coins), q.before, q.limit, [...q.skip]],
    );
    return r.rows.map((x) => x.address as string);
  }

  async saveWalletValue(a: ScanWalletValueAnswer): Promise<void> {
    await this.pool.query(
      `INSERT INTO scan_wallet_values (address, checked_at, found, total_usd, complete) VALUES ($1, $2, true, $3, $4)
       ON CONFLICT (address) DO UPDATE SET checked_at = EXCLUDED.checked_at, found = true, total_usd = EXCLUDED.total_usd, complete = EXCLUDED.complete`,
      [a.address, a.checkedAt, a.totalUsd, a.complete],
    );
  }

  async savePrice(row: ScanQuotePriceRow): Promise<boolean> {
    // The WHERE: a row is replaced only by a read with a later publish time, so the price never goes back. Pyth's
    // integers go in as decimal text (NUMERIC and BIGINT), never through a float; publish_time is Pyth's unix second.
    const r = await this.pool.query(
      `INSERT INTO scan_quote_prices (quote_mint, price, conf, expo, publish_time, posted_slot, read_slot, read_at, account, feed_id, cluster, source)
       VALUES ($1, $2, $3, $4, to_timestamp($5::bigint), $6, $7, $8, $9, $10, $11, 'pyth')
       ON CONFLICT (quote_mint) DO UPDATE SET price = EXCLUDED.price, conf = EXCLUDED.conf, expo = EXCLUDED.expo, publish_time = EXCLUDED.publish_time,
             posted_slot = EXCLUDED.posted_slot, read_slot = EXCLUDED.read_slot, read_at = EXCLUDED.read_at, account = EXCLUDED.account,
             feed_id = EXCLUDED.feed_id, cluster = EXCLUDED.cluster, source = EXCLUDED.source
        WHERE scan_quote_prices.publish_time < EXCLUDED.publish_time`,
      [row.quoteMint, text(row.price), text(row.conf), row.expo, text(row.publishTime), row.postedSlot === null ? null : text(row.postedSlot), row.readSlot, row.readAt, row.account, row.feedId, row.cluster],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async pruneTrades(before: Date, limit: number): Promise<number> {
    if (limit <= 0) return 0;
    // scan_trades_time_idx finds the oldest rows; the batch is bounded so one pass never holds a long lock
    const r = await this.pool.query(
      `DELETE FROM scan_trades WHERE (signature, event_index) IN
         (SELECT signature, event_index FROM scan_trades WHERE block_time < $1 ORDER BY block_time LIMIT $2)`,
      [before, limit],
    );
    return r.rowCount ?? 0;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
