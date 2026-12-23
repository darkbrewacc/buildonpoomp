// The pulse index's storage (packages/db/migrations/0010_groundwork.sql and
// 0011_groundwork_market.sql): the background reader's writes and the
// reads of its queues. Server only. Every statement goes through query() or transaction() of lib/server/db.ts with
// parameters; no SQL is ever built from a value (the three queue statements differ by a column's name and an order, and
// are made once below from a fixed list, never from anything a caller passes).
//
// NULL means not read, never zero. The price and the market figures are inside `market`, and `priority` is the reading
// order only. The mapping between a row and types.ts is in rows.ts, which is pure and has the tests.
import "server-only";
import { isAddress } from "../base58";
import { query, transaction } from "../server/db";
import {
  ICON_MAX_BYTES, LOOKUP_TOTAL_MAX, LOOKUP_WAITING_MAX, META_KEYS, STORED_TEXT_MAX, jsonParam, leaseIdOk, scoreColumns, toTokenRow, type DbTokenRow,
} from "./rows";
import type { LaunchFacts } from "./launch-rules";
import { PRICE_OLD_MS, type Dev, type Grades, type Kols, type Market, type Site, type TokenRow } from "./types";

/** The priority of a visitor's lookup until it was read: above every listed token's rank, so it is read next. */
export const LOOKUP_PRIORITY = 1_000_000;

/** Every column of a row but the picture's bytes (only iconOf reads those). */
const COLUMNS = `t.mint, t.symbol, t.name, t.priority, t.score, t.verdict, t.commits90, t.pushed_at, t.confirmed, t.weeks,
         t.market, t.site, t.dev, t.market_at, t.site_at, t.dev_at, t.scored_at, t.icon IS NOT NULL AS has_icon`;

/**
 * A coin the index lists: it came from Jupiter's verified list, that list says it launched on pump.fun, and no later
 * read of the list left it out (then its market fact says verified: false). The site's list, its counts and its search
 * by name hold these rows only; any other row (a visitor's lookup, a coin that left the list) is found by its whole
 * address. `t` is gw_tokens.
 */
export const LISTED = "(t.source = 'list' AND t.market_at IS NOT NULL AND (t.market ->> 'verified') IS DISTINCT FROM 'false' AND (t.market ->> 'launchpad') = 'pump.fun')";
/**
 * A row the index holds: Jupiter was not asked about it yet, or was asked since the index is about pump.fun, so the
 * answer names a launchpad or says there is none. The rows of the first list (every verified token, stored without a
 * launchpad) are not: they are in no list, no count and no queue, a report says such an address is not in the index
 * yet, and a visitor who asks for it has it read afresh (requestRead). Nothing deletes them.
 */
export const HELD = "(t.market_at IS NULL OR (jsonb_typeof(t.market) = 'object' AND jsonb_exists(t.market, 'launchpad')))";

const mintOk = (mint: string) => typeof mint === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) && isAddress(mint);

/** The list now names another website for the row than the stored one: its site and its code are then read again. */
const RENAMED = "(t.market ->> 'website') IS DISTINCT FROM (EXCLUDED.market ->> 'website')";

// ---- the listed tokens ----------------------------------------------------------------------------------------------
/**
 * Every token of Jupiter's verified list in one statement: a new one is inserted, a known one gets its name, ticker,
 * market facts and the time. `priority` is the reader's rank (larger is read first). A visitor's lookup that has not
 * been read yet keeps its raised priority and stays a lookup; once read, a lookup that is on the list is a listed
 * token like any other. A row whose address is not one is left out, and of two rows for one address the last counts.
 * Being on the verified list is what `verified` means, so it is stored as true for every row given here.
 * A row that was not a listed pump.fun coin before (one of the first list among them) starts with no score: one made by
 * other rules never shows beside the new ones. A coin that names another website has that site and its code read again.
 */
export async function upsertListed(rows: { mint: string; market: Market; priority: number }[], at: Date): Promise<void> {
  const byMint = new Map<string, { market: Market; priority: number }>();
  for (const r of rows) if (mintOk(r.mint) && r.market) byMint.set(r.mint, { market: { ...r.market, verified: true }, priority: Number.isSafeInteger(r.priority) ? Math.max(0, Math.min(LOOKUP_PRIORITY - 1, r.priority)) : 0 });
  if (byMint.size === 0) return;
  const mints = [...byMint.keys()];
  await query(
    `INSERT INTO gw_tokens AS t (mint, symbol, name, source, priority, market, market_at)
     SELECT u.mint, left(COALESCE(u.market::jsonb ->> 'symbol', ''), $5), left(COALESCE(u.market::jsonb ->> 'name', ''), $5), 'list', u.priority, u.market::jsonb, $4
       FROM unnest($1::text[], $2::text[], $3::int[]) AS u(mint, market, priority)
     ON CONFLICT (mint) DO UPDATE SET
       symbol = EXCLUDED.symbol, name = EXCLUDED.name, market = EXCLUDED.market, market_at = EXCLUDED.market_at,
       site = CASE WHEN ${RENAMED} THEN NULL ELSE t.site END, site_at = CASE WHEN ${RENAMED} THEN NULL ELSE t.site_at END,
       dev = CASE WHEN ${RENAMED} THEN NULL ELSE t.dev END, dev_at = CASE WHEN ${RENAMED} THEN NULL ELSE t.dev_at END,
       score = CASE WHEN (t.market ->> 'launchpad') = 'pump.fun' THEN t.score END, verdict = CASE WHEN (t.market ->> 'launchpad') = 'pump.fun' THEN t.verdict ELSE 'scanning' END,
       priority = CASE WHEN t.source = 'lookup' AND t.dev_at IS NULL THEN GREATEST(t.priority, EXCLUDED.priority) ELSE EXCLUDED.priority END,
       source = CASE WHEN t.source = 'lookup' AND t.dev_at IS NULL THEN 'lookup' ELSE 'list' END`,
    [mints, mints.map((m) => JSON.stringify(byMint.get(m)!.market)), mints.map((m) => byMint.get(m)!.priority), at, STORED_TEXT_MAX],
  );
}

/**
 * After a whole read of the verified list: every stored listed token that is not among `mints` has left the list. Its
 * market fact then says verified: false and it goes to the end of the reading order, which takes it out of the site's
 * list and counts; its row, its facts and its report stay. The next read of the list that names it puts it back.
 * An answer with fewer than half as many tokens as are stored as listed is taken for a cut answer, not for news, and
 * marks nothing: null. Rows of the first list are not listed (LISTED), so they
 * never count towards that half. Otherwise, how many tokens were marked.
 */
export async function unlistMissing(mints: string[]): Promise<number | null> {
  const given = [...new Set(mints.filter(mintOk))];
  const [row] = await query<{ enough: boolean; gone: number }>(
    `WITH given AS (SELECT u.mint FROM unnest($1::text[]) AS u(mint)),
          enough AS (SELECT (SELECT count(*) FROM given) > 0 AND (SELECT count(*) FROM given) * 2 >= (SELECT count(*) FROM gw_tokens t WHERE ${LISTED}) AS yes),
          gone AS (UPDATE gw_tokens t SET market = CASE WHEN jsonb_typeof(t.market) = 'object' THEN jsonb_set(t.market, '{verified}', 'false') ELSE '{"verified": false}' END, priority = 0
                    WHERE ${LISTED} AND (SELECT yes FROM enough) AND NOT EXISTS (SELECT 1 FROM given g WHERE g.mint = t.mint)
                    RETURNING t.mint)
     SELECT (SELECT yes FROM enough) AS enough, (SELECT count(*) FROM gone)::int AS gone`,
    [given],
  );
  return row.enough ? row.gone : null;
}

export async function getToken(mint: string): Promise<TokenRow | null> {
  if (!mintOk(mint)) return null;
  const [row] = await query<DbTokenRow>(`SELECT ${COLUMNS} FROM gw_tokens t WHERE t.mint = $1`, [mint]);
  return row ? toTokenRow(row) : null;
}

// ---- what a source said ---------------------------------------------------------------------------------------------
// Two parts of saveFacts: the market fact names another website than the stored one, and the site's read links to code
// where the one before it linked to none.
const MOVED = "$2 AND (t.market ->> 'website') IS DISTINCT FROM ($3::jsonb ->> 'website')";
const FIRST_CODE = "$4 AND COALESCE(t.site -> 'githubLinks', '[]') = '[]' AND COALESCE($5::jsonb -> 'githubLinks', '[]') <> '[]'";
/**
 * Stores each fact that is given (a key that is present, even with null: "read, and there is none") with its time, and
 * leaves the others as they are. A market fact also sets the row's name and ticker, and one that names
 * another website has the site and its code read again. A site that links to code for the first time has that code read.
 * Saving `dev` ends a lookup's turn at the head of the queue: its priority goes back to 0, since it has now been read.
 */
export async function saveFacts(mint: string, facts: { market?: Market | null; site?: Site | null; dev?: Dev | null }, at: Date): Promise<void> {
  const given = { market: facts.market !== undefined, site: facts.site !== undefined, dev: facts.dev !== undefined };
  if (!mintOk(mint) || !(given.market || given.site || given.dev)) return;
  await query(
    `UPDATE gw_tokens t SET
       market = CASE WHEN $2 THEN $3::jsonb ELSE t.market END, market_at = CASE WHEN $2 THEN $8 ELSE t.market_at END,
       symbol = CASE WHEN $2 AND $3::jsonb IS NOT NULL THEN left(COALESCE($3::jsonb ->> 'symbol', ''), $9) ELSE t.symbol END,
       name   = CASE WHEN $2 AND $3::jsonb IS NOT NULL THEN left(COALESCE($3::jsonb ->> 'name', ''), $9) ELSE t.name END,
       site = CASE WHEN $4 THEN $5::jsonb WHEN ${MOVED} THEN NULL ELSE t.site END,
       site_at = CASE WHEN $4 THEN $8 WHEN ${MOVED} THEN NULL ELSE t.site_at END,
       dev = CASE WHEN $6 THEN $7::jsonb WHEN ${MOVED} THEN NULL ELSE t.dev END,
       dev_at = CASE WHEN $6 THEN $8 WHEN ${MOVED} OR ${FIRST_CODE} THEN NULL ELSE t.dev_at END,
       priority = CASE WHEN $6 AND t.source = 'lookup' THEN 0 ELSE t.priority END
     WHERE t.mint = $1`,
    [mint, given.market, jsonParam(facts.market), given.site, jsonParam(facts.site), given.dev, jsonParam(facts.dev), at, STORED_TEXT_MAX],
  );
}

/** The grading's own score, verdict and 90 day count, and what the list prints of the repository, beside the facts (rows.ts, scoreColumns). */
export async function saveScore(mint: string, grades: Grades, dev: Dev | null, at: Date): Promise<void> {
  if (!mintOk(mint)) return;
  const c = scoreColumns(grades, dev);
  await query(
    `UPDATE gw_tokens SET score = $2, verdict = $3, commits90 = $4, pushed_at = $5, confirmed = $6, weeks = $7::int[], scored_at = $8 WHERE mint = $1`,
    [mint, c.score, c.verdict, c.commits90, c.pushedAt, c.confirmed, c.weeks, at],
  );
}

const OLD_CODE = "COALESCE(t.dev ->> 'source' = 'coingecko', FALSE)";
const OLD_PAGE = "COALESCE(t.site ->> 'ok' = 'true' AND NOT jsonb_exists(t.site, 'parked'), FALSE)";
/**
 * After a change of rule: takes out the code whose link came from CoinGecko, which the index no longer reads, and a page
 * read before the reader looked for parked domains and for the coin's name, so the site is read again. `dev_at` stays: the
 * read of the site settles the code (doSite, and FIRST_CODE above), and a lookup that was read through never counts as
 * one that waits (requestRead). Says how many rows it changed.
 */
export async function forgetRetired(): Promise<number> {
  const gone = await query<{ mint: string }>(
    `UPDATE gw_tokens t SET
       site = CASE WHEN ${OLD_PAGE} THEN NULL ELSE t.site END, site_at = CASE WHEN ${OLD_PAGE} THEN NULL ELSE t.site_at END,
       dev = CASE WHEN ${OLD_CODE} THEN NULL ELSE t.dev END, commits90 = NULL, pushed_at = NULL, confirmed = NULL, weeks = NULL
     WHERE ${OLD_PAGE} OR ${OLD_CODE} RETURNING t.mint`);
  return gone.length;
}

/** The mints of the held rows that have a score on file, in the order of the address, after `cursor`: the rescore walks the table with it, a batch at a time. */
export async function scoredAfter(cursor: string, limit: number): Promise<string[]> {
  const rows = await query<{ mint: string }>(`SELECT t.mint FROM gw_tokens t WHERE t.scored_at IS NOT NULL AND ${HELD} AND t.mint > $1 ORDER BY t.mint LIMIT $2`, [cursor, limit]);
  return rows.map((row) => row.mint);
}

/** The reader's small copy of a token's picture. Null: tried, and there is none. A picture over the table's limit is stored as none. */
export async function saveIcon(mint: string, webp: Buffer | null, at: Date): Promise<void> {
  if (!mintOk(mint)) return;
  const bytes = webp && webp.length > 0 && webp.length <= ICON_MAX_BYTES ? webp : null;
  await query("UPDATE gw_tokens SET icon = $2, icon_at = $3 WHERE mint = $1", [mint, bytes, at]);
}

/** The stored picture's bytes, or null (no row, no picture, not read yet). */
export async function iconOf(mint: string): Promise<Buffer | null> {
  if (!mintOk(mint)) return null;
  const [row] = await query<{ icon: Buffer | null }>("SELECT icon FROM gw_tokens WHERE mint = $1", [mint]);
  return row?.icon && row.icon.length > 0 ? row.icon : null;
}

// ---- the reader's queues --------------------------------------------------------------------------------------------
// The next token of one source, in the order of the gw_tokens_*_queue_idx indexes. Only the listed coins and the
// visitors' lookups wait in a queue. Pictures: the highest priority first, then one never read, then the one read longest
// ago, ties by address. Sites and code: every token never read comes before any re-read, so the index fills first, and
// then the same. A source waits for the ones before it: the site and the picture for the list's own read, GitHub for the
// site, and only when that site links to code: no other token is ever in GitHub's queue. `$1` is the time before which
// a read counts as stale, `$2` the addresses to pass over, and `$3` keeps to one side of the queue: 'list' for the listed
// tokens, 'lookup' for the visitors' lookups this source was never read for (a lookup goes ahead of the others for its
// first read only), NULL for every token.
const QUEUE = {
  site: ["site_at", "t.market_at IS NOT NULL", "(t.site_at IS NULL) DESC, t.priority DESC, t.site_at ASC, t.mint"],
  dev: ["dev_at", "t.site_at IS NOT NULL AND CASE WHEN jsonb_typeof(t.site -> 'githubLinks') = 'array' THEN jsonb_array_length(t.site -> 'githubLinks') > 0 ELSE FALSE END", "(t.dev_at IS NULL) DESC, t.priority DESC, t.dev_at ASC, t.mint"],
  icon: ["icon_at", "t.market_at IS NOT NULL AND COALESCE(t.market ->> 'icon', '') <> ''", "t.priority DESC, t.icon_at ASC NULLS FIRST, t.mint"],
} as const;
const queueSql = (kind: keyof typeof QUEUE) => `SELECT ${COLUMNS} FROM gw_tokens t
   WHERE ${QUEUE[kind][1]} AND (${LISTED} OR (t.source = 'lookup' AND ${HELD})) AND (t.${QUEUE[kind][0]} IS NULL OR t.${QUEUE[kind][0]} < $1) AND NOT (t.mint = ANY($2::text[]))
     AND ($3::text IS NULL OR ($3 = 'list' AND ${LISTED}) OR ($3 = 'lookup' AND t.source = 'lookup' AND t.${QUEUE[kind][0]} IS NULL))
   ORDER BY ${QUEUE[kind][2]} LIMIT 1`;
const NEXT_SQL = { site: queueSql("site"), dev: queueSql("dev"), icon: queueSql("icon") } as const;

export async function nextFor(kind: "site" | "dev" | "icon", staleBefore: Date, opts: { exclude?: string[]; from?: "list" | "lookup" } = {}): Promise<TokenRow | null> {
  const sql = Object.hasOwn(NEXT_SQL, kind) ? NEXT_SQL[kind] : null;
  if (!sql) return null;
  const [row] = await query<DbTokenRow>(sql, [staleBefore, (opts.exclude ?? []).filter((m) => typeof m === "string"), opts.from ?? null]);
  return row ? toTokenRow(row) : null;
}

// ---- beside the score: the launch, the known wallets, the line ------------------------------------------------------
/**
 * Launches read beforehand (apps/web/data/groundwork-launches.json), given to the rows that have none, whose own read failed,
 * or whose facts an older rule made. In one statement; a row that has facts of its own keeps them. Says how many it filled.
 */
export async function fillLaunches(entries: { mint: string; launch: LaunchFacts }[]): Promise<number> {
  const given = entries.filter((e) => mintOk(e.mint));
  if (given.length === 0) return 0;
  const filled = await query<{ mint: string }>(
    `UPDATE gw_tokens t SET launch = u.launch::jsonb, launch_at = u.at
       FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::int[]) AS u(mint, launch, at, rules)
      WHERE t.mint = u.mint AND (t.launch IS NULL OR t.launch ->> 'state' = 'failed' OR CASE WHEN jsonb_typeof(t.launch -> 'rules') = 'number' THEN (t.launch ->> 'rules')::numeric < u.rules ELSE TRUE END)
      RETURNING t.mint`,
    [given.map((e) => e.mint), given.map((e) => JSON.stringify(e.launch)), given.map((e) => e.launch.readAt), given.map((e) => e.launch.rules)]);
  return filled.length;
}

/**
 * The next pump.fun coin whose launch is to be read from the chain: the listed ones first, larger first, one never read
 * before one whose read failed before `failedBefore`. A launch that was made out is never read again.
 */
export async function nextLaunch(failedBefore: Date, exclude: string[] = []): Promise<{ mint: string; firstPoolAt: string | null } | null> {
  const [row] = await query<{ mint: string; at: string | null }>(
    `SELECT t.mint, t.market ->> 'firstPoolAt' AS at FROM gw_tokens t
      WHERE t.market_at IS NOT NULL AND ${HELD} AND (t.market ->> 'launchpad') = 'pump.fun' AND NOT (t.mint = ANY($2::text[]))
        AND (t.launch_at IS NULL OR (t.launch ->> 'state' = 'failed' AND t.launch_at < $1))
      ORDER BY (t.launch_at IS NULL) DESC, ${LISTED} DESC, t.priority DESC, t.launch_at, t.mint LIMIT 1`, [failedBefore, exclude]);
  return row ? { mint: row.mint, firstPoolAt: row.at } : null;
}

export async function saveLaunch(mint: string, launch: LaunchFacts, at: Date): Promise<void> {
  if (mintOk(mint)) await query("UPDATE gw_tokens SET launch = $2::jsonb, launch_at = $3 WHERE mint = $1", [mint, jsonParam(launch), at]);
}

/** The next listed coin to ask Solana Tracker about: one never asked about, larger first, then the one asked about longest ago. */
export async function nextKols(exclude: string[] = []): Promise<string | null> {
  const [row] = await query<{ mint: string }>(
    `SELECT t.mint FROM gw_tokens t WHERE ${LISTED} AND NOT (t.mint = ANY($1::text[])) ORDER BY t.kols_at ASC NULLS FIRST, t.priority DESC, t.mint LIMIT 1`, [exclude]);
  return row?.mint ?? null;
}

export async function saveKols(mint: string, kols: Kols, at: Date): Promise<void> {
  if (mintOk(mint)) await query("UPDATE gw_tokens SET kols = $2::jsonb, kols_at = $3 WHERE mint = $1", [mint, jsonParam(kols), at]);
}

/**
 * One point for every coin the list read at `at` named, from the rows that read just wrote, in one statement. The first
 * read of an hour makes the hour's point; the others of that hour add nothing. A coin with neither figure gets no point.
 * A price made more than a day before the read (PRICE_OLD_MS) is left out and the holders stay: a coin nobody trades keeps its
 * last price in the list, and writing it down each hour would draw a line of readings that nobody's trade made.
 */
export async function savePoints(at: Date): Promise<void> {
  await query(
    `INSERT INTO gw_points (at, price_usd, holders, mint)
     SELECT date_trunc('hour', $1::timestamptz, 'UTC'), f.price::real, f.holders::int, f.mint
       FROM (SELECT t.mint, CASE WHEN (t.market ->> 'priceUsd')::numeric BETWEEN 1e-30 AND 1e30 AND ((t.market ->> 'priceAt') IS NULL OR (t.market ->> 'priceAt')::timestamptz >= $2) THEN (t.market ->> 'priceUsd')::numeric END AS price,
                    CASE WHEN (t.market ->> 'holders')::numeric BETWEEN 0 AND 2147483647 THEN (t.market ->> 'holders')::numeric END AS holders
               FROM gw_tokens t WHERE ${LISTED} AND t.market_at = $1) f
      WHERE f.price IS NOT NULL OR f.holders IS NOT NULL
     ON CONFLICT (mint, at) DO NOTHING`, [at, new Date(at.getTime() - PRICE_OLD_MS)]);
}

/**
 * Thins the points: of every whole UTC day before `hourlyAfter` only the first stays, and none from before `keepAfter`.
 * Says how many went.
 */
export async function thinPoints(hourlyAfter: Date, keepAfter: Date): Promise<number> {
  const [row] = await query<{ gone: number }>(
    `WITH gone AS (
       DELETE FROM gw_points p USING (
         SELECT d.mint, d.day, min(d.at) AS first FROM (SELECT mint, at, date_trunc('day', at, 'UTC') AS day FROM gw_points WHERE at < date_trunc('day', $1::timestamptz, 'UTC')) d
          GROUP BY d.mint, d.day HAVING count(*) > 1 OR min(d.at) < $2) x
        WHERE p.mint = x.mint AND p.at >= x.day AND p.at < x.day + interval '24 hours' AND (p.at > x.first OR p.at < $2) RETURNING 1)
     SELECT count(*)::int AS gone FROM gone`, [hourlyAfter, keepAfter]);
  return row.gone;
}

// ---- visitors' lookups ----------------------------------------------------------------------------------------------
/**
 * The tokens outside the list that Jupiter is to be asked about one by one: first the lookups it was not asked about
 * yet, or not since the index is about pump.fun, oldest first; then the lookups and the coins that left the list whose
 * answer is older than `staleBefore`, the oldest answer first, so a report never prints last month's traders. The
 * addresses in `exclude` are passed over: ones that wait after a failure, or that Jupiter knows no more.
 */
export async function pendingLookups(limit: number, staleBefore: Date, exclude: string[] = []): Promise<string[]> {
  const n = Number.isSafeInteger(limit) ? Math.max(0, Math.min(LOOKUP_WAITING_MAX, limit)) : 0;
  if (n === 0) return [];
  const rows = await query<{ mint: string }>(
    `SELECT t.mint FROM gw_tokens t
      WHERE ((t.source = 'lookup' AND (t.market_at IS NULL OR NOT ${HELD})) OR (${HELD} AND NOT ${LISTED} AND t.market_at < $2)) AND NOT (t.mint = ANY($3::text[]))
      ORDER BY (t.source = 'lookup' AND (t.market_at IS NULL OR NOT ${HELD})) DESC, CASE WHEN t.source = 'lookup' AND t.market_at IS NULL THEN t.added_at ELSE t.market_at END, t.mint LIMIT $1`, [n, staleBefore, exclude]);
  return rows.map((r) => r.mint);
}

/** Drops a lookup Jupiter does not know. Only ever a lookup that was never read from the list: a listed token is not dropped here. */
export async function dropLookup(mint: string): Promise<void> {
  if (!mintOk(mint)) return;
  await query("DELETE FROM gw_tokens WHERE mint = $1 AND source = 'lookup' AND market_at IS NULL", [mint]);
}

/** Deletes every lookup nobody asked for since `before`, read or not, so none waits or stays for ever. Says how many. */
export async function expireLookups(before: Date): Promise<number> {
  const gone = await query<{ mint: string }>("DELETE FROM gw_tokens WHERE source = 'lookup' AND COALESCE(asked_at, added_at) < $1 RETURNING mint", [before]);
  return gone.length;
}

const LOOKUP_LOCK = 4_207_190_012; // arbitrary, fixed; the number before it is the migration runner's
/**
 * A visitor asks the index to read an address. `known`: the index holds it and has read the list for it. `queued`:
 * it now waits to be read (or already did). `busy`: 25 lookups wait unread, try later. `full`: 5,000 lookups exist and
 * none of them was read yet, which the 25 above rule out: with 5,000 on file the read lookup asked for longest ago
 * makes room. Asking again for a lookup the index holds keeps it for another 30 days (expireLookups).
 * The two counts and the insert are made under one advisory lock, so two requests at once cannot pass a cap together.
 * A row of the first list (not HELD) is not held for a visitor either: it becomes a waiting lookup, under the same caps.
 * It throws on text that is not a token address: the caller checks that first, and never passes a stranger's text on.
 */
export async function requestRead(mint: string): Promise<"queued" | "known" | "busy" | "full"> {
  if (!mintOk(mint)) throw new TypeError("requestRead: not a token address");
  return transaction(async (q) => {
    const [held] = await q<{ read: boolean }>(`UPDATE gw_tokens t SET asked_at = CASE WHEN t.source = 'lookup' THEN now() END WHERE t.mint = $1 AND (t.source = 'lookup' OR ${HELD}) RETURNING t.market_at IS NOT NULL AND ${HELD} AS read`, [mint]);
    if (held) return held.read ? "known" : "queued";
    await q("SELECT pg_advisory_xact_lock($1)", [LOOKUP_LOCK]);
    const [n] = await q<{ waiting: number; total: number }>("SELECT (count(*) FILTER (WHERE dev_at IS NULL))::int AS waiting, count(*)::int AS total FROM gw_tokens WHERE source = 'lookup'");
    if (n.waiting >= LOOKUP_WAITING_MAX) return "busy";
    if (n.total >= LOOKUP_TOTAL_MAX) {
      const over = n.total - LOOKUP_TOTAL_MAX + 1;
      const gone = await q<{ mint: string }>(
        `DELETE FROM gw_tokens WHERE mint IN (SELECT mint FROM gw_tokens WHERE source = 'lookup' AND dev_at IS NOT NULL ORDER BY COALESCE(asked_at, added_at), mint LIMIT $1) RETURNING mint`, [over]);
      if (gone.length < over) return "full";
    }
    const made = await q<{ mint: string }>(
      `INSERT INTO gw_tokens AS t (mint, source, priority, asked_at) VALUES ($1, 'lookup', $2, now())
       ON CONFLICT (mint) DO UPDATE SET source = 'lookup', priority = EXCLUDED.priority, asked_at = EXCLUDED.asked_at, added_at = EXCLUDED.asked_at,
         market = NULL, market_at = NULL, site = NULL, site_at = NULL, dev = NULL, dev_at = NULL, score = NULL, verdict = 'scanning', scored_at = NULL,
         commits90 = NULL, pushed_at = NULL, confirmed = NULL, weeks = NULL
        WHERE NOT ${HELD}
       RETURNING t.mint`, [mint, LOOKUP_PRIORITY]);
    if (made.length > 0) return "queued";
    // Another request, or the reader's list read, made the row between the first statement and this one.
    const [now] = await q<{ read: boolean }>("SELECT market_at IS NOT NULL AS read FROM gw_tokens WHERE mint = $1", [mint]);
    return now?.read ? "known" : "queued";
  });
}

// ---- what the reader keeps for itself -------------------------------------------------------------------------------
export async function getMeta(key: string): Promise<string | null> {
  const [row] = await query<{ value: string }>("SELECT value FROM gw_meta WHERE key = $1", [key]);
  return row ? row.value : null;
}

export async function setMeta(key: string, value: string): Promise<void> {
  await query("INSERT INTO gw_meta (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at", [key, value]);
}

/**
 * One process reads at a time. The lease is one row of gw_meta holding who has it and until when; this takes it for
 * `ttlMs` from now when nobody holds it, when the holder's time ran out, or when it is `id`'s own (a renewal), in
 * one statement, so two processes can never both be told yes. True: `id` holds it. "Now" is the database's own clock,
 * the one clock two servers share: a process whose clock runs ahead cannot take a lease that has not run out. The
 * third argument, the caller's time, is accepted and not used. The row's updated_at is then the database's time too,
 * which the site prints as when a reader last worked here. `id` is a short name with no space (rows.ts, leaseValue
 * for the value's form).
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- see above: callers pass their time, and it decides nothing
export async function takeLease(id: string, ttlMs: number, at?: Date): Promise<boolean> {
  if (!leaseIdOk(id) || !Number.isFinite(ttlMs) || ttlMs <= 0) return false;
  const rows = await query<{ key: string }>(
    `WITH clock AS (SELECT clock_timestamp() AS at, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms)
     INSERT INTO gw_meta AS m (key, value, updated_at) SELECT $1, $2::text || ' ' || (clock.ms + $3::bigint), clock.at FROM clock
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
      WHERE CASE WHEN m.value ~ '^[A-Za-z0-9._:-]{1,64} [0-9]{1,15}$' THEN split_part(m.value, ' ', 1) = $2 OR split_part(m.value, ' ', 2)::bigint <= (SELECT clock.ms FROM clock) ELSE TRUE END
     RETURNING m.key`,
    [META_KEYS.lease, id, String(Math.round(ttlMs))],
  );
  return rows.length > 0;
}
