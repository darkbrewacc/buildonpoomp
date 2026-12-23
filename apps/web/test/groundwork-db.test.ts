// The builder index's statements against real rows (lib/groundwork/store.ts and read.ts) on a throwaway PostgreSQL: a
// database of its own, migrated through every migration. What is in the list and what is found by its address only,
// a token that leaves the verified list, the lookups' turns, their room and their end, the order of the queues, a row
// whose JSON is broken, and the lease. Every row is made up here. Skipped without TEST_DATABASE_URL: run it with
// `PGPORT_TEST=<free port> bash scripts/with-test-db.sh npm --prefix apps/web test`.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import pg from "pg";
import { META, createReader, type ReaderSources } from "../lib/groundwork/reader-loop";
import { CG_GAP_MS } from "../lib/groundwork/reader-rules";
import { META_KEYS, parseLease } from "../lib/groundwork/rows";
import { RULES_VERSION, grade } from "../lib/groundwork/score";
import { parseHouseWords } from "../lib/scan";
import type { Dev, IndexPage, Links, Market, Site } from "../lib/groundwork/types";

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
});

const DIGITS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A made-up address that reads as one: 32 bytes, the last ones a counter. */
function mintOf(n: number): string {
  let value = (BigInt(7) << BigInt(248)) + BigInt(n);
  let out = "";
  while (value > BigInt(0)) { out = DIGITS[Number(value % BigInt(58))] + out; value /= BigInt(58); }
  return out;
}
const market = (over: Partial<Market> = {}): Market => ({ symbol: "SMP", name: "sample token", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 10, firstPoolAt: null, mintDisabled: true, freezeDisabled: true, topHoldersPct: 12, ...over });
const links: Links = { cgId: null, cgRepos: ["https://github.com/sample/core"], cgHomepage: null };
const site: Site = { url: "https://sample.example/", ok: true, status: 200, textLen: 4_000, githubLinks: [], docsLink: null, mentionsMint: false, error: null };
const dev: Dev = {
  repo: "sample/core", url: "https://github.com/sample/core", source: "coingecko", fork: false, license: "MIT", createdAt: "2024-01-01T00:00:00.000Z", pushedAt: "2026-12-19T00:00:00.000Z",
  stars: 10, weeks: [], contributors: 3, releases12m: 2, repos: ["sample/core"], homepage: null, confirmed: true,
};
const NOW = new Date();
const agoMs = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const list = (ids: number[], over: Partial<Market> = {}) => store.upsertListed(ids.map((n, i) => ({ mint: mintOf(n), market: market({ name: `sample token ${n}`, symbol: `SMP${n}`, ...over }), priority: ids.length - i })), NOW);
/** A visitor's lookup, read through to the end. */
async function readLookup(n: number, over: Partial<Market> = {}) {
  assert.equal(await store.requestRead(mintOf(n)), "queued");
  await store.saveFacts(mintOf(n), { market: market({ name: `asked token ${n}`, symbol: `ASK${n}`, verified: false, ...over }), links, site, dev }, NOW);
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
  // a row whose stored market fact is broken leaves the list like any other
  await db.query("UPDATE gw_tokens SET market = '\"text\"' WHERE mint = $1", [mintOf(3)]);
  assert.equal(await store.unlistMissing([1, 2].map(mintOf)), 1);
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
  const next = async (kind: "links" | "site" | "dev", from?: "list" | "lookup") => (await store.nextFor(kind, stale, { from }))?.mint ?? null;
  assert.equal(await next("links"), mintOf(50), "a lookup's priority puts it first when no side is named");
  assert.equal(await next("links", "list"), mintOf(1));
  assert.equal(await next("links", "lookup"), mintOf(50));
  await store.saveFacts(mintOf(50), { links, site, dev }, NOW);
  for (const kind of ["links", "site", "dev"] as const) assert.equal(await next(kind, "lookup"), null, `${kind}: read once, it is a token like any other`);
  assert.equal((await store.getToken(mintOf(50)))?.priority, 0);
});

test("the reader's loop over stored rows: of three CoinGecko and GitHub turns one goes to a waiting lookup, and the list goes on being read", { skip }, async () => {
  const asked = { links: [] as string[], dev: [] as string[] };
  let now = NOW.getTime();
  await list(Array.from({ length: 8 }, (_, i) => i + 1));
  for (let n = 50; n < 58; n += 1) {
    assert.equal(await store.requestRead(mintOf(n)), "queued");
    await store.saveFacts(mintOf(n), { market: market() }, NOW);
  }
  await store.setMeta(META.market, NOW.toISOString());
  await store.setMeta(META.rules, String(RULES_VERSION));
  const lookups = new Set(Array.from({ length: 8 }, (_, i) => mintOf(50 + i)));
  const kind = (mint: string) => (lookups.has(mint) ? "lookup" : "list");
  const sources: ReaderSources = {
    githubBudget: { remaining: 5_000, resetAt: 0 }, githubReady: () => true, siteKey: (u) => u ?? null, githubOwner: () => null, failureOf: () => "other",
    jupiterVerified: async () => { throw new Error("not due"); }, jupiterOne: async () => null, readIcon: async () => null,
    coingeckoLinks: async (mint) => { asked.links.push(kind(mint)); return { ...links, cgRepos: [`https://github.com/sample/${mint}`] }; },
    readSite: async (url) => ({ ...site, url }),
    readRepo: async (url) => { asked.dev.push(kind(url.split("/").at(-1) ?? "")); return dev; },
  };
  const reader = createReader({ id: "db-test", now: () => now, log: () => {}, rulesVersion: RULES_VERSION, githubToken: () => false, store: { ...store, scoredAfter: async () => [] }, sources, grade });
  // first the links alone move at CoinGecko's pace; each token's site and code follow within the ticks between
  for (let i = 0; i < 12; i += 1) {
    for (let t = 0; t < 4; t += 1) { await reader.tick(); await reader.settled(); }
    now += CG_GAP_MS;
  }
  assert.deepEqual(asked.links, ["lookup", "list", "list", "lookup", "list", "list", "lookup", "list", "list", "lookup", "list", "list"]);
  assert.equal(asked.dev.filter((k) => k === "list").length >= 7, true, asked.dev.join(" "));
});

test("the site and the code: tokens never read come before every re-read, whatever their priority", { skip }, async () => {
  await list([1, 2, 3, 4]); // 1 has the highest priority
  for (const n of [1, 2]) await store.saveFacts(mintOf(n), { links, site, dev }, agoMs((n + 1) * DAY));
  for (const n of [3, 4]) await store.saveFacts(mintOf(n), { links }, agoMs(HOUR));
  const order = async (kind: "links" | "site" | "dev", stale: Date) => {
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
  assert.deepEqual(await order("links", NOW), [1, 2, 3, 4].map(mintOf), "links go by priority, as before");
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
    await store.saveFacts(mintOf(n), { links, site, dev }, NOW);
    await db.query("UPDATE gw_tokens SET score = 60, verdict = 'some', commits90 = 5 WHERE mint = $1", [mintOf(n)]);
  }
  await db.query("UPDATE gw_tokens SET dev = '{\"repo\": 7, \"weeks\": \"SECRET\"}' WHERE mint = $1", [mintOf(2)]);
  await db.query("UPDATE gw_tokens SET market = '\"text\"' WHERE mint = $1", [mintOf(3)]);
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

test("the demo's rows: the reader's own meta rows are there, and one read lookup is not on the verified list", { skip }, async () => {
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
