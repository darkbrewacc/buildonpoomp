// 0011_groundwork_market.sql against a real Postgres. Runs when TEST_DATABASE_URL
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
const all = loadMigrations(path.resolve(here, ".."));
const MARKET = "0011_groundwork_market";
const file = all.find((m) => m.version === MARKET)!;
const upTo10 = all.filter((m) => m.version < MARKET);

async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_groundwork_market_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
const COLUMNS = "SELECT column_name AS name, data_type AS type, is_nullable AS nullable, column_default AS def FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position";

test("0011 is the last migration file, after 0010", () => {
  assert.deepEqual(all.slice(-2).map((m) => m.version), ["0010_groundwork", MARKET]);
});

test("0011 text: four nullable columns and one table, no row, no reference, nothing dropped, no column for an address or a key", () => {
  const sql = file.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  assert.deepEqual([...sql.matchAll(/add column if not exists (\w+)\s+(\w+)/g)].map((m) => [m[1], m[2]]), [["launch", "jsonb"], ["launch_at", "timestamptz"], ["kols", "jsonb"], ["kols_at", "timestamptz"]]);
  assert.equal([...sql.matchAll(/\balter table gw_tokens\b/g)].length, 4);
  assert.equal([...sql.matchAll(/\balter\b/g)].length, 4, "no other table is changed");
  assert.deepEqual([...sql.matchAll(/\bcreate\b.*/g)].map((m) => m[0]), ["create table if not exists gw_points ("]);
  assert.ok(!/\b(references|insert|drop|delete|update|truncate|default)\b/.test(sql));
  for (const banned of ["wallet", "address", "secret", "api_key", "presale", "lottery"]) assert.ok(!sql.includes(banned), banned);
  assert.ok(![0x2013, 0x2014].some((n) => file.sql.includes(String.fromCharCode(n))), "no em or en dash");
});

test("0011 on rows of 0010: they stay as they were and read as not read; it applies once and can be piped in again", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, upTo10);
    await c.query("INSERT INTO gw_tokens (mint, score, verdict, market, market_at) VALUES ('m', 61, 'some', '{\"holders\":5}', now())");
    const before = (await c.query("SELECT * FROM gw_tokens")).rows[0];
    assert.deepEqual((await migrate(c, all)).applied, [MARKET]);
    assert.deepEqual((await c.query("SELECT * FROM gw_tokens")).rows[0], { ...before, launch: null, launch_at: null, kols: null, kols_at: null });
    assert.deepEqual((await c.query(COLUMNS, ["gw_points"])).rows, [
      { name: "at", type: "timestamp with time zone", nullable: "NO", def: null }, { name: "price_usd", type: "real", nullable: "YES", def: null },
      { name: "holders", type: "integer", nullable: "YES", def: null }, { name: "mint", type: "text", nullable: "NO", def: null },
    ]);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM gw_points")).rows[0].n, 0, "it ships empty");
    assert.deepEqual((await migrate(c, all)).applied, []);
    await c.query("INSERT INTO gw_points VALUES ('2026-12-23T10:00:00Z', 0.00000165, 12, 'm')");
    await c.query(file.sql);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM gw_points")).rows[0].n, 1);
  });
});

test("gw_points: one point a coin and hour, no price of 0 and no holders under 0; a figure not given is NULL", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const put = (price: number | null, holders: number | null, at = "2026-12-23T10:00:00Z") => c.query("INSERT INTO gw_points (at, price_usd, holders, mint) VALUES ($1, $2, $3, 'm')", [at, price, holders]);
    await put(0.0267, null);
    await assert.rejects(put(0.03, 1), /duplicate key/);
    await assert.rejects(put(0, 1, "2026-12-23T11:00:00Z"), /check constraint/);
    await assert.rejects(put(1, -1, "2026-12-23T11:00:00Z"), /check constraint/);
    await put(null, 7, "2026-12-23T11:00:00Z");
    assert.equal((await c.query("SELECT count(*)::int AS n FROM gw_points")).rows[0].n, 2);
  });
});
