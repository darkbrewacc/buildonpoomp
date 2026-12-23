// 0010_groundwork.sql against a real Postgres. Runs when TEST_DATABASE_URL
// is set (bash scripts/with-test-db.sh npm --prefix packages/db test); skipped otherwise.
// Every row here is made up for the test: the migration itself ships no row.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loadMigrations, migrate } from "../migrate.ts";

const url = process.env.TEST_DATABASE_URL;
const here = path.dirname(fileURLToPath(import.meta.url));
const skip = url ? false : "TEST_DATABASE_URL not set";
const every = loadMigrations(path.resolve(here, ".."));
const GROUNDWORK = "0010_groundwork";
// 0011_groundwork_market.sql adds to these tables and has its own test: this file stops at 0010.
const all = every.filter((m) => m.version <= GROUNDWORK);
const file = all.find((m) => m.version === GROUNDWORK)!;
const upTo9 = all.filter((m) => m.version !== GROUNDWORK);

/** A fresh database for one test, dropped afterwards. */
async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_groundwork_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: u.toString() });
  await client.connect();
  try {
    await fn(client);
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}
const snapshot = async (c: pg.Client, except: string[] = []) => [
  (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND NOT (table_name = ANY($1)) ORDER BY 1, 2", [except])).rows,
  (await c.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND NOT (conrelid::regclass::text = ANY($1)) ORDER BY 1, 2", [except])).rows,
  (await c.query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND NOT (tablename = ANY($1)) ORDER BY 1", [except])).rows,
];
type Col = { type: string; nullable: boolean; def: string | null };
async function columns(c: pg.Client, table: string): Promise<Record<string, Col>> {
  const r = await c.query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [table]);
  return Object.fromEntries(r.rows.map((x) => [String(x.column_name), { type: String(x.data_type), nullable: x.is_nullable === "YES", def: x.column_default === null ? null : String(x.column_default) }]));
}
const col = (type: string, nullable = false, def: string | null = null): Col => ({ type, nullable, def });
const INDEXES = ["gw_tokens_rank_idx", "gw_tokens_verdict_rank_idx", "gw_tokens_links_queue_idx", "gw_tokens_site_queue_idx", "gw_tokens_dev_queue_idx", "gw_tokens_icon_queue_idx", "gw_tokens_lookup_idx"];

test("0010 follows 0009", () => {
  assert.equal(all.at(-1)!.version, GROUNDWORK);
  assert.equal(all.at(-2)!.version, "0009_scanner_prices");
});

test("0010 text: two new tables and seven indexes, inserts no row, references no other table, changes nothing that exists, and stores no market figure and no key", () => {
  // comments say what is left out, so look at the statements only
  const sql = file.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  for (const banned of ["partner", "referr", "click", "visit", "secret", "api_key", "apikey", "lottery", "points", "presale", "price", "mcap", "market_cap", "liquidity", "volume", "usd", "wallet", "holder", "http", "ip_hash", "address"]) {
    assert.ok(!sql.includes(banned), `0010 must not create anything named like "${banned}"`);
  }
  assert.ok(!/\breferences\b/.test(sql), "no foreign key");
  assert.ok(!/\b(insert\s+into|copy\s+\w+\s+from)\b/.test(sql), "0010 inserts no row");
  assert.ok(!/\bdrop\b/.test(sql), "0010 drops nothing at all");
  assert.ok(!/\b(delete\s+from|update\s+\w+\s+set|truncate)\b/.test(sql), "0010 rewrites no row");
  assert.ok(!/\balter\b/.test(sql), "0010 changes no table that exists");
  assert.deepEqual([...sql.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]), ["gw_tokens", "gw_meta"]);
  assert.deepEqual([...sql.matchAll(/create (?:unique )?index if not exists (\w+)/g)].map((m) => m[1]), INDEXES);
  assert.equal([...sql.matchAll(/\bcreate\b/g)].length, 9, "nothing else is created, and every CREATE is IF NOT EXISTS");
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => file.sql.includes(d)), "no em or en dash");
});

test("0010 applies after 0009, twice in a row, can be piped in again by hand, needs no earlier file, and touches nothing that was there", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, upTo9);
    const mine = ["gw_tokens", "gw_meta", "schema_migrations"];
    const had = await snapshot(c, mine);
    assert.deepEqual((await migrate(c, all)).applied, [GROUNDWORK]);
    assert.deepEqual(await snapshot(c, mine), had, "no table that was there gained or lost a column, a constraint or an index");
    for (const t of ["gw_tokens", "gw_meta"]) assert.equal((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, 0, `${t} ships empty`);
    assert.deepEqual((await migrate(c, all)).applied, []);
    const before = await snapshot(c);
    await c.query(file.sql);
    await c.query(file.sql);
    assert.deepEqual(await snapshot(c), before, "running 0010 again changes nothing");
  });
  await withDb(async (c) => {
    await c.query(file.sql);
    assert.equal((await c.query("SELECT to_regclass('gw_tokens') IS NOT NULL AS there")).rows[0]!.there, true, "it stands on its own");
  });
});

test("gw_tokens and gw_meta: the columns, and a new row reads as not read", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const at = "timestamp with time zone";
    assert.deepEqual(await columns(c, "gw_tokens"), {
      mint: col("text"), symbol: col("text", false, "''::text"), name: col("text", false, "''::text"), source: col("text", false, "'list'::text"), priority: col("integer", false, "0"),
      score: col("smallint", true), verdict: col("text", false, "'scanning'::text"), commits90: col("integer", true), pushed_at: col(at, true), confirmed: col("boolean", true), weeks: col("ARRAY", true),
      contributors: col("integer", true), market: col("jsonb", true), links: col("jsonb", true), site: col("jsonb", true), dev: col("jsonb", true), market_at: col(at, true), links_at: col(at, true),
      site_at: col(at, true), dev_at: col(at, true), scored_at: col(at, true), icon: col("bytea", true), icon_at: col(at, true), added_at: col(at, false, "now()"), asked_at: col(at, true),
    });
    assert.deepEqual(await columns(c, "gw_meta"), { key: col("text"), value: col("text"), updated_at: col(at, false, "now()") });
    await c.query("INSERT INTO gw_tokens (mint) VALUES ('m')");
    const [row] = (await c.query("SELECT source, priority, score, verdict, commits90, weeks, market, market_at, icon, asked_at FROM gw_tokens")).rows;
    assert.deepEqual(row, { source: "list", priority: 0, score: null, verdict: "scanning", commits90: null, weeks: null, market: null, market_at: null, icon: null, asked_at: null });
    await assert.rejects(c.query("INSERT INTO gw_tokens (mint) VALUES ('m')"), /duplicate key/, "one row per token");
    assert.deepEqual((await c.query("SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid IN ('gw_tokens'::regclass, 'gw_meta'::regclass) OR confrelid IN ('gw_tokens'::regclass, 'gw_meta'::regclass))")).rows, [], "no foreign key from or to them");
  });
});

test("gw_tokens: what the checks refuse", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    await c.query("INSERT INTO gw_tokens (mint) VALUES ('m')");
    const set = (column: string, value: unknown, cast = "") => c.query(`UPDATE gw_tokens SET ${column} = $1${cast} WHERE mint = 'm'`, [value]);
    for (const ok of [0, 100, null]) await set("score", ok);
    for (const bad of [-1, 101]) await assert.rejects(set("score", bad), /gw_tokens_score_check/, `a score of ${bad}`);
    for (const ok of ["active", "some", "thin", "nocode", "scanning"]) await set("verdict", ok);
    for (const bad of ["great", "", "Active"]) await assert.rejects(set("verdict", bad), /gw_tokens_verdict_check/, `verdict "${bad}"`);
    for (const ok of ["lookup", "list"]) await set("source", ok);
    await assert.rejects(set("source", "paid"), /gw_tokens_source_check/);
    await assert.rejects(set("commits90", -1), /gw_tokens_commits90_check/);
    await assert.rejects(set("contributors", -1), /gw_tokens_contributors_check/);
    await set("weeks", new Array(52).fill(3), "::int[]");
    for (const n of [0, 51, 53]) await assert.rejects(set("weeks", new Array(n).fill(3), "::int[]"), /gw_tokens_weeks_check/, `${n} weeks`);
    await set("icon", Buffer.alloc(65_536));
    await assert.rejects(set("icon", Buffer.alloc(65_537)), /gw_tokens_icon_check/, "a picture over 64 KiB");
  });
});

test("the indexes are the list's and the queues' orders, and each query that needs one reads through it", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const defs = Object.fromEntries((await c.query("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'gw_tokens' AND indexname <> 'gw_tokens_pkey'")).rows.map((r) => [r.indexname, String(r.indexdef).replace(/^.* USING btree /, "")]));
    assert.deepEqual(defs, {
      gw_tokens_rank_idx: "(score DESC NULLS LAST, priority DESC, mint)",
      gw_tokens_verdict_rank_idx: "(verdict, score DESC NULLS LAST, priority DESC, mint)",
      gw_tokens_links_queue_idx: "(priority DESC, links_at NULLS FIRST, mint)",
      gw_tokens_site_queue_idx: "(((site_at IS NULL)) DESC, priority DESC, site_at, mint)",
      gw_tokens_dev_queue_idx: "(((dev_at IS NULL)) DESC, priority DESC, dev_at, mint)",
      gw_tokens_icon_queue_idx: "(priority DESC, icon_at NULLS FIRST, mint)",
      gw_tokens_lookup_idx: "(added_at, mint) WHERE (source = 'lookup'::text)",
    });
    await c.query("INSERT INTO gw_tokens (mint, priority, score, market_at, links_at, site_at) SELECT 'm' || i, i, i % 101, now(), now(), now() FROM generate_series(1, 2000) i");
    await c.query("UPDATE gw_tokens SET dev_at = now() - interval '2 days' WHERE priority > 10");
    await c.query("ANALYZE gw_tokens");
    await c.query("SET enable_seqscan = off; SET enable_sort = off");
    const DEV = "SELECT mint FROM gw_tokens t WHERE t.links_at IS NOT NULL AND t.site_at IS NOT NULL AND (t.dev_at IS NULL OR t.dev_at < now() - interval '1 day') ORDER BY (t.dev_at IS NULL) DESC, t.priority DESC, t.dev_at ASC, t.mint LIMIT 1";
    const LIST = "SELECT mint FROM gw_tokens t ORDER BY t.score DESC NULLS LAST, t.priority DESC, t.mint LIMIT 80";
    for (const [sql, index] of [[DEV, "gw_tokens_dev_queue_idx"], [LIST, "gw_tokens_rank_idx"]] as const) {
      assert.match((await c.query(`EXPLAIN ${sql}`)).rows.map((r) => r["QUERY PLAN"]).join(" "), new RegExp(index), sql);
    }
    assert.equal((await c.query(DEV)).rows[0]!.mint, "m10", "the largest of the tokens never read, before every re-read");
  });
});
