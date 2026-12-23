// The builder index's storage (packages/db/migrations/0010_groundwork.sql): the background reader's writes and the
// reads of its queues. Server only. Every statement goes through query() or transaction() of lib/server/db.ts with
// parameters; no SQL is ever built from a value (the four queue statements differ by a column's name and an order, and
// are made once below from a fixed list, never from anything a caller passes).
//
// NULL means not read, never zero. No market figure is written: `Market` (types.ts) has none, and `priority` is the
// reading order only. The mapping between a row and types.ts is in rows.ts, which is pure and has the tests.
import "server-only";
import { isAddress } from "../base58";
import { query, transaction } from "../server/db";
import {
  ICON_MAX_BYTES, LOOKUP_TOTAL_MAX, LOOKUP_WAITING_MAX, META_KEYS, STORED_TEXT_MAX, jsonParam, leaseIdOk, scoreColumns, toTokenRow, type DbTokenRow,
} from "./rows";
import type { Dev, Grades, Links, Market, Site, TokenRow } from "./types";

/** The priority of a visitor's lookup until it was read: above every listed token's rank, so it is read next. */
export const LOOKUP_PRIORITY = 1_000_000;

/** Every column of a row but the picture's bytes (only iconOf reads those). */
const COLUMNS = `t.mint, t.symbol, t.name, t.priority, t.score, t.verdict, t.commits90, t.pushed_at, t.confirmed, t.weeks, t.contributors,
         t.market, t.links, t.site, t.dev, t.market_at, t.links_at, t.site_at, t.dev_at, t.scored_at, t.icon IS NOT NULL AS has_icon`;

/**
 * A token the index lists: it came from Jupiter's verified list, and no later read of the list left it out (then its
 * market fact says verified: false). The site's list, its counts and its search by name hold these rows only; any
 * other row (a visitor's lookup, a token that left the list) is found by its whole address. `t` is gw_tokens.
 */
export const LISTED = "(t.source = 'list' AND t.market_at IS NOT NULL AND (t.market ->> 'verified') IS DISTINCT FROM 'false')";

const mintOk = (mint: string) => typeof mint === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) && isAddress(mint);

// ---- the listed tokens ----------------------------------------------------------------------------------------------
/**
 * Every token of Jupiter's verified list in one statement: a new one is inserted, a known one gets its name, ticker,
 * market facts and the time. `priority` is the reader's rank (larger is read first). A visitor's lookup that has not
 * been read yet keeps its raised priority and stays a lookup; once read, a lookup that is on the list is a listed
 * token like any other. A row whose address is not one is left out, and of two rows for one address the last counts.
 * Being on the verified list is what `verified` means, so it is stored as true for every row given here.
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
 * marks nothing: null. Otherwise, how many tokens were marked.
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
/**
 * Stores each fact that is given (a key that is present, even with null: "read, and there is none") with its time, and
 * leaves the others as they are. A market fact also sets the row's name and ticker. Saving `dev` ends a lookup's
 * turn at the head of the queue: its priority goes back to 0, since it has now been read.
 */
export async function saveFacts(mint: string, facts: { market?: Market | null; links?: Links | null; site?: Site | null; dev?: Dev | null }, at: Date): Promise<void> {
  const given = { market: facts.market !== undefined, links: facts.links !== undefined, site: facts.site !== undefined, dev: facts.dev !== undefined };
  if (!mintOk(mint) || !(given.market || given.links || given.site || given.dev)) return;
  await query(
    `UPDATE gw_tokens t SET
       market = CASE WHEN $2 THEN $3::jsonb ELSE t.market END, market_at = CASE WHEN $2 THEN $10 ELSE t.market_at END,
       symbol = CASE WHEN $2 AND $3::jsonb IS NOT NULL THEN left(COALESCE($3::jsonb ->> 'symbol', ''), $11) ELSE t.symbol END,
       name   = CASE WHEN $2 AND $3::jsonb IS NOT NULL THEN left(COALESCE($3::jsonb ->> 'name', ''), $11) ELSE t.name END,
       links = CASE WHEN $4 THEN $5::jsonb ELSE t.links END, links_at = CASE WHEN $4 THEN $10 ELSE t.links_at END,
       site = CASE WHEN $6 THEN $7::jsonb ELSE t.site END, site_at = CASE WHEN $6 THEN $10 ELSE t.site_at END,
       dev = CASE WHEN $8 THEN $9::jsonb ELSE t.dev END, dev_at = CASE WHEN $8 THEN $10 ELSE t.dev_at END,
       priority = CASE WHEN $8 AND t.source = 'lookup' THEN 0 ELSE t.priority END
     WHERE t.mint = $1`,
    [mint, given.market, jsonParam(facts.market), given.links, jsonParam(facts.links), given.site, jsonParam(facts.site), given.dev, jsonParam(facts.dev), at, STORED_TEXT_MAX],
  );
}

/** The grading's own score, verdict and 90 day count, and what the list prints of the repository, beside the facts (rows.ts, scoreColumns). */
export async function saveScore(mint: string, grades: Grades, dev: Dev | null, at: Date): Promise<void> {
  if (!mintOk(mint)) return;
  const c = scoreColumns(grades, dev);
  await query(
    `UPDATE gw_tokens SET score = $2, verdict = $3, commits90 = $4, pushed_at = $5, confirmed = $6, weeks = $7::int[], contributors = $8, scored_at = $9 WHERE mint = $1`,
    [mint, c.score, c.verdict, c.commits90, c.pushedAt, c.confirmed, c.weeks, c.contributors, at],
  );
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
// The next token of one source, in the order of the gw_tokens_*_queue_idx indexes. Links and pictures: the highest
// priority first, then one never read, then the one read longest ago, ties by address. Sites and code: every token
// never read comes before any re-read, so the index fills even at GitHub's 60 requests an hour, and then the same.
// A source waits for the ones before it: links for the list's own read, the site for the links (which may name it), GitHub for both (either may name the code), and the
// picture for the list's read and an address to fetch. `$1` is the time before which a read counts as stale, `$2`
// the addresses to pass over, `$3` asks only for tokens that name no repository anywhere, which need no GitHub call at
// all, and `$4` keeps to one side of the queue: 'list' for the listed tokens, 'lookup' for the visitors' lookups this
// source was never read for (a lookup goes ahead of the others for its first read only), NULL for every token.
const NO_REPO = `(jsonb_typeof(t.links -> 'cgRepos') IS DISTINCT FROM 'array' OR jsonb_array_length(t.links -> 'cgRepos') = 0)
         AND (jsonb_typeof(t.site -> 'githubLinks') IS DISTINCT FROM 'array' OR jsonb_array_length(t.site -> 'githubLinks') = 0)`;
const QUEUE = {
  links: ["links_at", "t.market_at IS NOT NULL", "t.priority DESC, t.links_at ASC NULLS FIRST, t.mint"],
  site: ["site_at", "t.links_at IS NOT NULL", "(t.site_at IS NULL) DESC, t.priority DESC, t.site_at ASC, t.mint"],
  dev: ["dev_at", "t.links_at IS NOT NULL AND t.site_at IS NOT NULL", "(t.dev_at IS NULL) DESC, t.priority DESC, t.dev_at ASC, t.mint"],
  icon: ["icon_at", "t.market_at IS NOT NULL AND COALESCE(t.market ->> 'icon', '') <> ''", "t.priority DESC, t.icon_at ASC NULLS FIRST, t.mint"],
} as const;
const queueSql = (kind: keyof typeof QUEUE) => `SELECT ${COLUMNS} FROM gw_tokens t
   WHERE ${QUEUE[kind][1]} AND (t.${QUEUE[kind][0]} IS NULL OR t.${QUEUE[kind][0]} < $1) AND NOT (t.mint = ANY($2::text[])) AND (NOT $3::boolean OR (${NO_REPO}))
     AND ($4::text IS NULL OR ($4 = 'list' AND ${LISTED}) OR ($4 = 'lookup' AND t.source = 'lookup' AND t.${QUEUE[kind][0]} IS NULL))
   ORDER BY ${QUEUE[kind][2]} LIMIT 1`;
const NEXT_SQL = { links: queueSql("links"), site: queueSql("site"), dev: queueSql("dev"), icon: queueSql("icon") } as const;

export async function nextFor(kind: "links" | "site" | "dev" | "icon", staleBefore: Date, opts: { exclude?: string[]; withoutRepo?: boolean; from?: "list" | "lookup" } = {}): Promise<TokenRow | null> {
  const sql = Object.hasOwn(NEXT_SQL, kind) ? NEXT_SQL[kind] : null;
  if (!sql) return null;
  const [row] = await query<DbTokenRow>(sql, [staleBefore, (opts.exclude ?? []).filter((m) => typeof m === "string"), opts.withoutRepo === true, opts.from ?? null]);
  return row ? toTokenRow(row) : null;
}

// ---- visitors' lookups ----------------------------------------------------------------------------------------------
/** The lookups Jupiter was not asked about yet, oldest first. */
export async function pendingLookups(limit: number): Promise<string[]> {
  const n = Number.isSafeInteger(limit) ? Math.max(0, Math.min(LOOKUP_WAITING_MAX, limit)) : 0;
  if (n === 0) return [];
  const rows = await query<{ mint: string }>("SELECT mint FROM gw_tokens WHERE source = 'lookup' AND market_at IS NULL ORDER BY added_at, mint LIMIT $1", [n]);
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
 * It throws on text that is not a token address: the caller checks that first, and never passes a stranger's text on.
 */
export async function requestRead(mint: string): Promise<"queued" | "known" | "busy" | "full"> {
  if (!mintOk(mint)) throw new TypeError("requestRead: not a token address");
  return transaction(async (q) => {
    const [held] = await q<{ read: boolean }>("UPDATE gw_tokens SET asked_at = CASE WHEN source = 'lookup' THEN now() END WHERE mint = $1 RETURNING market_at IS NOT NULL AS read", [mint]);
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
    const made = await q<{ mint: string }>("INSERT INTO gw_tokens (mint, source, priority, asked_at) VALUES ($1, 'lookup', $2, now()) ON CONFLICT (mint) DO NOTHING RETURNING mint", [mint, LOOKUP_PRIORITY]);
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
