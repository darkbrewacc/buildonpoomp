// The pulse index's scoring rules (lib/groundwork/score.ts) and their words (lib/copy/groundwork.ts): the weights, every
// rung of every ladder, the rule for a site that turns readers away or is not the coin's own, the verdict's edges, and
// that each check the rules can make has a label and a sentence in the deck. Pure: no database, no network, and the
// time is a fixed number.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMUNITY_POINTS, CREATOR_POINTS, RULES_VERSION, SETTINGS_POINTS, SITE_POINTS, STAYING_POINTS, TURNED_AWAY_SCORE, TURNED_AWAY_STATUS, VERDICT_RULE, WEIGHTS, commits90, grade } from "../lib/groundwork/score";
import { scoreColumns } from "../lib/groundwork/rows";
import { NO_FIGURES, CRITERIA, VERDICTS, type Check, type CheckId, type CriterionKey, type Dev, type Grades, type Market, type Site, type TokenRow } from "../lib/groundwork/types";
import { ABOUT, ALL, CHECKS, CRITERIA_COPY, FILTER_LABELS, FINDING, LAUNCH_UNKNOWN, LIST, LOOKUP, NOT_LISTED, NOT_PUMP_FUN, NOT_READ, SCORE, SITE_ERRORS, VERDICT_LABELS, VERDICT_SPOKEN, checkLine, finding, notListed, siteError } from "../lib/copy/groundwork";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const DAY = 864e5;
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();
const READ_AT = daysAgo(0.01);

/** 52 weeks with `n` commits in the newest of them. */
const weeks = (n: number): [number, number][] => Array.from({ length: 52 }, (_, i) => [Math.floor(NOW / 1000) - (51 - i) * 604_800, i === 51 ? n : 0]);
/** A coin that scores 100 on every part. */
const market = (over: Partial<Market> = {}): Market => ({
  symbol: "SMP", name: "sample token", icon: null, website: "https://sample.example", twitter: "https://x.com/sample", verified: true, holders: 48_211, firstPoolAt: daysAgo(500),
  mintDisabled: true, freezeDisabled: true, topHoldersPct: 12.5, launchpad: "pump.fun", graduatedAt: daysAgo(400), telegram: "https://t.me/sample_group", discord: null, traders24h: 219, creatorCoins: 1, creatorPct: 0.4, ...NO_FIGURES, ...over,
});
const LINK = "https://github.com/sample-org/sample-repo";
const site = (over: Partial<Site> = {}): Site => ({ url: "https://sample.example/", ok: true, status: 200, textLen: 4000, githubLinks: [LINK], docsLink: null, mentionsMint: true, error: null, ...over });
const dev = (over: Partial<Dev> = {}): Dev => ({
  repo: "sample-org/sample-repo", url: LINK, source: "website", fork: false, license: "MIT", createdAt: daysAgo(800), pushedAt: daysAgo(1), stars: 50, weeks: weeks(13),
  repos: ["sample-org/sample-repo"], homepage: "https://sample.example", confirmed: true, ...over,
});
type Row = Pick<TokenRow, "market" | "site" | "dev" | "siteAt" | "devAt">;
const row = (over: Partial<Row> = {}): Row => ({ market: market(), site: site(), dev: dev(), siteAt: READ_AT, devAt: READ_AT, ...over });
const part = (g: Grades, key: CriterionKey) => {
  const found = g.criteria.find((c) => c.key === key);
  assert.ok(found, `no ${key} part`);
  return found;
};
const checkOf = (g: Grades, id: CheckId): Check => {
  const found = g.criteria.flatMap((c) => c.checks).find((c) => c.id === id);
  assert.ok(found, `no ${id} check`);
  return found;
};
const of = (key: CriterionKey) => (over: Partial<Market>) => part(grade(row({ market: market(over) }), NOW), key).score;

// ---- the weights and the shape ----------------------------------------------------------------------------------------
test("the weights are 25, 25, 20, 15 and 15, sum to 100, and the rules are version 3", () => {
  assert.deepEqual(WEIGHTS, { community: 25, staying: 25, site: 20, creator: 15, settings: 15 });
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0), 100);
  assert.equal(RULES_VERSION, 3);
  assert.deepEqual(VERDICT_RULE, { activeScore: 70, someScore: 45 });
});

test("a grade has the five parts in order, each with its weight, and a coin with everything scores 100", () => {
  const g = grade(row(), NOW);
  assert.deepEqual(g.criteria.map((c) => c.key), [...CRITERIA]);
  for (const c of g.criteria) assert.deepEqual([c.weight, c.score], [WEIGHTS[c.key], 100], c.key);
  assert.deepEqual([g.score, g.verdict, g.commits90], [100, "active", 13]);
});

test("the score is the weighted mean of the five, rounded", () => {
  const g = grade(row({ market: market({ telegram: null, traders24h: 20, creatorCoins: 7, topHoldersPct: 33 }), site: site({ mentionsMint: false }) }), NOW);
  assert.deepEqual(g.criteria.map((c) => c.score), [85, 75, 75, 65, 60]);
  assert.equal(g.score, Math.round((85 * 25 + 75 * 25 + 75 * 20 + 65 * 15 + 60 * 15) / 100));
});

// ---- the five parts ---------------------------------------------------------------------------------------------------
test("community: an X profile or community 35, a chat 15, and the wallets that hold it on a ladder of 50, 38, 25, 12", () => {
  assert.deepEqual(COMMUNITY_POINTS, { x: 35, chat: 15, holders: [[10_000, 50], [3_000, 38], [1_000, 25], [300, 12]] });
  const s = of("community");
  for (const [n, points] of [[10_000, 50], [9_999, 38], [3_000, 38], [2_999, 25], [1_000, 25], [999, 12], [300, 12], [299, 0], [0, 0], [null, 0]] as const) assert.equal(s({ holders: n }), 50 + points, String(n));
  assert.equal(s({ twitter: "https://x.com/i/communities/1234567890" }), 100);
  for (const twitter of ["https://x.com/sample/status/123", "https://x.com/search?q=sample", "https://evil.example/sample", null]) assert.equal(s({ twitter }), 65, String(twitter));
  assert.equal(s({ telegram: null, discord: "https://discord.gg/sample" }), 100);
  assert.equal(s({ discord: "https://discord.gg/sample" }), 100, "both count once");
  assert.equal(s({ telegram: null }), 85);
  assert.equal(s({ twitter: null, telegram: null, holders: 5 }), 0);
  const post = checkOf(grade(row({ market: market({ twitter: "https://x.com/sample/status/123" }) }), NOW), "xLink");
  assert.deepEqual(post, { id: "xLink", tone: "bad", args: { kind: "post" }, href: "https://x.com/sample/status/123" });
});

test("staying power: age since it graduated, else since its first pool, and the wallets that traded it in 24 hours", () => {
  assert.deepEqual(STAYING_POINTS, { ageDays: [[365, 50], [180, 38], [90, 25], [30, 12]], traders: [[200, 50], [50, 38], [15, 25], [5, 12]] });
  const s = of("staying");
  for (const [days, points] of [[365, 50], [364, 38], [180, 38], [179, 25], [90, 25], [89, 12], [30, 12], [29, 0]] as const) assert.equal(s({ graduatedAt: daysAgo(days) }), 50 + points, `${days} days`);
  for (const [n, points] of [[200, 50], [199, 38], [50, 38], [49, 25], [15, 25], [14, 12], [5, 12], [4, 0], [0, 0], [null, 0]] as const) assert.equal(s({ traders24h: n }), 50 + points, String(n));
  assert.equal(s({ graduatedAt: null, firstPoolAt: daysAgo(100) }), 75);
  assert.equal(s({ graduatedAt: null, firstPoolAt: null }), 50);
  assert.deepEqual(checkOf(grade(row({ market: market({ graduatedAt: null }) }), NOW), "age").args, { at: daysAgo(500), from: "pool" });
  assert.equal(checkOf(grade(row({ market: market({ traders24h: null }) }), NOW), "traders").tone, "neutral");
});

test("own website: it answers, its text, the coin's address, public code and commits there", () => {
  assert.deepEqual(SITE_POINTS, { https: 40, http: 20, textFull: 15, textLittle: 8, namesMint: 25, code: 8, commits: 12 });
  const s = (over: Partial<Site>, more: Partial<Row> = {}) => part(grade(row({ site: site(over), ...more }), NOW), "site").score;
  assert.equal(s({}), 100);
  assert.equal(s({ url: "http://sample.example/" }), 80);
  assert.deepEqual([s({ textLen: 1500 }), s({ textLen: 1499 }), s({ textLen: 400 }), s({ textLen: 399 })], [100, 93, 93, 85]);
  assert.equal(s({ mentionsMint: false }), 75);
  assert.equal(s({}, { dev: dev({ weeks: weeks(0) }) }), 88, "code with no commit in 90 days");
  assert.equal(s({}, { dev: null }), 80, "a link that led to no code");
  assert.equal(s({ githubLinks: [] }, { dev: null }), 80);
  assert.equal(s({ githubLinks: [] }), 80, "code its site does not link to is not counted");
  assert.equal(s({ textLen: 0, mentionsMint: false, githubLinks: [] }), 40);
});

test("no website of its own scores 0: none listed, a page on somebody else's site, or one that only leads there", () => {
  const s = (over: Partial<Row>) => part(grade(row(over), NOW), "site");
  assert.deepEqual(s({ market: market({ website: null }), site: null, dev: null }), { key: "site", weight: 20, score: 0, checks: [{ id: "siteNone", tone: "bad", args: {} }] });
  for (const [website, host] of [["https://x.com/sample", "x.com"], ["https://linktr.ee/sample", "linktr.ee"], ["https://pump.fun/coin/abc", "pump.fun"], ["https://www.dexscreener.com/solana/a", "dexscreener.com"], ["https://en.wikipedia.org/wiki/Cat", "en.wikipedia.org"]] as const) {
    const c = s({ market: market({ website }), site: null, dev: null });
    assert.deepEqual([c.score, c.checks], [0, [{ id: "siteNotOwn", tone: "bad", args: { host } }]], website);
  }
  assert.deepEqual(s({ site: site({ url: "https://t.me/sample" }) }).checks, [{ id: "siteNotOwn", tone: "bad", args: { host: "t.me" } }]);
  assert.equal(s({ market: market({ website: "https://sample.vercel.app" }), site: site({ url: "https://sample.vercel.app/" }) }).score, 100, "a site built on a shared host is its own");
});

test("a parked domain, and a link that leads on to a page that does not name the coin, score 0 and say so; a real move does not", () => {
  const s = (over: Partial<Site>, website = "https://sample.example") => part(grade(row({ market: market({ website }), site: site(over), dev: null }), NOW), "site");
  assert.deepEqual([s({ parked: true }).score, s({ parked: true, mentionsMint: true }).checks], [0, [{ id: "siteParked", tone: "bad", args: { host: "sample.example" }, href: "https://sample.example/" }]]);
  const away = { url: "https://guides.elsewhere.example/a", mentionsMint: false, namesCoin: false };
  assert.deepEqual([s(away).score, s(away).checks], [0, [{ id: "siteLeadsOn", tone: "bad", args: { host: "guides.elsewhere.example" }, href: "https://guides.elsewhere.example/a" }]]);
  for (const over of [{ ...away, namesCoin: true }, { ...away, mentionsMint: true }]) assert.equal(s(over).checks[0].id, "siteReachable", "a move to a new address names the coin there");
  assert.equal(s({ ...away, url: "https://app.sample.example/" }).checks[0].id, "siteReachable", "its own subdomain");
});

test("a page of its own that does not name the coin keeps its points and loses its tick", () => {
  const g = grade(row({ site: site({ mentionsMint: false, namesCoin: false }) }), NOW);
  assert.equal(part(g, "site").score, 75);
  const reach = checkOf(g, "siteReachable");
  assert.deepEqual([reach.tone, reach.args], ["neutral", { host: "sample.example", https: true, named: false }]);
  assert.equal(checkLine(reach, NOW).value, "sample.example, over HTTPS. Its page source does not name this coin");
});

test("somebody else's code is a link and no more: no points, no commits, nothing for the chart", () => {
  const other = dev({ repo: "trailofbits/publications", url: "https://github.com/trailofbits/publications", homepage: null, confirmed: false });
  const g = grade(row({ dev: other }), NOW);
  assert.deepEqual([part(g, "site").score, g.commits90], [80, null]);
  const said = checkOf(g, "siteCode");
  assert.deepEqual([said.tone, said.args, said.href], ["neutral", { linked: true, found: true, tied: false }, other.url]);
  assert.ok(!part(g, "site").checks.some((c) => c.id === "commits90"));
  assert.equal(checkLine(checkOf(g, "linkConfirmed"), NOW).value, "No, the site links to it, but the repository does not name this site");
  assert.deepEqual([scoreColumns(g, other).weeks, scoreColumns(g, other).pushedAt, scoreColumns(g, other).commits90], [null, null, null]);
  // confirmed by name alone it counts, and what the repository says of the site adds nothing to that
  const named = dev({ confirmed: false, homepage: null });
  assert.equal(grade(row({ dev: named }), NOW).score, 100);
  for (const d of [named, dev()]) assert.equal(checkOf(grade(row({ dev: d }), NOW), "linkConfirmed").tone, "neutral");
});

test("a link the list names and the index does not count is not called none, and two chats are one check with no link", () => {
  const say = (over: Partial<Market>, id: CheckId) => checkLine(checkOf(grade(row({ market: market(over) }), NOW), id), NOW).value;
  assert.equal(say({ telegram: null, discord: "https://discord.com/X2r9n642Ts" }, "chat"), "A link is listed, but not one this index counts as a group or a server");
  assert.equal(say({ telegram: null }, "chat"), "None listed for this coin");
  assert.equal(say({ twitter: "https://x.com/home" }, "xLink"), "A link is listed, but not one this index counts as a profile or a community");
  assert.equal(say({ twitter: null }, "xLink"), "None listed for this coin");
  const both = checkOf(grade(row({ market: market({ discord: "https://discord.gg/sample" }) }), NOW), "chat");
  assert.ok(!("href" in both), "one link cannot lead to two places");
});

test("a site that answers 401, 403 or 429 scores 40; any other failure scores 0, a 503 of a switched-off site too", () => {
  assert.deepEqual([[...TURNED_AWAY_STATUS], TURNED_AWAY_SCORE], [[401, 403, 429], 40]);
  const s = (over: Partial<Site>) => part(grade(row({ site: site({ ok: false, githubLinks: [], ...over }), dev: null }), NOW), "site");
  for (const status of [401, 403, 429]) assert.deepEqual([s({ status }).score, s({ status }).checks[0].id], [40, "siteTurnedAway"], String(status));
  for (const status of [400, 404, 418, 500, 502, 503]) assert.deepEqual([s({ status, error: "http" }).score, s({ status, error: "http" }).checks[0].id], [0, "siteDown"], String(status));
  assert.deepEqual(s({ status: null, error: "timeout" }).checks[0], { id: "siteDown", tone: "bad", args: { host: "sample.example", error: "timeout", status: null }, href: "https://sample.example/" });
});

test("creator's wallet: coins it created on a ladder of 60, 45, 25, 10, its share of 40, 25, 10, and neutral points for what is not given", () => {
  assert.deepEqual(CREATOR_POINTS, { coins: [[1, 60], [3, 45], [10, 25], [50, 10]], coinsUnknown: 30, share: [[1, 40], [5, 25], [10, 10]], shareUnknown: 25 });
  const s = of("creator");
  for (const [n, points] of [[0, 60], [1, 60], [2, 45], [3, 45], [4, 25], [10, 25], [11, 10], [50, 10], [51, 0], [200_868, 0], [null, 30]] as const) assert.equal(s({ creatorCoins: n }), 40 + points, String(n));
  for (const [pct, points] of [[0, 40], [1, 40], [1.01, 25], [5, 25], [5.01, 10], [10, 10], [10.01, 0], [null, 25]] as const) assert.equal(s({ creatorPct: pct }), 60 + points, String(pct));
  const g = grade(row({ market: market({ creatorCoins: null, creatorPct: null }) }), NOW);
  assert.deepEqual([checkOf(g, "creatorCoins").tone, checkOf(g, "creatorShare").tone], ["neutral", "neutral"]);
});

test("token settings: 20, 20, and the ten largest wallets on a ladder of 60, 42, 20", () => {
  assert.deepEqual(SETTINGS_POINTS, { mintOff: 20, freezeOff: 20, top10: [[20, 60], [30, 42], [45, 20]] });
  const s = of("settings");
  for (const off of [false, null]) assert.deepEqual([s({ mintDisabled: off }), s({ freezeDisabled: off })], [80, 80]);
  for (const [pct, points] of [[0, 60], [20, 60], [20.01, 42], [30, 42], [30.01, 20], [45, 20], [45.01, 0], [null, 0]] as const) assert.equal(s({ topHoldersPct: pct }), 40 + points, String(pct));
  // the two facts beside them add nothing, whatever they say
  for (const over of [{ verified: false }, { launchpad: null }]) assert.equal(grade(row({ market: market(over) }), NOW).score, 100);
  assert.deepEqual(checkOf(grade(row({ market: market({ launchpad: "letsbonk.fun" }) }), NOW), "launchedOn"), { id: "launchedOn", tone: "neutral", args: { on: "other" } });
  assert.deepEqual(checkOf(grade(row({ market: market({ launchpad: null }) }), NOW), "launchedOn").args, { on: "unknown" });
});

test("no market figure is read, even from a row that carries one", () => {
  const stray = { ...market({ priceUsd: 0.02, priceAt: daysAgo(3), marketCapUsd: 9e9, change1h: -40, change24h: 900, holderChange24h: -60, buys24h: 1, sells24h: 9_000, liquidityUsd: 5e6 }), launch: { state: "measured" }, kols: { buyers: 40 } } as Market;
  assert.deepEqual(grade(row({ market: stray }), NOW), grade(row(), NOW));
  assert.doesNotMatch(JSON.stringify(grade(row({ market: stray }), NOW)), /liquidity|marketCap|price|volume|buys|sells|kols|bundle|sniper/i);
});

test("a creator who holds none is a fact, 0%, and scores above one whose share is not known", () => {
  assert.ok((of("creator")({ creatorPct: 0 }) ?? 0) > (of("creator")({ creatorPct: null }) ?? 0));
  assert.equal(of("creator")({ creatorPct: 0 }), 100);
});

// ---- the verdict ------------------------------------------------------------------------------------------------------
test("the verdict goes by the score alone: 70 is strong, 69 some, 45 some, 44 few", () => {
  const seen = new Map<number, string>();
  for (const holders of [20_000, 5_000, 1_500, 400, 0]) for (const traders24h of [300, 60, 20, 6, 0]) for (const days of [400, 200, 100, 40, 1]) for (const top of [10, 25, 40, 90]) for (const creatorCoins of [1, 3, 8, 30, 99]) for (const s of [site(), null]) {
    const g = grade(row({ market: market({ holders, traders24h, graduatedAt: daysAgo(days), topHoldersPct: top, creatorCoins, website: s ? "https://sample.example" : null }), site: s }), NOW);
    const before = seen.get(g.score as number);
    assert.ok(before === undefined || before === g.verdict, `one score, one verdict: ${g.score}`);
    seen.set(g.score as number, g.verdict);
  }
  assert.deepEqual([70, 69, 45, 44].map((n) => seen.get(n)), ["active", "some", "some", "thin"]);
});

test("one source unread: `scanning` with no score, and the part that waits says for what", () => {
  const waits = (over: Partial<Row>, key: CriterionKey, what: string) => {
    const g = grade(row(over), NOW);
    assert.deepEqual([g.verdict, g.score], ["scanning", null], what);
    for (const c of g.criteria) assert.equal(c.score === null, c.key === key, c.key);
    assert.deepEqual(part(g, key).checks.at(-1), { id: "queued", tone: "neutral", args: { what } });
  };
  waits({ site: null, siteAt: null, dev: null, devAt: null }, "site", "site");
  waits({ dev: null, devAt: null }, "site", "code");
  waits({ site: null }, "site", "site"); // the list names a site and none is stored
  assert.equal(grade(row({ site: site({ githubLinks: [] }), dev: null, devAt: null }), NOW).verdict, "active", "a site that links to no code waits for none");
  const nothing = grade({ market: null, site: null, dev: null, siteAt: null, devAt: null }, NOW);
  assert.deepEqual([nothing.verdict, nothing.score, nothing.commits90], ["scanning", null, null]);
  for (const c of nothing.criteria) assert.deepEqual([c.score, c.checks], [null, [{ id: "queued", tone: "neutral", args: { what: "token" } }]]);
});

test("commits90: the last 13 weeks, 0 for code with no history, null with no code read", () => {
  assert.equal(commits90(null), null);
  assert.equal(commits90(dev({ weeks: [] })), 0);
  assert.equal(commits90(dev({ weeks: Array.from({ length: 52 }, (_, i): [number, number] => [i, 1]) })), 13);
});

test("a link is offered only when it is https", () => {
  const g = grade(row(), NOW);
  assert.equal(checkOf(g, "siteReachable").href, "https://sample.example/");
  assert.equal(checkOf(g, "siteCode").href, LINK);
  assert.equal(checkOf(g, "chat").href, "https://t.me/sample_group");
  const plain = grade(row({ market: market({ twitter: "javascript:alert(1)", telegram: "http://t.me/sample_group" }), site: site({ url: "http://www.sample.example/" }), dev: dev({ url: "http://github.com/a/b" }) }), NOW);
  for (const c of plain.criteria.flatMap((x) => x.checks)) assert.ok(!("href" in c), c.id);
  assert.deepEqual(checkOf(plain, "siteReachable"), { id: "siteReachable", tone: "neutral", args: { host: "sample.example", https: false } });
});

// ---- the deck ---------------------------------------------------------------------------------------------------------
/** Rows that between them make every check the rules can make. */
const everyKind: Row[] = [
  row(), row({ dev: null }), row({ dev: null, devAt: null }), row({ siteAt: null }), row({ market: null }), row({ market: market({ website: null }) }), row({ market: market({ website: "https://x.com/sample" }) }),
  row({ site: site({ parked: true }) }), row({ site: site({ url: "https://elsewhere.example/", mentionsMint: false, namesCoin: false }) }),
  row({ site: site({ ok: false, status: 429, error: "http" }) }), row({ site: site({ ok: false, status: null, error: "tls" }) }),
  row({ market: market({ twitter: null, telegram: null, holders: null, graduatedAt: null, firstPoolAt: null, traders24h: null, creatorCoins: null, creatorPct: null, mintDisabled: null, freezeDisabled: false, topHoldersPct: null, verified: false, launchpad: null }) }),
];

test("every check the rules can make has a label and a sentence in the deck, and every check in the deck can be made", () => {
  const made = new Set<CheckId>();
  for (const c of everyKind.flatMap((r) => grade(r, NOW).criteria.flatMap((x) => x.checks))) {
    made.add(c.id);
    const line = checkLine(c, NOW);
    for (const said of [line.label, line.value]) {
      assert.ok(said.length > 0, `${c.id}: nothing to print`);
      assert.doesNotMatch(said, /undefined|NaN|\[object |[‒-―−]|\s-\s/, `${c.id}: ${said}`);
    }
  }
  assert.deepEqual([...made].sort(), Object.keys(CHECKS).sort());
});

test("the deck's values, from the rules' own checks", () => {
  const say = (g: Grades, id: CheckId) => checkLine(checkOf(g, id), NOW).value;
  const g = grade(row({ market: market({ creatorCoins: 4120, creatorPct: 2.31 }) }), NOW);
  assert.equal(say(g, "xLink"), "An X profile");
  assert.equal(say(g, "chat"), "Telegram");
  assert.equal(say(g, "holders"), "48,211");
  assert.equal(say(g, "age"), "13 months, counted from the day it graduated");
  assert.equal(say(g, "traders"), "219, some of which may be bots");
  assert.equal(say(g, "siteReachable"), "sample.example, over HTTPS");
  assert.equal(say(g, "siteCode"), "Linked from its site");
  assert.equal(say(g, "creatorCoins"), "4,120. A launch service's wallet can count many coins that others made");
  assert.equal(say(g, "launchedOn"), "Yes, by Jupiter's list");
  const traded = (n: number) => say(grade(row({ market: market({ traders24h: n }) }), NOW), "traders");
  assert.deepEqual([traded(0), traded(1), traded(2)], ["0", "1, which may be a bot", "2, some of which may be bots"]);
  assert.equal(say(grade(row({ market: market({ launchpad: "letsbonk.fun" }) }), NOW), "launchedOn"), "No, Jupiter's list gives another launchpad");
  const bare = grade(everyKind[everyKind.length - 1], NOW);
  for (const id of ["holders", "age", "top10", "mintOff"] as const) assert.equal(say(bare, id), NOT_READ, id);
  for (const id of ["traders", "creatorCoins", "creatorShare", "launchedOn"] as const) assert.equal(say(bare, id), "Not given", id);
  assert.equal(say(bare, "freezeOff"), "Yes, somebody can still freeze accounts");
  assert.equal(say(grade(row({ dev: null }), NOW), "siteCode"), "Linked from its site, but none could be read");
  assert.equal(say(grade(everyKind[6], NOW), "siteNotOwn"), "Not its own: the link leads to x.com");
  assert.equal(say(grade(everyKind[9], NOW), "siteTurnedAway"), "sample.example answers, but turns away automated readers, so its content was not checked");
  // a stored error that is not one of the codes is never printed as it stands
  const stranger = { ...site({ ok: false, status: null }), error: "<b>read this</b>" } as unknown as Site;
  assert.equal(say(grade(row({ site: stranger }), NOW), "siteDown"), "sample.example could not be reached");
  assert.deepEqual(Object.keys(SITE_ERRORS).sort(), ["blocked", "http", "not-html", "refused", "timeout", "tls", "too-large", "unreachable"]);
  assert.equal(siteError(null, "timeout", null), "The site did not answer in time");
});

test("the deck's fixed words: the verdicts, the parts, the two lines, the list's states and the lookup's answers", () => {
  assert.deepEqual(VERDICT_LABELS, { active: "strong signs", some: "some signs", thin: "few signs", scanning: "not read yet" });
  assert.deepEqual(Object.keys(VERDICT_SPOKEN).sort(), [...VERDICTS].sort());
  assert.deepEqual(FILTER_LABELS, { all: "all", ...VERDICT_LABELS });
  assert.deepEqual(CRITERIA.map((key) => CRITERIA_COPY[key].name), ["community", "staying power", "own website", "creator's wallet", "token settings"]);
  for (const key of CRITERIA) assert.match(CRITERIA_COPY[key].counts, /^[A-Z].+\.$/);
  assert.match(SCORE.line, / It is not advice\.$/);
  assert.equal(LIST.range(1201, 1233, 4018), "1,201 to 1,233 of 4,018");
  assert.equal(LIST.range(212, 212, 212), "212 of 212");
  for (const key of ["off", "down", "empty", "readerNever", "noMatch", "unknownMint"] as const) assert.match(LIST[key], /^[A-Z].+\.$/);
  assert.deepEqual(Object.keys(LOOKUP).sort(), ["busy", "full", "known", "queued"]);
});

test("the rule lines print the rules' own numbers", () => {
  const rules = ABOUT.rules.join(" ");
  assert.match(rules, /community counts 25, staying power counts 25, own website counts 20, creator's wallet counts 15, token settings counts 15\./);
  assert.match(rules, /Wallets that hold it: 50 for 10,000 or more, 38 for 3,000 or more, 25 for 1,000 or more, 12 for 300 or more, none for fewer\./);
  assert.match(rules, /50 for 365 or more, 38 for 180 or more, 25 for 90 or more, 12 for 30 or more, none for fewer/);
  assert.match(rules, /coins it has created: 60 for 1, 45 for 3 or fewer, 25 for 10 or fewer, 10 for 50 or fewer, none for more, 30 when not given\./);
  assert.match(rules, /ten largest wallets: 60 for 20% or less, 42 for 30% or less, 20 for 45% or less, none for more\./);
  assert.match(rules, /Strong signs: a score of 70 or more\. Some signs: 45 or more\. Few signs: under 45\./);
  assert.match(rules, /may be bots/);
  assert.match(rules, /A launch service's wallet can count many coins that others made\./);
});

test("the finding is one sentence of facts, and a token outside the list is told why", () => {
  const tile = { verdict: "active", holders: 8712, traders24h: 219, bornAt: daysAgo(400), born: "graduated" } as const;
  assert.equal(finding(tile, NOW), "8,712 wallets hold it, 219 wallets traded it in the 24 hours before it was read and it graduated 13 months ago.");
  assert.equal(finding({ ...tile, holders: 1, traders24h: 0, bornAt: null, born: null }, NOW), "1 wallet holds it and no wallet traded it in the 24 hours before it was read.");
  assert.equal(finding({ ...tile, holders: null, traders24h: null, born: "pool" }, NOW), "Its first pool opened 13 months ago.");
  assert.ok(finding({ ...tile, verdict: "scanning" }, NOW).startsWith(`${FINDING.scanning} 8,712 wallets`));
  assert.equal(finding({ verdict: "thin", holders: null, traders24h: null, bornAt: null, born: null }, NOW), FINDING.none);
  const why = (listed: boolean | null, launchedOn: "pump" | "other" | "unknown" | null) => notListed({ listed, launchedOn });
  assert.deepEqual([why(true, "pump"), why(null, null), why(false, "pump"), why(false, "other"), why(false, "unknown")], [null, null, NOT_LISTED, NOT_PUMP_FUN, LAUNCH_UNKNOWN]);
  assert.match(LAUNCH_UNKNOWN, /does not say where this token launched/, "a list that names no launchpad is never quoted as a no");
});

test("the score's own deck never says holders, names a price only to say it is not in the score, judges no coin, and prints no dash", () => {
  for (const line of ALL) {
    assert.doesNotMatch(line, /\bholders?\b/i, line);
    if (!line.startsWith("Beside the score and never in it: the price")) assert.doesNotMatch(line, /market cap|liquidity|\bprice|volume|\bbuy|\bsell|\bsafe|legit|\bscam|\brug/i, line);
    assert.doesNotMatch(line, /CoinGecko|pulse index|[‒-―−]/i, line);
  }
});
