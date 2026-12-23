// The pulse index's storage side, as far as it is pure (lib/groundwork/rows.ts): the mapping between a row of
// gw_tokens and the shapes of types.ts, the columns made from a grading, the reader's lease, the search words rule and
// the page past the end. Then the picture route's answers with no database, and what the statements of store.ts and
// read.ts must and must not hold, read as text (both modules are server-only, and read.ts is cached by Next).
// Nothing here reaches a database or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  ICON_MAX_BYTES, LOOKUP_TOTAL_MAX, LOOKUP_WAITING_MAX, META_KEYS, fromInside, githubPage, httpsLink, isoOf, jsonParam, leaseFree, leaseIdOk, leaseValue, parseLease,
  malformedFacts, pumpPage, scoreColumns, searchWords, toTokenRow, verdictParam, weeklyCounts, weeksOf, type DbTokenRow,
} from "../lib/groundwork/rows";
import { grade } from "../lib/groundwork/score";
import { NO_FIGURES, INDEX_BATCH, type Dev, type Grades, type Market, type Site } from "../lib/groundwork/types";

const A = "So11111111111111111111111111111111111111112";
const market: Market = { symbol: "SMP", name: "sample token", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 1200, firstPoolAt: null, mintDisabled: true, freezeDisabled: true, topHoldersPct: 18.5,
  launchpad: "pump.fun", graduatedAt: "2025-01-01T00:00:00.000Z", telegram: null, discord: null, traders24h: 40, creatorCoins: 2, creatorPct: null, ...NO_FIGURES };
const site: Site = { url: "https://sample.example", ok: true, status: 200, textLen: 2400, githubLinks: ["https://github.com/sample-owner/sample-repo"], docsLink: null, mentionsMint: true, error: null };
const weeks52 = Array.from({ length: 52 }, (_, i): [number, number] => [1_700_000_000 + i * 604_800, i % 5]);
const dev: Dev = {
  repo: "sample-owner/sample-repo", url: "https://github.com/sample-owner/sample-repo", source: "website", fork: false, license: "MIT", createdAt: "2024-01-02T03:04:05Z", pushedAt: "2026-12-20T10:00:00Z",
  stars: 12, weeks: weeks52, repos: ["sample-owner/sample-repo"], homepage: null, confirmed: true,
};
const dbRow = (over: Partial<DbTokenRow> = {}): DbTokenRow => ({
  mint: A, symbol: "SMP", name: "sample token", priority: 12, score: 71, verdict: "active", commits90: 26, pushed_at: new Date("2026-12-20T10:00:00Z"), confirmed: true, weeks: weeks52.map((w) => w[1]),
  market, site, dev, market_at: new Date("2026-12-22T00:00:00Z"), site_at: new Date("2026-12-22T00:02:00Z"), dev_at: new Date("2026-12-22T00:03:00Z"),
  scored_at: new Date("2026-12-22T00:03:01Z"), has_icon: true, ...over,
});

// ---- a row ------------------------------------------------------------------------------------------------------------
test("a row of gw_tokens maps to a TokenRow: snake columns, times as ISO strings, the facts as they were stored", () => {
  const row = toTokenRow(dbRow());
  assert.deepEqual(row, {
    mint: A, symbol: "SMP", name: "sample token", priority: 12, score: 71, verdict: "active", commits90: 26, pushedAt: "2026-12-20T10:00:00.000Z", confirmed: true, weeks: weeks52.map((w) => w[1]),
    market, site, dev, marketAt: "2026-12-22T00:00:00.000Z", siteAt: "2026-12-22T00:02:00.000Z", devAt: "2026-12-22T00:03:00.000Z", scoredAt: "2026-12-22T00:03:01.000Z", hasIcon: true,
  });
});

test("NULL stays not read: a row nothing was read for has no score, no figure and no time, and its verdict is scanning", () => {
  const row = toTokenRow(dbRow({ symbol: "", name: "", priority: 1_000_000, score: null, verdict: "scanning", commits90: null, pushed_at: null, confirmed: null, weeks: null,
    market: null, site: null, dev: null, market_at: null, site_at: null, dev_at: null, scored_at: null, has_icon: false }));
  assert.deepEqual([row.score, row.commits90, row.pushedAt, row.confirmed, row.weeks, row.market, row.site, row.dev], [null, null, null, null, null, null, null, null]);
  assert.deepEqual([row.marketAt, row.siteAt, row.devAt, row.scoredAt, row.hasIcon, row.verdict, row.priority], [null, null, null, null, false, "scanning", 1_000_000]);
});

test("a column that does not read is not read, never a guess: an unknown verdict, weeks of the wrong length, JSON that is not an object", () => {
  assert.equal(toTokenRow(dbRow({ verdict: "great" })).verdict, "scanning");
  assert.equal(toTokenRow(dbRow({ weeks: [1, 2, 3] })).weeks, null);
  assert.equal(toTokenRow(dbRow({ weeks: [...new Array(51).fill(0), -1] })).weeks, null);
  assert.equal(toTokenRow(dbRow({ weeks: [...new Array(51).fill(0), "x"] })).weeks, null);
  assert.deepEqual(weeksOf(new Array(52).fill("3")), new Array(52).fill(3), "a driver that gives counts as text still reads");
  for (const bad of ["text", 7, [1, 2], true]) assert.equal(toTokenRow(dbRow({ market: bad })).market, null, String(bad));
  assert.equal(toTokenRow(dbRow({ score: "64" as unknown as number })).score, 64);
  assert.equal(toTokenRow(dbRow({ pushed_at: "not a time" })).pushedAt, null);
  assert.equal(isoOf("2026-12-20T10:00:00+08:00"), "2026-12-20T02:00:00.000Z");
  assert.equal(isoOf(null), null);
});

test("a stored fact with a missing or mistyped part is not read, takes the row back to not read yet, and is safe to grade", () => {
  const without = (o: object, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  const bad: [keyof Pick<DbTokenRow, "market" | "site" | "dev">, unknown][] = [
    ["market", {}], ["market", { ...market, symbol: 7 }], ["market", { ...market, verified: "yes" }], ["market", { ...market, holders: "many" }], ["market", "text"], ["market", [1]],
    ["market", { ...market, launchpad: 7 }], ["market", { ...market, traders24h: "many" }], ["market", { ...market, creatorCoins: [1] }], ["market", { ...market, telegram: {} }],
    ["site", {}], ["site", { ...site, url: null }], ["site", { ...site, githubLinks: {} }], ["site", { ...site, textLen: null }],
    ["dev", {}], ["dev", { ...dev, weeks: null }], ["dev", { ...dev, weeks: [1, 2] }], ["dev", { ...dev, weeks: [[1]] }], ["dev", { ...dev, repos: "one" }], ["dev", { ...dev, pushedAt: 7 }], ["dev", { ...dev, source: "elsewhere" }],
    ...["repo", "url", "stars", "confirmed"].map((key): ["dev", unknown] => ["dev", without(dev, key)]),
  ];
  for (const [name, value] of bad) {
    const stored = dbRow({ [name]: value });
    const label = `${name} ${JSON.stringify(value).slice(0, 80)}`;
    assert.deepEqual(malformedFacts(stored), [name], label);
    const row = toTokenRow(stored);
    assert.deepEqual([row[name], row[`${name}At`], row.score, row.verdict, row.commits90, row.pushedAt, row.confirmed, row.weeks], [null, null, null, "scanning", null, null, null, null], label);
    assert.equal(grade(row, Date.parse("2026-12-23T00:00:00Z")).verdict, "scanning", label);
  }
  // a row as it is written has none, and neither has one with nothing stored or with an optional part left out
  assert.deepEqual(malformedFacts(dbRow()), []);
  assert.deepEqual(malformedFacts(dbRow({ market: null, site: null, dev: null })), []);
  assert.deepEqual(malformedFacts(dbRow({ market: without(market, "twitter"), site: without(site, "docsLink"), dev: without(dev, "license") })), []);
});

test("a row of the first rules reads as not read yet, with no log line: its verdict, and code whose link came from CoinGecko", () => {
  const old = toTokenRow(dbRow({ verdict: "nocode", score: 35 }));
  assert.deepEqual([old.verdict, old.score], ["scanning", null]);
  const stored = dbRow({ dev: { ...dev, source: "coingecko", contributors: 7, releases12m: 3 } });
  assert.deepEqual(malformedFacts(stored), [], "well formed, so nothing is logged for it");
  const row = toTokenRow(stored);
  assert.deepEqual([row.dev, row.devAt, row.score, row.verdict, row.commits90, row.weeks], [null, null, null, "scanning", null, null]);
  assert.ok(row.site && row.siteAt);
});

test("a market fact stored before the index was about pump.fun reads with its new fields as not given", () => {
  const added = ["launchpad", "graduatedAt", "telegram", "discord", "traders24h", "creatorCoins", "creatorPct"];
  const old = Object.fromEntries(Object.entries(market).filter(([key]) => !added.includes(key)));
  assert.deepEqual(malformedFacts(dbRow({ market: old })), []);
  assert.deepEqual(toTokenRow(dbRow({ market: old })).market, { ...old, ...Object.fromEntries(added.map((key) => [key, null])) });
});

test("a fact is written as JSON text, and nothing as NULL (never the JSON word null, never a PostgreSQL array)", () => {
  assert.equal(jsonParam(null), null);
  assert.equal(jsonParam(undefined), null);
  assert.equal(jsonParam(site), JSON.stringify(site));
  assert.equal(typeof jsonParam({ githubLinks: [] }), "string");
});

// ---- the columns of a grading -----------------------------------------------------------------------------------------
const grades = (over: Partial<Grades> = {}): Grades => ({ criteria: [], score: 71, verdict: "active", commits90: 26, ...over });

test("the score columns are the grading's own figures, with what the list prints of the repository", () => {
  const c = scoreColumns(grades(), dev);
  assert.deepEqual([c.score, c.verdict, c.commits90, c.confirmed], [71, "active", 26, true]);
  assert.equal(c.pushedAt?.toISOString(), "2026-12-20T10:00:00.000Z");
  assert.deepEqual(c.weeks, weeks52.map((w) => w[1]));
  assert.equal(c.weeks?.length, 52);
});

test("no public code: every column about code is null, never zero; a score that is not there stays null", () => {
  const c = scoreColumns(grades({ score: 12, verdict: "thin", commits90: null }), null);
  assert.deepEqual(c, { score: 12, verdict: "thin", commits90: null, pushedAt: null, confirmed: null, weeks: null });
  const waiting = scoreColumns(grades({ score: null, verdict: "scanning", commits90: null }), null);
  assert.deepEqual([waiting.score, waiting.verdict], [null, "scanning"]);
  assert.equal(scoreColumns(grades(), { ...dev, pushedAt: "soon" }).pushedAt, null);
  assert.equal(scoreColumns(grades(), { ...dev, confirmed: false }).confirmed, false);
  // the table's CHECK is 0 to 100 and a whole number
  assert.equal(scoreColumns(grades({ score: 100.4 }), dev).score, 100);
  assert.equal(scoreColumns(grades({ score: -3 }), dev).score, 0);
});

test("the stored weeks are always 52: a shorter history is filled with zeros at its old end, a longer one keeps its newest", () => {
  assert.deepEqual(weeklyCounts([]), new Array(52).fill(0));
  const short = weeklyCounts([[1, 4], [2, 5]]);
  assert.equal(short?.length, 52);
  assert.deepEqual(short?.slice(-3), [0, 4, 5]);
  const long = weeklyCounts(Array.from({ length: 60 }, (_, i): [number, number] => [i, i]));
  assert.deepEqual([long?.length, long?.[0], long?.[51]], [52, 8, 59]);
  assert.deepEqual(weeklyCounts([[1, -2], [2, Number.NaN], [3, 2.6]])?.slice(-3), [0, 0, 3]);
  assert.equal(weeklyCounts(null), null);
});

// ---- the lease --------------------------------------------------------------------------------------------------------
test("the lease: free when nobody holds it, when its time ran out, when it is one's own or when the row does not read", () => {
  const value = leaseValue("web-1", 10_000);
  assert.equal(value, "web-1 10000");
  assert.deepEqual(parseLease(value), { id: "web-1", untilMs: 10_000 });
  assert.equal(leaseFree(null, "web-2", 5_000), true);
  assert.equal(leaseFree(value, "web-2", 5_000), false, "another process holds it");
  assert.equal(leaseFree(value, "web-2", 9_999), false);
  assert.equal(leaseFree(value, "web-2", 10_000), true, "its time ran out");
  assert.equal(leaseFree(value, "web-1", 5_000), true, "a renewal");
  assert.equal(leaseFree("nonsense", "web-2", 5_000), true);
  for (const id of ["web-1", "a", "host.name:1234_x"]) assert.equal(leaseIdOk(id), true, id);
  for (const id of ["", "two words", "a".repeat(65), "x;y", "ü"]) assert.equal(leaseIdOk(id), false, id);
  assert.deepEqual(META_KEYS, { lease: "reader_lease", rules: "rules_version", seed: "demo_seed" });
});

// ---- the search words and the page ------------------------------------------------------------------------------------
test("the search words: trimmed, one line, at most 64 characters; a whole token address is told apart", () => {
  assert.deepEqual(searchWords("  Sample   Token \n"), { words: "Sample Token", mint: null });
  assert.deepEqual(searchWords(""), { words: "", mint: null });
  assert.deepEqual(searchWords(undefined), { words: "", mint: null });
  assert.deepEqual(searchWords(["a"]), { words: "", mint: null });
  assert.equal(searchWords("x".repeat(200)).words.length, 64);
  assert.equal(Array.from(searchWords("é".repeat(200)).words).length, 64);
  assert.deepEqual(searchWords(` ${A} `), { words: A, mint: A });
  // 32 to 44 base58 letters that are not 32 bytes, letters outside the alphabet, an address inside other words
  assert.equal(searchWords("1".repeat(44)).mint, null);
  assert.equal(searchWords("0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl").mint, null);
  assert.equal(searchWords(`${A} more`).mint, null);
});

test("a from past the end reads the last page; inside the list it is kept; what is not a row number reads the top", () => {
  assert.equal(INDEX_BATCH, 140);
  assert.equal(fromInside(0, 212, 80), 0);
  assert.equal(fromInside(33, 212, 80), 33);
  assert.equal(fromInside(211, 212, 80), 211, "the last row is inside");
  assert.equal(fromInside(212, 212, 80), 132, "one past the end: the last 80 rows");
  assert.equal(fromInside(5_000, 212, 80), 132);
  assert.equal(fromInside(500, 40, 80), 0, "a list shorter than a page has one page");
  assert.equal(fromInside(7, 0, 80), 0);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(fromInside(bad, 212, 80), 0, String(bad));
});

test("the filter reaches a statement as one of the four verdicts or as nothing", () => {
  assert.equal(verdictParam("all"), null);
  for (const v of ["active", "some", "thin", "scanning"] as const) assert.equal(verdictParam(v), v);
  assert.equal(verdictParam("nocode" as never), null);
  assert.equal(verdictParam("'; DROP" as never), null);
});

// ---- links a visitor may follow ---------------------------------------------------------------------------------------
test("a source's link is https with a host and no credentials, GitHub's and pump.fun's pages are made from checked parts", () => {
  assert.equal(httpsLink("https://sample.example/docs"), "https://sample.example/docs");
  for (const bad of ["http://sample.example", "javascript:alert(1)", "https://user:pw@sample.example", "https://localhost", "sample.example", "", null, 7]) assert.equal(httpsLink(bad), null, String(bad));
  assert.equal(githubPage("https://github.com/sample-owner/sample-repo"), "https://github.com/sample-owner/sample-repo");
  assert.equal(githubPage("https://github.com/sample-owner/"), "https://github.com/sample-owner");
  for (const bad of ["https://github.com.evil.example/a/b", "https://gist.github.com/a/b", "https://github.com/a/b/c/d", "http://github.com/a/b", "https://github.com/"]) assert.equal(githubPage(bad), null, bad);
  assert.equal(pumpPage(A, "pump.fun"), `https://pump.fun/coin/${A}`);
  for (const [mint, launchpad] of [[A, null], [A, "letsbonk.fun"], [A, "Pump.fun"], ["not/a/mint", "pump.fun"]] as const) assert.equal(pumpPage(mint, launchpad), null, String(launchpad));
});

// ---- the statements, as text ------------------------------------------------------------------------------------------
const code = (file: string) => readFileSync(file, "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");

test("the first migration names no market figure, the list's statements read no launch and no known wallet, and the caps of a lookup are the plan's", () => {
  const first = readFileSync("../../packages/db/migrations/0010_groundwork.sql", "utf8").split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  assert.ok(!/mcap|market_cap|marketcap|liquidity|volume|price|usd/i.test(first));
  // both are a report's alone: a row's own columns, which the reader and the list go by, hold neither
  for (const file of ["lib/groundwork/store.ts", "lib/groundwork/read.ts"]) assert.doesNotMatch(/const COLUMNS =[^;]*;/.exec(code(file))?.[0] ?? "launch", /launch|kols/, file);
  // no wallet and no name of anybody is a thing this side can write
  assert.doesNotMatch(code("lib/groundwork/store.ts"), /identity|twitter_name|wallet/i);
  assert.deepEqual([LOOKUP_WAITING_MAX, LOOKUP_TOTAL_MAX, ICON_MAX_BYTES], [25, 5_000, 65_536]);
  assert.match(readFileSync("../../packages/db/migrations/0010_groundwork.sql", "utf8"), /octet_length\(icon\) <= 65536/);
});

test("every statement is parameterised: no value is ever put into SQL text, and both modules are server-only", () => {
  for (const file of ["lib/groundwork/store.ts", "lib/groundwork/read.ts"]) {
    const text = code(file);
    assert.match(text, /^import "server-only";/m, file);
    // the only things put into a statement's text are this file's own constants, named in capitals, and the queue's fixed names
    const put = [...text.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]).filter((name) => !/^(COLUMNS|MATCH|ORDER|LISTED|HELD|RENAMED|MOVED|FIRST_CODE|OLD_PAGE|OLD_CODE|GROUNDWORK_TAG|QUEUE\[kind\]\[[012]\])$/.test(name));
    assert.deepEqual(put, file.endsWith("read.ts") ? ["asked"] : [], file);
  }
  // the one "asked" of read.ts is a cache tag, not a statement
  assert.match(code("lib/groundwork/read.ts"), /cacheTag\(GROUNDWORK_TAG, `\$\{GROUNDWORK_TAG\}:\$\{asked\}`\)/);
});

test("the list's order and the queue's order are the ones the indexes were made for", () => {
  const read = code("lib/groundwork/read.ts");
  const store = code("lib/groundwork/store.ts");
  const sql = readFileSync("../../packages/db/migrations/0010_groundwork.sql", "utf8");
  assert.match(read, /ORDER BY t\.score DESC NULLS LAST, t\.priority DESC, t\.mint/);
  assert.match(sql, /gw_tokens_rank_idx ON gw_tokens \(score DESC NULLS LAST, priority DESC, mint\)/);
  assert.match(sql, /gw_tokens_verdict_rank_idx ON gw_tokens \(verdict, score DESC NULLS LAST, priority DESC, mint\)/);
  assert.match(store, /ORDER BY \$\{QUEUE\[kind\]\[2\]\} LIMIT 1/);
  // pictures by priority first
  for (const column of ["icon_at"]) {
    assert.ok(store.includes(`"t.priority DESC, t.${column} ASC NULLS FIRST, t.mint"`), column);
    assert.ok(sql.includes(`ON gw_tokens (priority DESC, ${column} ASC NULLS FIRST, mint)`), column);
  }
  // the site and the code: every token never read before any re-read, whatever its priority
  for (const column of ["site_at", "dev_at"]) {
    assert.ok(store.includes(`"(t.${column} IS NULL) DESC, t.priority DESC, t.${column} ASC, t.mint"`), column);
    assert.ok(sql.includes(`ON gw_tokens ((${column} IS NULL) DESC, priority DESC, ${column}, mint)`), column);
  }
  // the site waits for the list alone, and GitHub for a site that links to code
  assert.match(store, /site: \["site_at", "t\.market_at IS NOT NULL", /);
  assert.match(store, /dev: \["dev_at", "t\.site_at IS NOT NULL AND CASE .*githubLinks.* > 0 ELSE FALSE END", /);
  // one snapshot per view, which may write nothing
  assert.match(read, /SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY/);
  // names and tickers only through the house word rule
  assert.match(read, /shownName\(row\.name, words\) \?\? shortMint\(row\.mint\)/);
  assert.match(read, /shownSymbol\(row\.symbol, words\)/);
});

// ---- the picture route ------------------------------------------------------------------------------------------------
type RouteModule = { GET(req: Request, ctx: { params: Promise<{ mint: string }> }): Promise<Response> };
const load = async () => {
  const req = createRequire(path.resolve("test/groundwork-store.test.ts"));
  const so = req.resolve("server-only");
  req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as unknown as NodeJS.Module;
  const route = (await import("../app/api/groundwork/icon/[mint]/route")) as RouteModule;
  const { CONFIG } = await import("../lib/config");
  return { route, CONFIG };
};

test("the picture route: a plain 404 for what is not a token or with the index off, one transparent pixel for a token with no picture", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { route, CONFIG } = await load();
    const was = CONFIG.groundwork;
    try {
      for (const on of [false, true]) {
        CONFIG.groundwork = on;
        for (const mint of [A, "not-a-mint", "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl", "1".repeat(45), "11111111111111111111111111111111x"]) {
          const res = await route.GET(new Request(`http://127.0.0.1/api/groundwork/icon/${mint}`), { params: Promise.resolve({ mint }) });
          const pixel = on && mint === A;
          assert.equal(res.status, pixel ? 200 : 404, `${on} ${mint}`);
          assert.equal(res.headers.get("cache-control"), "public, max-age=300");
          assert.equal(res.headers.get("x-content-type-options"), "nosniff");
          assert.match(res.headers.get("content-security-policy") ?? "", /^default-src 'none'/);
          if (!pixel) continue;
          assert.equal(res.headers.get("content-type"), "image/webp");
          assert.equal(res.headers.get("etag"), null);
          assert.equal(Buffer.from(await res.arrayBuffer()).toString("base64"), "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==");
        }
      }
    } finally {
      CONFIG.groundwork = was;
    }
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
});
