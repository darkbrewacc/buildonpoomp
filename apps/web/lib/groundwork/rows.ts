// The pulse index's rows, between PostgreSQL and the shapes of types.ts (packages/db/migrations/0010_groundwork.sql and
// 0011_groundwork_market.sql).
// Pure: no database, no clock and no server-only import, so the store (store.ts), the site's reads (read.ts), the
// local demo seed (scripts/seed-groundwork-demo.ts) and the tests (test/groundwork-store.test.ts) all share one
// mapping. The SQL itself is in store.ts and read.ts; nothing here builds a statement.
import { isAddress } from "../base58";
import { parseLaunchFacts, type LaunchFacts } from "./launch-rules";
import { NO_FIGURES, PUMP_FUN, VERDICTS, type Dev, type Grades, type HistoryPoint, type IndexFilter, type IndexReport, type Kols, type Market, type Site, type TokenRow, type Verdict } from "./types";

// ---- the named values of gw_meta ------------------------------------------------------------------------------------
/**
 * The keys of gw_meta this side of the index reads or writes. `lease`: which process reads, and until when; its
 * updated_at is when a reader last worked here. `rules`: the version of the scoring rules the stored scores were made
 * with (the reader keeps it). `seed`: the mark of the local demo seed, so it only ever empties rows it wrote itself.
 */
export const META_KEYS = { lease: "reader_lease", rules: "rules_version", seed: "demo_seed" } as const;

/** How many of a visitor's lookups may wait unread at once, and how many may exist at all. */
export const LOOKUP_WAITING_MAX = 25;
export const LOOKUP_TOTAL_MAX = 5_000;
/** A name or a ticker is stored up to this many letters. It is a stranger's text either way, and printed only through the house word rule. */
export const STORED_TEXT_MAX = 100;
/** The stored picture's limit, which is also the table's CHECK. */
export const ICON_MAX_BYTES = 65_536;

// ---- a row of gw_tokens ---------------------------------------------------------------------------------------------
/** The columns the store and the reads select: every one but the picture's bytes, which only the picture route reads. */
export type DbTokenRow = {
  mint: string; symbol: string; name: string; priority: number; score: number | null; verdict: string; commits90: number | null;
  pushed_at: Date | string | null; confirmed: boolean | null; weeks: unknown;
  market: unknown; site: unknown; dev: unknown;
  market_at: Date | string | null; site_at: Date | string | null; dev_at: Date | string | null; scored_at: Date | string | null;
  has_icon: boolean;
};

/** A stored time as an ISO string. Null: not read yet, or a value that is not a time. */
export function isoOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" || typeof value === "number" ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const wholeOrNull = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.round(n) : null;
};

// What a stored JSON fact must hold to be read: the shape of types.ts, checked field by field, since the rules and the
// views open it without looking again. A field that may be null may also be missing (a row an older reader wrote).
type Json = Record<string, unknown>;
const isText = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isFlag = (v: unknown): v is boolean => typeof v === "boolean";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const orNull = (is: (v: unknown) => boolean) => (v: unknown): boolean => v === null || v === undefined || is(v);
const FIGURES = (Object.keys(NO_FIGURES) as (keyof typeof NO_FIGURES)[]).filter((key) => key !== "priceAt");
const FACTS = {
  market: (f: Json) => isText(f.symbol) && isText(f.name) && isFlag(f.verified) && [f.icon, f.website, f.twitter, f.firstPoolAt, f.launchpad, f.graduatedAt, f.telegram, f.discord, f.priceAt].every(orNull(isText)) &&
    [f.mintDisabled, f.freezeDisabled].every(orNull(isFlag)) && [f.holders, f.topHoldersPct, f.traders24h, f.creatorCoins, f.creatorPct, ...FIGURES.map((key) => f[key])].every(orNull(isNumber)),
  site: (f: Json) => isText(f.url) && isFlag(f.ok) && isNumber(f.textLen) && isTexts(f.githubLinks) && isFlag(f.mentionsMint) && [f.parked, f.namesCoin].every(orNull(isFlag)) && orNull(isNumber)(f.status) && [f.docsLink, f.error].every(orNull(isText)),
  dev: (f: Json) => [f.repo, f.url, f.createdAt, f.pushedAt].every(isText) && (f.source === "coingecko" || f.source === "website") && isFlag(f.fork) && isFlag(f.confirmed) && isNumber(f.stars) &&
    isTexts(f.repos) && Array.isArray(f.weeks) && f.weeks.every((w) => Array.isArray(w) && w.length === 2 && w.every(isNumber)) &&
    [f.license, f.homepage].every(orNull(isText)),
} as const;
export type FactName = keyof typeof FACTS;
const FACT_NAMES = Object.keys(FACTS) as FactName[];
const reads = (name: FactName, v: unknown): boolean => v !== null && typeof v === "object" && !Array.isArray(v) && FACTS[name](v as Json);
/** The stored facts of a row that do not hold what types.ts says. NULL is not one of them: it says "read, and there is none". */
export const malformedFacts = (r: Pick<DbTokenRow, FactName>): FactName[] => FACT_NAMES.filter((name) => r[name] !== null && r[name] !== undefined && !reads(name, r[name]));
/** Code whose link came from CoinGecko, which the index no longer reads: well formed, and not used (store.ts, forgetRetired, takes it out). */
const retiredDev = (v: unknown): boolean => v !== null && typeof v === "object" && (v as Json).source === "coingecko";
/** The market fact with every field there: one an older reader left out is null, as types.ts has it. */
const marketOf = (v: unknown): Market | null => (v === null || v === undefined ? null : typeof v !== "object" ? (v as Market) : { ...NO_MARKET, ...(v as Market) });
const NO_MARKET = {
  icon: null, website: null, twitter: null, holders: null, firstPoolAt: null, mintDisabled: null, freezeDisabled: null, topHoldersPct: null,
  launchpad: null, graduatedAt: null, telegram: null, discord: null, traders24h: null, creatorCoins: null, creatorPct: null, ...NO_FIGURES,
} as const;
/** The 52 weeks of commits, or null when the column does not hold exactly 52 whole counts. */
export function weeksOf(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length !== 52) return null;
  const out = v.map((n) => wholeOrNull(n));
  return out.every((n): n is number => n !== null && n >= 0) ? out : null;
}
/** A word that is no verdict now ("nocode", of the first rules, among them) reads as not read yet. */
const verdictOf = (v: unknown): Verdict => ((VERDICTS as readonly unknown[]).includes(v) ? (v as Verdict) : "scanning");

/**
 * One row of gw_tokens as the rest of the index takes it. A column that does not read is null (not read), never a
 * guess. A JSON fact that does not hold what types.ts says is not read either: the fact and its time are null, and so is
 * everything that was made from the grading, and the token as a whole reads as not read yet until the reader comes round
 * to it again. One such row never stops a list, a report or a rescore. A row under a verdict of the first rules, and one
 * whose code was found on CoinGecko, read as not read yet in the same way.
 */
export function toTokenRow(r: DbTokenRow): TokenRow {
  const bad = malformedFacts(r);
  const row = rowOf(r);
  if (retiredDev(r.dev) && !bad.includes("dev")) bad.push("dev");
  if (bad.length === 0) return row.verdict === "scanning" ? { ...row, score: null } : row;
  for (const name of bad) {
    row[name] = null;
    row[`${name}At`] = null;
  }
  return { ...row, score: null, verdict: "scanning", commits90: null, pushedAt: null, confirmed: null, weeks: null };
}
function rowOf(r: DbTokenRow): TokenRow {
  const fact = <T>(v: unknown): T | null => (v === undefined ? null : (v as T | null));
  return {
    mint: r.mint, symbol: typeof r.symbol === "string" ? r.symbol : "", name: typeof r.name === "string" ? r.name : "", priority: wholeOrNull(r.priority) ?? 0,
    score: wholeOrNull(r.score), verdict: verdictOf(r.verdict), commits90: wholeOrNull(r.commits90), pushedAt: isoOf(r.pushed_at), confirmed: typeof r.confirmed === "boolean" ? r.confirmed : null,
    weeks: weeksOf(r.weeks), market: marketOf(r.market), site: fact<Site>(r.site), dev: fact<Dev>(r.dev),
    marketAt: isoOf(r.market_at), siteAt: isoOf(r.site_at), devAt: isoOf(r.dev_at), scoredAt: isoOf(r.scored_at), hasIcon: r.has_icon === true,
  };
}

// ---- beside the score -----------------------------------------------------------------------------------------------
// Read by a report alone. One that does not hold what it should is "not measured yet" and touches nothing else of the row.
export type DbBesideRow = { launch: unknown; kols: unknown };
/** The launch as a report prints it. A read that failed is not a fact of the coin: null, as with none at all. */
export function launchOf(v: unknown): Extract<IndexReport, { state: "ok" }>["launch"] {
  const facts = parseLaunchFacts(v);
  return facts === null || facts.state === "failed" ? null : facts;
}
/** The file of launches read beforehand, mint by mint: the ones that were made out. Anything else in it is passed over. */
export function launchesOf(file: unknown): { mint: string; launch: LaunchFacts }[] {
  if (file === null || typeof file !== "object" || Array.isArray(file)) return [];
  return Object.entries(file).flatMap(([mint, value]) => {
    const launch = isAddress(mint) ? launchOf(value) : null;
    return launch === null ? [] : [{ mint, launch }];
  });
}
export function kolsOf(v: unknown): Kols | null {
  if (v === null || typeof v !== "object") return null;
  const { buyers, newestAt, truncated, readAt } = v as Json;
  const [newest, read] = [isoOf(newestAt), isoOf(readAt)];
  return isNumber(buyers) && Number.isInteger(buyers) && buyers >= 0 && isFlag(truncated) && read !== null && (newestAt === null || newest !== null) ? { buyers, newestAt: newest, truncated, readAt: read } : null;
}
export type DbPointRow = { at: Date | string; price_usd: number | null; holders: number | null };
/** The stored points, oldest first. */
export const pointsOf = (rows: DbPointRow[]): HistoryPoint[] => rows.flatMap((r) => {
  const at = isoOf(r.at);
  return at === null ? [] : [{ at, priceUsd: isNumber(r.price_usd) && r.price_usd > 0 ? r.price_usd : null, holders: wholeOrNull(r.holders) }];
});

/** A fact as the parameter of a jsonb column: its JSON text, or null. (pg would write a JavaScript array as a PostgreSQL array, so the text is made here.) */
export const jsonParam = (v: object | null | undefined): string | null => (v === null || v === undefined ? null : JSON.stringify(v));

// ---- the columns made from a grading --------------------------------------------------------------------------------
export type ScoreColumns = { score: number | null; verdict: Verdict; commits90: number | null; pushedAt: Date | null; confirmed: boolean | null; weeks: number[] | null };

/**
 * The 52 weekly counts of a repository's history, oldest first. GitHub answers with 52 weeks or, for a repository
 * with no commit in the year, with none: a shorter history is filled with zeros at its old end (the same reading as
 * score.ts's commits90, which counts no weeks as 0 commits), and a longer one keeps its newest 52.
 */
export function weeklyCounts(weeks: Dev["weeks"] | null | undefined): number[] | null {
  if (!Array.isArray(weeks)) return null;
  const counts = weeks.slice(-52).map((w) => (Array.isArray(w) && typeof w[1] === "number" && Number.isFinite(w[1]) && w[1] > 0 ? Math.round(w[1]) : 0));
  return [...new Array<number>(52 - counts.length).fill(0), ...counts];
}

/**
 * What gw_tokens keeps beside the facts so the list can be ordered, filtered and printed without opening the JSON.
 * The score, the verdict and the 90 day count are the grading's own (lib/groundwork/score.ts): nothing is worked out
 * again here. With no public code read, or none the grading counts (its 90 day count is then null), every column about
 * code is null, never zero.
 */
export function scoreColumns(grades: Grades, read: Dev | null): ScoreColumns {
  const dev = grades.commits90 === null ? null : read;
  const pushed = dev ? Date.parse(dev.pushedAt) : Number.NaN;
  const count = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
  return {
    score: grades.score === null || !Number.isFinite(grades.score) ? null : Math.max(0, Math.min(100, Math.round(grades.score))),
    verdict: verdictOf(grades.verdict), commits90: count(grades.commits90),
    pushedAt: Number.isFinite(pushed) ? new Date(pushed) : null, confirmed: dev ? dev.confirmed === true : null,
    weeks: dev ? weeklyCounts(dev.weeks) : null,
  };
}

// ---- the reader's lease ---------------------------------------------------------------------------------------------
/** A reader's name for itself, as the lease row keeps it: letters, digits, dots, colons, dashes and underscores, no space. */
export const leaseIdOk = (id: string) => /^[A-Za-z0-9._:-]{1,64}$/.test(id);
/** The lease row's value: who holds it and until when (milliseconds). */
export const leaseValue = (id: string, untilMs: number) => `${id} ${Math.round(untilMs)}`;
/** Who holds a lease and until when, or null when the value does not read (such a row is free to take). */
export function parseLease(value: string | null | undefined): { id: string; untilMs: number } | null {
  const m = typeof value === "string" ? /^([A-Za-z0-9._:-]{1,64}) ([0-9]{1,15})$/.exec(value) : null;
  return m ? { id: m[1], untilMs: Number(m[2]) } : null;
}
/** True when `id` may take the lease at `nowMs`: nobody holds it, the holder's time ran out, or it is `id`'s own. */
export function leaseFree(value: string | null | undefined, id: string, nowMs: number): boolean {
  const held = parseLease(value);
  return held === null || held.id === id || held.untilMs <= nowMs;
}

// ---- the list's words and pages -------------------------------------------------------------------------------------
/**
 * A visitor's search words as the list reads them: trimmed, on one line, at most 64 characters. `mint` is the words
 * when they are one whole token address (the list then also finds a token it has not read yet, and can say the index
 * does not hold it); otherwise the words are matched inside names and tickers, without case. Empty: no search.
 */
export function searchWords(q: unknown): { words: string; mint: string | null } {
  const words = typeof q === "string" ? Array.from(q.replace(/\s+/g, " ").trim()).slice(0, 64).join("").trim() : "";
  return { words, mint: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(words) && isAddress(words) ? words : null };
}

/**
 * The first row a page reads. A `from` inside the list is kept. One past the end (a list that grew shorter, an
 * address typed by hand) reads the last page: the last `batch` rows, so the page ends at the list's end. A `from`
 * that is not a whole number of 0 or more reads the top.
 */
export function fromInside(from: number, total: number, batch: number): number {
  if (!Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(total) || total <= 0) return 0;
  return from < total ? from : Math.max(0, total - Math.max(1, batch));
}

/** The filter as the list's statements take it: null for every verdict. A word that is no filter reads as all. */
export const verdictParam = (show: IndexFilter): Verdict | null => (show !== "all" && (VERDICTS as readonly string[]).includes(show) ? show : null);

// ---- addresses a visitor may be sent to -----------------------------------------------------------------------------
/** An https address with a host and no credentials, as a link's target. Anything else is null: no link. */
export function httpsLink(u: unknown): string | null {
  if (typeof u !== "string" || u.length > 2_000) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && url.hostname.includes(".") && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}
/** A coin's page on pump.fun, for a coin Jupiter's list says launched there. Null for any other token. */
export const pumpPage = (mint: string, launchpad: string | null | undefined): string | null => (launchpad === PUMP_FUN && isAddress(mint) ? `https://pump.fun/coin/${mint}` : null);
/** A repository's page on GitHub from its address, when it is one: https, github.com, an owner and at most a name. */
export function githubPage(u: unknown): string | null {
  const link = httpsLink(u);
  if (!link) return null;
  const url = new URL(link);
  return url.hostname === "github.com" && /^\/[A-Za-z0-9-]{1,39}(\/[A-Za-z0-9._-]{1,100})?\/?$/.test(url.pathname) ? `https://github.com${url.pathname.replace(/\/$/, "")}` : null;
}
