// The pulse index's statements against real rows (lib/groundwork/store.ts and read.ts) on a throwaway PostgreSQL: a
// database of its own, migrated through every migration. What is in the list and what is found by its address only,
// a token that leaves the verified list, the lookups' turns, their room and their end, the order of the queues, a row
// whose JSON is broken, the lease, and the upgrade: what becomes of the rows of the first list. Every row is made up here. Skipped without TEST_DATABASE_URL: run it with
// `PGPORT_TEST=<free port> bash scripts/with-test-db.sh npm --prefix apps/web test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import pg from "pg";
import { META, createReader, type ReaderSources } from "../lib/groundwork/reader-loop";
import { TICK_MS } from "../lib/groundwork/reader-rules";
import { META_KEYS, parseLease } from "../lib/groundwork/rows";
import { RULES_VERSION, grade } from "../lib/groundwork/score";
import { LAUNCH_RULES_VERSION, type LaunchFacts } from "../lib/groundwork/launch-rules";
import { parseHouseWords } from "../lib/scan";
import { NO_FIGURES } from "../lib/groundwork/types";
import type { Dev, IndexPage, Market, Site } from "../lib/groundwork/types";

const ADMIN = process.env.TEST_DATABASE_URL;
const skip = ADMIN ? false : "TEST_DATABASE_URL is not set (scripts/with-test-db.sh sets it)";
const NAME = `groundwork_db_${process.pid}`;
const SAVED = process.env.DATABASE_URL;

let store: typeof import("../lib/groundwork/store");
let read: typeof import("../lib/groundwork/read");
let db: pg.Client;
before(async () => {
  if (skip) return;
  const url = new URL(ADMIN as string);
  url.pathname = `/${NAME}`;
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  const migrate = spawnSync(process.execPath, [path.resolve("../../packages/db/migrate.ts")], { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: "utf8" });
  assert.equal(migrate.status, 0, migrate.stderr);
  process.env.DATABASE_URL = url.toString();
  db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  // both modules are server-only, and read.ts is cached by Next: the marker and the two cache calls are stood in for
  const req = createRequire(path.resolve("test/groundwork-db.test.ts"));
  const stand = (name: string, exports: object) => {
    const id = req.resolve(name);
    req.cache[id] = { id, filename: id, loaded: true, exports } as unknown as NodeJS.Module;
  };
  stand("server-only", {});
  stand("next/cache", { cacheLife: () => {}, cacheTag: () => {} });
  const words = parseHouseWords(readFileSync("../poomp/src/policy.ts", "utf8"));
  // read.ts takes one thing of the scanner's reads, the house word list; the rest of that module needs the whole SDK
  stand(path.resolve("lib/scan-read.ts"), { houseWords: () => words });
  store = await import("../lib/groundwork/store");
  read = await import("../lib/groundwork/read");
});
after(async () => {
  if (skip) return;
  await db?.end();
  await globalThis.__bopPool?.end();
  globalThis.__bopPool = undefined;
  if (SAVED === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = SAVED;
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.end();
});
beforeEach(async () => {
  if (skip) return;
  await db.query("DELETE FROM gw_tokens");
  await db.query("DELETE FROM gw_meta");
  await db.query("DELETE FROM gw_points");
});

const DIGITS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A made-up address that reads as one: 32 bytes, the last ones a counter. */
function mintOf(n: number): string {
  let value = (BigInt(7) << BigInt(248)) + BigInt(n);
  let out = "";
  while (value > BigInt(0)) { out = DIGITS[Number(value % BigInt(58))] + out; value /= BigInt(58); }
  return out;
}
const market = (over: Partial<Market> = {}): Market => ({ symbol: "SMP", name: "sample token", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 10, firstPoolAt: null, mintDisabled: true, freezeDisabled: true, topHoldersPct: 12,
  launchpad: "pump.fun", graduatedAt: "2025-06-01T00:00:00.000Z", telegram: null, discord: null, traders24h: 40, creatorCoins: 1, creatorPct: null, ...NO_FIGURES, ...over });
const site: Site = { url: "https://sample.example/", ok: true, status: 200, textLen: 4_000, githubLinks: ["https://github.com/sample/core"], docsLink: null, mentionsMint: false, error: null };
const dev: Dev = {
  repo: "sample/core", url: "https://github.com/sample/core", source: "website", fork: false, license: "MIT", createdAt: "2024-01-01T00:00:00.000Z", pushedAt: "2026-12-19T00:00:00.000Z",
  stars: 10, weeks: [], repos: ["sample/core"], homepage: null, confirmed: true,
};
/** Nothing beside the score is read: no file, no chain, no key. */
const BESIDE: Pick<ReaderSources, "launches" | "readLaunch" | "kolsOn" | "readKols"> = { launches: () => [], readLaunch: async () => { throw new Error("no node"); }, kolsOn: () => false, readKols: async () => { throw new Error("no key"); } };
const NOW = new Date();
const agoMs = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const list = (ids: number[], over: Partial<Market> = {}) => store.upsertListed(ids.map((n, i) => ({ mint: mintOf(n), market: market({ name: `sample token ${n}`, symbol: `SMP${n}`, ...over }), priority: ids.length - i })), NOW);
/** A visitor's lookup, read through to the end. */
async function readLookup(n: number, over: Partial<Market> = {}) {
  assert.equal(await store.requestRead(mintOf(n)), "queued");
  await store.saveFacts(mintOf(n), { market: market({ name: `asked token ${n}`, symbol: `ASK${n}`, verified: false, ...over }), site, dev }, NOW);
}
const page = (over: Partial<IndexPage> = {}): IndexPage => ({ show: "all", q: "", from: 0, ...over });
const mintsOf = async (over: Partial<IndexPage> = {}) => (await read.readIndexList(page(over))).tiles.map((t) => t.mint);

test("a lookup is in no list, no count and no search by name; its whole address finds it, and it says it is not on the list", { skip }, async () => {
  await list([1, 2, 3]);
  await readLookup(50);
  await readLookup(51, { verified: true });
  const all = await read.readIndexList(page());
  assert.equal(all.state, "ok");
  assert.deepEqual(all.tiles.map((t) => [t.mint, t.listed]), [1, 2, 3].map((n) => [mintOf(n), true]));
  assert.equal(all.total, 3);
  assert.equal(all.counts?.all, 3);
  assert.equal(Object.entries(all.counts ?? {}).filter(([k]) => k !== "all").reduce((s, [, n]) => s + n, 0), 3, "the counts by verdict too");
  for (const q of ["asked token 50", "ASK50", "asked"]) assert.deepEqual(await mintsOf({ q }), [], q);
  assert.deepEqual(await mintsOf({ q: "token 2" }), [mintOf(2)]);
  const found = await read.readIndexList(page({ q: mintOf(50) }));
  assert.deepEqual(found.tiles.map((t) => [t.mint, t.listed]), [[mintOf(50), false]]);
  assert.equal(found.unknownMint, null);
  const report = await read.readIndexReport(mintOf(50));
  assert.equal(report.state, "ok");
  assert.equal(report.state === "ok" && report.tile.listed, false);
  const listed = await read.readIndexReport(mintOf(1));
  assert.equal(listed.state === "ok" && listed.tile.listed, true);
  // one that did not launch on pump.fun is found by its address alone too, and its report says which it is
  await readLookup(53, { verified: true, launchpad: null });
  const other = await read.readIndexReport(mintOf(53));
  assert.deepEqual(other.state === "ok" && [other.tile.listed, other.tile.launchedOn, other.sources.pumpfun], [false, "unknown", null]);
  assert.deepEqual(report.state === "ok" && [report.tile.launchedOn, report.sources.pumpfun], ["pump", `https://pump.fun/coin/${mintOf(50)}`]);
  assert.equal((await read.readIndexList(page())).counts?.all, 3);
  // one nobody was asked about yet: held, and nothing is said of the list
  assert.equal(await store.requestRead(mintOf(52)), "queued");
  const waiting = await read.readIndexReport(mintOf(52));
  assert.equal(waiting.state === "ok" && waiting.tile.listed, null);
});

test("a token that leaves the verified list leaves the list and the counts, keeps its report, and comes back when it is listed again", { skip }, async () => {
  await list([1, 2, 3, 4]);
  await readLookup(50);
  assert.equal(await store.unlistMissing([1, 2, 3].map(mintOf)), 1);
  assert.deepEqual(await mintsOf(), [1, 2, 3].map(mintOf));
  assert.equal((await read.readIndexList(page())).counts?.all, 3);
  assert.deepEqual(await mintsOf({ q: "sample token 4" }), []);
  assert.deepEqual(await mintsOf({ q: mintOf(4) }), [mintOf(4)]);
  const report = await read.readIndexReport(mintOf(4));
  assert.equal(report.state === "ok" && report.tile.listed, false);
  const gone = await store.getToken(mintOf(4));
  assert.deepEqual([gone?.market?.verified, gone?.market?.name, gone?.priority], [false, "sample token 4", 0]);
  assert.equal(await store.unlistMissing([1, 2, 3].map(mintOf)), 0, "nothing more to mark");
  // a row whose stored market fact is broken says nowhere that it launched on pump.fun: it is out until the next read of the list
  await db.query("UPDATE gw_tokens SET market = '\"text\"' WHERE mint = $1", [mintOf(3)]);
  assert.equal(await store.unlistMissing([1, 2].map(mintOf)), 0);
  assert.deepEqual(await mintsOf(), [1, 2].map(mintOf));
  await list([1, 2, 3, 4]);
  assert.deepEqual(await mintsOf(), [1, 2, 3, 4].map(mintOf));
});

test("an answer with fewer than half of the listed tokens takes none of them off", { skip }, async () => {
  await list([1, 2, 3, 4, 5]);
  assert.equal(await store.unlistMissing([]), null);
  assert.equal(await store.unlistMissing([1, 2].map(mintOf)), null);
  assert.equal((await mintsOf()).length, 5);
  assert.equal(await store.unlistMissing([1, 2, 3].map(mintOf)), 2);
  assert.equal((await mintsOf()).length, 3);
});

test("a lookup's side of the queue is its first read only, and the listed side holds no lookup", { skip }, async () => {
  await list([1]);
  assert.equal(await store.requestRead(mintOf(50)), "queued");
  await store.saveFacts(mintOf(50), { market: market() }, NOW);
  const stale = new Date(NOW.getTime() + 1_000);
  const next = async (kind: "site" | "dev", from?: "list" | "lookup") => (await store.nextFor(kind, stale, { from }))?.mint ?? null;
  assert.equal(await next("site"), mintOf(50), "a lookup's priority puts it first when no side is named");
  assert.equal(await next("site", "list"), mintOf(1));
  assert.equal(await next("site", "lookup"), mintOf(50));
  await store.saveFacts(mintOf(50), { site, dev }, NOW);
  for (const kind of ["site", "dev"] as const) assert.equal(await next(kind, "lookup"), null, `${kind}: read once, it is a token like any other`);
  assert.equal((await store.getToken(mintOf(50)))?.priority, 0);
});

test("the reader's loop over stored rows: of three GitHub turns one goes to a waiting lookup, and no coin whose site links to no code is asked for", { skip }, async () => {
  const asked: string[] = [];
  let now = NOW.getTime();
  await list(Array.from({ length: 9 }, (_, i) => i + 1));
  for (let n = 50; n < 54; n += 1) {
    assert.equal(await store.requestRead(mintOf(n)), "queued");
    await store.saveFacts(mintOf(n), { market: market() }, NOW);
  }
  const all = [...Array.from({ length: 8 }, (_, i) => i + 1), 50, 51, 52, 53].map(mintOf);
  for (const mint of all) await store.saveFacts(mint, { site: { ...site, githubLinks: [`https://github.com/sample/${mint}`] } }, NOW);
  await store.saveFacts(mintOf(9), { site: { ...site, githubLinks: [] } }, NOW);
  await store.setMeta(META.market, NOW.toISOString());
  await store.setMeta(META.rules, String(RULES_VERSION));
  const lookups = new Set([50, 51, 52, 53].map(mintOf));
  const sources: ReaderSources = {
    githubBudget: { remaining: 5_000, resetAt: 0 }, githubReady: () => true, siteKey: (u) => u ?? null, failureOf: () => "other", ...BESIDE,
    jupiterVerified: async () => { throw new Error("not due"); }, jupiterOne: async () => null, readIcon: async () => null, readSite: async (url) => ({ ...site, url }),
    readRepo: async (url) => { const mint = url.split("/").at(-1) ?? ""; assert.ok(all.includes(mint)); asked.push(lookups.has(mint) ? "lookup" : "list"); return dev; },
  };
  const reader = createReader({ id: "db-test", now: () => now, log: () => {}, rulesVersion: RULES_VERSION, githubToken: () => false, store, sources, grade });
  for (let i = 0; i < 14; i += 1) { await reader.tick(); await reader.settled(); now += TICK_MS; }
  assert.deepEqual(asked, ["lookup", "list", "list", "lookup", "list", "list", "lookup", "list", "list", "lookup", "list", "list"]);
});

test("the site and the code: tokens never read come before every re-read, whatever their priority", { skip }, async () => {
  await list([1, 2, 3, 4]); // 1 has the highest priority
  for (const n of [1, 2]) await store.saveFacts(mintOf(n), { site, dev }, agoMs((n + 1) * DAY));
  const order = async (kind: "site" | "dev", stale: Date) => {
    const got: string[] = [];
    for (;;) {
      const t = await store.nextFor(kind, stale, { exclude: got });
      if (!t) return got;
      got.push(t.mint);
    }
  };
  const stale = agoMs(DAY);
  assert.deepEqual(await order("site", stale), [3, 4, 1, 2].map(mintOf));
  for (const n of [3, 4]) await store.saveFacts(mintOf(n), { site }, agoMs(HOUR));
  assert.deepEqual(await order("dev", stale), [3, 4, 1, 2].map(mintOf));
  // a site that links to no code is in no queue of GitHub's; one that links to code for the first time is, at once
  await store.saveFacts(mintOf(3), { site: { ...site, githubLinks: [] }, dev: null }, NOW);
  assert.deepEqual(await order("dev", stale), [4, 1, 2].map(mintOf));
  await store.saveFacts(mintOf(3), { site }, NOW);
  assert.deepEqual(await order("dev", stale), [3, 4, 1, 2].map(mintOf));
});

test("lookups: 25 may wait, 5,000 may exist, and at 5,000 the read one asked for longest ago makes room", { skip }, async () => {
  await db.query(
    `INSERT INTO gw_tokens (mint, source, priority, market_at, dev_at, added_at, asked_at)
     SELECT 'held' || i, 'lookup', 0, now(), now(), now() - interval '20 days', now() - make_interval(mins => i) FROM generate_series(1, 5000) i`);
  await list([1]);
  // the one added first was asked for again since, so it is not the one that goes
  await db.query("UPDATE gw_tokens SET added_at = now() - interval '29 days' WHERE mint = 'held1'");
  assert.equal(await store.requestRead(mintOf(60)), "queued", "never full while a read lookup can go");
  const count = async (where: string) => Number((await db.query(`SELECT count(*) AS n FROM gw_tokens WHERE ${where}`)).rows[0].n);
  assert.equal(await count("source = 'lookup'"), 5_000);
  assert.equal(await count("mint = 'held5000'"), 0);
  assert.equal(await count("mint IN ('held1', 'held4999')"), 2);
  for (let i = 61; i < 85; i += 1) assert.equal(await store.requestRead(mintOf(i)), "queued");
  assert.equal(await store.requestRead(mintOf(85)), "busy", "the 26th waits its turn, and nothing is deleted for it");
  assert.equal(await count("source = 'lookup'"), 5_000);
  assert.equal(await count("mint = 'held4976'"), 0);
  assert.equal(await count("mint = 'held4975'"), 1);
  assert.equal(await count("source = 'list'"), 1, "a listed token never makes room");
});

test("a lookup nobody asked for in 30 days is deleted; asking again keeps it; a listed token stays", { skip }, async () => {
  await list([1]);
  await readLookup(50);
  await readLookup(51);
  assert.equal(await store.requestRead(mintOf(52)), "queued");
  await db.query("UPDATE gw_tokens SET added_at = now() - interval '40 days', asked_at = CASE WHEN asked_at IS NULL THEN NULL ELSE now() - interval '31 days' END");
  assert.equal(await store.requestRead(mintOf(51)), "known");
  assert.equal(await store.requestRead(mintOf(1)), "known");
  assert.equal(await store.expireLookups(agoMs(30 * DAY)), 2);
  const left = (await db.query("SELECT mint, asked_at IS NULL AS never FROM gw_tokens ORDER BY source")).rows;
  assert.deepEqual(left, [{ mint: mintOf(1), never: true }, { mint: mintOf(51), never: false }]);
});

test("a row whose stored JSON is broken stops neither the list nor its report: it reads as not read yet, with one log line", { skip }, async () => {
  await list([1, 2, 3]);
  for (const n of [1, 2, 3]) {
    await store.saveFacts(mintOf(n), { site, dev }, NOW);
    await db.query("UPDATE gw_tokens SET score = 60, verdict = 'some', commits90 = 5 WHERE mint = $1", [mintOf(n)]);
  }
  await db.query("UPDATE gw_tokens SET dev = '{\"repo\": 7, \"weeks\": \"SECRET\"}' WHERE mint = $1", [mintOf(2)]);
  await db.query("UPDATE gw_tokens SET market = jsonb_set(market, '{holders}', '\"many\"') WHERE mint = $1", [mintOf(3)]);
  const lines: string[] = [];
  const real = console.error;
  console.error = (...words: unknown[]) => { lines.push(words.join(" ")); };
  try {
    const all = await read.readIndexList(page());
    assert.equal(all.state, "ok");
    const verdicts = Object.fromEntries(all.tiles.map((t) => [t.mint, [t.verdict, t.score]]));
    assert.deepEqual(verdicts[mintOf(1)], ["some", 60]);
    for (const n of [2, 3]) assert.deepEqual(verdicts[mintOf(n)], ["scanning", null]);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^groundwork: .* 2 first: /);
    assert.doesNotMatch(lines[0], /SECRET/);
    const report = await read.readIndexReport(mintOf(2));
    assert.equal(report.state, "ok");
    assert.equal(report.state === "ok" && report.grades.verdict, "scanning");
    assert.equal(lines.length, 2);
  } finally {
    console.error = real;
  }
});

test("the demo's rows: the reader's own meta rows are there, every verdict is, and one read lookup is not on the verified list", { skip }, async () => {
  const seed = () => spawnSync(process.execPath, ["--import", "tsx", "scripts/seed-groundwork-demo.ts"], { env: process.env, encoding: "utf8" });
  for (const run of [1, 2]) {
    const done = seed();
    assert.equal(done.status, 0, `run ${run}: ${done.stderr}`);
  }
  const at = Date.parse((await store.getMeta(META.market)) ?? "");
  assert.ok(at < Date.now() && at > Date.now() - HOUR);
  const github = JSON.parse((await store.getMeta(META.github)) ?? "{}");
  assert.deepEqual([typeof github.remaining, typeof github.resetAt, github.token], ["number", "number", false], "as the reader writes it");
  const { rows } = await db.query("SELECT mint FROM gw_tokens WHERE source = 'lookup' AND dev_at IS NOT NULL AND market ->> 'verified' = 'false'");
  assert.equal(rows.length, 1);
  const report = await read.readIndexReport(rows[0].mint);
  assert.equal(report.state === "ok" && report.tile.listed, false);
  const all = await read.readIndexList(page());
  assert.equal(all.counts?.all, 238);
  assert.equal(all.total, 238);
  // the figures beside the score: some of each case, so every empty state can be looked at
  const reports = await Promise.all((await db.query("SELECT mint FROM gw_tokens WHERE market_at IS NOT NULL ORDER BY mint LIMIT 120")).rows.map((r) => read.readIndexReport(r.mint)));
  const ok = reports.flatMap((r) => (r.state === "ok" ? [r] : []));
  const some = (what: string, is: (r: (typeof ok)[number]) => boolean) => assert.ok(ok.some(is) && !ok.every(is), what);
  some("a price", (r) => r.figures.priceUsd !== null);
  some("an old price", (r) => r.tile.priceOld === true && r.tile.change24h === null);
  some("a fresh price with no change", (r) => r.tile.priceOld === false && r.tile.change24h === null);
  some("a creator who holds none", (r) => r.figures.creatorPct === 0);
  some("measured", (r) => r.launch?.state === "measured");
  some("the whole curve", (r) => r.launch?.state === "wholeCurve");
  some("not measured", (r) => r.launch === null);
  some("known wallets", (r) => (r.kols?.buyers ?? 0) > 0);
  some("no known wallet", (r) => r.kols?.buyers === 0);
  some("a line", (r) => r.history.points.length > 100);
  some("too few points", (r) => r.history.points.length === 3);
  for (const [verdict, least] of [["active", 25], ["some", 70], ["thin", 50], ["scanning", 25]] as const) assert.ok((all.counts?.[verdict] ?? 0) >= least, `${verdict}: ${all.counts?.[verdict]}`);
});

test("a coin that names another website has its site and its code read again; one that names the same keeps them", { skip }, async () => {
  await list([1, 2]);
  for (const n of [1, 2]) await store.saveFacts(mintOf(n), { site, dev }, NOW);
  await store.upsertListed([{ mint: mintOf(1), market: market({ holders: 11 }), priority: 2 }, { mint: mintOf(2), market: market({ website: "https://other.example" }), priority: 1 }], NOW);
  const held = async (n: number) => { const t = await store.getToken(mintOf(n)); return [t?.site !== null, t?.siteAt !== null, t?.dev !== null, t?.devAt !== null]; };
  assert.deepEqual([await held(1), await held(2)], [[true, true, true, true], [false, false, false, false]]);
  await store.saveFacts(mintOf(1), { market: market({ website: null }) }, NOW);
  assert.deepEqual(await held(1), [false, false, false, false]);
});

// ---- the upgrade from the first list ----------------------------------------------------------------------------------
/** A market fact as the first rules stored it: every verified token, whatever it launched on, and no word of where. */
const oldMarket = (n: number) => ({ symbol: `OLD${n}`, name: `old token ${n}`, icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 900, firstPoolAt: "2025-05-01T00:00:00.000Z", mintDisabled: true, freezeDisabled: true, topHoldersPct: 22 });
const OLD_ROWS = 1_529;
/** The pump.fun coins on the list: 545 of the old rows, and 20 the old list did not hold. */
const PUMP = [...Array.from({ length: 545 }, (_, i) => i + 1), ...Array.from({ length: 20 }, (_, i) => 3_000 + i)];

test("the upgrade: 1,529 rows of the first list leave the list and the counts at once, the pump.fun coins come in unscored and are scored anew, and the rest stay out", { skip }, async () => {
  const oldDev = { ...dev, source: "coingecko", contributors: 3, releases12m: 2 };
  const verdicts = ["active", "some", "thin", "nocode", "scanning"];
  const old = Array.from({ length: OLD_ROWS }, (_, i) => i + 1);
  // as the first rules left them: a third with code found on CoinGecko, a third with none, a third not read through
  await db.query(
    `INSERT INTO gw_tokens (mint, symbol, name, source, priority, market, links, site, dev, market_at, links_at, site_at, dev_at, score, verdict, commits90, pushed_at, confirmed, weeks, contributors, scored_at)
     SELECT u.mint, u.market ->> 'symbol', u.market ->> 'name', 'list', u.n, u.market, '{"cgId":null,"cgRepos":[],"cgHomepage":null}', CASE WHEN u.n % 3 < 2 THEN $3::jsonb END, CASE WHEN u.n % 3 = 0 THEN $4::jsonb END,
            now(), now(), CASE WHEN u.n % 3 < 2 THEN now() END, CASE WHEN u.n % 3 < 2 THEN now() END, CASE WHEN u.verdict = 'scanning' THEN NULL ELSE 60 END, u.verdict,
            CASE WHEN u.n % 3 = 0 THEN 9 END, CASE WHEN u.n % 3 = 0 THEN now() END, CASE WHEN u.n % 3 = 0 THEN true END, CASE WHEN u.n % 3 = 0 THEN array_fill(1, ARRAY[52]) END, CASE WHEN u.n % 3 = 0 THEN 3 END, now()
       FROM (SELECT * FROM unnest($1::text[], $2::jsonb[], $5::text[], $6::int[]) AS u(mint, market, verdict, n)) u`,
    [old.map(mintOf), old.map((n) => JSON.stringify(oldMarket(n))), JSON.stringify({ ...site, githubLinks: [] }), JSON.stringify(oldDev), old.map((n) => verdicts[n % 5]), old]);
  await db.query("INSERT INTO gw_meta (key, value) VALUES ('market_at', $1), ($2, '1')", [NOW.toISOString(), META.rules]);

  // the new code on the old rows, before the reader's first tick
  const empty = await read.readIndexList(page());
  assert.deepEqual([empty.state, empty.total, empty.tiles.length, empty.counts], ["empty", 0, 0, { all: 0, active: 0, some: 0, thin: 0, scanning: 0 }]);
  assert.deepEqual(await mintsOf({ q: "old token" }), []);
  assert.deepEqual([await mintsOf({ q: mintOf(1_000) }), (await read.readIndexReport(mintOf(1_000))).state], [[], "missing"]);
  for (const kind of ["site", "dev", "icon"] as const) assert.equal(await store.nextFor(kind, new Date(Date.now() + DAY)), null, `${kind}: no old row waits`);
  assert.deepEqual(await store.pendingLookups(25, agoMs(DAY)), []);

  // the reader starts: its own stamp of the list is a new one, so it reads the list on its first tick
  const lines: string[] = [];
  const asked = { list: 0, site: 0, repo: 0 };
  let now = Date.now();
  let answer = PUMP;
  const sources: ReaderSources = {
    githubBudget: { remaining: 60, resetAt: 0 }, githubReady: () => true, siteKey: (u) => u ?? null, failureOf: () => "other", ...BESIDE,
    jupiterVerified: async () => { asked.list += 1; return answer.map((n) => ({ mint: mintOf(n), size: n, market: market({ name: `coin ${n}`, symbol: `C${n}`, website: n % 2 ? "https://sample.example" : null }) })); },
    jupiterOne: async () => market({ name: "asked again", verified: true, launchpad: null }), readIcon: async () => null,
    readSite: async (url) => { asked.site += 1; return { ...site, url, githubLinks: [] }; }, readRepo: async () => { asked.repo += 1; return dev; },
  };
  const reader = createReader({ id: "upgrade", now: () => now, log: (line) => lines.push(line), rulesVersion: RULES_VERSION, githubToken: () => false, store, sources, grade });
  const tick = async () => { await reader.tick(); await reader.settled(); now += TICK_MS; };
  await tick();
  const first = await read.readIndexList(page());
  assert.equal(first.counts?.all, 565);
  assert.equal(asked.list, 1);
  assert.deepEqual(lines, [], "965 rows more than the list names, and the guard of a cut answer is not tripped");
  const scores = (await db.query("SELECT count(*)::int AS n FROM gw_tokens WHERE market ->> 'launchpad' = 'pump.fun' AND verdict = 'nocode'")).rows[0].n;
  assert.equal(scores, 0, "no verdict of the first rules is left on a listed coin");

  for (let i = 0; i < 400 && (await read.readIndexList(page())).counts?.scanning !== 0; i += 1) await tick();
  const done = await read.readIndexList(page());
  assert.deepEqual([done.counts?.all, done.counts?.scanning], [565, 0]);
  assert.equal(asked.repo, 0, "no site linked to code, so GitHub was never asked");
  assert.ok(asked.site <= 283, `${asked.site} sites read, never more than the coins that have one`);
  assert.equal(await store.getMeta(META.rules), String(RULES_VERSION));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM gw_tokens WHERE dev ->> 'source' = 'coingecko'")).rows[0].n, 0);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM gw_tokens t WHERE ${store.LISTED} AND (t.weeks IS NOT NULL OR t.commits90 IS NOT NULL)`)).rows[0].n, 0, "no commit of code the index no longer reads");
  for (const [mint, score] of done.tiles.slice(0, 5).map((t) => [t.mint, t.score] as const)) assert.equal(grade((await store.getToken(mint))!, now).score, score, "scored by the rules of now");

  // the rest are still stored, still out, and still in no queue
  const left = OLD_ROWS - 545;
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM gw_tokens t WHERE NOT ${store.HELD}`)).rows[0].n, left);
  assert.deepEqual(await mintsOf({ q: "old token" }), []);
  assert.deepEqual(await store.pendingLookups(25, agoMs(DAY)), []);

  // the guard itself still works, against the listed coins alone
  assert.equal(await store.unlistMissing(PUMP.slice(0, 200).map(mintOf)), null);
  answer = PUMP.slice(0, 560);
  now += 31 * 60_000;
  await tick();
  assert.equal((await read.readIndexList(page())).counts?.all, 560);

  // a visitor asks for an old row: it is read afresh, and says the list does not name where it launched
  assert.equal(await store.requestRead(mintOf(1_000)), "queued");
  assert.equal(await store.requestRead(mintOf(1_000)), "queued");
  const waiting = await read.readIndexReport(mintOf(1_000));
  assert.deepEqual(waiting.state === "ok" && [waiting.tile.listed, waiting.tile.score, waiting.tile.verdict], [null, null, "scanning"]);
  for (let i = 0; i < 4; i += 1) await tick();
  const report = await read.readIndexReport(mintOf(1_000));
  assert.deepEqual(report.state === "ok" && [report.tile.listed, report.tile.launchedOn, typeof report.tile.score], [false, "unknown", "number"]);
  assert.equal(await store.requestRead(mintOf(1_000)), "known");
  assert.equal((await read.readIndexList(page())).counts?.all, 560);
});

test("the upgrade: lookups that were read through never fill the 25 waiting places, and their sites are read again", { skip }, async () => {
  const old = Array.from({ length: 25 }, (_, i) => i + 1);
  const plain = { ...site, githubLinks: [] };
  await db.query(
    `INSERT INTO gw_tokens (mint, source, priority, market, site, dev, market_at, site_at, dev_at, score, verdict, scored_at, asked_at)
     SELECT u.mint, 'lookup', 0, u.market, $3::jsonb, $4::jsonb, now(), now() - interval '1 hour', now() - interval '1 hour', 60, 'some', now(), now() FROM unnest($1::text[], $2::jsonb[]) AS u(mint, market)`,
    [old.map(mintOf), old.map((n) => JSON.stringify(oldMarket(n))), JSON.stringify(plain), JSON.stringify({ ...dev, source: "coingecko" })]);
  await store.setMeta(META.market, NOW.toISOString());
  await store.setMeta(META.rules, "1");
  let now = Date.now();
  const linksCode = mintOf(3);
  const sources: ReaderSources = {
    githubBudget: { remaining: 60, resetAt: 0 }, githubReady: () => true, siteKey: (u) => u ?? null, failureOf: () => "other", ...BESIDE,
    jupiterVerified: async () => { throw new Error("not due"); }, jupiterOne: async () => market({ launchpad: null }), readIcon: async () => null,
    readSite: async (url, mint) => ({ ...(mint === linksCode ? site : plain), url, parked: false, namesCoin: true }), readRepo: async () => dev,
  };
  const reader = createReader({ id: "lookups", now: () => now, log: () => {}, rulesVersion: RULES_VERSION, githubToken: () => false, store, sources, grade });
  const waiting = async () => (await db.query("SELECT count(*)::int AS n FROM gw_tokens WHERE source = 'lookup' AND dev_at IS NULL")).rows[0].n;
  let most = 0;
  for (let i = 0; i < 60; i += 1) { await reader.tick(); await reader.settled(); now += TICK_MS; most = Math.max(most, await waiting()); }
  assert.ok(most <= 1, `${most} finished lookups waited at once`);
  const rows = (await db.query("SELECT mint, score, dev IS NOT NULL AS code, site ? 'parked' AS fresh FROM gw_tokens")).rows;
  assert.equal(rows.filter((r) => r.score !== null && r.fresh).length, 25, "every one is scored again, from a page read by the rules of now");
  assert.deepEqual(rows.filter((r) => r.code).map((r) => r.mint), [linksCode], "code only where the site itself links to it");
  assert.equal(await store.requestRead(mintOf(60)), "queued");
});

test("a page read by the older rules is read again; one read by the rules of now, and one that failed, stay", { skip }, async () => {
  await list([1, 2, 3]);
  await store.saveFacts(mintOf(1), { site, dev }, NOW);
  await store.saveFacts(mintOf(2), { site: { ...site, parked: false, namesCoin: true }, dev }, NOW);
  await store.saveFacts(mintOf(3), { site: { ...site, ok: false, status: 404, githubLinks: [] }, dev: null }, NOW);
  assert.equal(await store.forgetRetired(), 1);
  const held = async (n: number) => { const t = await store.getToken(mintOf(n)); return [t?.site !== null, t?.siteAt !== null, t?.dev !== null, t?.devAt !== null]; };
  assert.deepEqual([await held(1), await held(2), await held(3)], [[false, false, true, true], [true, true, true, true], [true, true, false, true]]);
});

test("tokens Jupiter knows no more never hold up the daily refresh of the ones behind them", { skip }, async () => {
  const gone = Array.from({ length: 25 }, (_, i) => i + 1);
  for (const n of [...gone, 26]) {
    await db.query("INSERT INTO gw_tokens (mint, source, priority, market, market_at, asked_at) VALUES ($1, 'lookup', 0, $2, $3, now())", [mintOf(n), JSON.stringify(market({ verified: false })), agoMs((n === 26 ? 2 : 3) * DAY)]);
  }
  await store.setMeta(META.market, NOW.toISOString());
  await store.setMeta(META.rules, String(RULES_VERSION));
  let now = NOW.getTime();
  const asked: string[] = [];
  const sources: ReaderSources = {
    githubBudget: { remaining: 60, resetAt: 0 }, githubReady: () => true, siteKey: (u) => u ?? null, failureOf: () => "other", ...BESIDE, jupiterVerified: async () => { throw new Error("not due"); },
    jupiterOne: async (mint) => { asked.push(mint); return mint === mintOf(26) ? market({ verified: false, holders: 77 }) : null; }, readIcon: async () => null, readSite: async (url) => ({ ...site, url, githubLinks: [] }), readRepo: async () => null,
  };
  const reader = createReader({ id: "gone", now: () => now, log: () => {}, rulesVersion: RULES_VERSION, githubToken: () => false, store, sources, grade });
  for (let i = 0; i < 30; i += 1) { await reader.tick(); await reader.settled(); now += TICK_MS; }
  assert.equal(asked.length, 26, "each is asked about once");
  assert.equal((await store.getToken(mintOf(26)))?.market?.holders, 77);
});

test("a report of a site without HTTPS names its host and links nothing; a coin with none, or not read yet, has neither", { skip }, async () => {
  await list([1], { website: "http://plain.example" });
  await list([2], { website: "https://www.tiktok.com/@sample" });
  await list([3]);
  await store.saveFacts(mintOf(1), { site: { ...site, url: "http://plain.example/", githubLinks: [] }, dev: null }, NOW);
  const of = async (n: number) => { const r = await read.readIndexReport(mintOf(n)); return r.state === "ok" ? [r.sources.website, r.plainSite] : r.state; };
  assert.deepEqual(await of(1), [null, { host: "plain.example" }]);
  assert.deepEqual(await of(2), [null, null]);
  assert.deepEqual(await of(3), ["https://sample.example/", null]);
});

test("a lookup whose answer is a day old is asked about again, after the ones never asked", { skip }, async () => {
  await list([1]);
  await readLookup(50);
  await readLookup(51);
  await db.query("UPDATE gw_tokens SET market_at = now() - interval '2 days' WHERE mint = ANY($1)", [[mintOf(1), mintOf(51)]]);
  assert.equal(await store.requestRead(mintOf(52)), "queued");
  assert.deepEqual(await store.pendingLookups(25, agoMs(DAY)), [52, 51].map(mintOf), "and a listed coin never: the whole list brings its figures");
  assert.deepEqual(await store.pendingLookups(1, agoMs(DAY), [mintOf(52)]), [mintOf(51)], "the ones that wait are passed over, not counted");
});

test("the lease goes by the database's clock: a process whose own clock runs ahead takes nothing", { skip }, async () => {
  assert.equal(await store.takeLease("one", 60_000, NOW), true);
  assert.equal(await store.takeLease("two", 60_000, new Date(NOW.getTime() + 10 * DAY)), false, "a clock ten days ahead");
  assert.equal(await store.takeLease("one", 60_000, agoMs(10 * DAY)), true, "a renewal by a process whose clock runs behind");
  const { rows: [held] } = await db.query("SELECT value, updated_at, now() AS now FROM gw_meta WHERE key = $1", [META_KEYS.lease]);
  const lease = parseLease(held.value);
  assert.equal(lease?.id, "one");
  const left = Number(held.value.split(" ")[1]) - held.now.getTime();
  assert.ok(left > 50_000 && left <= 60_000, `the lease ends ${left} ms from the database's now`);
  assert.ok(Math.abs(held.now.getTime() - held.updated_at.getTime()) < 10_000);
  assert.equal(await store.takeLease("one", 1, NOW), true);
  await db.query("SELECT pg_sleep(0.05)");
  assert.equal(await store.takeLease("two", 60_000, agoMs(10 * DAY)), true, "it ran out by the database's clock");
  const both = await Promise.all(["a", "b", "c"].map((id) => store.takeLease(id, 60_000, NOW)));
  assert.deepEqual(both, [false, false, false]);
});

// ---- the figures beside the score (0011) -------------------------------------------------------------------------------
const measured = (readAt: string, rules = LAUNCH_RULES_VERSION): LaunchFacts => ({ state: "measured", rules, createdAt: "2025-05-01T00:00:00.000Z", slot: 337_000_000, creatorBuyPct: 4.2, bundled: { wallets: 3, pct: 7.5, together: 1 }, snipers: { wallets: 2, pct: 1.25 }, readAt });
const failed = (readAt: string): LaunchFacts => ({ state: "failed", rules: LAUNCH_RULES_VERSION, reason: "incomplete", readAt });
const reportOf = async (n: number) => {
  const report = await read.readIndexReport(mintOf(n));
  assert.ok(report.state === "ok");
  return report;
};

test("the upgrade from version 2: 565 rows with none of the new fields keep showing, get launches from the file and prices from the first list read, and are scored anew", { skip }, async () => {
  const ids = Array.from({ length: 565 }, (_, i) => i + 1);
  const { priceUsd: _p, priceAt: _a, marketCapUsd: _m, change1h: _1, change24h: _2, holderChange24h: _h, buys24h: _b, sells24h: _s, liquidityUsd: _l, ...v2 } = market();
  void [_p, _a, _m, _1, _2, _h, _b, _s, _l];
  await db.query(
    `INSERT INTO gw_tokens (mint, symbol, name, source, priority, market, site, market_at, site_at, dev_at, score, verdict, scored_at)
     SELECT u.mint, 'C' || u.n, 'coin ' || u.n, 'list', u.n, $3::jsonb, $4::jsonb, now(), now(), now(), 61, 'some', now() FROM unnest($1::text[], $2::int[]) AS u(mint, n)`,
    [ids.map(mintOf), ids, JSON.stringify(v2), JSON.stringify({ ...site, githubLinks: [], parked: false })]); // `parked`: every page version 2 read says it
  await db.query("INSERT INTO gw_meta (key, value) VALUES ($1, $2), ($3, '2')", [META.market, new Date().toISOString(), META.rules]);

  // the new code on the old rows, before the reader's first tick
  const before = await read.readIndexList(page());
  assert.deepEqual([before.state, before.counts?.all, before.counts?.some, before.tiles[0].score], ["ok", 565, 565, 61]);
  assert.deepEqual([before.tiles[0].priceUsd, before.tiles[0].priceAt, before.tiles[0].priceOld, before.tiles[0].change24h], [null, null, null, null]);
  const bare = await reportOf(1);
  assert.deepEqual([bare.figures.priceUsd, bare.figures.holders, bare.launch, bare.kols, bare.history], [null, 10, null, null, { points: [], since: null }]);

  const lines: string[] = [];
  let now = Date.now();
  let lists = 0;
  let sites = 0;
  let fail = true;
  const chain: string[] = [];
  const priced = (n: number) => market({ name: `coin ${n}`, symbol: `C${n}`, creatorPct: 0, priceUsd: 0.00000165 * n, priceAt: new Date(now - (n === 2 ? 30 * HOUR : HOUR)).toISOString(), marketCapUsd: 1_650 * n, change24h: 2.5, change1h: 0.5, buys24h: 3, sells24h: 0, liquidityUsd: 900 });
  const sources: ReaderSources = {
    githubBudget: { remaining: 60, resetAt: 0 }, githubReady: () => true, siteKey: (u) => u ?? null, failureOf: () => "other", ...BESIDE,
    jupiterVerified: async () => { lists += 1; if (fail) throw new Error("down"); return ids.map((n) => ({ mint: mintOf(n), size: n, market: priced(n) })); },
    jupiterOne: async () => null, readIcon: async () => null, readSite: async (url) => { sites += 1; return { ...site, url, githubLinks: [], parked: false }; }, readRepo: async () => dev,
    launches: () => ids.slice(0, 560).map((n) => ({ mint: mintOf(n), launch: measured(NOW.toISOString()) })),
    readLaunch: async (mint) => { chain.push(mint); return measured(new Date(now).toISOString()); },
  };
  const reader = createReader({ id: "v3", now: () => now, log: (line) => lines.push(line), rulesVersion: RULES_VERSION, githubToken: () => false, store, sources, grade });
  const tick = async () => { await reader.tick(); await reader.settled(); now += TICK_MS; };
  await tick();
  // the list could not be read on the first tick: nothing is lost, and the launches are there already
  assert.equal(lists, 1, "the stamp of the list is fresh, and it is read all the same");
  assert.equal((await read.readIndexList(page())).counts?.all, 565);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM gw_tokens WHERE launch ->> 'state' = 'measured'")).rows[0].n >= 560, true);
  assert.deepEqual((await reportOf(1)).launch, measured(NOW.toISOString()));

  fail = false;
  now += 5 * 60_000;
  await tick();
  const priceds = await read.readIndexList(page());
  assert.equal(priceds.counts?.all, 565);
  assert.equal(priceds.counts?.scanning, 0, "and none goes back to not read yet");
  assert.equal(priceds.tiles.every((t) => t.priceUsd !== null), true, "every coin of the list has its price at the first read");
  for (let i = 0; i < 60; i += 1) await tick();
  const done = await read.readIndexList(page());
  assert.deepEqual([done.counts?.all, done.counts?.scanning, await store.getMeta(META.rules)], [565, 0, String(RULES_VERSION)]);
  assert.equal(sites, 0, "no website is asked again for an upgrade");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM gw_tokens WHERE score = 61")).rows[0].n, 0, "no score of version 2 is left");
  assert.equal(done.tiles[0].score, grade((await store.getToken(done.tiles[0].mint))!, now).score);
  assert.deepEqual(chain.every((m) => ids.slice(560).map(mintOf).includes(m)), true, "the chain is asked only for the coins the file lacks");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM gw_points")).rows[0].n % 565, 0);
  const one = await reportOf(1);
  assert.deepEqual([one.figures.priceUsd, one.figures.creatorPct, one.figures.sells24h, one.figures.change24h, one.figures.priceOld], [0.00000165, 0, 0, 2.5, false]);
  assert.ok(one.history.points.length >= 1 && one.history.since === one.history.points[0].at);
  // a price made 30 hours ago is marked, and no change stands beside it
  const two = await reportOf(2);
  assert.deepEqual([two.figures.priceUsd, two.figures.priceOld, two.figures.change24h, two.figures.change1h, two.tile.priceOld, two.tile.change24h], [0.0000033, true, null, null, true, null]);
  assert.deepEqual(lines, ["groundwork: market failed (Error). The reader goes on."]);
});

test("launches: the file fills what is missing, failed or made by an older rule, and never writes over a read of the same rule; the chain's turn goes by the list", { skip }, async () => {
  const at = NOW.toISOString();
  await list([1, 2, 3, 4, 5]);
  await store.saveLaunch(mintOf(1), failed(at), NOW);
  await store.saveLaunch(mintOf(2), measured("2026-01-01T00:00:00.000Z"), NOW);
  await store.saveLaunch(mintOf(3), measured(at, 1), NOW);
  await db.query("UPDATE gw_tokens SET launch = '\"text\"', launch_at = now() WHERE mint = $1", [mintOf(4)]);
  assert.equal((await reportOf(4)).launch, null, "broken JSON is not measured, and the report still shows");
  const file = [1, 2, 3, 4, 9].map((n) => ({ mint: mintOf(n), launch: measured(at) }));
  assert.equal(await store.fillLaunches(file), 3);
  assert.equal(await store.fillLaunches(file), 0);
  assert.equal(await store.fillLaunches([]), 0);
  const two = (await reportOf(2)).launch;
  assert.equal(two?.readAt, "2026-01-01T00:00:00.000Z");
  // 5 is the one without; a lookup comes after it; one whose read failed comes last, and only when it is old enough
  await readLookup(50);
  await store.saveLaunch(mintOf(1), failed(at), agoMs(4 * DAY));
  const next = async (failedBefore: Date, exclude: number[] = []) => (await store.nextLaunch(failedBefore, exclude.map(mintOf)))?.mint ?? null;
  assert.equal(await next(agoMs(3 * DAY)), mintOf(5));
  assert.equal(await next(agoMs(3 * DAY), [5]), mintOf(50));
  assert.equal(await next(agoMs(3 * DAY), [5, 50]), mintOf(1));
  assert.equal(await next(agoMs(5 * DAY), [5, 50]), null);
  assert.equal((await reportOf(1)).launch, null, "a read that failed is not measured yet");
});

test("known wallets: never asked first and larger first, then the one asked longest ago; stored as counts", { skip }, async () => {
  await list([1, 2, 3]);
  await readLookup(50);
  assert.equal(await store.nextKols(), mintOf(1));
  const kols = { buyers: 4, newestAt: NOW.toISOString(), truncated: false, readAt: NOW.toISOString() };
  await store.saveKols(mintOf(1), kols, agoMs(HOUR));
  await store.saveKols(mintOf(2), kols, agoMs(2 * HOUR));
  assert.equal(await store.nextKols(), mintOf(3));
  assert.equal(await store.nextKols([mintOf(3)]), mintOf(2));
  assert.deepEqual((await reportOf(1)).kols, kols);
  assert.equal((await reportOf(3)).kols, null);
});

test("the points: one an hour from the list's own read, thinned to the first of each older day, gone after 400 days", { skip }, async () => {
  const hour = new Date(Math.floor(NOW.getTime() / HOUR) * HOUR);
  await list([1], { priceUsd: 0.00000165, holders: 12 });
  await list([2], { priceUsd: null, holders: null });
  await list([3], { priceUsd: null, holders: 7 });
  await readLookup(50, { priceUsd: 1 });
  await store.savePoints(NOW);
  await list([1], { priceUsd: 9, holders: 99 });
  await store.savePoints(NOW);
  const stored = (await db.query("SELECT mint, at, price_usd, holders FROM gw_points ORDER BY mint")).rows;
  assert.deepEqual(stored, [{ mint: mintOf(1), at: hour, price_usd: 0.00000165, holders: 12 }, { mint: mintOf(3), at: hour, price_usd: null, holders: 7 }].sort((a, b) => (a.mint < b.mint ? -1 : 1)), "the hour's first read; no lookup; no point without a figure");
  // a coin nobody trades keeps its last price in the list: past a day only its holders are a reading
  await db.query("DELETE FROM gw_points");
  const priced = (ms: number) => ({ priceUsd: 2, holders: 5, priceAt: agoMs(ms).toISOString() });
  await list([1], priced(25 * HOUR));
  await list([2], priced(23 * HOUR));
  await store.savePoints(NOW);
  const read = (await db.query("SELECT mint, price_usd, holders FROM gw_points WHERE mint = ANY($1) ORDER BY price_usd NULLS LAST", [[mintOf(1), mintOf(2)]])).rows;
  assert.deepEqual(read, [{ mint: mintOf(2), price_usd: 2, holders: 5 }, { mint: mintOf(1), price_usd: null, holders: 5 }]);
  await db.query("DELETE FROM gw_points WHERE mint <> ALL($1)", [[mintOf(1), mintOf(2)]]);
  await store.savePoints(agoMs(HOUR));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM gw_points")).rows[0].n, 2, "a time the list was not read at adds nothing");

  await db.query("DELETE FROM gw_points");
  await db.query("INSERT INTO gw_points (at, price_usd, holders, mint) SELECT g, 1, 1, $1 FROM generate_series($2::timestamptz - interval '410 days', $2::timestamptz, interval '1 hour') g", [mintOf(1), hour]);
  const thin = () => store.thinPoints(agoMs(8 * DAY), agoMs(400 * DAY));
  assert.ok((await thin()) > 9_000);
  assert.equal(await thin(), 0, "a second run finds nothing");
  const edge = Math.floor(agoMs(8 * DAY).getTime() / DAY) * DAY;
  const points = (await reportOf(1)).history.points.map((p) => Date.parse(p.at));
  const [older, newer] = [points.filter((t) => t < edge), points.filter((t) => t >= edge)];
  assert.equal(newer.length, (hour.getTime() - edge) / HOUR + 1, "every hour of the last 8 days and the day they began in");
  assert.equal(new Set(older.map((t) => Math.floor(t / DAY))).size, older.length, "one a day before that");
  assert.ok(older.slice(1).every((t) => t % DAY === 0), "the first of its day");
  assert.ok(older[0] >= agoMs(400 * DAY).getTime() && older.length >= 391 && older.length <= 392, String(older.length));
  assert.deepEqual([...points].sort((a, b) => a - b), points, "oldest first");
});
