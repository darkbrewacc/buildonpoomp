// The builder index's scoring rules (lib/groundwork/score.ts) and their words (lib/copy/groundwork.ts): the weights,
// the arithmetic of each criterion, the two factors, the rule for a site that turns readers away, the token settings
// rule, every edge of the verdict rule, and that each check the rules can make has a label and a sentence in the deck.
// Pure: no database, no network, and the time is a fixed number.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FORK_FACTOR, RULES_VERSION, SAFETY_POINTS, TURNED_AWAY_SCORE, TURNED_AWAY_STATUS, UNCONFIRMED_FACTOR, VERDICT_RULE, WEIGHTS, commits90, grade,
} from "../lib/groundwork/score";
import { CRITERIA, VERDICTS, type Check, type CheckId, type CriterionKey, type Dev, type Grades, type Market, type Site, type TokenRow } from "../lib/groundwork/types";
import { ABOUT, ALL, CHECKS, CRITERIA_COPY, FILTER_LABELS, FINDING, LIST, LOOKUP, NOT_READ, SCORE, SITE_ERRORS, VERDICT_LABELS, VERDICT_SPOKEN, checkLine, finding, siteError } from "../lib/copy/groundwork";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const DAY = 864e5;
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();
const READ_AT = daysAgo(0.01);

/** 52 weeks of commits, oldest first: `older` weeks of one commit at the start of the year, then the last 26 as given. */
function weeks(last13: number[], prior13: number[] = new Array(13).fill(0), olderActive = 0): [number, number][] {
  assert.equal(last13.length, 13);
  assert.equal(prior13.length, 13);
  const older = Array.from({ length: 26 }, (_, i) => (i < olderActive ? 1 : 0));
  const start = Math.floor(NOW / 1000) - 52 * 7 * 86400;
  return [...older, ...prior13, ...last13].map((n, i) => [start + i * 7 * 86400, n]);
}
/** `total` commits over the last 13 weeks, as evenly as they go. */
const spread = (total: number) => Array.from({ length: 13 }, (_, i) => Math.floor(total / 13) + (i < total % 13 ? 1 : 0));
const EVERY_WEEK = weeks(new Array(13).fill(1), new Array(13).fill(1), 26);

const market = (over: Partial<Market> = {}): Market => ({
  symbol: "SMP", name: "sample token", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 4821,
  firstPoolAt: daysAgo(400), mintDisabled: true, freezeDisabled: true, topHoldersPct: 12.5, ...over,
});
const site = (over: Partial<Site> = {}): Site => ({
  url: "https://sample.example/", ok: true, status: 200, textLen: 4000, githubLinks: ["https://github.com/sample-org/sample-repo"],
  docsLink: "https://docs.sample.example/", mentionsMint: true, error: null, ...over,
});
/** A repository that scores full marks on real tech and on continually improved, with 13 commits in the last 90 days. */
const dev = (over: Partial<Dev> = {}): Dev => ({
  repo: "sample-org/sample-repo", url: "https://github.com/sample-org/sample-repo", source: "website", fork: false, license: "MIT",
  createdAt: daysAgo(800), pushedAt: daysAgo(1), stars: 50, weeks: EVERY_WEEK, contributors: 10, releases12m: 6,
  repos: ["sample-org/sample-repo"], homepage: "https://sample.example", confirmed: true, ...over,
});
type Row = Pick<TokenRow, "market" | "site" | "dev" | "linksAt" | "siteAt" | "devAt">;
const row = (over: Partial<Row> = {}): Row => ({ market: market(), site: site(), dev: dev(), linksAt: READ_AT, siteAt: READ_AT, devAt: READ_AT, ...over });

const part = (g: Grades, key: CriterionKey) => {
  const found = g.criteria.find((c) => c.key === key);
  assert.ok(found, `no ${key} criterion`);
  return found;
};
const scoreOf = (g: Grades, key: CriterionKey) => part(g, key).score;
const checkOf = (g: Grades, id: CheckId): Check => {
  const found = g.criteria.flatMap((c) => c.checks).find((c) => c.id === id);
  assert.ok(found, `no ${id} check`);
  return found;
};

// ---- the weights and the shape ----------------------------------------------------------------------------------------
test("the weights are 30, 20, 15, 15 and 20, sum to 100, and the rules are version 1", () => {
  assert.deepEqual(WEIGHTS, { dev: 30, upkeep: 20, tech: 15, site: 15, safety: 20 });
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0), 100);
  assert.equal(RULES_VERSION, 1);
  assert.equal(UNCONFIRMED_FACTOR, 0.75);
  assert.equal(FORK_FACTOR, 0.4);
  assert.deepEqual(VERDICT_RULE, { activeScore: 70, activeCommits: 20, someScore: 45 });
});

test("a grade has the five criteria in the contract's order, each with its weight, and no letter grade", () => {
  const g = grade(row(), NOW);
  assert.deepEqual(g.criteria.map((c) => c.key), [...CRITERIA]);
  for (const c of g.criteria) {
    assert.equal(c.weight, WEIGHTS[c.key]);
    assert.deepEqual(Object.keys(c).sort(), ["checks", "key", "score", "weight"]);
  }
  assert.deepEqual(Object.keys(g).sort(), ["commits90", "criteria", "score", "verdict"]);
  assert.ok(VERDICTS.includes(g.verdict));
});

test("the score is the weighted mean of the five, rounded", () => {
  const g = grade(row({ site: site({ docsLink: null, mentionsMint: false }), market: market({ topHoldersPct: 33 }) }), NOW);
  const parts = Object.fromEntries(g.criteria.map((c) => [c.key, c.score])) as Record<CriterionKey, number>;
  assert.deepEqual(parts, { dev: 76, upkeep: 100, tech: 100, site: 60, safety: 87 });
  assert.equal(g.score, Math.round((76 * 30 + 100 * 20 + 100 * 15 + 60 * 15 + 87 * 20) / 100));
  assert.equal(g.score, 84);
});

// ---- the repository's three criteria ----------------------------------------------------------------------------------
test("active development: commits on a curve full at 150, contributors up to ten, and how lately code was pushed", () => {
  // 13 commits: log10(14) / log10(151) of 50 is 26.3; ten contributors 25; pushed yesterday 25
  assert.equal(scoreOf(grade(row(), NOW), "dev"), 76);
  assert.equal(scoreOf(grade(row({ dev: dev({ weeks: weeks(spread(150)) }) }), NOW), "dev"), 100);
  assert.equal(scoreOf(grade(row({ dev: dev({ weeks: weeks(spread(5000)) }) }), NOW), "dev"), 100, "never over 100");
  assert.equal(scoreOf(grade(row({ dev: dev({ contributors: 5 }) }), NOW), "dev"), 64, "five contributors: 12.5 of 25");
  assert.equal(scoreOf(grade(row({ dev: dev({ contributors: null }) }), NOW), "dev"), 51, "contributors not read add nothing");
  for (const [days, points] of [[7, 25], [8, 18], [30, 18], [31, 8], [90, 8], [91, 0]] as const)
    assert.equal(scoreOf(grade(row({ dev: dev({ pushedAt: daysAgo(days) }) }), NOW), "dev"), Math.round(26.3 + 25 + points), `pushed ${days} days ago`);
  assert.equal(scoreOf(grade(row({ dev: dev({ pushedAt: "not a date" }) }), NOW), "dev"), 51, "a date that does not read adds nothing");
});

test("continually improved: weeks with commits, releases, and the last 90 days against the 90 before", () => {
  assert.equal(scoreOf(grade(row(), NOW), "upkeep"), 100);
  assert.equal(scoreOf(grade(row({ dev: dev({ releases12m: 3 }) }), NOW), "upkeep"), 90);
  assert.equal(scoreOf(grade(row({ dev: dev({ releases12m: null }) }), NOW), "upkeep"), 80);
  // 13 active weeks of 52 is 15; six releases 20; then the trend
  const trend = (now: number, before: number) => scoreOf(grade(row({ dev: dev({ weeks: weeks(spread(now), spread(before)) }) }), NOW), "upkeep");
  assert.equal(trend(13, 0), 15 + 20 + 20, "commits now and none before counts as holding up");
  assert.equal(trend(70, 100), Math.round((26 / 52) * 60) + 20 + 20, "0.7 of the 90 days before");
  assert.equal(trend(69, 100), Math.round((26 / 52) * 60) + 20 + 10);
  assert.equal(trend(30, 100), Math.round((26 / 52) * 60) + 20 + 10, "0.3 of the 90 days before");
  assert.equal(trend(29, 100), Math.round((26 / 52) * 60) + 20 + 0);
  assert.equal(scoreOf(grade(row({ dev: dev({ weeks: weeks(spread(0)) }) }), NOW), "upkeep"), 20, "no commits at all: the releases alone");
});

test("real tech: a public repository, original work, a licence, age and stars", () => {
  assert.equal(scoreOf(grade(row(), NOW), "tech"), 100);
  assert.equal(scoreOf(grade(row({ dev: dev({ license: null }) }), NOW), "tech"), 90);
  for (const [days, points] of [[365, 15], [364, 8], [90, 8], [89, 0]] as const) assert.equal(scoreOf(grade(row({ dev: dev({ createdAt: daysAgo(days) }) }), NOW), "tech"), 85 + points, `${days} days old`);
  for (const [stars, points] of [[50, 15], [49, 8], [10, 8], [9, 0]] as const) assert.equal(scoreOf(grade(row({ dev: dev({ stars }) }), NOW), "tech"), 85 + points, `${stars} stars`);
  assert.equal(scoreOf(grade(row({ dev: dev({ license: null, stars: 0, createdAt: daysAgo(3) }) }), NOW), "tech"), 60);
});

test("both factors: an unconfirmed link counts for 0.75, a fork's activity for 0.4, and the two multiply", () => {
  const scores = (over: Partial<Dev>) => {
    const g = grade(row({ dev: dev(over) }), NOW);
    return [scoreOf(g, "dev"), scoreOf(g, "upkeep"), scoreOf(g, "tech")];
  };
  const raw = Math.min(1, Math.log10(14) / Math.log10(151)) * 50 + 25 + 25;
  assert.deepEqual(scores({}), [Math.round(raw), 100, 100]);
  assert.deepEqual(scores({ confirmed: false }), [Math.round(raw * 0.75), 75, 75]);
  // a fork loses real tech's 20 for original work and is not scaled there a second time
  assert.deepEqual(scores({ fork: true }), [Math.round(raw * 0.4), 40, 80]);
  assert.deepEqual(scores({ fork: true, confirmed: false }), [Math.round(raw * 0.4 * 0.75), 30, 60]);
  assert.deepEqual(scores({ confirmed: false }), [57, 75, 75]);
  assert.deepEqual(scores({ fork: true }), [31, 40, 80]);
  assert.deepEqual(scores({ fork: true, confirmed: false }), [23, 30, 60]);
  // the site and the token settings do not move with either
  const g = grade(row({ dev: dev({ fork: true, confirmed: false }) }), NOW);
  assert.deepEqual([scoreOf(g, "site"), scoreOf(g, "safety")], [100, 100]);
});

// ---- real website -----------------------------------------------------------------------------------------------------
test("real website: HTTPS, written content, documentation, a link to its code and the token's address", () => {
  const s = (over: Partial<Site>) => scoreOf(grade(row({ site: site(over) }), NOW), "site");
  assert.equal(s({}), 100);
  assert.equal(s({ url: "http://sample.example/" }), 85, "without HTTPS: 15 of 30");
  assert.equal(s({ textLen: 1499 }), 93);
  assert.equal(s({ textLen: 400 }), 93);
  assert.equal(s({ textLen: 399 }), 85);
  assert.equal(s({ docsLink: null }), 80);
  assert.equal(s({ githubLinks: [] }), 85);
  assert.equal(s({ mentionsMint: false }), 80);
  assert.equal(s({ textLen: 0, docsLink: null, githubLinks: [], mentionsMint: false }), 30);
  assert.equal(scoreOf(grade(row({ site: null }), NOW), "site"), 0, "read, and none listed");
  assert.deepEqual(part(grade(row({ site: null }), NOW), "site").checks, [{ id: "siteNone", tone: "bad", args: {} }]);
});

test("a site that answers 401, 403, 429 or 503 scores 40; any other failure scores 0", () => {
  assert.deepEqual([...TURNED_AWAY_STATUS], [401, 403, 429, 503]);
  assert.equal(TURNED_AWAY_SCORE, 40);
  for (const status of [401, 403, 429, 503]) {
    const c = part(grade(row({ site: site({ ok: false, status, error: "http", textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false }) }), NOW), "site");
    assert.equal(c.score, 40, `status ${status}`);
    assert.deepEqual(c.checks, [{ id: "siteTurnedAway", tone: "neutral", args: { host: "sample.example", status }, href: "https://sample.example/" }]);
  }
  for (const status of [400, 402, 404, 418, 500, 502, 504]) {
    const c = part(grade(row({ site: site({ ok: false, status, error: "http" }) }), NOW), "site");
    assert.equal(c.score, 0, `status ${status}`);
    assert.deepEqual(c.checks, [{ id: "siteDown", tone: "bad", args: { host: "sample.example", error: "http", status }, href: "https://sample.example/" }]);
  }
  const noAnswer = part(grade(row({ site: site({ ok: false, status: null, error: "timeout" }) }), NOW), "site");
  assert.equal(noAnswer.score, 0);
  assert.deepEqual(noAnswer.checks[0].args, { host: "sample.example", error: "timeout", status: null });
  // a page that was read is graded on what it holds, whatever its status says
  assert.equal(scoreOf(grade(row({ site: site({ ok: true, status: 403 }) }), NOW), "site"), 100);
});

// ---- token settings ---------------------------------------------------------------------------------------------------
test("token settings: nobody can mint more 35, nobody can freeze 30, and the ten largest wallets on a ladder of 35, 22, 10, 0", () => {
  assert.deepEqual(SAFETY_POINTS, { mintOff: 35, freezeOff: 30, top10: [[20, 35], [40, 22], [60, 10]] });
  const s = (over: Partial<Market>) => scoreOf(grade(row({ market: market(over) }), NOW), "safety");
  assert.equal(s({}), 100);
  assert.equal(s({ mintDisabled: false }), 65);
  assert.equal(s({ mintDisabled: null }), 65, "not said adds nothing");
  assert.equal(s({ freezeDisabled: false }), 70);
  assert.equal(s({ freezeDisabled: null }), 70);
  for (const [pct, points] of [[0, 35], [20, 35], [20.01, 22], [40, 22], [40.01, 10], [60, 10], [60.01, 0], [100, 0]] as const)
    assert.equal(s({ topHoldersPct: pct }), 65 + points, `the ten largest wallets hold ${pct}%`);
  assert.equal(s({ topHoldersPct: null }), 65, "not read adds nothing");
  assert.equal(s({ mintDisabled: false, freezeDisabled: false, topHoldersPct: 90 }), 0);
});

test("token settings: the wallets that hold it and Jupiter's list are neutral facts that add nothing, and no market figure is read", () => {
  const base = grade(row(), NOW);
  for (const over of [{ holders: 1 }, { holders: null }, { holders: 9_000_000 }, { verified: false }] as Partial<Market>[]) {
    const g = grade(row({ market: market(over) }), NOW);
    assert.equal(scoreOf(g, "safety"), scoreOf(base, "safety"));
    assert.equal(g.score, base.score);
    assert.equal(checkOf(g, "holders").tone, "neutral");
    assert.equal(checkOf(g, "verified").tone, "neutral");
  }
  assert.deepEqual(part(base, "safety").checks.map((c) => c.id), ["mintOff", "freezeOff", "top10", "holders", "verified"]);
  assert.deepEqual(checkOf(base, "top10"), { id: "top10", tone: "good", args: { pct: 12.5 } });
  assert.equal(checkOf(grade(row({ market: market({ topHoldersPct: 45 }) }), NOW), "top10").tone, "neutral");
  assert.equal(checkOf(grade(row({ market: market({ topHoldersPct: 61 }) }), NOW), "top10").tone, "bad");
  assert.deepEqual(checkOf(grade(row({ market: market({ mintDisabled: false }) }), NOW), "mintOff"), { id: "mintOff", tone: "bad", args: { off: false } });
  assert.deepEqual(checkOf(grade(row({ market: market({ freezeDisabled: null }) }), NOW), "freezeOff"), { id: "freezeOff", tone: "neutral", args: { off: null } });
  // a figure the index does not keep changes nothing even when a row still carries one
  const stray = { ...market(), liquidity: 5_000_000, mcap: 9_000_000_000 } as Market;
  assert.deepEqual(grade(row({ market: stray }), NOW), base);
  assert.doesNotMatch(JSON.stringify(base), /liquidity|mcap|price|volume/i);
});

// ---- the verdict ------------------------------------------------------------------------------------------------------
/** A row with exactly `commits` in the last 90 days whose score is exactly `target`, found by trying plain variations. */
function rowScoring(target: number, commits: number): Row {
  const sites: (Site | null)[] = [site(), site({ docsLink: null }), site({ mentionsMint: false, githubLinks: [] }), site({ textLen: 0, docsLink: null, githubLinks: [], mentionsMint: false }), site({ ok: false, status: 403, error: "http" }), null];
  const markets = [market(), market({ topHoldersPct: 30 }), market({ topHoldersPct: 50 }), market({ topHoldersPct: 70 }), market({ mintDisabled: false }), market({ mintDisabled: false, freezeDisabled: false, topHoldersPct: 70 })];
  for (const s of sites) for (const m of markets) for (const confirmed of [true, false]) for (const olderActive of [26, 13, 0]) for (const contributors of [10, 7, 4, 2, 0])
    for (const releases12m of [6, 3, 0]) for (const stars of [50, 10, 0]) for (const pushed of [1, 20, 60]) {
      const candidate = row({ site: s, market: m, dev: dev({ confirmed, contributors, releases12m, stars, pushedAt: daysAgo(pushed), weeks: weeks(spread(commits), spread(commits), olderActive) }) });
      if (grade(candidate, NOW).score === target) return candidate;
    }
  return assert.fail(`no sample row scores ${target} with ${commits} commits`);
}

test("the verdict's edges: 0 commits, 19 and 20 commits at a score of 70, and scores of 44 and 45", () => {
  const verdict = (target: number, commits: number) => {
    const g = grade(rowScoring(target, commits), NOW);
    assert.equal(g.score, target);
    assert.equal(g.commits90, commits);
    return g.verdict;
  };
  // no commit in 90 days is `thin`, whatever the rest adds up to
  const quiet = grade(row({ dev: dev({ weeks: weeks(spread(0), spread(0), 26) }) }), NOW);
  assert.ok((quiet.score as number) >= 70, `a quiet repository can still score ${quiet.score}`);
  assert.equal(quiet.commits90, 0);
  assert.equal(quiet.verdict, "thin");
  assert.equal(verdict(70, 0), "thin");
  assert.equal(verdict(45, 0), "thin");
  // `active` needs both: 70 or more, and 20 or more commits
  assert.equal(verdict(70, 20), "active");
  assert.equal(verdict(70, 19), "some");
  assert.equal(verdict(69, 20), "some");
  assert.equal(verdict(69, 19), "some");
  assert.equal(verdict(90, 19), "some");
  assert.equal(verdict(90, 20), "active");
  // `some` from 45
  assert.equal(verdict(45, 20), "some");
  assert.equal(verdict(45, 1), "some");
  assert.equal(verdict(44, 20), "thin");
  assert.equal(verdict(44, 1), "thin");
});

test("no public code: `nocode`, with the three code criteria at 0 and the score from the site and the token settings", () => {
  const g = grade(row({ dev: null }), NOW);
  assert.equal(g.verdict, "nocode");
  assert.equal(g.commits90, null);
  assert.deepEqual(g.criteria.map((c) => c.score), [0, 0, 0, 100, 100]);
  assert.equal(g.score, 35);
  for (const key of ["dev", "upkeep", "tech"] as const) assert.deepEqual(part(g, key).checks, [{ id: "noCode", tone: "bad", args: {} }]);
  // with nothing else either, it is still `nocode`, never `thin`
  const bare = grade(row({ dev: null, site: null, market: market({ mintDisabled: false, freezeDisabled: false, topHoldersPct: null }) }), NOW);
  assert.equal(bare.score, 0);
  assert.equal(bare.verdict, "nocode");
});

test("one source unread: `scanning`, no score, and the unread criterion says it is queued", () => {
  const unread: [Partial<Row>, CriterionKey[], string][] = [
    [{ dev: null, devAt: null }, ["dev", "upkeep", "tech"], "code"],
    [{ site: null, siteAt: null }, ["site"], "site"],
    [{ market: null }, ["safety"], "token"],
  ];
  for (const [over, keys, what] of unread) {
    const g = grade(row(over), NOW);
    assert.equal(g.verdict, "scanning", what);
    assert.equal(g.score, null, what);
    for (const c of g.criteria) {
      if (keys.includes(c.key)) {
        assert.equal(c.score, null);
        assert.deepEqual(c.checks, [{ id: "queued", tone: "neutral", args: { what } }]);
      } else assert.equal(typeof c.score, "number", `${c.key} is still scored while ${what} is unread`);
    }
  }
  const nothing = grade({ market: null, site: null, dev: null, linksAt: null, siteAt: null, devAt: null }, NOW);
  assert.deepEqual([nothing.verdict, nothing.score, nothing.commits90], ["scanning", null, null]);
  assert.equal(grade(row({ dev: null, devAt: null }), NOW).commits90, null, "commits are not known before the code was looked for");
});

test("commits90: the last 13 weeks, 0 for a repository with no history, null with no repository", () => {
  assert.equal(commits90(null), null);
  assert.equal(commits90(dev({ weeks: [] })), 0);
  assert.equal(commits90(dev()), 13);
  assert.equal(commits90(dev({ weeks: weeks(spread(41), spread(500), 26) })), 41);
  assert.equal(grade(row({ dev: dev({ weeks: weeks(spread(41)) }) }), NOW).commits90, 41);
});

// ---- the checks are facts -----------------------------------------------------------------------------------------------
test("each check carries the figures its sentence needs, and a link only when it is https", () => {
  const g = grade(row({ dev: dev({ repos: ["sample-org/sample-repo", "sample-org/two", "sample-org/three"], weeks: weeks(spread(40), spread(55), 26), source: "coingecko" }) }), NOW);
  assert.deepEqual(checkOf(g, "commits90"), { id: "commits90", tone: "good", args: { n: 40 }, href: "https://github.com/sample-org/sample-repo/commits" });
  assert.deepEqual(checkOf(g, "contributors"), { id: "contributors", tone: "good", args: { n: 10 }, href: "https://github.com/sample-org/sample-repo/graphs/contributors" });
  assert.deepEqual(checkOf(g, "lastPush"), { id: "lastPush", tone: "good", args: { at: daysAgo(1) } });
  assert.deepEqual(checkOf(g, "original"), { id: "original", tone: "good", args: { fork: false } });
  assert.deepEqual(checkOf(g, "activeWeeks"), { id: "activeWeeks", tone: "good", args: { n: 52, of: 52 } });
  assert.deepEqual(checkOf(g, "releases"), { id: "releases", tone: "good", args: { n: 6 }, href: "https://github.com/sample-org/sample-repo/releases" });
  assert.deepEqual(checkOf(g, "reposRead"), { id: "reposRead", tone: "neutral", args: { n: 3 } });
  assert.deepEqual(checkOf(g, "trend"), { id: "trend", tone: "good", args: { now: 40, before: 55 } });
  assert.deepEqual(checkOf(g, "repository"), { id: "repository", tone: "good", args: { repo: "sample-org/sample-repo", more: 2 }, href: "https://github.com/sample-org/sample-repo" });
  assert.deepEqual(checkOf(g, "linkConfirmed"), { id: "linkConfirmed", tone: "good", args: { via: "coingecko", confirmed: true } });
  assert.deepEqual(checkOf(g, "licence"), { id: "licence", tone: "good", args: { name: "MIT" } });
  assert.deepEqual(checkOf(g, "repoAge"), { id: "repoAge", tone: "good", args: { at: daysAgo(800) } });
  assert.deepEqual(checkOf(g, "stars"), { id: "stars", tone: "good", args: { n: 50 } });
  assert.deepEqual(checkOf(g, "siteReachable"), { id: "siteReachable", tone: "good", args: { host: "sample.example", https: true }, href: "https://sample.example/" });
  assert.deepEqual(checkOf(g, "siteText"), { id: "siteText", tone: "good", args: { len: 4000, level: "full" } });
  assert.deepEqual(checkOf(g, "siteDocs"), { id: "siteDocs", tone: "good", args: { linked: true }, href: "https://docs.sample.example/" });
  assert.deepEqual(checkOf(g, "siteCode"), { id: "siteCode", tone: "good", args: { linked: true }, href: "https://github.com/sample-org/sample-repo" });
  assert.deepEqual(checkOf(g, "siteNamesMint"), { id: "siteNamesMint", tone: "good", args: { named: true } });

  // an address that is not https is never offered as a link
  const plain = grade(row({ site: site({ url: "http://www.sample.example/", docsLink: "http://docs.sample.example/", githubLinks: ["javascript:alert(1)"] }), dev: dev({ url: "http://github.com/sample-org/sample-repo" }) }), NOW);
  assert.deepEqual(checkOf(plain, "siteReachable"), { id: "siteReachable", tone: "neutral", args: { host: "sample.example", https: false } });
  for (const c of plain.criteria.flatMap((x) => x.checks)) assert.ok(!("href" in c), `${c.id} offers a link that is not https`);
  for (const sample of [g, grade(row({ site: site({ ok: false, status: 403 }) }), NOW), grade(row({ site: site({ ok: false, status: 500, error: "http" }) }), NOW)])
    for (const c of sample.criteria.flatMap((x) => x.checks)) if ("href" in c) assert.match(c.href as string, /^https:\/\/\S+$/, c.id);
});

test("a check's tone: good, bad or neutral at the lines the rules draw", () => {
  const tone = (id: CheckId, over: Partial<Dev>) => checkOf(grade(row({ dev: dev(over) }), NOW), id).tone;
  assert.deepEqual([tone("commits90", { weeks: weeks(spread(20)) }), tone("commits90", { weeks: weeks(spread(19)) }), tone("commits90", { weeks: weeks(spread(0)) })], ["good", "neutral", "bad"]);
  assert.deepEqual([tone("contributors", { contributors: 5 }), tone("contributors", { contributors: 2 }), tone("contributors", { contributors: 1 }), tone("contributors", { contributors: null })], ["good", "neutral", "bad", "bad"]);
  assert.deepEqual([tone("lastPush", { pushedAt: daysAgo(30) }), tone("lastPush", { pushedAt: daysAgo(100) }), tone("lastPush", { pushedAt: daysAgo(181) })], ["good", "neutral", "bad"]);
  assert.deepEqual([tone("original", { fork: true }), tone("linkConfirmed", { confirmed: false }), tone("licence", { license: null })], ["bad", "bad", "neutral"]);
  assert.deepEqual([tone("activeWeeks", { weeks: weeks(spread(13), spread(13), 4) }), tone("activeWeeks", { weeks: weeks(spread(6)) })], ["good", "bad"]);
  assert.deepEqual([tone("releases", { releases12m: 3 }), tone("releases", { releases12m: 2 }), tone("releases", { releases12m: null })], ["good", "neutral", "neutral"]);
  assert.deepEqual([tone("trend", { weeks: weeks(spread(10), spread(100)) }), tone("trend", { weeks: weeks(spread(0), spread(100)) })], ["neutral", "bad"]);
  assert.deepEqual([tone("repoAge", { createdAt: daysAgo(89) }), tone("repoAge", { createdAt: daysAgo(200) }), tone("stars", { stars: 49 })], ["bad", "neutral", "neutral"]);
});

// ---- the deck ---------------------------------------------------------------------------------------------------------
/** Rows that between them make every check the rules can make. */
const everyKind: Row[] = [
  row(), row({ dev: null }), row({ dev: null, devAt: null }), row({ site: null }), row({ site: null, siteAt: null }), row({ market: null }),
  row({ site: site({ ok: false, status: 429, error: "http" }) }), row({ site: site({ ok: false, status: null, error: "tls" }) }),
  row({ dev: dev({ fork: true, confirmed: false, contributors: null, releases12m: null, license: null, pushedAt: "", weeks: [] }), market: market({ mintDisabled: null, freezeDisabled: false, topHoldersPct: null, holders: null, verified: false }) }),
];

test("every check the rules can make has a label and a sentence in the deck, and every check in the deck can be made", () => {
  const made = new Set<CheckId>();
  for (const r of everyKind) {
    for (const c of grade(r, NOW).criteria.flatMap((x) => x.checks)) {
      made.add(c.id);
      const line = checkLine(c, NOW);
      for (const said of [line.label, line.value]) {
        assert.ok(typeof said === "string" && said.length > 0, `${c.id}: nothing to print`);
        assert.doesNotMatch(said, /undefined|NaN|\[object |[‒-―−]|\s-\s/, `${c.id}: ${said}`);
      }
    }
  }
  assert.deepEqual([...made].sort(), Object.keys(CHECKS).sort());
});

test("the deck's values, from the rules' own checks", () => {
  const say = (g: Grades, id: CheckId) => checkLine(checkOf(g, id), NOW).value;
  const g = grade(row({ dev: dev({ repos: ["sample-org/sample-repo", "sample-org/two"], weeks: weeks(spread(1204), spread(55), 26), contributors: 1204 }) }), NOW);
  assert.equal(say(g, "commits90"), "1,204");
  assert.equal(say(g, "contributors"), "1,204");
  assert.equal(say(g, "lastPush"), "24 hours ago");
  assert.equal(say(g, "original"), "Yes, not a fork");
  assert.equal(say(g, "activeWeeks"), "52 of 52");
  assert.equal(say(g, "reposRead"), "2, added together");
  assert.equal(say(g, "trend"), "1,204 now, 55 in the 90 days before");
  assert.equal(say(g, "repository"), "sample-org/sample-repo and 1 more");
  assert.equal(say(g, "linkConfirmed"), "From its website, confirmed by the repository");
  // each sentence names the side that can confirm that kind of link, and no other
  const linkSays = (source: Dev["source"], confirmed: boolean) => say(grade(row({ dev: dev({ source, confirmed }) }), NOW), "linkConfirmed");
  assert.equal(linkSays("website", false), "From its website, not confirmed by the repository");
  assert.equal(linkSays("coingecko", true), "From CoinGecko, confirmed by its website or by the repository");
  assert.equal(linkSays("coingecko", false), "From CoinGecko, not confirmed by its website or by the repository");
  assert.equal(say(g, "repoAge"), "2.2 years");
  assert.equal(say(g, "siteReachable"), "sample.example, over HTTPS");
  assert.equal(say(g, "top10"), "12.5%");
  assert.equal(say(g, "holders"), "4,821");
  assert.equal(say(g, "verified"), "On it");
  assert.equal(say(g, "mintOff"), "No, minting is switched off");

  const worn = grade(everyKind[8], NOW);
  for (const id of ["contributors", "releases", "lastPush", "top10", "holders", "mintOff"] as const) assert.equal(say(worn, id), NOT_READ, `${id}: a missing value reads in words`);
  assert.equal(say(worn, "trend"), "No commits in either period");
  assert.equal(say(worn, "original"), "No, a copy (fork) of another repository");
  assert.equal(say(worn, "licence"), "None stated");
  assert.equal(say(worn, "freezeOff"), "Yes, somebody can still freeze accounts");
  assert.equal(say(worn, "verified"), "Not on it");
  // a repository whose name the read did not let through is counted, not named
  const repo = checkOf(g, "repository");
  assert.equal(CHECKS.repository.value({ ...repo, args: { ...repo.args, repo: null } }, NOW), "2 repositories");
  assert.equal(CHECKS.repository.value({ ...repo, args: { repo: null, more: 0 } }, NOW), "1 repository");

  assert.equal(say(grade(everyKind[6], NOW), "siteTurnedAway"), "sample.example answers, but turns away automated readers, so its content was not checked");
  assert.equal(say(grade(everyKind[7], NOW), "siteDown"), "sample.example could not set up a secure connection");
  assert.equal(say(grade(row({ site: site({ ok: false, status: 500, error: "http" }) }), NOW), "siteDown"), "sample.example answered with an error (status 500)");
  // a stored error that is not one of the codes is never printed as it stands
  const stranger = { ...site({ ok: false, status: null }), error: "<b>read this</b>" } as unknown as Site;
  assert.equal(say(grade(row({ site: stranger }), NOW), "siteDown"), "sample.example could not be reached");
  assert.deepEqual(Object.keys(SITE_ERRORS).sort(), ["blocked", "http", "not-html", "refused", "timeout", "tls", "too-large", "unreachable"]);
  assert.equal(siteError(null, "timeout", null), "The site did not answer in time");
});

test("the deck's fixed words: the verdicts, the criteria, the two lines, the list's states and the lookup's answers", () => {
  assert.deepEqual(VERDICT_LABELS, { active: "actively built", some: "some activity", thin: "little activity", nocode: "no public code found", scanning: "not read yet" });
  assert.deepEqual(Object.keys(VERDICT_SPOKEN).sort(), [...VERDICTS].sort());
  assert.deepEqual(FILTER_LABELS, { all: "all", ...VERDICT_LABELS });
  assert.deepEqual(Object.fromEntries(CRITERIA.map((key) => [key, CRITERIA_COPY[key].name])), {
    dev: "active development", upkeep: "continually improved", tech: "real tech", site: "real website", safety: "token settings",
  });
  for (const key of CRITERIA) assert.match(CRITERIA_COPY[key].counts, /^[A-Z].+\.$/);
  assert.equal(SCORE.line, "Score: what a token's public code, website and token settings show, from 0 to 100. It is not advice.");
  assert.equal(SCORE.sources, "Read from Jupiter, CoinGecko, GitHub and each project's own site.");
  assert.equal(LIST.range(1, 33, 212), "1 to 33 of 212");
  assert.equal(LIST.range(1201, 1233, 4018), "1,201 to 1,233 of 4,018");
  assert.equal(LIST.range(212, 212, 212), "212 of 212");
  for (const key of ["off", "down", "empty", "readerNever", "noMatch", "unknownMint"] as const) assert.match(LIST[key], /^[A-Z].+\.$/);
  assert.deepEqual(Object.keys(LOOKUP).sort(), ["busy", "full", "known", "queued"]);
});

test("the rule lines print the rules' own numbers, and the spoken verdicts the verdict rule's", () => {
  const rules = ABOUT.rules.join(" ");
  assert.match(rules, /active development counts 30, continually improved 20, real tech 15, real website 15 and token settings 20\./);
  assert.match(rules, /counts for 0\.75 of its points/);
  assert.match(rules, /A link found on the project's website is confirmed only when the repository names that website as its homepage\./);
  assert.match(rules, /A link from CoinGecko is confirmed when the website links to the repository's owner, or when the repository names the website\./);
  assert.match(rules, /counts for 0\.4 of its points/);
  assert.match(rules, /scores 40 for real website/);
  assert.match(rules, /nobody can mint more, 35 points; nobody can freeze accounts, 30 points; .*: 20% or less, 35; 40% or less, 22; 60% or less, 10, and a larger share none\./);
  assert.match(rules, /actively built: a score of 70 or more, and 20 or more commits in the last 90 days\./);
  assert.match(rules, /some activity: commits in the last 90 days, and a score of 45 or more\./);
  assert.match(rules, /little activity: no commits in the last 90 days, or a score under 45\./);
  assert.match(VERDICT_SPOKEN.active, /70 or more, and 20 or more commits/);
  assert.match(VERDICT_SPOKEN.some, /45 or more/);
  assert.match(VERDICT_SPOKEN.thin, /under 45/);
});

test("the finding says what was observed", () => {
  const f = (over: Partial<Row>) => {
    const r = row(over);
    return finding(grade(r, NOW), r.dev, NOW);
  };
  assert.equal(f({}), "13 commits in the last 90 days; 10 contributors over all time; last push 24 hours ago.");
  assert.equal(f({ dev: dev({ weeks: weeks(spread(1)), contributors: 1, pushedAt: daysAgo(12) }) }), "1 commit in the last 90 days; 1 contributor over all time; last push 12 days ago.");
  assert.equal(f({ dev: dev({ contributors: null }) }), "13 commits in the last 90 days; last push 24 hours ago.");
  assert.equal(f({ dev: dev({ confirmed: false }) }), "13 commits in the last 90 days; 10 contributors over all time; last push 24 hours ago. The link between this token and this code is not confirmed.");
  assert.equal(f({ dev: dev({ weeks: weeks(spread(0)), pushedAt: daysAgo(152) }) }), "Public code exists, but nothing was committed in the last 90 days; last push 5 months ago.");
  assert.equal(f({ dev: dev({ weeks: weeks(spread(0)), pushedAt: "" }) }), "Public code exists, but nothing was committed in the last 90 days; last push not read.");
  assert.equal(f({ dev: null }), FINDING.nocode);
  assert.equal(f({ dev: null, devAt: null }), FINDING.scanning);
  assert.equal(f({ market: null }), FINDING.scanning, "nothing is said of the code before every source was read");
});

test("the index never says holders, speaks of no price, and prints no dash for a missing value", () => {
  for (const line of ALL) {
    assert.doesNotMatch(line, /\bholders?\b/i, line);
    assert.doesNotMatch(line, /market cap|liquidity|\bprice|volume|\bbuy\b|\bsell\b/i, line);
    assert.notEqual(line.trim(), "-", line);
    assert.doesNotMatch(line, /[‒-―−]/, line);
  }
});
