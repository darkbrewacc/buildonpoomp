// The pulse index's background reader: its rules (lib/groundwork/reader-rules.ts: when a job is due, the ranking
// into priority, which repository link is read, when a repository counts as confirmed, the waits and the log) and its
// loop (lib/groundwork/reader-loop.ts) run tick by tick against a made-up store, made-up sources and a clock the test
// moves. No database, no network, no timer: nothing here leaves this process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { META, createReader, type ReaderDeps, type ReaderSources, type ReaderStore } from "../lib/groundwork/reader-loop";
import {
  DEV_STALE_MS, ICON_STALE_MS, LEASE_MS, LIMITED_WAIT_MS, LISTED_PRIORITY_MAX, LOG_EVERY_MS, MARKET_EVERY_MS, MARKET_RETRY_MS, NO_SITE_PER_TICK, QUIET_MS, REPO_TRIES,
  SITE_STALE_MS, SWEEP_BATCH, TICK_MS, codeTied, confirmedBy, describeError, iconUrlOf, limiter, marketDue, metaTime, rankPriorities, repoCandidates, retryDelay, shouldLog, siteUrlOf,
  staleBefore, stillWaiting, type Failure,
} from "../lib/groundwork/reader-rules";
import { DAY_MS, KOLS_EVERY_MS, KOLS_REFUSED_MS, LAUNCH_EVERY_MS, LAUNCH_LIMITED_MS, LAUNCH_RETRY_MS, LAUNCH_STALE_MS, POINTS_HOURLY_MS, POINTS_KEEP_MS, POINTS_THIN_EVERY_MS } from "../lib/groundwork/reader-rules";
import { DEV_TRIES, GITHUB_CALLS_PER_TOKEN, LISTED_TURNS_PER_LOOKUP, LOOKUP_KEEP_MS, LOOKUP_STALE_MS, bornOf, chatLinkOf, openedOf, ownSite, sameSite, socialsOf, uncounted, wholeHost, xLinkOf } from "../lib/groundwork/reader-rules";
import { NO_FIGURES } from "../lib/groundwork/types";
import type { LaunchFacts } from "../lib/groundwork/launch-rules";
import type { Dev, Grades, Kols, Market, Site, TokenRow } from "../lib/groundwork/types";

const T0 = Date.parse("2026-12-20T12:00:00.000Z");
const MIN = 60_000;

// ---- the rules ------------------------------------------------------------------------------------------------------

test("the paces are the ones the plan names", () => {
  assert.equal(TICK_MS, 2_500);
  assert.equal(LEASE_MS, 60_000);
  assert.equal(MARKET_EVERY_MS, 10 * MIN);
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

test("the verified list is due when it was never read, after 10 minutes, and when its stamp is in the future", () => {
  assert.equal(marketDue(null, T0), true);
  assert.equal(marketDue(T0, T0), false);
  assert.equal(marketDue(T0, T0 + MARKET_EVERY_MS - 1), false);
  assert.equal(marketDue(T0, T0 + MARKET_EVERY_MS), true);
  assert.equal(marketDue(T0 + 30_000, T0), false, "a clock a few seconds off is not a reason to read again");
  assert.equal(marketDue(T0 + 10 * MIN, T0), true);
});

test("a fact is stale from the moment its age reaches the limit", () => {
  assert.equal(staleBefore(T0, SITE_STALE_MS).toISOString(), "2026-12-19T12:00:00.000Z");
  assert.equal(staleBefore(T0, ICON_STALE_MS).toISOString(), "2026-11-20T12:00:00.000Z");
});

test("a failed read waits 45 seconds when GitHub is still counting, 2 minutes when told to slow down, else 10 minutes", () => {
  assert.equal(retryDelay("pending"), 45_000);
  assert.deepEqual([1, 2, 3, 4].map((times) => retryDelay("pending", times)), [45_000, 90_000, 180_000, 360_000], "twice as long after each such answer in a row");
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

test("the site read is the coin's own, as the list names it; a page on somebody else's site is not one", () => {
  assert.equal(siteUrlOf({ website: "https://a.example" }), "https://a.example");
  for (const website of [null, "", "https://x.com/sample", "https://t.me/sample", "https://pump.fun/coin/a", "ftp://a.example", "not a link"]) assert.equal(siteUrlOf({ website }), null, String(website));
  assert.equal(siteUrlOf(null), null);
  assert.equal(iconUrlOf({ icon: "https://a.example/p.png" }), "https://a.example/p.png");
  assert.equal(iconUrlOf({ icon: null }), null);
  assert.equal(iconUrlOf(null), null);
});

test("a site of its own: a name of its own or a page built on a shared host, never a page of a platform, a market or a publisher", () => {
  for (const url of ["https://sample.example", "http://www.sample.example/a", "https://sample.vercel.app", "https://sample.github.io", "https://sample.pages.dev", "https://sites.google.com/view/sample", "https://sample.carrd.co", "https://notx.com"]) assert.equal(ownSite(url), true, url);
  for (const url of ["https://twitter.com/a", "https://mobile.twitter.com/a", "https://www.tiktok.com/@a", "https://www.instagram.com/a", "https://linktr.ee/a", "https://a.medium.com", "https://github.com/a/b", "https://docs.google.com/a", "https://dexscreener.com/solana/a", "https://www.geckoterminal.com/a", "https://solscan.io/token/a", "https://en.wikipedia.org/wiki/A", "https://knowyourmeme.com/memes/a", "javascript:alert(1)", "", null, undefined]) assert.equal(ownSite(url), false, String(url));
});

test("an X link: a profile, a community, a post or a search, rebuilt from its parts, and nothing else", () => {
  const ok = [
    ["https://x.com/sample", "profile", "https://x.com/sample"], ["https://www.twitter.com/Sample_1/?s=20", "profile", "https://x.com/Sample_1"], ["https://x.com/sample%20", "profile", "https://x.com/sample"], ["https://mobile.twitter.com/sample/media", "profile", "https://x.com/sample"],
    ["https://x.com/i/communities/19000/about", "community", "https://x.com/i/communities/19000"], ["https://x.com/sample/status/123?s=20", "post", "https://x.com/sample/status/123"], ["https://x.com/search?q=%24SMP", "search", null], ["https://x.com/hashtag/sample", "search", null],
  ] as const;
  for (const [url, kind, href] of ok) assert.deepEqual(xLinkOf(url), { kind, href }, url);
  for (const url of ["http://x.com/sample", "https://x.com", "https://x.com/home", "https://x.com/i/spaces/1", "https://x.com/i/communities/abc", "https://x.com/a-b", "https://x.com/waytoolongforahandle", "https://x.com.evil.example/sample", "https://user@x.com/sample", "https://x.com:8443/sample", "https://x.com/%E0%A4%A", "https://x.com/sample/status/abc", "words", "", null]) assert.equal(xLinkOf(url), null, String(url));
});

test("a chat link: a Telegram group or a Discord server, rebuilt from its parts, never a bot or a bare host", () => {
  const ok = [
    ["https://t.me/sample_group", "telegram", "https://t.me/sample_group"], ["https://t.me/s/sample_group/12", "telegram", "https://t.me/sample_group"], ["https://t.me/+AbCdEf123456", "telegram", "https://t.me/+AbCdEf123456"], ["https://t.me/joinchat/AbCdEf123456", "telegram", "https://t.me/joinchat/AbCdEf123456"],
    ["https://discord.gg/sample", "discord", "https://discord.gg/sample"], ["https://discord.com/invite/sample?x=1", "discord", "https://discord.gg/sample"],
  ] as const;
  for (const [url, on, href] of ok) assert.deepEqual(chatLinkOf(url), { on, href }, url);
  for (const url of ["https://t.me", "https://t.me/sample_bot", "https://t.me/call/abc", "https://t.me/ab", "http://t.me/sample_group", "https://discord.com", "https://discord.com/channels/1/2", "https://discord.gg", "https://discord.gg/<b>", "https://t.me.evil.example/sample", null]) assert.equal(chatLinkOf(url), null, String(url));
});

test("the community links are looked for in every field, a profile before a post", () => {
  const none = { twitter: null, website: null, telegram: null, discord: null };
  assert.deepEqual(socialsOf(null), { x: null, telegram: null, discord: null });
  assert.deepEqual(socialsOf({ ...none, twitter: "https://x.com/a/status/1", website: "https://x.com/sample" }).x, { kind: "profile", href: "https://x.com/sample" });
  assert.deepEqual(socialsOf({ ...none, telegram: "https://discord.gg/sample", website: "https://t.me/sample_group" }), { x: null, telegram: "https://t.me/sample_group", discord: "https://discord.gg/sample" });
  assert.deepEqual(bornOf({ graduatedAt: "b", firstPoolAt: "a" }), { at: "b", from: "graduated" });
  assert.deepEqual(bornOf({ graduatedAt: null, firstPoolAt: "a" }), { at: "a", from: "pool" });
  assert.equal(bornOf({ graduatedAt: null, firstPoolAt: null }), null);
});

test("the age a row prints counts from the earliest moment the list gives, not from the day a coin graduated", () => {
  const [pool, graduated] = ["2024-10-25T00:00:00.000Z", "2026-04-08T00:00:00.000Z"];
  assert.equal(openedOf({ firstPoolAt: pool, graduatedAt: graduated }), pool);
  assert.equal(openedOf({ firstPoolAt: graduated, graduatedAt: pool }), pool);
  assert.equal(openedOf({ firstPoolAt: null, graduatedAt: graduated }), graduated);
  assert.deepEqual([openedOf({ firstPoolAt: "soon", graduatedAt: null }), openedOf(null)], [null, null]);
});

test("a link the list names and the index does not count is told apart from no link at all", () => {
  const none = { twitter: null, website: null, telegram: null, discord: null };
  assert.deepEqual(uncounted(none), { x: false, chat: false });
  assert.deepEqual(uncounted({ ...none, discord: "https://discord.com/X2r9n642Ts" }), { x: false, chat: true });
  assert.deepEqual(uncounted({ ...none, telegram: "https://t.me/sample_bot", twitter: "https://x.com/home" }), { x: true, chat: true });
  assert.deepEqual(uncounted({ ...none, website: "https://t.me/sample_bot" }), { x: false, chat: true });
  assert.deepEqual(uncounted({ ...none, telegram: "https://t.me/sample_bot", discord: "https://discord.gg/sample", twitter: "https://x.com/sample/status/1" }), { x: false, chat: false });
});

test("code is a coin's own only when something ties it to the coin", () => {
  const coin = (website: string, twitter: string | null = null) => ({ website, twitter, telegram: null, discord: null });
  const tied = (repo: string, website: string, twitter: string | null = null, confirmed = false) => codeTied({ repo, confirmed }, { url: website }, coin(website, twitter));
  assert.equal(tied("trailofbits/publications", "https://jobcoin.app", "https://x.com/jobcoin"), false);
  assert.equal(tied("trailofbits/publications", "https://jobcoin.app", null, true), true, "the repository names the site");
  for (const [repo, site, x] of [["acme/core", "https://docs.acme.xyz", null], ["someone/Acme", "https://acme.co.uk", null], ["acme-labs/x", "https://acme.vercel.app", null], ["Qu-Stream/lean", "https://other.example", "https://x.com/qu_stream"], ["someone/three.ws", "https://three.ws", null]] as const) assert.equal(tied(repo, site, x), true, `${repo} ${site}`);
  // the host a site is built on is not its name, and neither is the author of a post it links to
  for (const [repo, site, x] of [["vercel/next.js", "https://acme.vercel.app", null], ["stranger/tool", "https://acme.xyz", "https://x.com/stranger/status/1"], ["ab/c", "https://ab.xyz", null]] as const) assert.equal(tied(repo, site, x), false, `${repo} ${site}`);
  assert.deepEqual(repoCandidates({ url: "https://acme.xyz/", githubLinks: ["https://github.com/a/one", "https://github.com/b/two", "https://github.com/acme/site"] }, coin("https://acme.xyz")), ["https://github.com/acme/site", "https://github.com/a/one"], "the coin's own come first");
});

test("repository links: the ones on the coin's own site, each once, two at most", () => {
  assert.deepEqual(repoCandidates(null), []);
  assert.deepEqual(repoCandidates({ githubLinks: ["", "  "] }), []);
  assert.deepEqual(repoCandidates({ githubLinks: ["https://github.com/A/One/", "https://github.com/a/one", "https://github.com/b/two", "https://github.com/c/three"] }), ["https://github.com/A/One/", "https://github.com/b/two"]);
});

// A stand-in for the helper of sources.ts, with the same contract: a host without "www.".
const siteKey = (u: string | null | undefined): string | null => {
  try {
    return u ? new URL(u).hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

test("a repository is confirmed only when its own homepage names the site the link was found on", () => {
  const acme = { market: null, site: { url: "https://acme.example/" } };
  const say = (homepage: string | null, token: Parameters<typeof confirmedBy>[1] = acme) => confirmedBy({ homepage }, token, siteKey);
  assert.equal(say(null), false, "the site cannot vouch for its own link");
  assert.equal(say("https://other.example"), false);
  assert.equal(say("https://www.acme.example/docs"), true);
  assert.equal(say("https://docs.acme.example/start"), true);
  assert.equal(say("https://acme.example", { market: { website: "https://acme.example" }, site: null }), true, "with no site read, the address the list names stands in for it");
  assert.equal(say("https://acme.example", { market: null, site: null }), false);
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

test("a shared host does not confirm a repository", () => {
  const say = (homepage: string, url: string) => confirmedBy({ homepage }, { market: null, site: { url } }, siteKey);
  assert.equal(say("https://stranger.github.io", "https://acme.github.io"), false);
  assert.equal(say("https://acme.github.io", "https://acme.github.io"), true);
  assert.equal(say("https://x.com/stranger", "https://x.com/acme"), false);
  assert.equal(say("https://stranger.co.uk", "https://acme.co.uk"), false);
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
  mintDisabled: true, freezeDisabled: true, topHoldersPct: 12,
  launchpad: "pump.fun", graduatedAt: "2025-01-01T01:00:00.000Z", telegram: null, discord: null, traders24h: 40, creatorCoins: 1, creatorPct: null, ...NO_FIGURES, ...over,
});
const site = (over: Partial<Site> = {}): Site => ({ url: "https://sample.example/", ok: true, status: 200, textLen: 4000, githubLinks: [], docsLink: null, mentionsMint: false, error: null, ...over });
const repoRead = (over: Partial<Omit<Dev, "confirmed">> = {}): Omit<Dev, "confirmed"> => ({
  repo: "sample/core", url: "https://github.com/sample/core", source: "website", fork: false, license: "MIT", createdAt: "2024-01-01T00:00:00.000Z", pushedAt: "2026-12-19T00:00:00.000Z",
  stars: 10, weeks: [], repos: ["sample/core"], homepage: null, ...over,
});
const row = (mint: string, over: Partial<TokenRow> = {}): TokenRow => ({
  mint, symbol: "SMP", name: "sample token", priority: 0, score: null, verdict: "scanning", commits90: null, pushedAt: null, confirmed: null, weeks: null,
  market: market(), site: null, dev: null, marketAt: new Date(T0).toISOString(), siteAt: null, devAt: null, scoredAt: null, hasIcon: false, ...over,
});
/** A stand-in for the scoring rule: the score says which facts the row held when it was graded. */
const grade = (t: TokenRow): Grades => ({ criteria: [], score: (t.site ? 2 : 0) + (t.dev ? 4 : 0) + (t.market ? 8 : 0), verdict: t.dev ? "some" : "scanning", commits90: null });

const measured: LaunchFacts = { state: "measured", rules: 1, createdAt: "2025-01-01T00:00:00.000Z", slot: 1, creatorBuyPct: 3, bundled: { wallets: 2, pct: 4, together: 1 }, snipers: { wallets: 0, pct: 0 }, readAt: "2026-12-20T12:00:00.000Z" };
const counted: Kols = { buyers: 3, newestAt: null, truncated: false, readAt: "2026-12-20T12:00:00.000Z" };

class RateLimited extends Error { override name = "RateLimited"; }
class Pending extends Error { override name = "Pending"; }

type Queue = "site" | "dev" | "icon";
type World = ReturnType<typeof world>;
function world(start: { held?: boolean; meta?: Record<string, string> } = {}) {
  const w = {
    now: T0,
    held: start.held ?? true,
    lines: [] as string[],
    calls: [] as string[],
    tokens: new Map<string, TokenRow>(),
    meta: new Map<string, string>(Object.entries(start.meta ?? { [META.market]: new Date(T0).toISOString(), [META.rules]: "1" })),
    due: { site: [], dev: [], icon: [] } as Record<Queue, string[]>,
    asked: [] as { kind: Queue; before: string; exclude: string[] }[],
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
    page: (async (url: string) => site({ url })) as ReaderSources["readSite"],
    repo: (async () => null) as ReaderSources["readRepo"],
    picture: (async () => null) as ReaderSources["readIcon"],
    failStore: null as string | null,
    /** The file of launches, the coins the chain is to be read for, and what the two reads answer. */
    file: [] as { mint: string; launch: LaunchFacts }[],
    chain: [] as string[],
    launch: (async () => measured) as ReaderSources["readLaunch"],
    launchSaved: [] as { mint: string; state: string }[],
    key: false,
    kols: (async () => counted) as ReaderSources["readKols"],
    kolsSaved: [] as { mint: string; kols: Kols }[],
    points: [] as string[],
    thinned: [] as string[][],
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
      if ("site" in facts) Object.assign(t, { site: facts.site, siteAt: iso });
      if ("dev" in facts) Object.assign(t, { dev: facts.dev, devAt: iso });
      w.tokens.set(mint, t);
      for (const kind of ["site", "dev"] as const) if (kind in facts) w.due[kind] = w.due[kind].filter((m) => m !== mint);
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
      w.asked.push({ kind, before: before.toISOString(), exclude });
      const side = (m: string) => (w.visitors.has(m) ? "lookup" : "list");
      const mint = w.due[kind].find((m) => !exclude.includes(m) && (!opts?.from || side(m) === opts.from));
      return mint ? (w.tokens.get(mint) ?? null) : null;
    },
    async pendingLookups(limit, before, exclude) { call("pendingLookups"); assert.equal(before.getTime(), w.now - LOOKUP_STALE_MS); return w.lookups.filter((m) => !exclude.includes(m)).slice(0, limit); },
    async dropLookup(mint) { call(`dropLookup ${mint}`); w.lookups = w.lookups.filter((m) => m !== mint); w.tokens.delete(mint); },
    async scoredAfter(cursor, limit) {
      call(`scoredAfter ${cursor}`);
      return [...w.tokens.values()].filter((t) => t.scoredAt !== null && t.mint > cursor).map((t) => t.mint).sort().slice(0, limit);
    },
    async forgetRetired() { call("forgetRetired"); return 0; },
    async fillLaunches(entries) { call("fillLaunches"); const mints = new Set(entries.map((e) => e.mint)); w.chain = w.chain.filter((m) => !mints.has(m)); return entries.length; },
    async nextLaunch(before, exclude) { call("nextLaunch"); assert.equal(before.getTime(), w.now - LAUNCH_STALE_MS); const mint = w.chain.find((m) => !exclude.includes(m)); return mint ? { mint, firstPoolAt: "2025-01-01T00:00:00.000Z" } : null; },
    async saveLaunch(mint, launch) { call(`saveLaunch ${mint}`); w.launchSaved.push({ mint, state: launch.state }); w.chain = w.chain.filter((m) => m !== mint); },
    async nextKols(exclude) { call("nextKols"); return ["k1", "k2", "k3"].filter((m) => !exclude.includes(m)).sort((a, b) => w.kolsSaved.filter((s) => s.mint === a).length - w.kolsSaved.filter((s) => s.mint === b).length)[0] ?? null; },
    async saveKols(mint, kols) { call(`saveKols ${mint}`); w.kolsSaved.push({ mint, kols }); },
    async savePoints(at) { call("savePoints"); w.points.push(at.toISOString()); },
    async thinPoints(hourly, keep) { call("thinPoints"); w.thinned.push([hourly.toISOString(), keep.toISOString()]); return 0; },
  };
  const sources: ReaderSources = {
    githubBudget: w.budget,
    githubReady: (calls) => w.budget.remaining >= calls,
    siteKey,
    jupiterVerified: () => { w.calls.push("jupiterVerified"); return w.verified(); },
    jupiterOne: (mint) => { w.calls.push(`jupiterOne ${mint}`); return w.one(mint); },
    readSite: (url, mint) => { w.calls.push(`readSite ${url}`); return w.page(url, mint, null); },
    readRepo: (url) => { w.calls.push(`readRepo ${url}`); return w.repo(url); },
    readIcon: (url) => { w.calls.push(`readIcon ${url}`); return w.picture(url); },
    launches: () => w.file,
    readLaunch: (mint, at) => { w.calls.push(`readLaunch ${mint}`); return w.launch(mint, at); },
    kolsOn: () => w.key,
    readKols: (mint) => { w.calls.push(`readKols ${mint}`); return w.kols(mint); },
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
const outside = (w: World) => w.calls.filter((c) => /^(jupiter|read)/.test(c));

test("a process that does not hold the lease does nothing that tick", async () => {
  const w = world({ held: false, meta: {} });
  w.lookups = ["asked"];
  w.due.site = [w.add("a")];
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

test("the verified list is read when due, ranked larger first, and not again for 10 minutes", async () => {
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
  w.add("scored-a", { scoredAt: new Date(T0 - MIN).toISOString(), site: site(), score: 0 });
  w.add("scored-b", { scoredAt: new Date(T0 - MIN).toISOString(), score: 0 });
  w.add("unscored");
  w.verified = async () => [{ mint: "scored-a", market: market(), size: 2 }];
  await w.tick();
  await w.tick();
  assert.deepEqual(w.scores, [{ mint: "scored-a", score: 10 }, { mint: "scored-b", score: 8 }]);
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
  assert.equal(w.count("forgetRetired"), 1, "what a source of the older rules left is taken out before any row is scored");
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

test("a token Jupiter knew once and knows no more is kept as it was read, and not asked for again until tomorrow", async () => {
  const w = world();
  w.lookups = ["gone-since"];
  // the store drops only a row that was never read
  const reader = createReader({ id: "keeps", now: () => w.now, log: (line) => w.lines.push(line), rulesVersion: 1, githubToken: () => false, sources: { ...sourcesOf(w), jupiterOne: async () => { w.calls.push("one"); return null; } }, store: { ...storeOf(w), pendingLookups: async (_limit, _before, exclude) => w.lookups.filter((m) => !exclude.includes(m)) }, grade });
  for (let i = 0; i < 4; i += 1) { await reader.tick(); await reader.settled(); w.now += TICK_MS; }
  assert.equal(w.count("one"), 1);
  w.now = T0 + LOOKUP_STALE_MS;
  await reader.tick();
  await reader.settled();
  assert.equal(w.count("one"), 2);
});

/** What a coin holds whose own site links to its code, when GitHub's turn comes. */
const linked = (name: string): Partial<TokenRow> => ({ site: site({ githubLinks: [`https://github.com/sample/${name}`] }), siteAt: new Date(T0).toISOString() });

test("GitHub's turns: at most one in three goes to a lookup while listed tokens wait, and lookups take the free ones", async () => {
  assert.equal(LISTED_TURNS_PER_LOOKUP, 2);
  const listed = ["l1", "l2", "l3", "l4"];
  const visitors = ["v1", "v2", "v3", "v4"];
  const w = world();
  for (const m of visitors) w.visitors.add(m);
  // the lookups stand first in the queue, as their priority puts them
  w.due.dev = [...visitors, ...listed].map((m) => w.add(m, linked(m)));
  w.repo = async () => repoRead();
  for (let i = 0; i < 8; i += 1) await w.tick();
  assert.deepEqual(outside(w).map((c) => c.split("/").at(-1)), ["v1", "l1", "l2", "v2", "l3", "l4", "v3", "v4"]);

  // a stream of lookups that never ends still leaves two turns in three
  const flood = world();
  flood.repo = async () => repoRead();
  flood.due.dev = Array.from({ length: 20 }, (_, i) => flood.add(`l${i}`, linked(`l${i}`)));
  for (let i = 0; i < 30; i += 1) {
    const mint = flood.add(`flood${i}`, linked(`flood${i}`));
    flood.visitors.add(mint);
    flood.due.dev = [mint, ...flood.due.dev];
    await flood.tick();
  }
  assert.equal(outside(flood).filter((c) => c.includes("flood")).length, 10);
  assert.equal(outside(flood).filter((c) => /sample\/l\d/.test(c)).length, 20);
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

test("the site is the coin's own; coins with none are settled in one tick with no request, and one site is read a tick", async () => {
  const w = world();
  const none = Array.from({ length: 4 }, (_, i) => w.add(`none${i}`, { market: market({ website: i % 2 ? null : "https://x.com/sample" }) }));
  w.due.site = [...none, w.add("own"), w.add("next", { market: market({ website: "https://next.example" }) })];
  await w.tick();
  assert.deepEqual(outside(w), ["readSite https://sample.example"]);
  for (const mint of [...none, "own"]) assert.ok(w.tokens.get(mint)?.siteAt && w.tokens.get(mint)?.devAt, `${mint}: settled, and no code waited for`);
  assert.equal(w.tokens.get("none0")?.site, null);
  assert.equal(w.tokens.get("own")?.site?.url, "https://sample.example");
  assert.deepEqual(w.scores.map((s) => s.mint), [...none, "own"]);
  assert.equal(w.asked.find((a) => a.kind === "site")?.before, new Date(T0 - SITE_STALE_MS).toISOString());
  await w.tick();
  assert.equal(w.count("readSite"), 2);

  const many = world();
  many.due.site = Array.from({ length: NO_SITE_PER_TICK + 3 }, (_, i) => many.add(`n${i}`, { market: market({ website: null }) }));
  await many.tick();
  assert.equal(many.due.site.length, 3, "a tick settles so many and no more");
});

test("a site that links to code leaves the code to GitHub's turn; one that links to none leaves nothing to wait for", async () => {
  const w = world();
  w.due.site = [w.add("t"), w.add("plain")];
  w.page = async (url, mint) => site({ url, githubLinks: mint === "t" ? ["https://github.com/sample/core"] : [] });
  await w.tick();
  await w.tick();
  assert.deepEqual(w.calls.filter((c) => c.startsWith("saveFacts")), ["saveFacts t site", "saveFacts plain site,dev"]);
  assert.equal(w.tokens.get("t")?.devAt, null);
  assert.equal(w.count("readRepo"), 0);
});

test("code: the first link that reads is kept, and it is confirmed when the repository names the site", async () => {
  const w = world();
  w.due.dev = [w.add("t", { site: site({ githubLinks: ["https://github.com/gone/away", "https://github.com/other/core"] }), siteAt: "x", priority: 1_000_000 })];
  w.repo = async (url) => (url.includes("gone") ? null : repoRead({ homepage: "https://sample.example" }));
  await w.tick();
  assert.deepEqual(outside(w), ["readRepo https://github.com/gone/away", "readRepo https://github.com/other/core"]);
  const dev = w.tokens.get("t")?.dev;
  assert.equal(dev?.repo, "sample/core");
  assert.equal(dev?.confirmed, true);
  assert.deepEqual(w.scores, [{ mint: "t", score: 14 }]);
  assert.equal(w.asked.find((a) => a.kind === "dev")?.before, new Date(T0 - DEV_STALE_MS).toISOString());
});

test("code: links that do not read are saved as read with no code, and nobody is asked for with GitHub's budget spent", async () => {
  const w = world();
  w.budget.remaining = GITHUB_CALLS_PER_TOKEN - 1;
  w.due.dev = [w.add("dead-link", { site: site({ githubLinks: ["https://github.com/gone/away"] }), siteAt: "x" })];
  await w.tick();
  assert.deepEqual([w.count("nextFor dev"), w.count("readRepo")], [0, 0]);
  w.budget.remaining = GITHUB_CALLS_PER_TOKEN;
  await w.tick();
  assert.deepEqual(outside(w), ["readRepo https://github.com/gone/away"]);
  assert.equal(w.tokens.get("dead-link")?.dev, null);
  assert.ok(w.tokens.get("dead-link")?.devAt);
});

test("code: GitHub still counting is not logged, the token waits 45 seconds, and others are read meanwhile", async () => {
  const w = world();
  w.due.dev = [w.add("counting", linked("core")), w.add("other", linked("other"))];
  w.repo = async (url) => { if (url.endsWith("core")) throw new Pending("202"); return null; };
  await w.tick();
  assert.deepEqual(w.lines, []);
  assert.equal(w.tokens.get("counting")?.devAt, null, "nothing is saved for it");
  await w.tick();
  assert.deepEqual(w.asked.filter((a) => a.kind === "dev").at(-1)?.exclude, ["counting"]);
  assert.ok(w.tokens.get("other")?.devAt);
  w.repo = async () => repoRead();
  w.now = T0 + 45_000;
  await w.tick();
  assert.equal(w.tokens.get("counting")?.dev?.repo, "sample/core");
  assert.equal(w.tokens.get("counting")?.dev?.confirmed, false, "only the site names it, and nothing points back");
});

test("code: any other failure sets the token aside for ten minutes and is logged without the error's words", async () => {
  const w = world();
  w.due.dev = [w.add("t", linked("core"))];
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

test("code: GitHub that never finishes answering is given up for the day, and the coin is scored without code", async () => {
  for (const [error, tries] of [[new Pending("202"), DEV_TRIES.pending], [new Error("403"), DEV_TRIES.other]] as const) {
    const w = world();
    w.due.dev = [w.add("stuck", linked("core"))];
    w.repo = async () => { throw error; };
    for (let i = 0; i < 1_000; i += 1) await w.tick();
    assert.equal(w.count("readRepo"), tries, `${error.name}: asked so often and no more`);
    assert.deepEqual([w.tokens.get("stuck")?.dev, typeof w.tokens.get("stuck")?.devAt], [null, "string"]);
    assert.deepEqual(w.scores.map((s) => s.mint), ["stuck"]);
  }
  // the hour's limit is not the repository's doing: it never counts towards giving up
  const limited = world();
  limited.due.dev = [limited.add("t", linked("core"))];
  limited.repo = async () => { throw new RateLimited("slow"); };
  for (let i = 0; i < 1_000; i += 1) await limited.tick();
  assert.ok(limited.count("readRepo") > 10);
  assert.equal(limited.tokens.get("t")?.devAt, null);
  // code that was read before stays as it was read, with its own time, and is asked for again the next day
  const kept = world();
  const before = { ...repoRead(), confirmed: true };
  kept.due.dev = [kept.add("t", { ...linked("core"), dev: before, devAt: "then" })];
  kept.repo = async () => { throw new Error("500"); };
  for (let i = 0; i < 1_000; i += 1) await kept.tick();
  assert.deepEqual([kept.count("readRepo"), kept.tokens.get("t")?.dev, kept.tokens.get("t")?.devAt], [DEV_TRIES.other, before, "then"]);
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
  w.due.site = [w.add("t")];
  await w.tick();
  assert.ok(w.tokens.get("t")?.siteAt, "the next tick reads as if nothing happened");
  assert.ok(w.lines.every((line) => !line.includes("SECRET")));
});

test("every source failing at once never throws out of a tick", async () => {
  const w = world({ meta: {} });
  const boom = async () => { throw new Error("down"); };
  Object.assign(w, { verified: boom, one: boom, page: boom, repo: boom, picture: boom });
  w.lookups = ["asked"];
  const facts = { ...linked("core"), market: market({ icon: "https://pictures.example/a.png" }) };
  for (const kind of ["site", "dev", "icon"] as const) w.due[kind] = [w.add(`for-${kind}`, facts)];
  for (let i = 0; i < 3; i += 1) await assert.doesNotReject(w.tick());
  assert.deepEqual([...w.lines].sort(), ["dev", "icon", "lookup", "market", "site"].map((job) => `groundwork: ${job} failed (Error). The reader goes on.`));
  assert.equal(w.scores.length, 0);
});

test("a tick that is still running is never started twice, and a job still running is not started again", async () => {
  const w = world();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  w.due.site = [w.add("slow"), w.add("next")];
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
  const t = w.add("t", linked("core"));
  w.due.site = [t];
  w.due.dev = [t];
  w.page = async (url) => site({ url, githubLinks: ["https://github.com/sample/core"] });
  w.repo = async () => repoRead();
  await w.tick();
  assert.equal(w.scores.length, 2);
  assert.equal(w.scores.at(-1)?.score, 14, "site 2, code 4, list 8");
  assert.equal(w.tokens.get("t")?.score, 14);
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
    forgetRetired: async () => 0,
    fillLaunches: async () => 0, nextLaunch: async () => null, saveLaunch: async () => {}, nextKols: async () => null, saveKols: async () => {}, savePoints: async () => {}, thinPoints: async () => 0,
    scoredAfter: async (cursor, limit) => [...w.tokens.values()].filter((t) => t.scoredAt !== null && t.mint > cursor).map((t) => t.mint).sort().slice(0, limit),
  };
}
function sourcesOf(w: World): ReaderSources {
  return {
    githubBudget: w.budget, githubReady: () => true, siteKey,
    jupiterVerified: async () => [], jupiterOne: async () => null, readSite: async (url) => site({ url }), readRepo: async () => null, readIcon: async () => null,
    launches: () => [], readLaunch: async () => measured, kolsOn: () => false, readKols: async () => counted,
    failureOf: () => "other",
  };
}

// ---- beside the score --------------------------------------------------------------------------------------------------

test("a change of rule reads the list at once, whatever its stamp says", async () => {
  const w = world({ meta: { [META.market]: new Date(T0).toISOString(), [META.rules]: "0" } });
  w.verified = async () => [{ mint: "one", market: market(), size: 1 }];
  await w.tick();
  assert.equal(w.count("jupiterVerified"), 1);
  for (let i = 0; i < 3; i += 1) await w.tick();
  assert.equal(w.count("jupiterVerified"), 1);
  assert.equal(w.meta.get(META.rules), "1");
});

test("every read of the list leaves one point, after the rows it is made from; a point that cannot be written costs nothing else", async () => {
  const w = world({ meta: { [META.rules]: "1" } });
  w.verified = async () => [{ mint: "one", market: market(), size: 1 }];
  await w.tick();
  assert.deepEqual(w.points, [new Date(T0).toISOString()], "the same moment the rows were stamped with");
  assert.ok(w.calls.indexOf("upsertListed") < w.calls.indexOf("savePoints"));
  w.failStore = "savePoints";
  w.now = T0 + MARKET_EVERY_MS;
  await w.tick();
  assert.deepEqual(w.lines, ["groundwork: points failed (Error 57P01). The reader goes on."]);
  assert.equal(w.meta.get(META.market), new Date(T0 + MARKET_EVERY_MS).toISOString());
});

test("the points are thinned once an hour: hourly for 8 days, and nothing past 400", async () => {
  const w = world();
  await w.tick();
  await w.tick();
  assert.deepEqual([POINTS_HOURLY_MS, POINTS_KEEP_MS], [8 * DAY_MS, 400 * DAY_MS]);
  assert.deepEqual(w.thinned, [[new Date(T0 - 8 * DAY_MS).toISOString(), new Date(T0 - 400 * DAY_MS).toISOString()]]);
  w.now = T0 + POINTS_THIN_EVERY_MS;
  await w.tick();
  assert.equal(w.thinned.length, 2);
});

test("launches: the file is used at once, even when the list cannot be read; the chain is asked for the rest, one coin a minute", async () => {
  const w = world({ meta: { [META.rules]: "1" } });
  w.verified = async () => { throw new Error("down"); };
  w.file = [{ mint: "in-file", launch: measured }];
  w.chain = ["in-file", "a", "b", "c"];
  await w.tick();
  assert.equal(w.count("fillLaunches"), 1);
  for (let i = 0; i < 120_000 / TICK_MS; i += 1) await w.tick();
  assert.deepEqual(w.launchSaved, [{ mint: "a", state: "measured" }, { mint: "b", state: "measured" }]);
  assert.equal(LAUNCH_EVERY_MS, MIN);
  assert.equal(w.count("fillLaunches"), 1, "not every tick");
  w.verified = async () => [{ mint: "new", market: market(), size: 1 }];
  w.now = T0 + 10 * MIN;
  await w.tick();
  assert.equal(w.count("fillLaunches"), 2, "a coin new to the list may be in the file");
});

test("launches: a 429 pauses the chain for an hour, a node that does not answer stores nothing, a launch that cannot be made out is stored as failed", async () => {
  const w = world();
  w.chain = ["a", "b"];
  let answer: () => Promise<LaunchFacts> = async () => { throw new RateLimited("https://node.example/?key=SECRET"); };
  w.launch = () => answer();
  await w.tick();
  await w.tick();
  assert.deepEqual(w.lines, ["groundwork: launch failed (RateLimited). The reader goes on."]);
  w.now = T0 + LAUNCH_LIMITED_MS - MIN;
  await w.tick();
  assert.equal(w.count("readLaunch"), 1);
  answer = async () => ({ state: "failed", rules: 1, reason: "no-answer", readAt: "2026-12-20T12:00:00.000Z" });
  w.now = T0 + LAUNCH_LIMITED_MS + 2 * TICK_MS;
  await w.tick();
  assert.deepEqual([w.count("readLaunch"), w.launchSaved.length], [2, 0]);
  answer = async () => ({ state: "failed", rules: 1, reason: "incomplete", readAt: "2026-12-20T12:00:00.000Z" });
  w.now += LAUNCH_EVERY_MS;
  await w.tick();
  assert.deepEqual(w.launchSaved, [{ mint: "b", state: "failed" }], "the one the node did not answer for waits");
  answer = async () => measured;
  w.now += LAUNCH_RETRY_MS;
  await w.tick();
  assert.deepEqual(w.launchSaved.at(-1), { mint: "a", state: "measured" });
});

test("known wallets: nothing is asked without a key; with one, a coin every 26 minutes, and a restart does not spend a turn", async () => {
  const w = world();
  for (let i = 0; i < 5; i += 1) await w.tick();
  assert.deepEqual([w.count("nextKols"), w.count("readKols"), w.meta.has(META.kols)], [0, 0, false]);
  w.key = true;
  const start = w.now;
  await w.tick();
  assert.deepEqual(w.kolsSaved, [{ mint: "k1", kols: counted }]);
  assert.equal(w.meta.get(META.kols), new Date(start + KOLS_EVERY_MS).toISOString());
  for (let i = 0; i < 20; i += 1) await w.tick();
  assert.equal(w.count("readKols"), 1);
  const again = world({ meta: Object.fromEntries(w.meta) });
  again.key = true;
  again.now = start + MIN;
  await again.tick();
  assert.equal(again.count("readKols"), 0, "another process keeps to the stamp");
  again.now = start + KOLS_EVERY_MS;
  await again.tick();
  assert.equal(again.count("readKols"), 1);
  assert.ok((30 * DAY_MS) / KOLS_EVERY_MS < 1_700, "a month's turns are inside the free plan");
});

test("known wallets: a refusal stops it for a day; any other failure leaves the coin and goes on with the next at the next turn", async () => {
  const w = world();
  w.key = true;
  w.kols = async () => { throw new RateLimited("x-api-key: SECRET"); };
  await w.tick();
  w.now = T0 + KOLS_REFUSED_MS - MIN;
  await w.tick();
  assert.equal(w.count("readKols"), 1);
  assert.deepEqual(w.lines.filter((l) => l.includes("kols")), ["groundwork: kols failed (RateLimited). The reader goes on."]);
  assert.ok(!w.lines.join().includes("SECRET"));
  w.now = T0 + KOLS_REFUSED_MS;
  w.kols = async () => { throw new Error("odd answer"); };
  await w.tick();
  w.kols = async () => counted;
  w.now += KOLS_EVERY_MS;
  await w.tick();
  assert.deepEqual(w.calls.filter((c) => c.startsWith("readKols")), ["readKols k1", "readKols k1", "readKols k2"]);
  assert.deepEqual(w.kolsSaved.map((s) => s.mint), ["k2"]);
});
