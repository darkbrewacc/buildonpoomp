// The pulse index's reads for the site: one page of the list and one token's report, from gw_tokens and gw_meta
// (packages/db/migrations/0010_groundwork.sql) and, for a report, the points of gw_points (0011). Server only. A page view asks no outside service anything: everything
// here is a row the background reader stored. Cached like lib/scan-read.ts ("use cache"), under the tag "groundwork".
// A read that fails answers "down" and the page prints no figure: never a guess.
//
// Strangers' words: a token's name and ticker, a repository's name and a site's host are text a stranger chose. A
// name or a ticker is printed only through the house word rule (lib/scan.ts, shownName and shownSymbol, with the list
// lib/scan-read.ts reads); a refused name reads as a short address, and with no word list every name does. A
// repository's name and a site's host that do not pass are taken out of the facts before they leave this file, and
// the copy deck then words the row without them.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { hasHouseWord, shownName, shownSymbol, shownText, type HouseWords } from "../scan";
import { houseWords } from "../scan-read";
import { databaseConfigured, transaction, type Tx } from "../server/db";
import { shortMint } from "./format";
import { lettersOf, reportPath, toneOf } from "./list";
import { bornOf, openedOf, siteUrlOf, socialsOf, wholeHost } from "./reader-rules";
import {
  META_KEYS, fromInside, githubPage, httpsLink, isoOf, kolsOf, launchOf, malformedFacts, pointsOf, pumpPage, searchWords, toTokenRow, verdictParam, type DbBesideRow, type DbPointRow, type DbTokenRow,
} from "./rows";
import { grade, launchedOn } from "./score";
import { HELD, LISTED } from "./store";
import {
  CRITERIA, INDEX_BATCH, INDEX_FILTERS, NO_FIGURES, PRICE_OLD_MS, PUMP_FUN, VERDICTS,
  type Check, type Grades, type IndexCounts, type IndexFigures, type IndexList, type IndexPage, type IndexReport, type IndexTile, type Market, type TokenRow, type Verdict,
} from "./types";

/** The tag every read of the index carries. */
export const GROUNDWORK_TAG = "groundwork";

// How long a read is served, in seconds (lib/scan-read.ts has the same two). The reader stores a fact every few
// seconds at most, so a list up to 20 seconds old is the list. A read that could not be made is tried again sooner.
const FRESH = { stale: 30, revalidate: 20, expire: 3600 } as const;
const RETRY = { stale: 30, revalidate: 5, expire: 3600 } as const;

// Everything one view prints is read in one transaction that sees one snapshot and may write nothing, so a count and
// the list it counts can never come from either side of one of the reader's writes.
const snapshot = <T>(work: (q: Tx) => Promise<T>): Promise<T> => transaction(async (q) => {
  await q("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
  return work(q);
});

type ListRow = DbTokenRow;
const COLUMNS = `t.mint, t.symbol, t.name, t.priority, t.score, t.verdict, t.commits90, t.pushed_at, t.confirmed, t.weeks,
         t.market, t.site, t.dev, t.market_at, t.site_at, t.dev_at, t.scored_at, t.icon IS NOT NULL AS has_icon`;
// The list, its counts and a search by name or ticker hold the pump.fun coins on Jupiter's verified list and no other
// (LISTED, store.ts). A visitor's lookup and a coin that left the list are found by their whole address only, and a row
// of the first list is not found at all until it is read again (HELD). A row still under a verdict of the first rules
// counts as not read yet. $1: the verdict, or NULL for all. $2: the search
// words ('' for none), matched inside the name and the ticker without case, or as the whole address.
const MATCH = `(${LISTED} OR (t.mint = $2 AND ${HELD}))
     AND ($1::text IS NULL OR t.verdict = $1 OR ($1 = 'scanning' AND t.verdict = 'nocode'))
     AND ($2 = '' OR position(lower($2) in lower(t.name)) > 0 OR position(lower($2) in lower(t.symbol)) > 0 OR t.mint = $2)`;
const ORDER = "ORDER BY t.score DESC NULLS LAST, t.priority DESC, t.mint";
const COUNTS_SQL = `SELECT t.verdict, count(*)::int AS n FROM gw_tokens t WHERE ${LISTED} GROUP BY t.verdict`;
const TOTAL_SQL = `SELECT count(*)::int AS n FROM gw_tokens t WHERE ${MATCH}`;
const PAGE_SQL = `SELECT ${COLUMNS} FROM gw_tokens t WHERE ${MATCH} ${ORDER} LIMIT $3 OFFSET $4`;
const HELD_SQL = `SELECT EXISTS (SELECT 1 FROM gw_tokens t WHERE t.mint = $1 AND ${HELD}) AS held`;
const ONE_SQL = `SELECT ${COLUMNS}, t.launch, t.kols FROM gw_tokens t WHERE t.mint = $1 AND ${HELD}`;
const POINTS_SQL = "SELECT p.at, p.price_usd, p.holders FROM gw_points p WHERE p.mint = $1 ORDER BY p.at";
// The time of the read (inside the snapshot now() is when it began) and when a reader last took or renewed its lease.
const STAND_SQL = "SELECT now() AS read_at, (SELECT m.updated_at FROM gw_meta m WHERE m.key = $1) AS seen_at";
type StandRow = { read_at: Date; seen_at: Date | null };

const countsOf = (rows: { verdict: string; n: number }[]): IndexCounts => {
  const counts = Object.fromEntries(INDEX_FILTERS.map((f) => [f, 0])) as IndexCounts;
  for (const r of rows) {
    const verdict: Verdict = VERDICTS.find((v) => v === r.verdict) ?? "scanning";
    counts[verdict] += Number(r.n);
    counts.all += Number(r.n);
  }
  return counts;
};

/** One line for the stored rows of a read that did not hold what they are written to hold (rows.ts, malformedFacts). It names the first by its address and prints nothing that was stored. */
function noteMalformed(rows: ListRow[]): void {
  const bad = rows.filter((r) => malformedFacts(r).length > 0);
  if (bad.length > 0) console.error("groundwork: stored rows that do not read as written, shown as not read yet:", bad.length, "first:", bad[0].mint, malformedFacts(bad[0]).join(", "));
}

/**
 * The market's figures as they may be printed at `now`. A price made more than 24 hours ago is marked as old and has no
 * change beside it: nothing was priced in the hours such a change would be about.
 */
function figuresOf(m: Market | null, now: number): IndexFigures {
  const f = m ?? NO_FIGURES;
  const priceAt = f.priceUsd === null ? null : isoOf(f.priceAt);
  const priceOld = priceAt === null ? null : now - Date.parse(priceAt) > PRICE_OLD_MS;
  const still = f.priceUsd === null || priceOld === true;
  return {
    priceUsd: f.priceUsd, priceAt, priceOld, marketCapUsd: f.marketCapUsd, change1h: still ? null : f.change1h, change24h: still ? null : f.change24h,
    holders: m?.holders ?? null, holderChange24h: f.holderChange24h, buys24h: f.buys24h, sells24h: f.sells24h, liquidityUsd: f.liquidityUsd,
    creatorPct: m?.creatorPct ?? null, topHoldersPct: m?.topHoldersPct ?? null,
  };
}

/** One token as a row of the list may show it. The verdict and the score are the stored ones the list is ordered by; the five criteria are graded from the stored facts. */
function tileOf(row: TokenRow, grades: Grades, words: HouseWords | null, now: number): IndexTile {
  const name = shownName(row.name, words) ?? shortMint(row.mint);
  const ticker = shownSymbol(row.symbol, words);
  const scores = new Map(grades.criteria.map((c) => [c.key, c.score]));
  const born = bornOf(row.market);
  const { priceUsd, priceAt, priceOld, change24h } = figuresOf(row.market, now);
  return {
    mint: row.mint, href: reportPath(row.mint), name, ticker, listed: row.market ? row.market.verified && row.market.launchpad === PUMP_FUN : null, launchedOn: row.market ? launchedOn(row.market) : null,
    letters: lettersOf(name, ticker), tone: toneOf(row.mint), icon: row.hasIcon,
    verdict: row.verdict, score: row.score, holders: row.market?.holders ?? null, traders24h: row.market?.traders24h ?? null, openedAt: openedOf(row.market), bornAt: born?.at ?? null, born: born?.from ?? null,
    priceUsd, priceAt, priceOld, change24h,
    commits90: row.commits90, pushedAt: row.pushedAt, weeks: row.weeks, confirmed: row.confirmed,
    criteria: CRITERIA.map((key) => ({ key, score: scores.get(key) ?? null })),
  };
}

/**
 * One page of the list: up to INDEX_BATCH tokens from `page.from`, highest score first, with the count of each
 * filter and of what this filter and these words match, all out of one snapshot. Only pump.fun coins on the verified list are
 * in it, unless the words are the whole address of another token the index holds: that one row comes back alone. A `from` past the end reads the
 * last page, and the page that comes back names the row it really starts at. Words that are a whole token address
 * the index does not hold come back as `unknownMint`, so the page can offer to read it.
 */
export async function readIndexList(page: IndexPage): Promise<IndexList> {
  "use cache";
  cacheTag(GROUNDWORK_TAG);
  const { words, mint } = searchWords(page.q);
  const verdict = verdictParam(page.show);
  const asked: IndexPage = { show: verdict ?? "all", q: words, from: Number.isSafeInteger(page.from) && page.from > 0 ? page.from : 0 };
  const none = (state: "off" | "down"): IndexList => ({ state, page: asked, tiles: [], total: 0, counts: null, readAt: new Date().toISOString(), readerSeenAt: null, unknownMint: null });
  if (!databaseConfigured()) {
    cacheLife(RETRY);
    return none("off");
  }
  try {
    const read = await snapshot(async (q) => {
      const [stand] = await q<StandRow>(STAND_SQL, [META_KEYS.lease]);
      const counts = countsOf(await q<{ verdict: string; n: number }>(COUNTS_SQL));
      const [{ n }] = await q<{ n: number }>(TOTAL_SQL, [verdict, words]);
      const total = Number(n);
      const from = fromInside(asked.from, total, INDEX_BATCH);
      const rows = total === 0 ? [] : await q<ListRow>(PAGE_SQL, [verdict, words, INDEX_BATCH, from]);
      const [held] = mint === null ? [{ held: true }] : await q<{ held: boolean }>(HELD_SQL, [mint]);
      return { stand, counts, total, from, rows, unknown: mint !== null && held?.held !== true ? mint : null };
    });
    const list = houseWords();
    const nowMs = read.stand.read_at.getTime();
    noteMalformed(read.rows);
    const tiles = read.rows.map((r) => {
      const row = toTokenRow(r);
      return tileOf(row, grade(row, nowMs), list, nowMs);
    });
    cacheLife(FRESH);
    return {
      state: read.counts.all === 0 && read.total === 0 ? "empty" : "ok", page: { ...asked, from: read.from }, tiles, total: read.total, counts: read.counts,
      readAt: read.stand.read_at.toISOString(), readerSeenAt: isoOf(read.stand.seen_at), unknownMint: read.unknown,
    };
  } catch (error) {
    console.error("groundwork list read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return none("down");
  }
}

/** A repository's name as it may be printed: it passes the rule a token's name passes, or it is not printed. */
const shownRepo = (raw: unknown, words: HouseWords | null): string | null => shownText(raw, 100, words);
/** A site's host as it may be printed: any host, unless it holds a word of the house list (or the list was not read). */
const shownHost = (raw: unknown, words: HouseWords | null): string | null => (typeof raw === "string" && raw !== "" && words && !hasHouseWord(raw, words) ? raw : null);
/**
 * The grades with every stranger's word that may not be printed taken out of the checks' figures: a repository's
 * name and a site's host become null, which the copy deck words without them. Nothing else of a check changes.
 */
function printable(grades: Grades, words: HouseWords | null): Grades {
  const clean = (c: Check): Check => {
    const args = { ...c.args };
    if (typeof args.repo === "string") args.repo = shownRepo(args.repo, words);
    if (typeof args.host === "string") args.host = shownHost(args.host, words);
    return { ...c, args };
  };
  return { ...grades, criteria: grades.criteria.map((c) => ({ ...c, checks: c.checks.map(clean) })) };
}

/**
 * One token's report: its tile, its grades as facts, where the facts came from and when each source was read.
 * `missing`: the index does not hold the address (the page may offer to read it), or the text is not an address, and
 * then no text is echoed back. A lookup that waits to be read is held, and reports as not read yet.
 */
export async function readIndexReport(mint: string): Promise<IndexReport> {
  "use cache";
  const asked = searchWords(mint).mint;
  if (asked === null || asked !== mint) {
    cacheTag(GROUNDWORK_TAG);
    cacheLife(RETRY);
    return { state: "missing", mint: "" };
  }
  cacheTag(GROUNDWORK_TAG, `${GROUNDWORK_TAG}:${asked}`);
  if (!databaseConfigured()) {
    cacheLife(RETRY);
    return { state: "off" };
  }
  try {
    const read = await snapshot(async (q) => {
      const [stand] = await q<StandRow>(STAND_SQL, [META_KEYS.lease]);
      const [row] = await q<ListRow & DbBesideRow>(ONE_SQL, [asked]);
      return { stand, row, points: row ? await q<DbPointRow>(POINTS_SQL, [asked]) : [] };
    });
    if (!read.row) {
      cacheLife(RETRY);
      return { state: "missing", mint: asked };
    }
    const list = houseWords();
    noteMalformed([read.row]);
    const row = toTokenRow(read.row);
    const nowMs = read.stand.read_at.getTime();
    const grades = grade(row, nowMs);
    const points = pointsOf(read.points);
    const { x, telegram, discord } = socialsOf(row.market);
    // The coin's own website only: a social page or a market page it names instead is no source of this index.
    const own = siteUrlOf(row.market);
    const website = own === null ? null : httpsLink(row.site?.url) ?? httpsLink(own);
    cacheLife(FRESH);
    return {
      state: "ok", tile: tileOf(row, grades, list, nowMs), grades: printable(grades, list),
      figures: figuresOf(row.market, nowMs), launch: launchOf(read.row.launch), kols: kolsOf(read.row.kols), history: { points, since: points[0]?.at ?? null },
      sources: {
        website, repository: githubPage(row.dev?.url), x: x?.href ?? null, telegram, discord, pumpfun: pumpPage(row.mint, row.market?.launchpad),
      },
      plainSite: own !== null && website === null ? { host: shownHost(wholeHost(row.site?.url ?? own), list) } : null,
      repos: (Array.isArray(row.dev?.repos) ? row.dev.repos : []).map((r) => shownRepo(r, list)).filter((r): r is string => r !== null),
      times: { market: row.marketAt, site: row.siteAt, dev: row.devAt, scored: row.scoredAt },
      readAt: read.stand.read_at.toISOString(),
    };
  } catch (error) {
    console.error("groundwork report read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return { state: "down" };
  }
}
