// The builder index's background reader: its rules (lib/groundwork/reader-rules.ts: when a job is due, the ranking
// into priority, which repository link is read, when a repository counts as confirmed, the waits and the log) and its
// loop (lib/groundwork/reader-loop.ts) run tick by tick against a made-up store, made-up sources and a clock the test
// moves. No database, no network, no timer: nothing here leaves this process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { META, createReader, type ReaderDeps, type ReaderSources, type ReaderStore } from "../lib/groundwork/reader-loop";
import {
  CG_GAP_MS, DEV_STALE_MS, ICON_STALE_MS, LEASE_MS, LIMITED_WAIT_MS, LINKS_STALE_MS, LISTED_PRIORITY_MAX, LOG_EVERY_MS, MARKET_EVERY_MS, MARKET_RETRY_MS, QUIET_MS, REPO_TRIES,
  SITE_STALE_MS, SWEEP_BATCH, TICK_MS, confirmedBy, describeError, iconUrlOf, limiter, marketDue, metaTime, rankPriorities, repoCandidates, retryDelay, shouldLog, siteUrlOf,
  staleBefore, stillWaiting, type Failure,
} from "../lib/groundwork/reader-rules";
import { LISTED_TURNS_PER_LOOKUP, LOOKUP_KEEP_MS, sameSite, wholeHost } from "../lib/groundwork/reader-rules";
import type { Dev, Grades, Links, Market, Site, TokenRow } from "../lib/groundwork/types";

const T0 = Date.parse("2026-12-20T12:00:00.000Z");
const MIN = 60_000;

// ---- the rules ------------------------------------------------------------------------------------------------------

test("the paces are the ones the plan names", () => {
  assert.equal(TICK_MS, 2_500);
  assert.equal(LEASE_MS, 60_000);
  assert.equal(MARKET_EVERY_MS, 30 * MIN);
  assert.equal(CG_GAP_MS, 13_000);
  assert.equal(LINKS_STALE_MS, 7 * 24 * 60 * MIN);
  assert.equal(SITE_STALE_MS, 24 * 60 * MIN);
  assert.equal(DEV_STALE_MS, 24 * 60 * MIN);
  assert.equal(ICON_STALE_MS, 30 * 24 * 60 * MIN);
  assert.equal(REPO_TRIES, 2);
  assert.ok(LEASE_MS > 10 * TICK_MS, "a holder renews its lease many times before it could lapse");
});

test("a time kept in gw_meta reads as milliseconds, and anything else as never", () => {
  assert.equal(metaTime(new Date(T0).toISOString()), T0);
  assert.equal(metaTime(String(T0)), T0);
  assert.equal(metaTime(` ${new Date(T0).toISOString()} `), T0);
  for (const bad of [null, undefined, "", "   ", "soon", "0", "12", "NaN", "{}"]) assert.equal(metaTime(bad), null, String(bad));
});

test("the verified list is due when it was never read, after 30 minutes, and when its stamp is in the future", () => {
  assert.equal(marketDue(null, T0), true);
  assert.equal(marketDue(T0, T0), false);
  assert.equal(marketDue(T0, T0 + MARKET_EVERY_MS - 1), false);
  assert.equal(marketDue(T0, T0 + MARKET_EVERY_MS), true);
  assert.equal(marketDue(T0 + 30_000, T0), false, "a clock a few seconds off is not a reason to read again");
  assert.equal(marketDue(T0 + 10 * MIN, T0), true);
});

test("a fact is stale from the moment its age reaches the limit", () => {
  assert.equal(staleBefore(T0, SITE_STALE_MS).toISOString(), "2026-12-19T12:00:00.000Z");
  assert.equal(staleBefore(T0, LINKS_STALE_MS).toISOString(), "2026-12-13T12:00:00.000Z");
  assert.equal(staleBefore(T0, ICON_STALE_MS).toISOString(), "2026-11-20T12:00:00.000Z");
});

test("a failed read waits 45 seconds when GitHub is still counting, 2 minutes when told to slow down, else 10 minutes", () => {
  assert.equal(retryDelay("pending"), 45_000);
  assert.equal(retryDelay("limited"), 2 * MIN);
  assert.equal(retryDelay("limited"), LIMITED_WAIT_MS);
  assert.equal(retryDelay("other"), 10 * MIN);
});

test("the mints still waiting are passed over, and a wait that is over is forgotten", () => {
  const retry = new Map([["a", T0 + 10], ["b", T0], ["c", T0 - 1]]);
  assert.deepEqual(stillWaiting(retry, T0), ["a"]);
  assert.deepEqual([...retry.keys()], ["a"]);
  assert.deepEqual(stillWaiting(retry, T0 + 10), []);
});

test("the list is ranked into priority: larger first, the smallest at 1", () => {
  const ranked = rankPriorities([{ mint: "small", size: 5 }, { mint: "large", size: 900 }, { mint: "middle", size: 40 }]);
  assert.deepEqual(ranked.map((r) => [r.mint, r.priority]), [["large", 3], ["middle", 2], ["small", 1]]);
});

test("ranking: equal sizes fall in the order of the address, whatever order the list came in", () => {
  const rows = [{ mint: "b", size: 7 }, { mint: "c", size: 7 }, { mint: "a", size: 7 }, { mint: "z", size: 8 }];
  const want = [["z", 4], ["a", 3], ["b", 2], ["c", 1]];
  assert.deepEqual(rankPriorities(rows).map((r) => [r.mint, r.priority]), want);
  assert.deepEqual(rankPriorities([...rows].reverse()).map((r) => [r.mint, r.priority]), want);
});

test("ranking: a size that is not a number counts as 0, and a mint named twice keeps its larger row", () => {
  const ranked = rankPriorities([
    { mint: "nan", size: Number.NaN, tag: "n" }, { mint: "twice", size: 3, tag: "first" }, { mint: "neg", size: -4, tag: "m" },
    { mint: "inf", size: Number.POSITIVE_INFINITY, tag: "i" }, { mint: "twice", size: 30, tag: "second" }, { mint: "one", size: 1, tag: "o" },
  ]);
  assert.deepEqual(ranked.map((r) => [r.mint, r.priority, r.tag]), [["twice", 5, "second"], ["one", 4, "o"], ["inf", 3, "i"], ["nan", 2, "n"], ["neg", 1, "m"]]);
  assert.deepEqual(rankPriorities([]), []);
});

test("ranking: a listed token's priority never reaches a visitor's lookup, however long the list", () => {
  assert.equal(LISTED_PRIORITY_MAX, 999_999, "one below store.ts LOOKUP_PRIORITY");
  const ranked = rankPriorities(Array.from({ length: 8 }, (_, i) => ({ mint: `m${i}`, size: 100 - i })), 5);
  assert.deepEqual(ranked.map((r) => r.priority), [5, 4, 3, 2, 1, 1, 1, 1]);
  assert.equal(rankPriorities([{ mint: "only", size: 1 }])[0].priority, 1);
});

test("the site read is the one the list names, else CoinGecko's, else none", () => {
  assert.equal(siteUrlOf({ website: "https://a.example" }, { cgHomepage: "https://b.example" }), "https://a.example");
  assert.equal(siteUrlOf({ website: null }, { cgHomepage: "https://b.example" }), "https://b.example");
  assert.equal(siteUrlOf({ website: "" }, { cgHomepage: "https://b.example" }), "https://b.example");
  assert.equal(siteUrlOf(null, null), null);
  assert.equal(siteUrlOf({ website: null }, { cgHomepage: null }), null);
  assert.equal(iconUrlOf({ icon: "https://a.example/p.png" }), "https://a.example/p.png");
  assert.equal(iconUrlOf({ icon: null }), null);
  assert.equal(iconUrlOf(null), null);
});

test("repository links: CoinGecko's first, then the site's, each once, two at most", () => {
  assert.deepEqual(repoCandidates(null, null), []);
  assert.deepEqual(repoCandidates({ cgRepos: [] }, { githubLinks: [] }), []);
  assert.deepEqual(repoCandidates({ cgRepos: ["https://github.com/a/one"] }, { githubLinks: ["https://github.com/b/two", "https://github.com/c/three"] }), [
    { url: "https://github.com/a/one", source: "coingecko" },
    { url: "https://github.com/b/two", source: "website" },
  ]);
  assert.deepEqual(repoCandidates({ cgRepos: ["https://github.com/a/one", "https://github.com/a/two", "https://github.com/a/three"] }, { githubLinks: ["https://github.com/b/x"] }), [
    { url: "https://github.com/a/one", source: "coingecko" },
    { url: "https://github.com/a/two", source: "coingecko" },
  ]);
  assert.deepEqual(repoCandidates(null, { githubLinks: ["https://github.com/b/x"] }), [{ url: "https://github.com/b/x", source: "website" }]);
});

test("repository links: the same link from both sources is tried once and keeps CoinGecko's place", () => {
  assert.deepEqual(repoCandidates({ cgRepos: ["https://github.com/A/One/"] }, { githubLinks: ["https://github.com/a/one", "https://github.com/b/two"] }), [
    { url: "https://github.com/A/One/", source: "coingecko" },
    { url: "https://github.com/b/two", source: "website" },
  ]);
  assert.deepEqual(repoCandidates({ cgRepos: ["", "  "] }, { githubLinks: ["https://github.com/b/two"] }), [{ url: "https://github.com/b/two", source: "website" }]);
});

// Stand-ins for the two helpers of sources.ts, with the same contract: a host without "www." and a lowercase owner.
const siteKey = (u: string | null | undefined): string | null => {
  try {
    return u ? new URL(u).hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};
const githubOwner = (u: string): string | null => /^https:\/\/github\.com\/([^/]+)/i.exec(u)?.[1]?.toLowerCase() ?? null;

test("a repository is confirmed when the site links to its account or it names the site as its homepage", () => {
  const none = { market: null, links: null, site: null };
  assert.equal(confirmedBy({ repo: "acme/core", homepage: null }, none, siteKey, githubOwner), false);
  // the site links to the same account, in any letter case and to any of its repositories
  assert.equal(confirmedBy({ repo: "Acme/core", homepage: null }, { ...none, site: { url: "https://acme.example", githubLinks: ["https://github.com/acme/other"] } }, siteKey, githubOwner), true);
  assert.equal(confirmedBy({ repo: "acme/core", homepage: null }, { ...none, site: { url: "https://acme.example", githubLinks: ["https://github.com/someone-else/core"] } }, siteKey, githubOwner), false);
  // the repository names the site that was read
  assert.equal(confirmedBy({ repo: "acme/core", homepage: "https://www.acme.example/docs" }, { ...none, site: { url: "https://acme.example/", githubLinks: [] } }, siteKey, githubOwner), true);
  assert.equal(confirmedBy({ repo: "acme/core", homepage: "https://other.example" }, { ...none, site: { url: "https://acme.example/", githubLinks: [] } }, siteKey, githubOwner), false);
  // with no site read, the address the list or CoinGecko names stands in for it
  assert.equal(confirmedBy({ repo: "acme/core", homepage: "https://acme.example" }, { ...none, market: { website: "https://acme.example" } }, siteKey, githubOwner), true);
  assert.equal(confirmedBy({ repo: "acme/core", homepage: "https://acme.example" }, { ...none, links: { cgHomepage: "https://acme.example" } }, siteKey, githubOwner), true);
  // a link found only on CoinGecko, with nothing pointing back, stays unconfirmed
  assert.equal(confirmedBy({ repo: "acme/core", homepage: null }, { ...none, market: { website: "https://acme.example" } }, siteKey, githubOwner), false);
  assert.equal(confirmedBy({ repo: "", homepage: null }, { ...none, site: { url: "https://acme.example", githubLinks: ["not an address"] } }, siteKey, githubOwner), false);
});

test("a link found on the project's site is confirmed only when the repository's own homepage names that site", () => {
  const acme = { market: null, links: null, site: { url: "https://acme.example/", githubLinks: ["https://github.com/acme/core"] } };
  const say = (source: Dev["source"], homepage: string | null, token: Parameters<typeof confirmedBy>[1] = acme) => confirmedBy({ repo: "acme/core", homepage, source }, token, siteKey, githubOwner);
  assert.equal(say("website", null), false, "the site cannot vouch for its own link");
  assert.equal(say("website", "https://other.example"), false);
  assert.equal(say("website", "https://acme.example"), true);
  assert.equal(say("website", "https://docs.acme.example/start"), true);
  assert.equal(say("coingecko", null), true, "the site links to the owner of CoinGecko's repository");
  assert.equal(say("coingecko", "https://acme.example", { ...acme, site: { url: "https://acme.example/", githubLinks: [] } }), true);
  assert.equal(say("coingecko", null, { ...acme, site: { url: "https://acme.example/", githubLinks: [] } }), false);
});

test("two addresses are one site by their whole host, or as a subdomain, and never by a host or suffix open to anybody", () => {
  assert.equal(wholeHost("https://WWW.Acme.Example./x"), "acme.example");
  assert.equal(wholeHost("https://www.example"), "www.example");
  assert.equal(wholeHost("not a link"), null);
  const same = [
    ["https://acme.example", "http://www.ACME.example/docs"], ["https://docs.acme.example", "https://acme.example"], ["https://acme.example", "https://a.b.acme.example"],
    ["https://acme.github.io/site", "https://acme.github.io"], ["https://acme.vercel.app", "https://acme.vercel.app/x"], ["https://docs.acme.co.uk", "https://acme.co.uk"], ["https://acme.com.au", "https://www.acme.com.au"],
  ];
  for (const [a, b] of same) { assert.equal(sameSite(a, b), true, `${a} ${b}`); assert.equal(sameSite(b, a), true, `${b} ${a}`); }
  const shared = ["github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "web.app", "firebaseapp.com", "gitbook.io", "notion.site", "wixsite.com", "webflow.io", "framer.website", "framer.app", "super.site", "medium.com", "substack.com", "linktr.ee", "x.com", "t.me", "co.uk", "com.au", "com.br", "co.jp"];
  for (const s of shared) {
    assert.equal(sameSite(`https://acme.${s}`, `https://other.${s}`), false, `two names under ${s}`);
    assert.equal(sameSite(`https://acme.${s}`, `https://${s}`), false, `a name under ${s} and ${s} itself`);
  }
  for (const s of ["x.com", "t.me", "linktr.ee", "medium.com", "github.com", "sites.google.com", "docs.google.com", "gist.github.com", "app.gitbook.com", "mobile.twitter.com", "pump.fun", "bags.fm", "dexscreener.com", "solscan.io"]) assert.equal(sameSite(`https://${s}/acme`, `https://${s}/other`), false, `two pages of ${s}`);
  for (const [a, b] of [["https://app.acme.example", "https://docs.acme.example"], ["https://notacme.example", "https://acme.example"], ["https://acme.example", ""], ["https://acme.example", null]] as const) assert.equal(sameSite(a, b), false, `${a} ${b}`);
});

test("a shared host does not confirm a repository, whichever source gave the link", () => {
  const on = (url: string) => ({ market: null, links: null, site: { url, githubLinks: [] as string[] } });
  for (const source of ["website", "coingecko"] as const) {
    const say = (homepage: string, url: string) => confirmedBy({ repo: "acme/core", homepage, source }, on(url), siteKey, githubOwner);
    assert.equal(say("https://stranger.github.io", "https://acme.github.io"), false);
    assert.equal(say("https://acme.github.io", "https://acme.github.io"), true);
    assert.equal(say("https://x.com/stranger", "https://x.com/acme"), false);
    assert.equal(say("https://stranger.co.uk", "https://acme.co.uk"), false);
  }
});

test("a repeating failure is logged at most once a minute for one job, and jobs do not silence each other", () => {
  const last = new Map<string, number>();
  assert.equal(shouldLog(last, "site", T0), true);
  assert.equal(shouldLog(last, "site", T0 + 1), false);
  assert.equal(shouldLog(last, "site", T0 + LOG_EVERY_MS - 1), false);
  assert.equal(shouldLog(last, "dev", T0 + 2), true);
  assert.equal(shouldLog(last, "site", T0 + LOG_EVERY_MS), true);
  assert.equal(shouldLog(last, "site", T0 + LOG_EVERY_MS + 5), false);
  assert.equal(shouldLog(last, "site", T0 - 5 * MIN), true, "a clock set back does not silence the log");
});

test("a log line says an error's class and short code and never its message", () => {
  const secret = "https://api.example/?key=SECRET <html>stranger's words</html>";
  assert.equal(describeError(new Error(secret)), "Error");
  assert.equal(describeError(new TypeError(secret)), "TypeError");
  assert.equal(describeError(Object.assign(new Error(secret), { code: "ECONNREFUSED" })), "Error ECONNREFUSED");
  assert.equal(describeError(Object.assign(new Error(secret), { code: "57014" })), "Error 57014");
  assert.equal(describeError(Object.assign(new Error("x"), { name: secret, code: secret })), "Error");
  assert.equal(describeError({ name: "a name with spaces", code: 42 }), "Error");
  for (const odd of [secret, 7, null, undefined]) assert.equal(describeError(odd), "unknown");
  class Named extends Error {
    override name = "RateLimited";
  }
  assert.equal(describeError(new Named(secret)), "RateLimited");
});

test("the limiter lets two calls run at once and the rest wait their turn in order", async () => {
  const gate = limiter(2);
  let running = 0;
  let most = 0;
  const order: number[] = [];
  const work = (i: number) => gate(async () => {
    running += 1;
    most = Math.max(most, running);
    order.push(i);
    await new Promise((r) => setImmediate(r));
    running -= 1;
    return i;
  });
  const calls = [0, 1, 2, 3, 4, 5, 6].map(work);
  // a newcomer that arrives while others wait must not jump ahead of them
  const late = Promise.resolve().then(() => work(7));
  assert.deepEqual(await Promise.all([...calls, late]), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(most, 2);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7]);
  await assert.rejects(gate(async () => { throw new Error("no"); }), /no/);
  assert.equal(await gate(async () => "after a failure the place is free again"), "after a failure the place is free again");
  assert.equal(running, 0);
});

// ---- the loop, against a made-up world ------------------------------------------------------------------------------

const market = (over: Partial<Market> = {}): Market => ({
  symbol: "SMP", name: "sample token", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 1200, firstPoolAt: "2025-01-01T00:00:00.000Z",
  mintDisabled: true, freezeDisabled: true, topHoldersPct: 12, ...over,
});
const links = (over: Partial<Links> = {}): Links => ({ cgId: "sample", cgRepos: [], cgHomepage: null, ...over });
const site = (over: Partial<Site> = {}): Site => ({ url: "https://sample.example/", ok: true, status: 200, textLen: 4000, githubLinks: [], docsLink: null, mentionsMint: false, error: null, ...over });
const repoRead = (over: Partial<Omit<Dev, "confirmed">> = {}): Omit<Dev, "confirmed"> => ({
  repo: "sample/core", url: "https://github.com/sample/core", source: "coingecko", fork: false, license: "MIT", createdAt: "2024-01-01T00:00:00.000Z", pushedAt: "2026-12-19T00:00:00.000Z",
  stars: 10, weeks: [], contributors: 3, releases12m: 2, repos: ["sample/core"], homepage: null, ...over,
});
const row = (mint: string, over: Partial<TokenRow> = {}): TokenRow => ({
  mint, symbol: "SMP", name: "sample token", priority: 0, score: null, verdict: "scanning", commits90: null, pushedAt: null, confirmed: null, weeks: null,
  market: market(), links: null, site: null, dev: null, marketAt: new Date(T0).toISOString(), linksAt: null, siteAt: null, devAt: null, scoredAt: null, hasIcon: false, ...over,
});
/** A stand-in for the scoring rule: the score says which facts the row held when it was graded. */
const grade = (t: TokenRow): Grades => ({ criteria: [], score: (t.links ? 1 : 0) + (t.site ? 2 : 0) + (t.dev ? 4 : 0) + (t.market ? 8 : 0), verdict: t.dev ? "some" : "scanning", commits90: null });

class RateLimited extends Error { override name = "RateLimited"; }
class Pending extends Error { override name = "Pending"; }

type Queue = "links" | "site" | "dev" | "icon";
type World = ReturnType<typeof world>;
function world(start: { held?: boolean; meta?: Record<string, string> } = {}) {
  const w = {
    now: T0,
    held: start.held ?? true,
    lines: [] as string[],
    calls: [] as string[],
    tokens: new Map<string, TokenRow>(),
    meta: new Map<string, string>(Object.entries(start.meta ?? { [META.market]: new Date(T0).toISOString(), [META.rules]: "1" })),
    due: { links: [], site: [], dev: [], icon: [] } as Record<Queue, string[]>,
    asked: [] as { kind: Queue; before: string; exclude: string[]; withoutRepo: boolean }[],
    /** The tokens of the made-up world that are visitors' lookups. */
    visitors: new Set<string>(),
    unlisted: [] as string[][],
    short: false,
    expired: [] as string[],
    lookups: [] as string[],
    listed: [] as { mint: string; market: Market; priority: number }[][],
    scores: [] as { mint: string; score: number | null }[],
    icons: [] as { mint: string; webp: Buffer | null }[],
    budget: { remaining: 60, resetAt: 0 },
    token: false,
    verified: (async () => []) as ReaderSources["jupiterVerified"],
    one: (async () => null) as ReaderSources["jupiterOne"],
    cg: (async () => links()) as ReaderSources["coingeckoLinks"],
    page: (async (url: string) => site({ url })) as ReaderSources["readSite"],
    repo: (async () => null) as ReaderSources["readRepo"],
    picture: (async () => null) as ReaderSources["readIcon"],
    failStore: null as string | null,
  };
  const call = (name: string) => {
    w.calls.push(name);
    if (w.failStore === name) throw Object.assign(new Error("connection string postgres://user:SECRET@host"), { code: "57P01" });
  };
  const store: ReaderStore = {
    async takeLease(id, ttlMs) { call("takeLease"); assert.equal(ttlMs, LEASE_MS); assert.ok(id.length > 0); return w.held; },
    async getMeta(key) { call(`getMeta ${key}`); return w.meta.get(key) ?? null; },
    async setMeta(key, value) { call(`setMeta ${key}`); w.meta.set(key, value); },
    async upsertListed(rows) {
      call("upsertListed");
      w.listed.push(rows);
      for (const r of rows) w.tokens.set(r.mint, row(r.mint, { ...w.tokens.get(r.mint), market: r.market, priority: r.priority }));
    },
    async unlistMissing(mints) { call("unlistMissing"); w.unlisted.push(mints); return w.short ? null : 0; },
    async expireLookups(before) { call("expireLookups"); w.expired.push(before.toISOString()); return 0; },
    async getToken(mint) { call(`getToken ${mint}`); return w.tokens.get(mint) ?? null; },
    async saveFacts(mint, facts, at) {
      call(`saveFacts ${mint} ${Object.keys(facts).join(",")}`);
      const t = w.tokens.get(mint) ?? row(mint, { market: null, marketAt: null });
      const iso = at.toISOString();
      if ("market" in facts) Object.assign(t, { market: facts.market, marketAt: iso });
      if ("links" in facts) Object.assign(t, { links: facts.links, linksAt: iso });
      if ("site" in facts) Object.assign(t, { site: facts.site, siteAt: iso });
      if ("dev" in facts) Object.assign(t, { dev: facts.dev, devAt: iso });
      w.tokens.set(mint, t);
      for (const kind of ["links", "site", "dev"] as const) if (kind in facts) w.due[kind] = w.due[kind].filter((m) => m !== mint);
      if ("market" in facts) w.lookups = w.lookups.filter((m) => m !== mint);
    },
    async saveScore(mint, grades, dev, at) {
      call(`saveScore ${mint}`);
      const t = w.tokens.get(mint);
      assert.ok(t, "a score is saved only for a row that is there");
      assert.equal(dev, t.dev, "the score is saved beside the row's own code facts");
      Object.assign(t, { score: grades.score, verdict: grades.verdict, scoredAt: at.toISOString() });
      w.scores.push({ mint, score: grades.score });
    },
    async saveIcon(mint, webp) { call(`saveIcon ${mint}`); w.icons.push({ mint, webp }); w.due.icon = w.due.icon.filter((m) => m !== mint); },
    async nextFor(kind, before, opts) {
      call(`nextFor ${kind}`);
      const exclude = opts?.exclude ?? [];
      w.asked.push({ kind, before: before.toISOString(), exclude, withoutRepo: opts?.withoutRepo === true });
      const side = (m: string) => (w.visitors.has(m) ? "lookup" : "list");
      const mint = w.due[kind].find((m) => !exclude.includes(m) && (!opts?.from || side(m) === opts.from));
      return mint ? (w.tokens.get(mint) ?? null) : null;
    },
    async pendingLookups(limit) { call("pendingLookups"); return w.lookups.slice(0, limit); },
    async dropLookup(mint) { call(`dropLookup ${mint}`); w.lookups = w.lookups.filter((m) => m !== mint); w.tokens.delete(mint); },
    async scoredAfter(cursor, limit) {
      call(`scoredAfter ${cursor}`);
      return [...w.tokens.values()].filter((t) => t.scoredAt !== null && t.mint > cursor).map((t) => t.mint).sort().slice(0, limit);
    },
  };
  const sources: ReaderSources = {
    githubBudget: w.budget,
    githubReady: (calls) => w.budget.remaining >= calls,
    siteKey, githubOwner,
    jupiterVerified: () => { w.calls.push("jupiterVerified"); return w.verified(); },
    jupiterOne: (mint) => { w.calls.push(`jupiterOne ${mint}`); return w.one(mint); },
    coingeckoLinks: (mint) => { w.calls.push(`coingeckoLinks ${mint}`); return w.cg(mint); },
    readSite: (url, mint) => { w.calls.push(`readSite ${url}`); return w.page(url, mint); },
    readRepo: (url, source) => { w.calls.push(`readRepo ${url} ${source}`); return w.repo(url, source); },
    readIcon: (url) => { w.calls.push(`readIcon ${url}`); return w.picture(url); },
    failureOf: (error): Failure => (error instanceof RateLimited ? "limited" : error instanceof Pending ? "pending" : "other"),
  };
  const deps: ReaderDeps = { id: "test-process", now: () => w.now, log: (line) => w.lines.push(line), rulesVersion: 1, githubToken: () => w.token, store, sources, grade };
  const reader = createReader(deps);
  return Object.assign(w, {
    /** One tick and every job it started, then the clock moves on by one tick. */
    async tick() {
      await reader.tick();
      await reader.settled();
      w.now += TICK_MS;
    },
    reader,
    add(mint: string, over: Partial<TokenRow> = {}) { w.tokens.set(mint, row(mint, over)); return mint; },
    count: (name: string) => w.calls.filter((c) => c === name || c.startsWith(`${name} `)).length,
  });
}
const outside = (w: World) => w.calls.filter((c) => /^(jupiter|coingecko|read)/.test(c));

test("a process that does not hold the lease does nothing that tick", async () => {
  const w = world({ held: false, meta: {} });
  w.lookups = ["asked"];
  w.due.links = [w.add("a")];
  await w.tick();
  await w.tick();
  assert.deepEqual(w.calls, ["takeLease", "takeLease"]);
  assert.deepEqual(w.lines, []);
  assert.equal(w.meta.size, 0, "not a row written");
});

test("a holder renews its lease every tick, leaves GitHub's budget, and writes the budget again only when it changes", async () => {
  const w = world();
  await w.tick();
  assert.deepEqual(JSON.parse(w.meta.get(META.github) ?? ""), { remaining: 60, resetAt: 0, token: false });
  await w.tick();
  assert.equal(w.count("takeLease"), 2);
  assert.equal(w.count("setMeta"), 1, "a quiet tick writes nothing but the lease");
  assert.equal(w.count(`setMeta ${META.github}`), 1);
  w.budget.remaining = 4990;
  w.budget.resetAt = 1_800_000_000;
  w.token = true;
  await w.tick();
  assert.deepEqual(JSON.parse(w.meta.get(META.github) ?? ""), { remaining: 4990, resetAt: 1_800_000_000, token: true });
  assert.equal(w.count(`setMeta ${META.github}`), 2);
  assert.deepEqual(outside(w), [], "with nothing due, nothing outside is asked");
});

test("the verified list is read when due, ranked larger first, and not again for 30 minutes", async () => {
  const w = world({ meta: { [META.rules]: "1" } });
  w.verified = async () => [{ mint: "small", market: market({ name: "small one" }), size: 10 }, { mint: "large", market: market({ name: "large one" }), size: 5000 }];
  await w.tick();
  assert.equal(w.count("jupiterVerified"), 1);
  assert.deepEqual(w.listed[0].map((r) => [r.mint, r.priority, r.market.name]), [["large", 2, "large one"], ["small", 1, "small one"]]);
  assert.deepEqual(Object.keys(w.listed[0][0]).sort(), ["market", "mint", "priority"], "the size that ordered the list is not handed to the store");
  assert.equal(w.meta.get(META.market), new Date(T0).toISOString());
  for (let i = 0; i < 5; i += 1) await w.tick();
  assert.equal(w.count("jupiterVerified"), 1);
  w.now = T0 + MARKET_EVERY_MS;
  await w.tick();
  assert.equal(w.count("jupiterVerified"), 2);
  assert.deepEqual(w.lines, []);
});

test("a list that cannot be read is logged once, tried again after two minutes, and stamps nothing", async () => {
  const w = world({ meta: { [META.rules]: "1" } });
  w.verified = async () => { throw new Error("body: <html>secret</html>"); };
  await w.tick();
  await w.tick();
  assert.equal(w.count("jupiterVerified"), 1);
  assert.deepEqual(w.lines, ["groundwork: market failed (Error). The reader goes on."]);
  assert.equal(w.meta.has(META.market), false);
  w.verified = async () => [];
  w.now = T0 + MARKET_RETRY_MS;
  await w.tick();
  assert.equal(w.count("jupiterVerified"), 2);
  assert.equal(w.count("upsertListed"), 0, "an empty list is a failed read, not a list of nothing");
  assert.equal(w.lines.length, 2);
  assert.equal(w.lines[1], "groundwork: market failed (EmptyList). The reader goes on.");
  w.verified = async () => [{ mint: "one", market: market(), size: 1 }];
  w.now = T0 + 2 * MARKET_RETRY_MS;
  await w.tick();
  assert.equal(w.count("upsertListed"), 1);
  assert.equal(w.meta.get(META.market), new Date(T0 + 2 * MARKET_RETRY_MS).toISOString());
});

test("after the list is read, every row that has a score is scored again, and rows without one are left alone", async () => {
  const w = world({ meta: { [META.rules]: "1" } });
  w.add("scored-a", { scoredAt: new Date(T0 - MIN).toISOString(), links: links(), site: site(), score: 0 });
  w.add("scored-b", { scoredAt: new Date(T0 - MIN).toISOString(), score: 0 });
  w.add("unscored");
  w.verified = async () => [{ mint: "scored-a", market: market(), size: 2 }];
  await w.tick();
  await w.tick();
  assert.deepEqual(w.scores, [{ mint: "scored-a", score: 11 }, { mint: "scored-b", score: 8 }]);
  assert.equal(w.count("setMeta rules_version"), 0, "the rule did not change, so its version is not written");
  await w.tick();
  assert.equal(w.scores.length, 2, "one pass, not one every tick");
});

test("a change of rule scores every stored row once, in batches, and only then records the new version", async () => {
  const w = world({ meta: { [META.market]: new Date(T0).toISOString(), [META.rules]: "0" } });
  const n = SWEEP_BATCH + 5;
  for (let i = 0; i < n; i += 1) w.add(`m${String(i).padStart(4, "0")}`, { scoredAt: new Date(T0 - MIN).toISOString() });
  await w.tick(); // finds the stored version differs
  assert.equal(w.scores.length, 0);
  await w.tick(); // the first batch
  assert.equal(w.scores.length, SWEEP_BATCH);
  assert.equal(w.meta.get(META.rules), "0", "not recorded while rows still carry old scores");
  await w.tick(); // the rest
  assert.equal(w.scores.length, n);
  assert.equal(new Set(w.scores.map((s) => s.mint)).size, n, "each row once");
  assert.equal(w.meta.get(META.rules), "1");
  await w.tick();
  await w.tick();
  assert.equal(w.scores.length, n);
  assert.equal(w.count(`getMeta ${META.rules}`), 1, "the version is asked for once, not every tick");

  const fresh = world({ meta: { [META.market]: new Date(T0).toISOString() } });
  for (let i = 0; i < 3; i += 1) await fresh.tick();
  assert.equal(fresh.meta.get(META.rules), "1", "a database the reader never ran against gets the version too");
});

test("a rescore that runs out of time goes on from where it stopped on the next tick", async () => {
  const w = world({ meta: { [META.market]: new Date(T0).toISOString(), [META.rules]: "0" } });
  for (const mint of ["a", "b", "c", "d"]) w.add(mint, { scoredAt: new Date(T0 - MIN).toISOString() });
  const slow = createReader({
    id: "slow", now: () => w.now, log: (line) => w.lines.push(line), rulesVersion: 1, githubToken: () => false,
    store: { ...storeOf(w), saveScore: async (mint, grades) => { w.scores.push({ mint, score: grades.score }); w.now += 1_000; } },
    sources: sourcesOf(w), grade,
  });
  const tick = async () => { await slow.tick(); await slow.settled(); };
  await tick();
  await tick();
  assert.deepEqual(w.scores.map((s) => s.mint), ["a", "b"], "two rows took the tick's whole share of time");
  assert.equal(w.meta.get(META.rules), "0");
  await tick();
  assert.deepEqual(w.scores.map((s) => s.mint), ["a", "b", "c", "d"]);
  assert.equal(w.meta.get(META.rules), "1");
});

test("a visitor's lookup is adopted when Jupiter knows the address and dropped when it does not", async () => {
  const w = world();
  w.lookups = ["known", "unknown"];
  w.one = async (mint) => (mint === "known" ? market({ name: "asked for" }) : null);
  await w.tick();
  assert.equal(w.tokens.get("known")?.market?.name, "asked for");
  assert.deepEqual(w.scores, [{ mint: "known", score: 8 }], "a saved fact is followed by a rescore");
  await w.tick();
  assert.equal(w.count("dropLookup unknown"), 1);
  assert.deepEqual(w.lookups, []);
  await w.tick();
  assert.equal(w.count("jupiterOne"), 2, "nothing waits, so nothing is asked");
  assert.deepEqual(w.lines, []);
});

test("a lookup Jupiter cannot answer just now is kept, set aside, and does not hold up the next one", async () => {
  const w = world();
  w.lookups = ["flaky", "fine"];
  w.one = async (mint) => { if (mint === "flaky") throw new RateLimited("slow down"); return market(); };
  await w.tick();
  assert.deepEqual(w.lookups, ["flaky", "fine"], "a failure is not an answer: the row is not dropped");
  assert.equal(w.count("dropLookup"), 0);
  assert.deepEqual(w.lines, ["groundwork: lookup failed (RateLimited). The reader goes on."]);
  await w.tick();
  assert.deepEqual(w.lookups, ["flaky"]);
  assert.equal(w.count("jupiterOne flaky"), 1);
  w.now = T0 + LIMITED_WAIT_MS + TICK_MS;
  w.one = async () => market();
  await w.tick();
  assert.deepEqual(w.lookups, []);
});

test("links are read at CoinGecko's pace, one token at a time, each followed by a rescore", async () => {
  const w = world();
  w.due.links = [w.add("a"), w.add("b")];
  w.cg = async (mint) => links({ cgId: mint });
  await w.tick();
  assert.equal(w.tokens.get("a")?.links?.cgId, "a");
  assert.equal(w.asked.find((a) => a.kind === "links")?.before, new Date(T0 - LINKS_STALE_MS).toISOString());
  for (let i = 0; i < 4; i += 1) await w.tick();
  assert.equal(w.count("coingeckoLinks"), 1, "the 13 second gap is not over yet");
  await w.tick();
  await w.tick();
  assert.equal(w.count("coingeckoLinks"), 2);
  assert.deepEqual(w.scores.map((s) => s.mint), ["a", "b"]);
});

test("CoinGecko saying slow down makes every token wait two minutes; another failure sets only that token aside", async () => {
  const w = world();
  w.due.links = [w.add("a"), w.add("b")];
  w.cg = async () => { throw new RateLimited("429"); };
  await w.tick();
  w.now = T0 + LIMITED_WAIT_MS - TICK_MS;
  await w.tick();
  assert.equal(w.count("coingeckoLinks"), 1);
  w.cg = async (mint) => { if (mint === "a") throw new Error("bad answer"); return links(); };
  w.now = T0 + LIMITED_WAIT_MS + TICK_MS;
  await w.tick();
  assert.equal(w.count("coingeckoLinks a"), 2, "the token was not set aside by the limit");
  w.now += CG_GAP_MS;
  await w.tick();
  assert.deepEqual(w.asked.filter((a) => a.kind === "links").at(-1)?.exclude, ["a"]);
  assert.equal(w.count("coingeckoLinks b"), 1);
  assert.deepEqual(w.due.links, ["a"]);
});

test("CoinGecko's and GitHub's turns: at most one in three goes to a lookup while listed tokens wait, and lookups take the free ones", async () => {
  assert.equal(LISTED_TURNS_PER_LOOKUP, 2);
  const listed = ["l1", "l2", "l3", "l4"];
  const visitors = ["v1", "v2", "v3", "v4"];
  const setUp = () => {
    const w = world();
    for (const m of visitors) w.visitors.add(m);
    return w;
  };
  const cg = setUp();
  // the lookups stand first in the queue, as their priority puts them
  cg.due.links = [...visitors, ...listed].map((m) => cg.add(m));
  for (let i = 0; i < 8; i += 1) { await cg.tick(); cg.now += CG_GAP_MS; }
  assert.deepEqual(outside(cg).map((c) => c.split(" ")[1]), ["v1", "l1", "l2", "v2", "l3", "l4", "v3", "v4"]);

  const gh = setUp();
  gh.due.dev = [...visitors, ...listed].map((m) => gh.add(m, { links: links({ cgRepos: [`https://github.com/sample/${m}`] }), site: site() }));
  gh.repo = async (_url, source) => repoRead({ source });
  for (let i = 0; i < 8; i += 1) await gh.tick();
  assert.deepEqual(outside(gh).map((c) => c.split(" ")[1].split("/").at(-1)), ["v1", "l1", "l2", "v2", "l3", "l4", "v3", "v4"]);

  // a stream of lookups that never ends still leaves two turns in three
  const flood = setUp();
  flood.due.links = Array.from({ length: 20 }, (_, i) => flood.add(`l${i}`));
  for (let i = 0; i < 30; i += 1) {
    const mint = flood.add(`flood${i}`);
    flood.visitors.add(mint);
    flood.due.links = [mint, ...flood.due.links];
    await flood.tick();
    flood.now += CG_GAP_MS;
  }
  assert.equal(outside(flood).filter((c) => c.includes("flood")).length, 10);
  assert.equal(outside(flood).filter((c) => /Links l\d/.test(c)).length, 20);
});

test("a token without a repository takes no turn of GitHub's away from a lookup", async () => {
  const w = world();
  w.visitors.add("v1"); w.visitors.add("v2");
  const code = (m: string) => ({ links: links({ cgRepos: [`https://github.com/sample/${m}`] }), site: site() });
  w.due.dev = [w.add("v1", code("v1")), w.add("v2", code("v2")), w.add("none1", { links: links(), site: site() }), w.add("none2", { links: links(), site: site() }), w.add("l1", code("l1")), w.add("l2", code("l2"))];
  for (let i = 0; i < 6; i += 1) await w.tick();
  assert.deepEqual(outside(w).map((c) => c.split(" ")[1].split("/").at(-1)), ["v1", "l1", "l2", "v2"]);
});

test("after the list is stored, what it no longer names is marked; a short answer marks nothing and is noted once", async () => {
  const w = world({ meta: { [META.rules]: "1" } });
  w.verified = async () => [{ mint: "small", market: market(), size: 10 }, { mint: "large", market: market(), size: 5000 }];
  await w.tick();
  assert.deepEqual(w.unlisted, [["large", "small"]]);
  assert.ok(w.calls.indexOf("upsertListed") < w.calls.indexOf("unlistMissing"));
  assert.deepEqual(w.lines, []);
  w.short = true;
  w.now = T0 + MARKET_EVERY_MS;
  await w.tick();
  assert.equal(w.unlisted.length, 2);
  assert.deepEqual(w.lines, ["groundwork: unlist failed (ShortList). The reader goes on."]);
  assert.equal(w.meta.get(META.market), new Date(T0 + MARKET_EVERY_MS).toISOString(), "what it did name was stored, so the read counts");
  // a list that cannot be read or is empty never gets that far
  for (const verified of [async () => [], async () => { throw new Error("no"); }]) {
    const bad = world({ meta: { [META.rules]: "1" } });
    bad.verified = verified;
    await bad.tick();
    assert.deepEqual(bad.unlisted, []);
  }
});

test("lookups nobody asked for in 30 days are deleted, looked for once an hour", async () => {
  const w = world();
  await w.tick();
  await w.tick();
  assert.equal(LOOKUP_KEEP_MS, 30 * 24 * 60 * MIN);
  assert.deepEqual(w.expired, [new Date(T0 - LOOKUP_KEEP_MS).toISOString()]);
  w.now = T0 + 60 * MIN;
  await w.tick();
  assert.equal(w.expired.length, 2);
});

test("the site is the list's address, else CoinGecko's; a token with neither is saved as read with no site", async () => {
  const w = world();
  w.due.site = [
    w.add("listed", { links: links({ cgHomepage: "https://cg.example" }), linksAt: "x" }),
    w.add("cg-only", { market: market({ website: null }), links: links({ cgHomepage: "https://cg.example" }), linksAt: "x" }),
    w.add("none", { market: market({ website: null }), links: links(), linksAt: "x" }),
  ];
  for (let i = 0; i < 3; i += 1) await w.tick();
  assert.deepEqual(outside(w), ["readSite https://sample.example", "readSite https://cg.example"]);
  assert.equal(w.tokens.get("listed")?.site?.url, "https://sample.example");
  assert.equal(w.tokens.get("none")?.site, null);
  assert.ok(w.tokens.get("none")?.siteAt, "read, and there was nothing to read");
  assert.deepEqual(w.scores.map((s) => s.mint), ["listed", "cg-only", "none"]);
  assert.equal(w.asked.find((a) => a.kind === "site")?.before, new Date(T0 - SITE_STALE_MS).toISOString());
});

test("code: the first link that reads is kept, and it is confirmed when the site and the repository point at each other", async () => {
  const w = world();
  w.due.dev = [w.add("t", {
    links: links({ cgRepos: ["https://github.com/gone/away", "https://github.com/sample/core"] }),
    site: site({ githubLinks: ["https://github.com/sample/web"] }), linksAt: "x", siteAt: "x", priority: 1_000_000,
  })];
  w.repo = async (url, source) => (url.includes("gone") ? null : repoRead({ source }));
  await w.tick();
  assert.deepEqual(outside(w), ["readRepo https://github.com/gone/away coingecko", "readRepo https://github.com/sample/core coingecko"]);
  const dev = w.tokens.get("t")?.dev;
  assert.equal(dev?.repo, "sample/core");
  assert.equal(dev?.confirmed, true);
  assert.deepEqual(w.scores, [{ mint: "t", score: 15 }]);
  assert.equal(w.asked.find((a) => a.kind === "dev")?.before, new Date(T0 - DEV_STALE_MS).toISOString());
});

test("code: a token with no link, or whose links do not read, is saved as read with no code", async () => {
  const w = world();
  w.due.dev = [w.add("no-link", { links: links(), site: site() }), w.add("dead-link", { links: links({ cgRepos: ["https://github.com/gone/away"] }), site: site() })];
  await w.tick();
  await w.tick();
  assert.deepEqual(outside(w), ["readRepo https://github.com/gone/away coingecko"]);
  for (const mint of ["no-link", "dead-link"]) {
    assert.equal(w.tokens.get(mint)?.dev, null);
    assert.ok(w.tokens.get(mint)?.devAt);
  }
});

test("code: with GitHub's budget spent only tokens with no repository are asked for, and none of them costs a call", async () => {
  const w = world();
  w.budget.remaining = 4;
  w.due.dev = [w.add("no-link", { links: links(), site: site() })];
  await w.tick();
  assert.equal(w.asked.find((a) => a.kind === "dev")?.withoutRepo, true);
  assert.deepEqual(outside(w), []);
  assert.ok(w.tokens.get("no-link")?.devAt);
  w.budget.remaining = 5;
  w.now += QUIET_MS;
  await w.tick();
  assert.equal(w.asked.filter((a) => a.kind === "dev").at(-1)?.withoutRepo, false);
});

test("code: GitHub still counting is not logged, the token waits 45 seconds, and others are read meanwhile", async () => {
  const w = world();
  const withRepo = { links: links({ cgRepos: ["https://github.com/sample/core"] }), site: site() };
  w.due.dev = [w.add("counting", withRepo), w.add("other", { links: links(), site: site() })];
  w.repo = async () => { throw new Pending("202"); };
  await w.tick();
  assert.deepEqual(w.lines, []);
  assert.equal(w.tokens.get("counting")?.devAt, null, "nothing is saved for it");
  await w.tick();
  assert.deepEqual(w.asked.filter((a) => a.kind === "dev").at(-1)?.exclude, ["counting"]);
  assert.ok(w.tokens.get("other")?.devAt);
  w.repo = async (_url, source) => repoRead({ source });
  w.now = T0 + 45_000;
  await w.tick();
  assert.equal(w.tokens.get("counting")?.dev?.repo, "sample/core");
  assert.equal(w.tokens.get("counting")?.dev?.confirmed, false, "only CoinGecko names it, and nothing points back");
});

test("code: any other failure sets the token aside for ten minutes and is logged without the error's words", async () => {
  const w = world();
  w.due.dev = [w.add("t", { links: links({ cgRepos: ["https://github.com/sample/core"] }), site: site() })];
  w.repo = async () => { throw Object.assign(new Error("Bearer ghp_SECRET was refused"), { code: "ETIMEDOUT" }); };
  await w.tick();
  assert.deepEqual(w.lines, ["groundwork: dev failed (Error ETIMEDOUT). The reader goes on."]);
  w.now = T0 + 10 * MIN - TICK_MS;
  await w.tick();
  assert.equal(w.count("readRepo"), 1);
  w.now = T0 + 10 * MIN + QUIET_MS;
  await w.tick();
  assert.equal(w.count("readRepo"), 2);
  assert.ok(w.lines.every((line) => line.startsWith("groundwork: ") && !line.includes("SECRET") && !line.includes("\n")));
});

test("pictures: one per tick at most, a token with no picture address is saved as tried, and no rescore follows", async () => {
  const w = world();
  const bytes = Buffer.from("made-up picture bytes");
  w.due.icon = [w.add("has", { market: market({ icon: "https://pictures.example/a.png" }) }), w.add("has-too", { market: market({ icon: "https://pictures.example/b.png" }) }), w.add("none")];
  w.picture = async (url) => (url.endsWith("a.png") ? bytes : null);
  await w.tick();
  assert.equal(w.count("readIcon"), 1);
  await w.tick();
  await w.tick();
  assert.deepEqual(outside(w), ["readIcon https://pictures.example/a.png", "readIcon https://pictures.example/b.png"]);
  assert.deepEqual(w.icons, [{ mint: "has", webp: bytes }, { mint: "has-too", webp: null }, { mint: "none", webp: null }]);
  assert.deepEqual(w.scores, []);
  assert.equal(w.asked.find((a) => a.kind === "icon")?.before, new Date(T0 - ICON_STALE_MS).toISOString());
});

test("a queue found empty is left alone for a few seconds, and asked again at once when something is saved", async () => {
  const w = world();
  await w.tick();
  await w.tick();
  assert.equal(w.count("nextFor site"), 1);
  w.now = T0 + QUIET_MS;
  await w.tick();
  assert.equal(w.count("nextFor site"), 2);
  w.lookups = ["asked"];
  w.one = async () => market();
  await w.tick(); // adopts the lookup, which wakes the queues
  await w.tick();
  assert.equal(w.count("nextFor site"), 3);
});

test("a database that fails is logged once a minute, never with its error's words, and the loop keeps ticking", async () => {
  const w = world();
  w.failStore = "takeLease";
  for (let i = 0; i < 10; i += 1) await w.tick();
  assert.deepEqual(w.lines, ["groundwork: lease failed (Error 57P01). The reader goes on."]);
  w.now = T0 + LOG_EVERY_MS;
  await w.tick();
  assert.equal(w.lines.length, 2);
  w.failStore = "nextFor site";
  w.now += LOG_EVERY_MS;
  await w.tick();
  assert.equal(w.lines.at(-1), "groundwork: site failed (Error 57P01). The reader goes on.");
  w.failStore = null;
  w.due.site = [w.add("t", { links: links() })];
  await w.tick();
  assert.ok(w.tokens.get("t")?.siteAt, "the next tick reads as if nothing happened");
  assert.ok(w.lines.every((line) => !line.includes("SECRET")));
});

test("every source failing at once never throws out of a tick", async () => {
  const w = world({ meta: {} });
  const boom = async () => { throw new Error("down"); };
  Object.assign(w, { verified: boom, one: boom, cg: boom, page: boom, repo: boom, picture: boom });
  w.lookups = ["asked"];
  const facts = { links: links({ cgRepos: ["https://github.com/sample/core"] }), site: site(), market: market({ icon: "https://pictures.example/a.png" }) };
  for (const kind of ["links", "site", "dev", "icon"] as const) w.due[kind] = [w.add(`for-${kind}`, facts)];
  for (let i = 0; i < 3; i += 1) await assert.doesNotReject(w.tick());
  assert.deepEqual([...w.lines].sort(), ["dev", "icon", "links", "lookup", "market", "site"].map((job) => `groundwork: ${job} failed (Error). The reader goes on.`));
  assert.equal(w.scores.length, 0);
});

test("a tick that is still running is never started twice, and a job still running is not started again", async () => {
  const w = world();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  w.due.site = [w.add("slow", { links: links() }), w.add("next", { links: links() })];
  w.page = async (url) => { await held; return site({ url }); };
  const reader = w.reader;
  await Promise.all([reader.tick(), reader.tick(), reader.tick()]);
  assert.equal(w.count("takeLease"), 1, "three calls at once made one tick");
  await reader.tick();
  await reader.tick();
  assert.equal(w.count("takeLease"), 3);
  assert.equal(w.count("readSite"), 1, "the site job of the first tick is still out, so no second one was started");
  assert.equal(w.count("nextFor site"), 1);
  release();
  await reader.settled();
  assert.ok(w.tokens.get("slow")?.siteAt);
  await reader.tick();
  await reader.settled();
  assert.equal(w.count("readSite"), 2);
});

test("a process that loses the lease stops, and on taking it back asks again what the other one may have changed", async () => {
  const w = world({ meta: { [META.market]: new Date(T0).toISOString(), [META.rules]: "1" } });
  await w.tick();
  assert.equal(w.count(`getMeta ${META.rules}`), 1);
  w.held = false;
  w.lookups = ["asked"];
  await w.tick();
  assert.equal(w.count("pendingLookups"), 1, "none while another process reads");
  w.held = true;
  w.meta.set(META.rules, "0");
  w.meta.delete(META.market);
  w.verified = async () => [{ mint: "one", market: market(), size: 1 }];
  await w.tick();
  assert.equal(w.count(`getMeta ${META.rules}`), 2);
  assert.equal(w.count("jupiterVerified"), 1);
  await w.tick();
  assert.equal(w.meta.get(META.rules), "1");
});

test("scores are written one at a time, each from the row as it stands", async () => {
  const w = world();
  // the site and the code of one token are read in the same tick: whichever lands last, the final score holds both
  const t = w.add("t", { links: links({ cgRepos: ["https://github.com/sample/core"] }), site: null, linksAt: "x" });
  w.due.site = [t];
  w.due.dev = [t];
  w.repo = async (_url, source) => repoRead({ source });
  await w.tick();
  assert.equal(w.scores.length, 2);
  assert.equal(w.scores.at(-1)?.score, 15, "links 1, site 2, code 4, list 8");
  assert.equal(w.tokens.get("t")?.score, 15);
});

// The made-up world's store and sources again, for a reader built by hand in one test above.
function storeOf(w: World): ReaderStore {
  return {
    takeLease: async () => w.held,
    getMeta: async (key) => w.meta.get(key) ?? null,
    setMeta: async (key, value) => { w.meta.set(key, value); },
    upsertListed: async () => {},
    unlistMissing: async () => 0,
    expireLookups: async () => 0,
    getToken: async (mint) => w.tokens.get(mint) ?? null,
    saveFacts: async () => {},
    saveScore: async () => {},
    saveIcon: async () => {},
    nextFor: async () => null,
    pendingLookups: async () => [],
    dropLookup: async () => {},
    scoredAfter: async (cursor, limit) => [...w.tokens.values()].filter((t) => t.scoredAt !== null && t.mint > cursor).map((t) => t.mint).sort().slice(0, limit),
  };
}
function sourcesOf(w: World): ReaderSources {
  return {
    githubBudget: w.budget, githubReady: () => true, siteKey, githubOwner,
    jupiterVerified: async () => [], jupiterOne: async () => null, coingeckoLinks: async () => links(), readSite: async (url) => site({ url }), readRepo: async () => null, readIcon: async () => null,
    failureOf: () => "other",
  };
}
