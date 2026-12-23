// The pulse index's scoring rules, in one place. Five parts, each from 0 to 100, and a coin's score is their weighted
// mean. Pure: no clock (the caller gives `now`), no network, no database, and no import but types and the pure rules
// of reader-rules.ts, so the reader, the site's reads, the demo seed and the tests all run the same arithmetic.
//
// A check is a fact, never a sentence: which check, how it reads (good, bad, neutral) and the figures its sentence is
// built from. The words are in lib/copy/groundwork.ts, keyed by the check's id.
//
// What a rule here may and may not say: it counts signs that people are still behind a coin (links to its community,
// wallets that hold it or traded it, its age, a website that answers) and four facts of the token. It says nothing
// about anyone's intent or about what a coin will do, and nothing about a price: the market fact carries figures now
// (types.ts, MarketFigures), and no rule here reads one, nor the launch, nor what known wallets bought.
import { bornOf, codeTied, ownSite, sameSite, socialsOf, uncounted, wholeHost } from "./reader-rules";
import { PUMP_FUN, type Check, type CheckId, type Criterion, type CriterionKey, type Dev, type Grades, type LaunchedOn, type Market, type Site, type Tone, type TokenRow, type Verdict } from "./types";

/**
 * The version of the rules below. The reader keeps it in gw_meta and rescores every row once when the stored value
 * differs, so a change of rule never leaves old scores in the list. Raise it with any change to the arithmetic, or to
 * what a figure it reads means. 3: a creator's wallet the list names and gives no share for holds 0% (sources.ts).
 */
export const RULES_VERSION = 3;

/** What each part counts for in the score. They sum to 100 (test/groundwork-score.test.ts). */
export const WEIGHTS = { community: 25, staying: 25, site: 20, creator: 15, settings: 15 } as const satisfies Record<CriterionKey, number>;

// A ladder is a list of [limit, points], read from the top: the first rung that fits gives its points, and past the
// last rung there are none. "At least" ladders run down from the largest figure, "at most" ladders up from the smallest.
type Ladder = readonly (readonly [number, number])[];

/** Community: an X profile or community, a Telegram or Discord, and at least this many wallets that hold it. */
export const COMMUNITY_POINTS = { x: 35, chat: 15, holders: [[10_000, 50], [3_000, 38], [1_000, 25], [300, 12]] } as const;
/** Staying power: at least this many days since it graduated (else since its first pool), and wallets that traded in 24 hours. */
export const STAYING_POINTS = { ageDays: [[365, 50], [180, 38], [90, 25], [30, 12]], traders: [[200, 50], [50, 38], [15, 25], [5, 12]] } as const;
/** Own website: it answers (over https, or without), its text, the coin's address on it, a link to public code, and commits there. */
export const SITE_POINTS = { https: 40, http: 20, textFull: 15, textLittle: 8, namesMint: 25, code: 8, commits: 12 } as const;
/** Characters of text in the page source that count as a full page, and as a little. */
export const SITE_TEXT = { full: 1_500, little: 400 } as const;
/**
 * A site that answers with one of these turns automated readers away. It is there, but its content was not checked. A 503
 * is not one: it is what a host answers for a site that is switched off or paused, so it reads as the error it is.
 */
export const TURNED_AWAY_STATUS: readonly number[] = [401, 403, 429];
export const TURNED_AWAY_SCORE = 40;
/** The creator's wallet: at most this many coins launched, and at most this percent of the supply still in it. */
export const CREATOR_POINTS = { coins: [[1, 60], [3, 45], [10, 25], [50, 10]], coinsUnknown: 30, share: [[1, 40], [5, 25], [10, 10]], shareUnknown: 25 } as const;
/** Token settings: the two switches, and at most this percent of the supply in the ten largest wallets. */
export const SETTINGS_POINTS = { mintOff: 20, freezeOff: 20, top10: [[20, 60], [30, 42], [45, 20]] } as const;
/** The verdict goes by the score alone: see `grade`. */
export const VERDICT_RULE = { activeScore: 70, someScore: 45 } as const;

const DAY_MS = 864e5;
const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
const atLeast = (ladder: Ladder, v: number | null): number => (v === null ? 0 : (ladder.find(([least]) => v >= least)?.[1] ?? 0));
const atMost = (ladder: Ladder, v: number): number => ladder.find(([most]) => v <= most)?.[1] ?? 0;
/** The tone of a ladder's points: its two upper rungs read good, its lowest and nothing at all bad. */
const rungTone = (ladder: Ladder, points: number): Tone => (points >= ladder[1][1] ? "good" : points === 0 ? "bad" : "neutral");
/** An address a visitor may be sent to: https only. Anything else is left off the check. */
const httpsOnly = (u: string | null | undefined): string | undefined => (typeof u === "string" && /^https:\/\/[^\s]+$/i.test(u) ? u : undefined);
function check(id: CheckId, tone: Tone, args: Check["args"], href?: string | null): Check {
  const link = httpsOnly(href);
  return link ? { id, tone, args, href: link } : { id, tone, args };
}
const criterion = (key: CriterionKey, score: number | null, checks: Check[]): Criterion => ({ key, weight: WEIGHTS[key], score: score === null ? null : clamp(score), checks });
const queued = (key: CriterionKey, what: "token" | "site" | "code", more: Check[] = []) => criterion(key, null, [...more, check("queued", "neutral", { what })]);

/** Commits in the last 13 weeks. Null: no public code was read, or none that counts. */
export function commits90(dev: Dev | null): number | null {
  return dev ? dev.weeks.slice(-13).reduce((a, w) => a + w[1], 0) : null;
}

// ---- community --------------------------------------------------------------------------------------------------------
function communityOf(m: Market): Criterion {
  const { x, telegram, discord } = socialsOf(m);
  const page = x?.kind === "profile" || x?.kind === "community";
  const wallets = atLeast(COMMUNITY_POINTS.holders, m.holders);
  const other = uncounted(m);
  return criterion("community", (page ? COMMUNITY_POINTS.x : 0) + (telegram || discord ? COMMUNITY_POINTS.chat : 0) + wallets, [
    check("xLink", page ? "good" : "bad", { kind: x?.kind ?? null, ...(other.x ? { other: true } : {}) }, x?.href),
    check("chat", telegram || discord ? "good" : "neutral", { telegram: telegram !== null, discord: discord !== null, ...(other.chat ? { other: true } : {}) },
      // With both there is no one page to lead to: the report lists the two links apart.
      telegram && discord ? null : telegram ?? discord),
    check("holders", m.holders === null ? "neutral" : rungTone(COMMUNITY_POINTS.holders, wallets), { n: m.holders }),
  ]);
}

// ---- staying power ----------------------------------------------------------------------------------------------------
function stayingOf(m: Market, now: number): Criterion {
  const born = bornOf(m);
  const days = born ? (now - Date.parse(born.at)) / DAY_MS : Number.NaN;
  const age = atLeast(STAYING_POINTS.ageDays, Number.isFinite(days) ? days : null);
  const traders = atLeast(STAYING_POINTS.traders, m.traders24h);
  return criterion("staying", age + traders, [
    check("age", Number.isFinite(days) ? rungTone(STAYING_POINTS.ageDays, age) : "neutral", { at: born?.at ?? null, from: born?.from ?? null }),
    check("traders", m.traders24h === null ? "neutral" : rungTone(STAYING_POINTS.traders, traders), { n: m.traders24h }),
  ]);
}

// ---- own website, and the code it links to ----------------------------------------------------------------------------
/** The code that counts for a coin: its own site links to some, it was read, and something ties it to the coin (codeTied). */
const codeOf = (m: Market | null, site: Site | null, dev: Dev | null): Dev | null => (m && dev && site && site.githubLinks.length > 0 && codeTied(dev, site, m) ? dev : null);
function siteOf(m: Market, site: Site | null, siteRead: boolean, dev: Dev | null, devRead: boolean): Criterion {
  if (!siteRead) return queued("site", "site");
  if (!m.website) return criterion("site", 0, [check("siteNone", "bad", {})]);
  if (!ownSite(m.website)) return criterion("site", 0, [check("siteNotOwn", "bad", { host: wholeHost(m.website) })]);
  // The list names a site of its own and none was read (the list changed since): it is read next.
  if (!site) return queued("site", "site");
  const host = wholeHost(site.url) ?? site.url;
  if (!site.ok && site.status !== null && TURNED_AWAY_STATUS.includes(site.status))
    return criterion("site", TURNED_AWAY_SCORE, [check("siteTurnedAway", "neutral", { host, status: site.status }, site.url)]);
  if (!site.ok) return criterion("site", 0, [check("siteDown", "bad", { host, error: site.error, status: site.status }, site.url)]);
  // An address of its own that only leads on to somebody else's page.
  if (!ownSite(site.url)) return criterion("site", 0, [check("siteNotOwn", "bad", { host })]);

  if (site.parked) return criterion("site", 0, [check("siteParked", "bad", { host }, site.url)]);
  // A row an older reader wrote does not say whether the page names the coin, and then nothing is said of it.
  const named = site.mentionsMint || site.namesCoin !== false;
  // The link leads on to somebody else's host, as an expired name often does. A real move names the coin where it arrives.
  if (!named && wholeHost(m.website) !== host && !sameSite(m.website, site.url)) return criterion("site", 0, [check("siteLeadsOn", "bad", { host }, site.url)]);

  const https = site.url.startsWith("https:");
  const text = site.textLen >= SITE_TEXT.full ? "full" : site.textLen >= SITE_TEXT.little ? "little" : "none";
  const linked = site.githubLinks.length > 0;
  const code = codeOf(m, site, dev);
  const c90 = commits90(code);
  const checks = [
    check("siteReachable", https && named ? "good" : "neutral", { host, https, ...(named ? {} : { named }) }, site.url),
    check("siteText", text === "full" ? "good" : "neutral", { len: site.textLen, level: text }),
    check("siteNamesMint", site.mentionsMint ? "good" : "neutral", { named: site.mentionsMint }),
  ];
  // Code is looked for only where the site links to some, so only such a coin waits for GitHub.
  if (linked && !devRead) return queued("site", "code", checks);
  let s: number = https ? SITE_POINTS.https : SITE_POINTS.http;
  s += text === "full" ? SITE_POINTS.textFull : text === "little" ? SITE_POINTS.textLittle : 0;
  s += site.mentionsMint ? SITE_POINTS.namesMint : 0;
  s += c90 !== null ? SITE_POINTS.code : 0;
  s += c90 ? SITE_POINTS.commits : 0;
  const found = linked && dev !== null;
  checks.push(check("siteCode", code ? "good" : "neutral", { linked, found, ...(found && !code ? { tied: false } : {}) }, found ? dev.url : null));
  if (code) checks.push(check("commits90", c90 ? "good" : "neutral", { n: c90 }, `${code.url}/commits`));
  // A fact beside the score: one of the ways code is tied to a coin, which adds no points of its own.
  if (found) checks.push(check("linkConfirmed", "neutral", { confirmed: dev.confirmed }));
  return criterion("site", s, checks);
}

// ---- the creator's wallet ---------------------------------------------------------------------------------------------
function creatorOf(m: Market): Criterion {
  const coins = m.creatorCoins === null ? CREATOR_POINTS.coinsUnknown : atMost(CREATOR_POINTS.coins, m.creatorCoins);
  const share = m.creatorPct === null ? CREATOR_POINTS.shareUnknown : atMost(CREATOR_POINTS.share, m.creatorPct);
  return criterion("creator", coins + share, [
    check("creatorCoins", m.creatorCoins === null ? "neutral" : rungTone(CREATOR_POINTS.coins, coins), { n: m.creatorCoins }),
    check("creatorShare", m.creatorPct === null ? "neutral" : rungTone(CREATOR_POINTS.share, share), { pct: m.creatorPct }),
  ]);
}

/** Where Jupiter's list says a token launched. A list that names no launchpad says nothing of where, so that is not a "no". */
export const launchedOn = (m: Pick<Market, "launchpad">): LaunchedOn => (m.launchpad === PUMP_FUN ? "pump" : m.launchpad ? "other" : "unknown");

// ---- token settings ---------------------------------------------------------------------------------------------------
function settingsOf(m: Market): Criterion {
  const top = m.topHoldersPct === null ? 0 : atMost(SETTINGS_POINTS.top10, m.topHoldersPct);
  const switchTone = (off: boolean | null): Tone => (off === null ? "neutral" : off ? "good" : "bad");
  return criterion("settings", (m.mintDisabled === true ? SETTINGS_POINTS.mintOff : 0) + (m.freezeDisabled === true ? SETTINGS_POINTS.freezeOff : 0) + top, [
    check("mintOff", switchTone(m.mintDisabled), { off: m.mintDisabled }),
    check("freezeOff", switchTone(m.freezeDisabled), { off: m.freezeDisabled }),
    check("top10", m.topHoldersPct === null ? "neutral" : rungTone(SETTINGS_POINTS.top10, top), { pct: m.topHoldersPct }),
    // Two facts that add nothing to the score, so they are neutral whatever they say.
    check("verified", "neutral", { listed: m.verified }),
    check("launchedOn", "neutral", { on: launchedOn(m) }),
  ]);
}

/**
 * A coin's grades from what the reader stored. The score is there only once all five parts have one: the list was read
 * for the coin, its website was, and its code too when that website links to some.
 *
 * The verdict goes by the score alone: 70 or more, `active`; 45 or more, `some`; else `thin`; `scanning` with no score.
 */
export function grade(t: Pick<TokenRow, "market" | "site" | "dev" | "siteAt" | "devAt">, now: number): Grades {
  const m = t.market;
  const criteria = m
    ? [communityOf(m), stayingOf(m, now), siteOf(m, t.site, t.siteAt !== null, t.dev, t.devAt !== null), creatorOf(m), settingsOf(m)]
    : (["community", "staying", "site", "creator", "settings"] as const).map((key) => queued(key, "token"));
  const complete = criteria.every((c) => c.score !== null);
  const score = complete ? Math.round(criteria.reduce((a, c) => a + (c.score as number) * c.weight, 0) / 100) : null;
  const verdict: Verdict = score === null ? "scanning" : score >= VERDICT_RULE.activeScore ? "active" : score >= VERDICT_RULE.someScore ? "some" : "thin";
  return { criteria, score, verdict, commits90: commits90(codeOf(m, t.site, t.dev)) };
}
