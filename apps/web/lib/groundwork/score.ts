// The builder index's scoring rules, in one place. Five criteria, each from 0 to 100, and the token's score is their
// weighted mean. Pure: no clock (the caller gives `now`), no network, no database, and no import but types, so the
// reader, the site's reads, the demo seed and the tests all run the same arithmetic.
//
// A check is a fact, never a sentence: which check, how it reads (good, bad, neutral) and the figures its sentence is
// built from. The words are in lib/copy/groundwork.ts, keyed by the check's id.
//
// What a rule here may and may not say: it counts what public sources show (commits, releases, a licence, a page that
// answers, two switches of the token and how much of the supply ten wallets hold). It says nothing about anyone's intent, and
// nothing about a price: no market figure reaches this file (types.ts, Market).
import type { Check, CheckId, Criterion, CriterionKey, Dev, Grades, Market, Site, Tone, TokenRow, Verdict } from "./types";

/**
 * The version of the rules below. The reader keeps it in gw_meta and rescores every row once when the stored value
 * differs, so a change of rule never leaves old scores in the list. Raise it with any change to the arithmetic.
 */
export const RULES_VERSION = 1;

/** What each criterion counts for in the score. They sum to 100 (test/groundwork-score.test.ts). */
export const WEIGHTS = { dev: 30, upkeep: 20, tech: 15, site: 15, safety: 20 } as const satisfies Record<CriterionKey, number>;

/** Code whose link to the token is not confirmed (lib/groundwork/reader-rules.ts, confirmedBy) counts for three quarters. */
export const UNCONFIRMED_FACTOR = 0.75;
/** A copy (fork) of another repository: its activity counts for this much, since most of it is somebody else's. */
export const FORK_FACTOR = 0.4;
/** A site that answers with one of these turns automated readers away. It is there, but its content was not checked. */
export const TURNED_AWAY_STATUS: readonly number[] = [401, 403, 429, 503];
export const TURNED_AWAY_SCORE = 40;
/**
 * Token settings (weight 20): the two switches, and the share of supply in the ten largest wallets. `top10` is a
 * ladder of [percent or less, points], read from the top: the first rung the share fits takes its points, and a
 * larger share, or one that was not read, takes none. The largest of each sum to 100.
 */
export const SAFETY_POINTS = { mintOff: 35, freezeOff: 30, top10: [[20, 35], [40, 22], [60, 10]] } as const;
/** The verdict rule's numbers: see `grade`. */
export const VERDICT_RULE = { activeScore: 70, activeCommits: 20, someScore: 45 } as const;

const DAY_MS = 864e5;
const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
const sum = (weeks: [number, number][]) => weeks.reduce((a, w) => a + w[1], 0);
/** An address a visitor may be sent to: https only. Anything else is left off the check. */
const httpsOnly = (u: string | null | undefined): string | undefined => (typeof u === "string" && /^https:\/\/[^\s]+$/i.test(u) ? u : undefined);
/** A site's host without "www.", or the text itself when it is not an address. */
function hostOf(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
}
function check(id: CheckId, tone: Tone, args: Check["args"], href?: string | null): Check {
  const link = httpsOnly(href);
  return link ? { id, tone, args, href: link } : { id, tone, args };
}
const criterion = (key: CriterionKey, score: number | null, checks: Check[]): Criterion => ({ key, weight: WEIGHTS[key], score: score === null ? null : clamp(score), checks });

/** Commits in the last 13 weeks. Null: no public code was read. */
export function commits90(dev: Dev | null): number | null {
  return dev && dev.weeks.length ? sum(dev.weeks.slice(-13)) : dev ? 0 : null;
}

// ---- active development, continually improved, real tech: all three from the repository -------------------------------
function devCriteria(dev: Dev | null, read: boolean, now: number): Criterion[] {
  if (!dev) {
    // Read and nothing found scores 0 on all three. Not read yet has no score, so the token has none either.
    const none = (key: CriterionKey) => criterion(key, read ? 0 : null, [read ? check("noCode", "bad", {}) : check("queued", "neutral", { what: "code" })]);
    return [none("dev"), none("upkeep"), none("tech")];
  }

  const more = dev.repos.length - 1;
  const c90 = sum(dev.weeks.slice(-13));
  const prior90 = sum(dev.weeks.slice(-26, -13));
  const pushDays = (now - Date.parse(dev.pushedAt)) / DAY_MS;
  const activeWeeks = dev.weeks.filter((w) => w[1] > 0).length;
  const ageDays = (now - Date.parse(dev.createdAt)) / DAY_MS;
  const contributors = dev.contributors ?? 0;
  const releases = dev.releases12m ?? 0;

  // Active development: commits on a curve that is full at 150 in 90 days (50), contributors up to ten (25), and how
  // lately code was pushed (25). A date that does not read adds nothing.
  let d = Math.min(1, Math.log10(1 + c90) / Math.log10(151)) * 50;
  d += Math.min(1, contributors / 10) * 25;
  d += pushDays <= 7 ? 25 : pushDays <= 30 ? 18 : pushDays <= 90 ? 8 : 0;
  if (dev.fork) d *= FORK_FACTOR;
  if (!dev.confirmed) d *= UNCONFIRMED_FACTOR;
  const devChecks = [
    check("commits90", c90 >= 20 ? "good" : c90 === 0 ? "bad" : "neutral", { n: c90 }, `${dev.url}/commits`),
    check("contributors", contributors >= 5 ? "good" : contributors <= 1 ? "bad" : "neutral", { n: dev.contributors }, `${dev.url}/graphs/contributors`),
    check("lastPush", pushDays <= 30 ? "good" : pushDays > 180 ? "bad" : "neutral", { at: dev.pushedAt }),
    check("original", dev.fork ? "bad" : "good", { fork: dev.fork }),
  ];

  // Continually improved: weeks with a commit out of the last 52 (60), releases up to six in 12 months (20), and
  // whether the last 90 days held up against the 90 before (20).
  let u = (activeWeeks / 52) * 60;
  u += Math.min(1, releases / 6) * 20;
  const ratio = prior90 > 0 ? c90 / prior90 : c90 > 0 ? 1 : 0;
  u += ratio >= 0.7 ? 20 : ratio >= 0.3 ? 10 : 0;
  if (dev.fork) u *= FORK_FACTOR;
  if (!dev.confirmed) u *= UNCONFIRMED_FACTOR;
  const upkeepChecks = [
    check("activeWeeks", activeWeeks >= 30 ? "good" : activeWeeks <= 6 ? "bad" : "neutral", { n: activeWeeks, of: 52 }),
    check("releases", releases >= 3 ? "good" : "neutral", { n: dev.releases12m }, `${dev.url}/releases`),
    check("reposRead", "neutral", { n: dev.repos.length }),
    check("trend", ratio >= 0.7 && c90 > 0 ? "good" : c90 === 0 ? "bad" : "neutral", { now: c90, before: prior90 }),
  ];

  // Real tech: a public repository (40), original work (20), a licence (10), age (15) and stars (15). A fork loses the
  // 20 here and is not scaled a second time.
  let t = 40;
  t += dev.fork ? 0 : 20;
  t += dev.license ? 10 : 0;
  t += ageDays >= 365 ? 15 : ageDays >= 90 ? 8 : 0;
  t += dev.stars >= 50 ? 15 : dev.stars >= 10 ? 8 : 0;
  if (!dev.confirmed) t *= UNCONFIRMED_FACTOR;
  const techChecks = [
    check("repository", "good", { repo: dev.repo, more }, dev.url),
    check("linkConfirmed", dev.confirmed ? "good" : "bad", { via: dev.source, confirmed: dev.confirmed }),
    check("licence", dev.license ? "good" : "neutral", { name: dev.license || null }),
    check("repoAge", ageDays >= 365 ? "good" : ageDays < 90 ? "bad" : "neutral", { at: dev.createdAt }),
    check("stars", dev.stars >= 50 ? "good" : "neutral", { n: dev.stars }),
  ];

  return [criterion("dev", d, devChecks), criterion("upkeep", u, upkeepChecks), criterion("tech", t, techChecks)];
}

// ---- real website -----------------------------------------------------------------------------------------------------
function siteCriterion(site: Site | null, read: boolean): Criterion {
  if (!read) return criterion("site", null, [check("queued", "neutral", { what: "site" })]);
  if (!site) return criterion("site", 0, [check("siteNone", "bad", {})]);
  const host = hostOf(site.url);
  if (!site.ok && site.status !== null && TURNED_AWAY_STATUS.includes(site.status))
    return criterion("site", TURNED_AWAY_SCORE, [check("siteTurnedAway", "neutral", { host, status: site.status }, site.url)]);
  if (!site.ok) return criterion("site", 0, [check("siteDown", "bad", { host, error: site.error, status: site.status }, site.url)]);

  const https = site.url.startsWith("https:");
  const text = site.textLen >= 1500 ? "full" : site.textLen >= 400 ? "little" : "none";
  const docs = Boolean(site.docsLink);
  const code = site.githubLinks.length > 0;
  let s = https ? 30 : 15;
  s += text === "full" ? 15 : text === "little" ? 8 : 0;
  s += docs ? 20 : 0;
  s += code ? 15 : 0;
  s += site.mentionsMint ? 20 : 0;
  return criterion("site", s, [
    check("siteReachable", https ? "good" : "neutral", { host, https }, site.url),
    check("siteText", text === "full" ? "good" : "neutral", { len: site.textLen, level: text }),
    check("siteDocs", docs ? "good" : "neutral", { linked: docs }, site.docsLink),
    check("siteCode", code ? "good" : "neutral", { linked: code }, site.githubLinks[0]),
    check("siteNamesMint", site.mentionsMint ? "good" : "neutral", { named: site.mentionsMint }),
  ]);
}

// ---- token settings ---------------------------------------------------------------------------------------------------
function safetyCriterion(m: Market | null): Criterion {
  if (!m) return criterion("safety", null, [check("queued", "neutral", { what: "token" })]);
  const top = m.topHoldersPct;
  let s = 0;
  s += m.mintDisabled === true ? SAFETY_POINTS.mintOff : 0;
  s += m.freezeDisabled === true ? SAFETY_POINTS.freezeOff : 0;
  s += top === null ? 0 : (SAFETY_POINTS.top10.find(([atMost]) => top <= atMost)?.[1] ?? 0);
  const [firstRung, , lastRung] = SAFETY_POINTS.top10;
  const switchTone = (off: boolean | null): Tone => (off === null ? "neutral" : off ? "good" : "bad");
  return criterion("safety", s, [
    check("mintOff", switchTone(m.mintDisabled), { off: m.mintDisabled }),
    check("freezeOff", switchTone(m.freezeDisabled), { off: m.freezeDisabled }),
    check("top10", top === null ? "neutral" : top <= firstRung[0] ? "good" : top > lastRung[0] ? "bad" : "neutral", { pct: top }),
    // Two facts that add nothing to the score, so they are neutral whatever they say.
    check("holders", "neutral", { n: m.holders }),
    check("verified", "neutral", { listed: m.verified }),
  ]);
}

/**
 * A token's grades from what the reader stored. The score is there only once all five criteria have one.
 *
 * The verdict, in order: not every criterion scored, `scanning`; no public code, `nocode`; no commit in the last 90
 * days, `thin`, whatever the rest adds up to; a score of 70 or more with 20 or more commits in 90 days, `active`; a
 * score of 45 or more, `some`; else `thin`.
 */
export function grade(t: Pick<TokenRow, "market" | "site" | "dev" | "linksAt" | "siteAt" | "devAt">, now: number): Grades {
  const devRead = t.devAt !== null;
  const criteria = [...devCriteria(t.dev, devRead, now), siteCriterion(t.site, t.siteAt !== null), safetyCriterion(t.market)];
  const complete = criteria.every((c) => c.score !== null);
  const score = complete ? Math.round(criteria.reduce((a, c) => a + (c.score as number) * c.weight, 0) / 100) : null;
  const c90 = devRead ? commits90(t.dev) : null;

  let verdict: Verdict = "scanning";
  if (score !== null) {
    if (!t.dev) verdict = "nocode";
    else if ((c90 ?? 0) === 0) verdict = "thin";
    else if (score >= VERDICT_RULE.activeScore && (c90 ?? 0) >= VERDICT_RULE.activeCommits) verdict = "active";
    else if (score >= VERDICT_RULE.someScore) verdict = "some";
    else verdict = "thin";
  }
  return { criteria, score, verdict, commits90: c90 };
}
