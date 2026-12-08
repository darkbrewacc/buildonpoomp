// The coin scanner's SQL (docs/SCANNER.md; tables of 0006_scanner.sql).
//
// `Repo` (repo.ts) is the vault keeper's SQL. The scanner writes other tables
// (`scan_coins`, `scan_trades`, `scan_wallets`, `scan_holders`,
// `scan_cursors`) and reads none of the keeper's, so its queries live here,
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
import type { PoolLike, Queryable } from "./repo.js";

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
  /** Not a column of `scan_trades`: the curve's virtual reserves after the trade, on a curve row that printed them. They go to the coin's row. */
  curveReserves: { virtualToken: bigint; virtualQuote: bigint } | null;
}
/** What one block adds to a coin and wallet's `scan_wallets` row. The three first-buy fields are all null or all set. */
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
  /** Adds to `scan_wallets`. A stored first buy is kept unless the new one is in a strictly lower slot. */
  addWallets(deltas: readonly ScanWalletDelta[]): Promise<void>;
  /** Moves `last_trade_slot` and the reserves of coins that have a row; never backwards. */
  touchCoins(rows: readonly ScanCoinTouch[]): Promise<void>;
  /** Moves the source's cursor; never backwards. A source with no row gets one that says it has read this one slot. */
  moveCursor(source: string, slot: number): Promise<void>;
}

export interface ScanRepo {
  /** False when nothing can be written: the scanner then reads nothing either. */
  readonly writable: boolean;
  /** The last slot fully read from `source`; null when it has never run. */
  cursor(source: string): Promise<number | null>;
  /** Writes the starting cursor of a source that has none (it has read nothing at or below `slot`), and gives back the cursor it now has (a row that was already there wins). */
  startCursor(source: string, slot: number): Promise<number>;
  /** The coins with a row among `mints`, and the coins whose pool is one of `pools`. */
  lookupCoins(mints: readonly string[], pools: readonly string[]): Promise<ScanCoinRef[]>;
  /** One database transaction: everything `fn` does commits together, or nothing does. */
  tx<T>(fn: (t: ScanTx) => Promise<T>): Promise<T>;
  /**
   * Coins that traded since their last holders snapshot. Coins with no snapshot come first, then the coin whose
   * snapshot is oldest (by its slot); ties by the newest trade, then by address. A coin that was just measured
   * goes to the back, so a few coins that trade all the time cannot hold every place. `skip` leaves coins out.
   */
  holdersDue(limit: number, skip: readonly string[]): Promise<ScanHoldersDue[]>;
  /** Overwrites the coin's one `scan_holders` row. */
  saveHolders(row: ScanHoldersRow): Promise<void>;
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
  constructor(private readonly c: Queryable) {}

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
                                 virtual_token_reserves, virtual_quote_reserves, real_token_reserves, reserves_slot)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::bigint[], $10::timestamptz[], $11::text[],
                              $12::numeric[], $13::numeric[], $14::numeric[], $9::bigint[])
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
                                  fee_protocol, fee_creator, fee_lp, fee_block0, fee_buyback)
         SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::bigint[], $5::timestamptz[], $6::text[], $7::text[], $8::text[], $9::numeric[], $10::numeric[], $11::numeric[], $12::numeric[],
                              $13::numeric[], $14::numeric[], $15::numeric[], $16::numeric[], $17::numeric[])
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
        ],
      );
      for (const x of r.rows) out.add(tradeKey({ signature: x.signature as string, eventIndex: num(x.event_index) }));
    }
    return out;
  }

  async addWallets(deltas: readonly ScanWalletDelta[]): Promise<void> {
    for (const part of chunks(deltas)) {
      // The first buy that is stored stays, unless the new one is in a strictly lower slot (it never is while
      // blocks are read in chain order; a second source reading older slots is the case this is for). The three
      // first-buy columns are always written together: scan_wallets_first_buy_check wants all of them or none.
      await this.c.query(
        `INSERT INTO scan_wallets AS w (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature)
         SELECT * FROM unnest($1::text[], $2::text[], $3::numeric[], $4::numeric[], $5::int[], $6::int[], $7::bigint[], $8::bigint[], $9::text[])
         ON CONFLICT (mint, wallet) DO UPDATE SET
           bought = w.bought + EXCLUDED.bought, sold = w.sold + EXCLUDED.sold, buys = w.buys + EXCLUDED.buys, sells = w.sells + EXCLUDED.sells,
           first_buy_slot = CASE WHEN EXCLUDED.first_buy_slot IS NOT NULL AND (w.first_buy_slot IS NULL OR EXCLUDED.first_buy_slot < w.first_buy_slot) THEN EXCLUDED.first_buy_slot ELSE w.first_buy_slot END,
           first_buy_offset = CASE WHEN EXCLUDED.first_buy_slot IS NOT NULL AND (w.first_buy_slot IS NULL OR EXCLUDED.first_buy_slot < w.first_buy_slot) THEN EXCLUDED.first_buy_offset ELSE w.first_buy_offset END,
           first_buy_signature = CASE WHEN EXCLUDED.first_buy_slot IS NOT NULL AND (w.first_buy_slot IS NULL OR EXCLUDED.first_buy_slot < w.first_buy_slot) THEN EXCLUDED.first_buy_signature ELSE w.first_buy_signature END`,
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
      "INSERT INTO scan_cursors (source, slot, start_slot) VALUES ($1, $2::bigint, $2::bigint - 1) ON CONFLICT (source) DO UPDATE SET slot = GREATEST(scan_cursors.slot, EXCLUDED.slot), updated_at = now()",
      [source, slot],
    );
  }
}

export class PgScanRepo implements ScanRepo {
  readonly writable = true;
  constructor(private readonly pool: PoolLike) {}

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

  async cursor(source: string): Promise<number | null> {
    const r = await this.pool.query("SELECT slot FROM scan_cursors WHERE source = $1", [source]);
    return r.rows[0] ? num(r.rows[0].slot) : null;
  }

  async startCursor(source: string, slot: number): Promise<number> {
    await this.pool.query("INSERT INTO scan_cursors (source, slot, start_slot) VALUES ($1, $2::bigint, $2::bigint) ON CONFLICT (source) DO NOTHING", [source, slot]);
    return (await this.cursor(source)) ?? slot;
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
      const out = await fn(new PgScanTx(c));
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async holdersDue(limit: number, skip: readonly string[]): Promise<ScanHoldersDue[]> {
    if (limit <= 0) return [];
    // No snapshot first (NULLS FIRST), then the oldest snapshot: ordered by the newest trade alone, the coins that
    // trade every few slots were due again on every pass and took every place, and a coin that went quiet was never
    // measured. No index serves this order: the coins that are due are sorted on each pass.
    // COLLATE "C": ties by address as the SDK breaks them, code unit by code unit.
    const r = await this.pool.query(
      `SELECT c.mint, c.token_program, c.pool, c.last_trade_slot
       FROM scan_coins c LEFT JOIN scan_holders h ON h.mint = c.mint
       WHERE c.last_trade_slot IS NOT NULL AND (h.mint IS NULL OR c.last_trade_slot > h.slot) AND c.mint <> ALL($2::text[])
       ORDER BY h.slot ASC NULLS FIRST, c.last_trade_slot DESC, c.mint COLLATE "C" LIMIT $1`,
      [limit, [...skip]],
    );
    return r.rows.map((x) => ({ mint: x.mint as string, tokenProgram: x.token_program as string, pool: (x.pool as string | null) ?? null, lastTradeSlot: num(x.last_trade_slot) }));
  }

  async saveHolders(row: ScanHoldersRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (mint) DO UPDATE SET slot = EXCLUDED.slot, taken_at = EXCLUDED.taken_at, supply = EXCLUDED.supply, holders = EXCLUDED.holders, top = EXCLUDED.top`,
      [row.mint, row.slot, row.takenAt, text(row.supply), row.holders, JSON.stringify(row.top)],
    );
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
