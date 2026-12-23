import { ago, host, int, money, plural } from "./format";
import type { Check, Criterion, Dev, Grades, Market, Site, TokenRow, Verdict } from "./types";

/*
 * The scoring rules, in one place. Each criterion is 0-100 and the overall
 * score is their weighted mean. Weights sum to 100.
 */
export const WEIGHTS = { dev: 30, upkeep: 20, tech: 15, site: 15, safety: 20 } as const;
console.assert(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) === 100, "weights must sum to 100");

/** Code that the project's own site does not confirm counts for three quarters. */
const UNCONFIRMED = 0.75;

export function letter(score: number | null): string {
  if (score === null) return "–";
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 50) return "C";
  if (score >= 30) return "D";
  return "F";
}

const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
const sum = (w: [number, number][]) => w.reduce((a, x) => a + x[1], 0);

export function commits90(dev: Dev | null): number | null {
  return dev && dev.weeks.length ? sum(dev.weeks.slice(-13)) : dev ? 0 : null;
}

function devCriteria(dev: Dev | null, scanned: boolean, now: number): Criterion[] {
  const none = (key: Criterion["key"], name: string, weight: number): Criterion => ({
    key,
    name,
    weight,
    score: scanned ? 0 : null,
    grade: scanned ? "F" : "–",
    checks: [
      scanned
        ? { label: "Public code", value: "None found on CoinGecko or the project's site", tone: "bad" }
        : { label: "Public code", value: "Queued for scanning", tone: "neutral" },
    ],
  });
  if (!dev)
    return [
      none("dev", "Active development", WEIGHTS.dev),
      none("upkeep", "Continually improved", WEIGHTS.upkeep),
      none("tech", "Real tech", WEIGHTS.tech),
    ];

  const more = dev.repos.length - 1;
  const c90 = sum(dev.weeks.slice(-13));
  const prior90 = sum(dev.weeks.slice(-26, -13));
  const pushedMs = Date.parse(dev.pushedAt);
  const pushDays = (now - pushedMs) / 864e5;
  const activeWeeks = dev.weeks.filter((w) => w[1] > 0).length;
  const ageDays = (now - Date.parse(dev.createdAt)) / 864e5;

  // Active development
  let d = Math.min(1, Math.log10(1 + c90) / Math.log10(151)) * 50;
  d += Math.min(1, (dev.contributors ?? 0) / 10) * 25;
  d += pushDays <= 7 ? 25 : pushDays <= 30 ? 18 : pushDays <= 90 ? 8 : 0;
  if (dev.fork) d *= 0.4;
  if (!dev.confirmed) d *= UNCONFIRMED;
  const devChecks: Check[] = [
    { label: "Commits, last 90 days", value: int(c90), tone: c90 >= 20 ? "good" : c90 === 0 ? "bad" : "neutral", href: `${dev.url}/commits` },
    {
      label: "Contributors, all time",
      value: dev.contributors === null ? "–" : int(dev.contributors),
      tone: (dev.contributors ?? 0) >= 5 ? "good" : (dev.contributors ?? 0) <= 1 ? "bad" : "neutral",
      href: `${dev.url}/graphs/contributors`,
    },
    { label: "Last push", value: ago(pushedMs, now), tone: pushDays <= 30 ? "good" : pushDays > 180 ? "bad" : "neutral" },
    { label: "Original work", value: dev.fork ? "No, a copy (fork) of another repository" : "Yes, not a fork", tone: dev.fork ? "bad" : "good" },
  ];

  // Continually improved
  let u = (activeWeeks / 52) * 60;
  u += Math.min(1, (dev.releases12m ?? 0) / 6) * 20;
  const ratio = prior90 > 0 ? c90 / prior90 : c90 > 0 ? 1 : 0;
  u += ratio >= 0.7 ? 20 : ratio >= 0.3 ? 10 : 0;
  if (dev.fork) u *= 0.4;
  if (!dev.confirmed) u *= UNCONFIRMED;
  const trend =
    prior90 === 0 && c90 === 0
      ? "No commits in either period"
      : prior90 === 0
        ? `${int(c90)} now, 0 in the 90 days before`
        : `${int(c90)} now, ${int(prior90)} in the 90 days before`;
  const upChecks: Check[] = [
    { label: "Weeks with commits, last 52", value: `${activeWeeks} of 52`, tone: activeWeeks >= 30 ? "good" : activeWeeks <= 6 ? "bad" : "neutral" },
    {
      label: "Releases, last 12 months",
      value: dev.releases12m === null ? "–" : int(dev.releases12m),
      tone: (dev.releases12m ?? 0) >= 3 ? "good" : "neutral",
      href: `${dev.url}/releases`,
    },
    { label: "Repositories read", value: more > 0 ? `${dev.repos.length}, added together` : "1", tone: "neutral" },
    { label: "Commit trend", value: trend, tone: ratio >= 0.7 && c90 > 0 ? "good" : c90 === 0 ? "bad" : "neutral" },
  ];

  // Real tech
  let t = 40;
  t += dev.fork ? 0 : 20;
  t += dev.license ? 10 : 0;
  t += ageDays >= 365 ? 15 : ageDays >= 90 ? 8 : 0;
  t += dev.stars >= 50 ? 15 : dev.stars >= 10 ? 8 : 0;
  if (!dev.confirmed) t *= UNCONFIRMED;
  const via = dev.source === "coingecko" ? "From CoinGecko" : "From its website";
  const techChecks: Check[] = [
    { label: "Public repository", value: more > 0 ? `${dev.repo} and ${more} more` : dev.repo, tone: "good", href: dev.url },
    {
      label: "Link to this token",
      value: dev.confirmed ? `${via}, confirmed by its site` : `${via}, not confirmed by its site`,
      tone: dev.confirmed ? "good" : "bad",
    },
    { label: "Licence", value: dev.license || "None stated", tone: dev.license ? "good" : "neutral" },
    { label: "Repository age", value: ago(Date.parse(dev.createdAt), now).replace(" ago", ""), tone: ageDays >= 365 ? "good" : ageDays < 90 ? "bad" : "neutral" },
    { label: "Stars", value: int(dev.stars), tone: dev.stars >= 50 ? "good" : "neutral" },
  ];

  const mk = (key: Criterion["key"], name: string, weight: number, s: number, checks: Check[]): Criterion => ({
    key,
    name,
    weight,
    score: clamp(s),
    grade: letter(clamp(s)),
    checks,
  });
  return [
    mk("dev", "Active development", WEIGHTS.dev, d, devChecks),
    mk("upkeep", "Continually improved", WEIGHTS.upkeep, u, upChecks),
    mk("tech", "Real tech", WEIGHTS.tech, t, techChecks),
  ];
}

function siteCriterion(site: Site | null, scanned: boolean): Criterion {
  const base = { key: "site" as const, name: "Real website", weight: WEIGHTS.site };
  if (!scanned)
    return { ...base, score: null, grade: "–", checks: [{ label: "Website", value: "Queued for scanning", tone: "neutral" }] };
  if (!site)
    return { ...base, score: 0, grade: "F", checks: [{ label: "Website", value: "None listed for this token", tone: "bad" }] };
  if (!site.ok && site.status !== null && [401, 403, 429, 503].includes(site.status))
    return {
      ...base,
      score: 40,
      grade: letter(40),
      checks: [
        {
          label: host(site.url),
          value: "Answers, but turns away automated readers, so its content was not checked",
          tone: "neutral",
          href: site.url,
        },
      ],
    };
  if (!site.ok)
    return {
      ...base,
      score: 0,
      grade: "F",
      checks: [{ label: host(site.url), value: site.error || "Could not be reached", tone: "bad", href: site.url }],
    };
  const https = site.url.startsWith("https:");
  let s = https ? 30 : 15;
  s += site.textLen >= 1500 ? 15 : site.textLen >= 400 ? 8 : 0;
  s += site.docsLink ? 20 : 0;
  s += site.githubLinks.length ? 15 : 0;
  s += site.mentionsMint ? 20 : 0;
  const checks: Check[] = [
    { label: "Reachable", value: `${host(site.url)}${https ? ", over HTTPS" : ", without HTTPS"}`, tone: https ? "good" : "neutral", href: site.url },
    {
      label: "Written content",
      value: site.textLen >= 1500 ? "A full page of text" : site.textLen >= 400 ? "A little text" : "Almost none in the page source",
      tone: site.textLen >= 1500 ? "good" : "neutral",
    },
    { label: "Documentation", value: site.docsLink ? "Linked" : "No link found", tone: site.docsLink ? "good" : "neutral", href: site.docsLink || undefined },
    { label: "Links to its code", value: site.githubLinks.length ? "Yes" : "No link found", tone: site.githubLinks.length ? "good" : "neutral", href: site.githubLinks[0] },
    { label: "Names this token's address", value: site.mentionsMint ? "Yes" : "Not in the page source", tone: site.mentionsMint ? "good" : "neutral" },
  ];
  return { ...base, score: clamp(s), grade: letter(clamp(s)), checks };
}

function safetyCriterion(m: Market | null): Criterion {
  const base = { key: "safety" as const, name: "Token safety", weight: WEIGHTS.safety };
  if (!m) return { ...base, score: null, grade: "–", checks: [{ label: "Token", value: "Queued for scanning", tone: "neutral" }] };
  let s = 0;
  s += m.mintDisabled ? 30 : 0;
  s += m.freezeDisabled ? 25 : 0;
  const top = m.topHoldersPct;
  s += top === null ? 0 : top <= 20 ? 25 : top <= 40 ? 15 : top <= 60 ? 5 : 0;
  const liq = m.liquidity ?? 0;
  s += liq >= 250_000 ? 20 : liq >= 50_000 ? 12 : liq >= 10_000 ? 5 : 0;
  const yn = (v: boolean | null, good: string, bad: string): Pick<Check, "value" | "tone"> =>
    v === null ? { value: "–", tone: "neutral" } : v ? { value: good, tone: "good" } : { value: bad, tone: "bad" };
  const checks: Check[] = [
    { label: "New tokens can be minted", ...yn(m.mintDisabled, "No, minting is switched off", "Yes, the creator can still mint") },
    { label: "Accounts can be frozen", ...yn(m.freezeDisabled, "No, freezing is switched off", "Yes, the creator can freeze holders") },
    {
      label: "Held by the top 10 wallets",
      value: top === null ? "–" : `${top.toFixed(1)}%`,
      tone: top === null ? "neutral" : top <= 20 ? "good" : top > 60 ? "bad" : "neutral",
    },
    { label: "Liquidity", value: money(m.liquidity), tone: liq >= 250_000 ? "good" : liq < 10_000 ? "bad" : "neutral" },
    { label: "Holders", value: int(m.holders), tone: "neutral" },
  ];
  return { ...base, score: clamp(s), grade: letter(clamp(s)), checks };
}

export function grade(t: Pick<TokenRow, "market" | "site" | "dev" | "links_at" | "site_at" | "dev_at">, now = Date.now()): Grades {
  const devScanned = t.dev_at !== null;
  const siteScanned = t.site_at !== null;
  const criteria = [...devCriteria(t.dev, devScanned, now), siteCriterion(t.site, siteScanned), safetyCriterion(t.market)];
  const complete = criteria.every((c) => c.score !== null);
  const score = complete ? Math.round(criteria.reduce((a, c) => a + (c.score as number) * c.weight, 0) / 100) : null;
  const c90 = devScanned ? commits90(t.dev) : null;

  let verdict: Verdict = "scanning";
  let finding = "Still scanning. Grades appear as each source is read.";
  if (score !== null) {
    if (!t.dev) {
      verdict = "nocode";
      finding = "No public code was found for this token, so there is nothing to show that a product is being built.";
    } else {
      const pushed = ago(Date.parse(t.dev.pushedAt), now);
      const who = t.dev.contributors ? ` from ${plural(t.dev.contributors, "contributor")} in all` : "";
      const base = `${plural(c90 ?? 0, "commit")} in the last 90 days${who}; last push ${pushed}.`;
      // A verdict of building needs commits, whatever the other grades add up to.
      if ((c90 ?? 0) === 0) {
        verdict = "thin";
        finding = `Code exists, but nothing was committed in the last 90 days; last push ${pushed}.`;
      } else if (score >= 70 && (c90 ?? 0) >= 20) {
        verdict = "active";
        finding = base;
      } else if (score >= 45) {
        verdict = "some";
        finding = base;
      } else {
        verdict = "thin";
        finding = base;
      }
      if (!t.dev.confirmed) finding += " The link to this code is not confirmed by the project's site.";
    }
  }
  return { criteria, score, verdict, finding, commits90: c90 };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  active: "Actively built",
  some: "Some building",
  thin: "Stalled or thin",
  nocode: "No code found",
  scanning: "Scanning",
};
