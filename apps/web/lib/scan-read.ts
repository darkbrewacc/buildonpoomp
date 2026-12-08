// The coin scanner's reads (docs/SCANNER.md section 3): the list of coins and one coin's facts, from the keeper's
// PostgreSQL (packages/db migrations 0006 to 0009). Server only. Only the scan_* tables and wallet_labels are read, never the
// vault keeper's own tables, and a page view makes no chain read and asks no provider anything: everything here is a
// row the scanner stored (the two provider records, scan_funders and scan_wallet_values, among them, and Pyth's SOL
// price as the scanner read it, scan_quote_prices). By the owner's decision of 2026-12-09 the list also prints each
// coin's market cap (the newest trade's, which for a completed coin is one row of scan_trades) and its safety score.
// Cached like lib/coin-holders.ts ("use cache"), under the tag "scan" so the open views can ask for a true read
// (components/scan/actions.ts). A read that fails answers "down" and the page prints no figure: never a guess.
import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cacheLife, cacheTag } from "next/cache";
import { isAddress } from "./base58";
import {
  EARLY_CAP, GROUP_CAP, HOME_BATCH, LABELLED_CAP, LIST_CAP, PAGE_SIZE, PRICE_MAX_AGE_SECS, QUOTE_WSOL, SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET, clockText, factsParams, homeTile, mcOf, pageOf,
  parseHouseWords, scanNetworkOf, scanPicturePath, scoreRead, shownLabel, shownName, shownSymbol, standOf,
  type HomeCoin, type HouseWords, type ReadAt, type ScanCoinRead, type ScanFunder, type ScanGroup, type ScanLabel, type ScanListCoin, type ScanListRead, type ScanNetwork, type ScanPage,
  type ScanScoreFacts, type ScanValue, type ScanWallet, type UsdRate,
} from "./scan";
import { SCORING } from "./scan-score";
import { databaseConfigured, transaction, type Tx } from "./server/db";
import { cidOfUri } from "./server/ipfs-cid";
import { pictureShown } from "./server/ipfs-read";

/** The tag every scanner read carries. */
export const SCAN_TAG = "scan";
// As lib/platform.ts: `stale` below 30 seconds would stop prerendering; a failed read is retried within seconds.
const FRESH = { stale: 30, revalidate: 20, expire: 3600 } as const;
const RETRY = { stale: 30, revalidate: 5, expire: 3600 } as const;

// ---- the house word list --------------------------------------------------------------------------------------------
// One list, kept in poomp's policy file. The site reads that file where it lies in the repository (the server runs
// from apps/web) and holds no copy. When the file is not there or no longer reads, `null`: no stranger's name or
// ticker is printed then, only shortened mints. Asked again after a minute, so a fixed deploy heals without a restart.
const POLICY_FILE = ["..", "poomp", "src", "policy.ts"];
let words: { at: number; value: HouseWords | null } | null = null;
export function houseWords(): HouseWords | null {
  const now = Date.now();
  if (words && (words.value || now - words.at < 60_000)) return words.value;
  let value: HouseWords | null = null;
  try {
    value = parseHouseWords(readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), ...POLICY_FILE), "utf8"));
  } catch {
    value = null;
  }
  if (!value) console.error("scanner: the house word list could not be read (apps/poomp/src/policy.ts). Coin names and tickers are not printed.");
  words = { at: now, value };
  return value;
}

// ---- one snapshot ---------------------------------------------------------------------------------------------------
// The scanner commits a block's rows several times a second. Read as separate statements, a count and the list it
// counts can come from either side of a commit and disagree (a list one row longer than its count, or "the first 4
// of 5" over a list that is not cut). So everything one view prints is read in one transaction that sees one
// snapshot and may write nothing, one statement after another on the one database session the transaction holds.
const snapshot = <T>(work: (q: Tx) => Promise<T>): Promise<T> => transaction(async (q) => {
  await q("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
  return work(q);
});

// ---- where the scanner stands ---------------------------------------------------------------------------------------
type CursorRow = { slot: string; start_slot: string; updated_at: Date; cluster: string | null };
/**
 * Out of every source's cursor, in the view's own snapshot: how far the trades were read, with any span no source
 * covered (lib/scan.ts, standOf; null when no source has stored one), and the network the sources read
 * (scan_cursors.cluster, migration 0007; "unrecorded" unless every row names the same one). With no cursor row at
 * all nothing was read from any network, and the network is null: there are no records to call unrecorded.
 */
async function readStand(q: Tx): Promise<{ readAt: ReadAt | null; network: ScanNetwork | null }> {
  const rows = await q<CursorRow>("SELECT k.slot::text AS slot, k.start_slot::text AS start_slot, k.updated_at, k.cluster FROM scan_cursors k ORDER BY k.start_slot, k.source");
  return { readAt: standOf(rows.map((r) => ({ slot: String(r.slot), startSlot: String(r.start_slot), at: r.updated_at.toISOString() }))), network: rows.length === 0 ? null : scanNetworkOf(rows.map((r) => r.cluster)) };
}

// ---- the market cap, the SOL price and the safety score's facts (owner's decision of 2026-12-09, spec S2.3, S3.4) -------
// A coin's market cap in base units of its quote (lib/scan.ts, mcOf, says what it is printed in). On the curve: the
// curve's reserves as its newest curve event left them, times the 1,000,000,000 coins (the newest curve trade's own
// market cap, without reading the trades). Completed: the newest trade the scanner kept (scan_trades keeps 7 days),
// asked of the trades only for a completed coin; none kept is not measured. NULL: not measured. The newest is by slot,
// then the transaction's place in its block (tx_index), then the event's place in its transaction (event_index).
const CAP_SQL = `CASE WHEN c.complete_slot IS NULL AND c.pool IS NULL
           THEN CASE WHEN c.virtual_token_reserves > 0 AND c.virtual_quote_reserves >= 0 THEN div(c.virtual_quote_reserves * 1000000000000000, c.virtual_token_reserves)::text END
           ELSE m.cap END`;
const CAP_JOIN = `LEFT JOIN LATERAL (
      SELECT s.market_cap_after::text AS cap FROM scan_trades s
       WHERE s.mint = c.mint AND (c.complete_slot IS NOT NULL OR c.pool IS NOT NULL) ORDER BY s.slot DESC, s.tx_index DESC NULLS LAST, s.event_index DESC LIMIT 1) m ON TRUE`;
// The database's own time of the read, which a coin's age is counted to, and Pyth's SOL price when the scanner read
// one on mainnet published at most PRICE_MAX_AGE_SECS before that time. Inside the snapshot now() is when it began.
type AtRow = { listed_at: Date; price: string | null; expo: number | null; read_at: Date | null };
const PRICE_SQL = `SELECT now() AS listed_at, p.price::text AS price, p.expo, p.read_at
    FROM (SELECT 1) one LEFT JOIN scan_quote_prices p
      ON p.quote_mint = $1 AND p.cluster = 'mainnet-beta' AND p.source = 'pyth' AND p.publish_time >= now() - $2::int * interval '1 second'`;
/** The price a SOL coin's market cap is turned into US dollars at: only when the scanner reads mainnet and the price is fresh. */
const usdOf = (at: AtRow | undefined, network: ScanNetwork | null): UsdRate | null =>
  network === "mainnet-beta" && at && at.price !== null && at.expo !== null ? { price: at.price, expo: Number(at.expo) } : null;

// An entry of a snapshot's list (top, early) that reads: an address (32 to 44 base58 letters) and a whole amount above
// 0. Any other entry is counted, and a coin with one is not scored (lib/scan.ts, safetyFactsOf), as the coin view uses
// no such snapshot. Written with lengths and a class of letters that may not appear, which costs the database less
// than one pattern with a count in it, over the up to 600 entries of a coin's two lists.
const ENTRY_OK = `(jsonb_typeof(a.v -> 'wallet') = 'string' AND length(a.v ->> 'wallet') BETWEEN 32 AND 44 AND (a.v ->> 'wallet') !~ '[^1-9A-HJ-NP-Za-km-z]'
       AND jsonb_typeof(a.v -> 'amount') = 'string' AND length(a.v ->> 'amount') BETWEEN 1 AND 30 AND (a.v ->> 'amount') !~ '[^0-9]' AND ltrim(a.v ->> 'amount', '0') <> '')`;
// The entries of a list, each with whether it reads, its amount as a number when it does, and whether it is the
// first entry of its address (the score takes the first, as the SDK does). An entry with no wallet or no amount at
// all makes the test NULL, which counts as not reading.
const ENTRIES = (list: string) => `SELECT y.wallet, y.amount, y.ok, CASE WHEN y.ok THEN y.amount::numeric END AS held, y.n = min(y.n) OVER (PARTITION BY y.wallet) AS first
      FROM (SELECT a.v ->> 'wallet' AS wallet, a.v ->> 'amount' AS amount, a.n, COALESCE(${ENTRY_OK}, false) AS ok FROM jsonb_array_elements(${list}) WITH ORDINALITY AS a(v, n)) y`;
const EARLY_LIST = "CASE WHEN jsonb_typeof(h.early) = 'array' THEN h.early ELSE '[]'::jsonb END";
const TOP_LIST = "CASE WHEN jsonb_typeof(h.top) = 'array' THEN h.top ELSE '[]'::jsonb END";
/**
 * The facts of the safety score (packages/sdk/src/safety.ts, SafetyFacts) for up to HOME_BATCH coins in one statement,
 * in the snapshot of the view that asks (spec S3.4). Per coin: its holders snapshot (slot, supply, whether the early
 * wallets were looked for and whether that list was cut, entries that do not read); what the creator and the wallet
 * that sent the creation held (from the early list, else the 100 largest, else 0); what the other early wallets held,
 * the Mayhem agent left out; every holder of the 100 largest whose entry reads (the SDK leaves out the creator
 * wallets, the Mayhem agent and the early wallets itself, and counts the largest of the rest); every first buy in the
 * first slots with what its wallet held (creator wallets left out); and the other coins whose creation the same
 * wallet sent, by the creator when no sender is stored, counted up to the check's cap. $1 mints, $2 the Mayhem agent,
 * $3 that cap, $4 the first slots (lib/scan.ts, factsParams, from the SDK's constants).
 */
const FACTS_SQL = `
  SELECT c.mint, c.creator, c.creator_sender, c.created_signature, c.created_tx_index,
         h.mint IS NOT NULL AS snapshot, h.early IS NULL AS early_null, COALESCE(h.early_capped, false) AS early_capped,
         h.slot::text AS snapshot_slot, h.supply::text AS supply, e.bad + t.bad AS bad,
         COALESCE(e.held ->> c.creator, t.held ->> c.creator, '0') AS creator_held,
         CASE WHEN c.creator_sender IS NULL THEN '0' ELSE COALESCE(e.held ->> c.creator_sender, t.held ->> c.creator_sender, '0') END AS sender_held,
         COALESCE(e.others, '0') AS early_others_held, COALESCE(t.top, '[]'::jsonb) AS other_top, COALESCE(b.buys, '[]'::jsonb) AS early_buys,
         CASE WHEN c.creator_sender IS NOT NULL THEN ks.coins ELSE kc.coins END AS other_coins
    FROM scan_coins c
    LEFT JOIN scan_holders h ON h.mint = c.mint
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE NOT x.ok)::int AS bad, jsonb_object_agg(x.wallet, x.amount) FILTER (WHERE x.ok AND x.first) AS held,
             (sum(x.held) FILTER (WHERE x.ok AND x.first AND x.wallet <> c.creator AND x.wallet <> COALESCE(c.creator_sender, '') AND x.wallet <> $2))::text AS others
        FROM (${ENTRIES(EARLY_LIST)}) x) e
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE NOT x.ok)::int AS bad, jsonb_object_agg(x.wallet, x.amount) FILTER (WHERE x.ok AND x.first) AS held,
             jsonb_agg(jsonb_build_array(x.wallet, x.amount)) FILTER (WHERE x.ok AND x.first) AS top
        FROM (${ENTRIES(TOP_LIST)}) x) t
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_array(w.wallet, w.first_buy_offset, w.first_buy_signature, w.first_buy_tx_index, w.first_buy_fee_payer, w.first_buy_amount::text,
               COALESCE(e.held ->> w.wallet, t.held ->> w.wallet, '0')) ORDER BY w.first_buy_offset, w.wallet) AS buys
        FROM scan_wallets w
       WHERE w.mint = c.mint AND w.first_buy_offset >= 0 AND w.first_buy_offset < $4 AND w.wallet <> c.creator AND w.wallet <> COALESCE(c.creator_sender, '')) b ON TRUE
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS coins FROM (SELECT 1 FROM scan_coins s WHERE s.creator_sender = c.creator_sender AND s.mint <> c.mint AND c.creator_sender IS NOT NULL LIMIT $3) n) ks ON TRUE
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS coins FROM (SELECT 1 FROM scan_coins s WHERE s.creator = c.creator AND s.mint <> c.mint AND c.creator_sender IS NULL LIMIT $3) n) kc ON TRUE
   WHERE c.mint = ANY($1::text[])`;
type FactsRow = {
  mint: string; creator: string; creator_sender: string | null; created_signature: string; created_tx_index: number | null; snapshot: boolean; early_null: boolean; early_capped: boolean;
  snapshot_slot: string | null; supply: string | null; bad: number; creator_held: string; sender_held: string; early_others_held: string; other_top: unknown; early_buys: unknown; other_coins: number | null;
};
const factsOf = (r: FactsRow): ScanScoreFacts => ({
  mint: r.mint, creator: r.creator, sender: r.creator_sender, createdSignature: r.created_signature, createdTxIndex: r.created_tx_index === null ? null : Number(r.created_tx_index),
  snapshot: r.snapshot === true, earlyNull: r.early_null === true, earlyCapped: r.early_capped === true, bad: Number(r.bad), snapshotSlot: r.snapshot_slot, supply: r.supply,
  creatorHeld: r.creator_held, senderHeld: r.sender_held, earlyOthersHeld: r.early_others_held, otherTop: r.other_top, earlyBuys: r.early_buys, otherCoins: r.other_coins === null ? null : Number(r.other_coins),
});
/** Whether a coin's tile offers a picture: its uri names one in an accepted form, and its pictures are shown at all. No fetch here. */
const pictured = (mint: string, uri: unknown): boolean => cidOfUri(uri) !== null && pictureShown(mint);

// ---- the list -------------------------------------------------------------------------------------------------------
type ListRow = {
  mint: string; name: string; symbol: string; uri: string; quote_mint: string; created_slot: string; created_at: Date; complete_slot: string | null; pool: string | null;
  holders: number | null; holders_slot: string | null; cap: string | null;
};
const LIST_SELECT = `
  SELECT c.mint, c.name, c.symbol, c.uri, c.quote_mint, c.created_slot::text AS created_slot, c.created_at, c.complete_slot::text AS complete_slot, c.pool,
         h.holders, h.slot::text AS holders_slot, ${CAP_SQL} AS cap
    FROM scan_coins c LEFT JOIN scan_holders h ON h.mint = c.mint
    ${CAP_JOIN}`;
// Fixed text chosen by name: no SQL here is built from a value.
const FILTER_SQL = { all: "TRUE", curve: "(c.complete_slot IS NULL AND c.pool IS NULL)", completed: "(c.complete_slot IS NOT NULL OR c.pool IS NOT NULL)" } as const;
const NEWEST_FIRST = "ORDER BY c.created_slot DESC, c.mint ASC";
const OLDEST_FIRST = "ORDER BY c.created_slot ASC, c.mint DESC";
// The keys of a page, as SQL. Each starts with a plain bound on the creation slot, which says nothing the rest does
// not say: it is there for the planner. Without it the index on (created_slot, mint) is walked from the newest coin
// and every row above the key is read and thrown away, so a page far down the list costs as much as the list is long.
const OLDER_THAN = "c.created_slot <= $2::bigint AND (c.created_slot < $2::bigint OR (c.created_slot = $2::bigint AND c.mint > $3))";
const NEWER_THAN = "c.created_slot >= $2::bigint AND (c.created_slot > $2::bigint OR (c.created_slot = $2::bigint AND c.mint < $3))";
const ABOVE_KEY = "c.created_slot >= $1::bigint AND (c.created_slot > $1::bigint OR (c.created_slot = $1::bigint AND c.mint < $2))";
const FROM_KEY = "c.created_slot <= $2::bigint AND (c.created_slot < $2::bigint OR (c.created_slot = $2::bigint AND c.mint >= $3))";
// Ties (two wallets on the same amount, two coins in one slot) are broken by address in the database's own order of
// text, which follows its locale. The holders list is cut by the SDK in byte order. The two can differ at a tie. Making
// them one rule means declaring the address columns COLLATE "C" in a migration (packages/db), so the indexes follow:
// a COLLATE in these queries alone would stop the indexes serving the ORDER BY. Not done here; the page claims no tie rule.

/**
 * One page of the list, newest coins first, paged by (creation slot, mint). No sort by any figure of a trade. Up to
 * HOME_BATCH coins for the list on home, each a tile with its market cap and safety score, out of one snapshot with
 * the flags of what lies past either end; and the dialog's six rows out of the same coins, until the dialog goes.
 */
export async function readScanList(page: ScanPage): Promise<ScanListRead> {
  "use cache";
  cacheTag(SCAN_TAG);
  const none = (state: "off" | "down"): ScanListRead => ({ state, tiles: [], page, newerExists: false, olderExists: false, readAt: null, network: null, priceAt: null, listedAt: null, rows: [], newer: null, older: null });
  if (!databaseConfigured()) {
    cacheLife(RETRY);
    return none("off");
  }
  try {
    const where = FILTER_SQL[page.filter];
    const limit = HOME_BATCH + 1;
    const { fetched, hasNewer, stand, at, facts } = await snapshot(async (q) => {
      const fetched = page.dir === "first" ? await q<ListRow>(`${LIST_SELECT} WHERE ${where} ${NEWEST_FIRST} LIMIT $1`, [limit])
        : page.dir === "after" ? await q<ListRow>(`${LIST_SELECT} WHERE ${where} AND ${OLDER_THAN} ${NEWEST_FIRST} LIMIT $1`, [limit, page.cursor.slot, page.cursor.mint])
        : page.dir === "from" ? await q<ListRow>(`${LIST_SELECT} WHERE ${where} AND ${FROM_KEY} ${NEWEST_FIRST} LIMIT $1`, [limit, page.cursor.slot, page.cursor.mint])
        : await q<ListRow>(`${LIST_SELECT} WHERE ${where} AND ${NEWER_THAN} ${OLDEST_FIRST} LIMIT $1`, [limit, page.cursor.slot, page.cursor.mint]);
      // A pinned page reads only downwards. Whether a coin was created above its first row is one more question.
      const [above] = page.dir === "from" && fetched.length > 0
        ? await q<{ newer: boolean }>(`SELECT EXISTS (SELECT 1 FROM scan_coins c WHERE ${where} AND ${ABOVE_KEY}) AS newer`, [fetched[0].created_slot, fetched[0].mint])
        : [{ newer: false }];
      const [at] = await q<AtRow>(PRICE_SQL, [QUOTE_WSOL, PRICE_MAX_AGE_SECS]);
      // the score's facts of the coins the list shows (the extra row only says whether there is more), in the same snapshot
      const shown = fetched.slice(0, HOME_BATCH).map((r) => r.mint);
      const facts = shown.length === 0 ? [] : await q<FactsRow>(FACTS_SQL, factsParams(shown, SCORING));
      return { fetched, hasNewer: above?.newer === true, stand: await readStand(q), at, facts };
    });
    const list = houseWords();
    const coins = fetched.map((r) => ({
      mint: r.mint, name: shownName(r.name, list), symbol: shownSymbol(r.symbol, list), createdSlot: String(r.created_slot), createdAt: r.created_at.toISOString(),
      completeSlot: r.complete_slot === null ? null : String(r.complete_slot), pool: r.pool, holders: r.holders === null ? null : Number(r.holders), holdersSlot: r.holders_slot === null ? null : String(r.holders_slot),
      picture: pictured(r.mint, r.uri), quoteMint: r.quote_mint, cap: r.cap === null ? null : String(r.cap),
    }));
    const dialog = pageOf(coins.map((c): ScanListCoin => ({ mint: c.mint, name: c.name, symbol: c.symbol, createdSlot: c.createdSlot, createdAt: c.createdAt, completeSlot: c.completeSlot, pool: c.pool, holders: c.holders, holdersSlot: c.holdersSlot, buyers: null })), page.dir, PAGE_SIZE, hasNewer);
    const home = pageOf(coins.map((c): HomeCoin => ({ mint: c.mint, name: c.name, symbol: c.symbol, createdSlot: c.createdSlot, createdAt: c.createdAt, picture: c.picture, quoteMint: c.quoteMint, cap: c.cap })), page.dir, HOME_BATCH, hasNewer);
    const usd = usdOf(at, stand.network);
    const byMint = new Map(facts.map((r) => [r.mint, factsOf(r)]));
    const nowMs = at ? at.listed_at.getTime() : Number.NaN;
    cacheLife(FRESH);
    return {
      state: "ok", tiles: home.rows.map((c) => homeTile(c, { nowMs, usd }, scoreRead(byMint.get(c.mint), SCORING))), page, newerExists: home.newer !== null, olderExists: home.older !== null,
      readAt: stand.readAt, network: stand.network, priceAt: usd && at?.read_at ? clockText(at.read_at.toISOString()) : null, listedAt: at ? at.listed_at.toISOString() : null,
      rows: dialog.rows, newer: dialog.newer, older: dialog.older,
    };
  } catch (error) {
    console.error("scan list read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return none("down");
  }
}

// ---- one coin -------------------------------------------------------------------------------------------------------
type CoinRow = {
  mint: string; name: string; symbol: string; creator: string; created_slot: string; created_at: Date; created_signature: string; complete_slot: string | null; pool: string | null; last_trade_slot: string | null;
  creator_sender: string | null; created_tx_index: number | null; uri: string; quote_mint: string; cap: string | null;
};
type HoldersRow = { slot: string; taken_at: Date; supply: string; holders: number; top: unknown; labelled: unknown; early: unknown; early_capped: boolean };
type WalletRow = {
  wallet: string; bought: string; sold: string; buys: number; sells: number; first_buy_offset: string | null; first_buy_signature: string | null;
  first_buy_tx_index: number | null; first_buy_fee_payer: string | null; first_buy_amount: string | null; first_buy_tip: string | null; first_sell_slot: string | null; last_sell_slot: string | null;
};
type CountsRow = { buyers: number; launch: number; snipers: number };
type GroupRow = { signature: string; size: number; wallets: string[]; groups: number };
type LabelRow = { address: string; display_name: string; source_url: string; source_kind: string };
type AfterRow = { wallet: string; before_sale: number | null; during_sales: number | null };
type FunderRow = { address: string; checked_at: Date; found: boolean; funder: string | null; funder_name: string | null; funder_type: string | null; funder_words_held: boolean; funded_signature: string | null };
type ValueRow = { address: string; checked_at: Date; found: boolean; total_usd: string | null; complete: boolean | null };

// Every ORDER BY here names its column through the table's alias. A bare name would be read as the output column of
// the same name, which is text (a u64 does not fit a number), and text sorts "95" above "900".
// The columns of migration 0008 are NULL on a row written before it: not measured, never zero (lib/scan.ts prints them so).
const WALLET_SELECT = `SELECT w.wallet, w.bought::text AS bought, w.sold::text AS sold, w.buys, w.sells, w.first_buy_offset::text AS first_buy_offset, w.first_buy_signature,
         w.first_buy_tx_index, w.first_buy_fee_payer, w.first_buy_amount::text AS first_buy_amount, w.first_buy_tip::text AS first_buy_tip,
         w.first_sell_slot::text AS first_sell_slot, w.last_sell_slot::text AS last_sell_slot
    FROM scan_wallets w`;
/** The addresses a snapshot's list names, for the label lookup. Whether the list reads whole is lib/scan.ts's question, not this one's. */
const walletsOf = (list: unknown, cap: number): string[] => (Array.isArray(list) ? list.slice(0, cap).map((e: unknown) => (e as { wallet?: unknown } | null)?.wallet).filter((w): w is string => typeof w === "string" && isAddress(w)) : []);
/** A label row for lib/scan.ts. A provider's name is a stranger's text and passes the house check here, where the list is read; null: not printed. */
const toLabel = (l: LabelRow, list: HouseWords | null): ScanLabel => {
  const sourceKind = l.source_kind === "self" ? "self" : l.source_kind === "provider" ? "provider" : "list";
  return { wallet: l.address, name: sourceKind === "provider" ? shownLabel(l.display_name, list) : l.display_name, sourceUrl: l.source_url, sourceKind };
};
const toWallet = (r: WalletRow): ScanWallet => ({
  wallet: r.wallet, bought: String(r.bought), sold: String(r.sold), buys: Number(r.buys), sells: Number(r.sells),
  firstBuyOffset: r.first_buy_offset === null ? null : String(r.first_buy_offset), firstBuySignature: r.first_buy_signature,
  firstBuyTxIndex: r.first_buy_tx_index === null ? null : Number(r.first_buy_tx_index), firstBuyFeePayer: r.first_buy_fee_payer,
  firstBuyAmount: r.first_buy_amount === null ? null : String(r.first_buy_amount), firstBuyTip: r.first_buy_tip === null ? null : String(r.first_buy_tip),
  firstSellSlot: r.first_sell_slot === null ? null : String(r.first_sell_slot), lastSellSlot: r.last_sell_slot === null ? null : String(r.last_sell_slot),
});
/**
 * A funding record for lib/scan.ts. The provider's name and kind for a funder are a stranger's text and pass the
 * house check here; `named` keeps whether the provider gave either, so a name that may not be printed never turns
 * its funder into one "the provider does not name". The scanner holds back words that fail its own rules before
 * they are stored and marks the row (`funder_words_held`): such a funder is named too.
 */
const toFunder = (r: FunderRow, list: HouseWords | null): ScanFunder => ({
  address: r.address, checkedAt: r.checked_at.toISOString(), found: r.found === true, funder: r.funder, named: r.funder_name !== null || r.funder_type !== null || r.funder_words_held === true,
  funderName: shownLabel(r.funder_name, list), funderType: shownLabel(r.funder_type, list), fundedSignature: r.funded_signature,
});
const toValue = (r: ValueRow): ScanValue => ({ address: r.address, checkedAt: r.checked_at.toISOString(), found: r.found === true, totalUsd: r.total_usd === null ? null : String(r.total_usd), complete: r.complete });
const unique = (list: (string | null | undefined)[]): string[] => [...new Set(list.filter((a): a is string => typeof a === "string" && isAddress(a)))];

/** One coin as the scanner stored it. `missing`: no creation row at that address. `down`: the records did not answer, or are not connected. */
export async function readScanCoin(mint: string): Promise<ScanCoinRead> {
  "use cache";
  cacheTag(SCAN_TAG, `scan:${mint}`);
  if (!isAddress(mint)) {
    cacheLife(RETRY);
    return { state: "missing" };
  }
  if (!databaseConfigured()) {
    cacheLife(RETRY);
    return { state: "down" };
  }
  try {
    // One snapshot for the whole view: the counts, the lists they count and the read point agree with each other.
    const read = await snapshot(async (q) => {
      const [row] = await q<CoinRow>(
        `SELECT c.mint, c.name, c.symbol, c.creator, c.created_slot::text AS created_slot, c.created_at, c.created_signature, c.complete_slot::text AS complete_slot, c.pool,
                c.last_trade_slot::text AS last_trade_slot, c.creator_sender, c.created_tx_index, c.uri, c.quote_mint, ${CAP_SQL} AS cap
           FROM scan_coins c ${CAP_JOIN} WHERE c.mint = $1`, [mint]);
      if (!row) return null;
      // the coin's safety score and the price its market cap is at, by the statements the list uses
      const [at] = await q<AtRow>(PRICE_SQL, [QUOTE_WSOL, PRICE_MAX_AGE_SECS]);
      const [scoreFacts] = await q<FactsRow>(FACTS_SQL, factsParams([mint], SCORING));
      const [holders] = await q<HoldersRow>("SELECT slot::text AS slot, taken_at, supply::text AS supply, holders, top, labelled, early, early_capped FROM scan_holders WHERE mint = $1", [mint]);
      const [counts] = await q<CountsRow>(
        `SELECT (count(*) FILTER (WHERE buys > 0))::int AS buyers, (count(*) FILTER (WHERE first_buy_offset = 0))::int AS launch,
                (count(*) FILTER (WHERE first_buy_offset BETWEEN $2 AND $3))::int AS snipers
           FROM scan_wallets WHERE mint = $1`, [mint, SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET]);
      const top = await q<WalletRow>(`${WALLET_SELECT} WHERE w.mint = $1 AND w.buys > 0 ORDER BY w.bought DESC, w.wallet LIMIT $2`, [mint, LIST_CAP]);
      const launch = await q<WalletRow>(`${WALLET_SELECT} WHERE w.mint = $1 AND w.first_buy_offset = 0 ORDER BY w.bought DESC, w.wallet LIMIT $2`, [mint, LIST_CAP]);
      const groups = await q<GroupRow>(
        `SELECT w.first_buy_signature AS signature, count(*)::int AS size, (array_agg(w.wallet ORDER BY w.wallet))[1:$2] AS wallets, (count(*) OVER ())::int AS groups
           FROM scan_wallets w WHERE w.mint = $1 AND w.first_buy_offset = 0
          GROUP BY w.first_buy_signature HAVING count(*) >= 2 ORDER BY count(*) DESC, w.first_buy_signature LIMIT $3`, [mint, LIST_CAP, GROUP_CAP]);
      const snipers = await q<WalletRow>(`${WALLET_SELECT} WHERE w.mint = $1 AND w.first_buy_offset BETWEEN $2 AND $3 ORDER BY w.first_buy_offset, w.wallet LIMIT $4`, [mint, SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET, LIST_CAP]);
      // `newest`: when the newest live label was added (or brought back). A label newer than the holders snapshot is not in its `labelled` list.
      const [onFile] = await q<{ n: number; newest: Date | null }>("SELECT count(*)::int AS n, max(added_at) AS newest FROM wallet_labels WHERE kind = 'kol' AND removed_at IS NULL");
      const labels = await q<LabelRow>(
        `SELECT l.address, l.display_name, l.source_url, l.source_kind
           FROM wallet_labels l JOIN scan_wallets b ON b.wallet = l.address AND b.mint = $1 AND b.buys > 0
          WHERE l.kind = 'kol' AND l.removed_at IS NULL ORDER BY l.display_name, l.address LIMIT $2`, [mint, LIST_CAP]);
      // The live labels of the wallets the snapshot names: its labelled holders at any rank, and its 100 largest (a
      // label added after the snapshot was taken is a live label too, and among the 100 largest is the only place it
      // can be found: lib/scan.ts says so on the page when `newestAt` is later than the snapshot). A label removed
      // since is not read, so not printed.
      const named = holders ? [...new Set([...walletsOf(holders.labelled, LABELLED_CAP), ...walletsOf(holders.top, LIST_CAP)])] : [];
      const held = named.length === 0 ? [] : await q<LabelRow>(
        `SELECT l.address, l.display_name, l.source_url, l.source_kind
           FROM wallet_labels l WHERE l.kind = 'kol' AND l.removed_at IS NULL AND l.address = ANY($1::text[])`, [named]);
      // ---- migration 0008: what is known of the wallets this view names, in the same snapshot ----
      // The other coins the scanner read that name the same creator address, and how many of them completed the curve.
      const [others] = await q<{ n: number; completed: number }>(
        "SELECT count(*)::int AS n, (count(*) FILTER (WHERE c.complete_slot IS NOT NULL OR c.pool IS NOT NULL))::int AS completed FROM scan_coins c WHERE c.creator = $1 AND c.mint <> $2", [row.creator, mint]);
      // This coin's own row of every wallet the holders snapshot names (its largest, its labelled, its early wallets),
      // of the creator, of the wallet that sent the creation and of the labelled wallets: whether each has a buy on
      // record, when its first buy was, and what it sold.
      const earlyNamed = holders ? walletsOf(holders.early, EARLY_CAP) : [];
      const labelled = unique([...labels.map((l) => l.address), ...held.map((l) => l.address)]);
      const knownOf = unique([row.creator, row.creator_sender, ...named, ...earlyNamed, ...labelled]);
      const known = knownOf.length === 0 ? [] : await q<WalletRow>(`${WALLET_SELECT} WHERE w.mint = $1 AND w.wallet = ANY($2::text[])`, [mint, knownOf]);
      // For each labelled wallet that bought: how many other wallets first bought this coin after the slot of its
      // first buy and up to the slot of its first sale, and after that up to the slot of its newest sale. Slots are
      // compared as offsets from the creation slot, which the index on (mint, first_buy_offset) serves. NULL: no sale
      // on record, or a sale from before the sale slots were stored.
      const buyers = labels.map((l) => l.address);
      const after = buyers.length === 0 ? [] : await q<AfterRow>(
        `SELECT k.wallet,
                CASE WHEN k.first_buy_offset IS NULL OR k.first_sell_slot IS NULL THEN NULL ELSE
                  (SELECT count(*) FROM scan_wallets o WHERE o.mint = k.mint AND o.wallet <> k.wallet AND o.first_buy_offset > k.first_buy_offset AND o.first_buy_offset <= k.first_sell_slot - $3::bigint)::int END AS before_sale,
                CASE WHEN k.first_buy_offset IS NULL OR k.first_sell_slot IS NULL OR k.last_sell_slot IS NULL THEN NULL ELSE
                  (SELECT count(*) FROM scan_wallets o WHERE o.mint = k.mint AND o.wallet <> k.wallet AND o.first_buy_offset > GREATEST(k.first_buy_offset, k.first_sell_slot - $3::bigint) AND o.first_buy_offset <= k.last_sell_slot - $3::bigint)::int END AS during_sales
           FROM scan_wallets k WHERE k.mint = $1 AND k.wallet = ANY($2::text[])`, [mint, buyers, row.created_slot]);
      // What a provider's funding lookup answered for the buyers this view lists and for the labelled wallets
      // (scan_funders: stored by the scanner, one row an address), and how many wallets are on file with each funder.
      const shown = unique([...top, ...launch, ...snipers].map((w) => w.wallet));
      const fundersOf = unique([...shown, ...labelled, row.creator, row.creator_sender]);
      const funders = fundersOf.length === 0 ? [] : await q<FunderRow>(
        "SELECT f.address, f.checked_at, f.found, f.funder, f.funder_name, f.funder_type, f.funder_words_held, f.funded_signature FROM scan_funders f WHERE f.address = ANY($1::text[])", [fundersOf]);
      const fundersNamed = unique(funders.map((f) => f.funder));
      const funderCounts = fundersNamed.length === 0 ? [] : await q<{ funder: string; wallets: number }>(
        "SELECT f.funder, count(*)::int AS wallets FROM scan_funders f WHERE f.funder = ANY($1::text[]) GROUP BY f.funder", [fundersNamed]);
      // What the provider values the whole holdings of the snapshot's wallets at (scan_wallet_values), for the whale rule.
      const values = named.length === 0 ? [] : await q<ValueRow>(
        "SELECT v.address, v.checked_at, v.found, v.total_usd::text AS total_usd, v.complete FROM scan_wallet_values v WHERE v.address = ANY($1::text[])", [named]);
      return { row, at, scoreFacts, holders, counts, top, launch, groups, snipers, onFile, labels, held, others, known, after, funders, funderCounts, values, stand: await readStand(q) };
    });
    if (!read) {
      cacheLife(RETRY);
      return { state: "missing" };
    }
    const { row, at, scoreFacts, holders, counts, top, launch, groups, snipers, onFile, labels, held, others, known, after, funders, funderCounts, values, stand } = read;
    const list = houseWords();
    const usd = usdOf(at, stand.network);
    cacheLife(FRESH);
    return {
      state: "ok",
      facts: {
        coin: {
          mint: row.mint, name: shownName(row.name, list), symbol: shownSymbol(row.symbol, list), creator: row.creator,
          createdSlot: String(row.created_slot), createdAt: row.created_at.toISOString(), createdSignature: row.created_signature,
          completeSlot: row.complete_slot === null ? null : String(row.complete_slot), pool: row.pool, lastTradeSlot: row.last_trade_slot === null ? null : String(row.last_trade_slot),
          creatorSender: row.creator_sender, createdTxIndex: row.created_tx_index === null ? null : Number(row.created_tx_index),
        },
        holders: holders ? { slot: String(holders.slot), takenAt: holders.taken_at.toISOString(), supply: String(holders.supply), holders: Number(holders.holders), top: holders.top, labelled: holders.labelled, early: holders.early, earlyCapped: holders.early_capped === true } : null,
        buyers: { total: Number(counts?.buyers ?? Number.NaN), top: top.map(toWallet) },
        launch: {
          total: Number(counts?.launch ?? Number.NaN), wallets: launch.map(toWallet), groupsTotal: groups.length > 0 ? Number(groups[0].groups) : 0,
          groups: groups.map((g): ScanGroup => ({ signature: g.signature, size: Number(g.size), wallets: g.wallets })),
        },
        snipers: { total: Number(counts?.snipers ?? Number.NaN), wallets: snipers.map(toWallet) },
        labels: { onFile: Number(onFile?.n ?? Number.NaN), newestAt: onFile?.newest instanceof Date ? onFile.newest.toISOString() : null, rows: labels.map((l) => toLabel(l, list)), held: held.map((l) => toLabel(l, list)),
          after: after.map((a) => ({ wallet: a.wallet, beforeSale: a.before_sale === null ? null : Number(a.before_sale), duringSales: a.during_sales === null ? null : Number(a.during_sales) })),
        },
        others: { total: Number(others?.n ?? Number.NaN), completed: Number(others?.completed ?? Number.NaN) },
        known: known.map(toWallet), funders: funders.map((f) => toFunder(f, list)), funderCounts: funderCounts.map((f) => ({ funder: f.funder, wallets: Number(f.wallets) })), values: values.map(toValue),
        picture: pictured(row.mint, row.uri) ? scanPicturePath(row.mint) : null, mc: mcOf(row.cap === null ? null : String(row.cap), row.quote_mint, usd),
        priceAt: usd && at?.read_at ? clockText(at.read_at.toISOString()) : null, score: scoreRead(scoreFacts ? factsOf(scoreFacts) : null, SCORING),
        readAt: stand.readAt, network: stand.network,
      },
    };
  } catch (error) {
    console.error("scan coin read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return { state: "down" };
  }
}
