// 0009_scanner_prices.sql against a real Postgres. Runs when TEST_DATABASE_URL
// is set (bash scripts/with-test-db.sh npm --prefix packages/db test); skipped otherwise.
// Every row here is made up for the test: the migration itself ships no row.
// The price figures are those of the SDK's fixture (packages/sdk/test/fixtures/pyth-sol-usd.json).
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
const PRICES = "0009_scanner_prices";
/** The file before it (test/scanner-signals.test.ts): the new index is over its scan_coins.creator_sender. */
const SIGNALS = "0008_scanner_signals";
const file = all.find((m) => m.version === PRICES)!;
/** The file after it (test/groundwork.test.ts): the builder index's two tables. The tests of 0009 on its own stop before it. */
const GROUNDWORK = "0010_groundwork";
const MARKET = "0011_groundwork_market";
const upTo9 = all.filter((m) => m.version !== GROUNDWORK && m.version !== MARKET);
const upTo8 = upTo9.filter((m) => m.version !== PRICES);
const WSOL = "So11111111111111111111111111111111111111112";
/** Pyth's SOL/USD feed id (the SDK's PYTH_SOL_USD_FEED_ID). */
const FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const I64_MAX = "9223372036854775807";
const U64 = "18446744073709551615";

/** A fresh database for one test, dropped afterwards. */
async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_scan_prices_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
const COIN = `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature)
  VALUES ($1, 'n', 's', 'u', $3, $1 || 'curve', 'TP', 'Q', $2, now(), $1 || 'sig')`;
const PRICE = `INSERT INTO scan_quote_prices (quote_mint, price, conf, expo, publish_time, posted_slot, read_slot, account, feed_id, cluster, source)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;
/** The keeper's write (spec S2.2): a row is replaced only by a read with a newer publish time. */
const UPSERT = `INSERT INTO scan_quote_prices (quote_mint, price, conf, expo, publish_time, posted_slot, read_slot, read_at, account, feed_id, cluster, source)
  VALUES ($1, $2, $3, $4, to_timestamp($5::bigint), $6, $7, to_timestamp($8::bigint), $9, $10, $11, 'pyth')
  ON CONFLICT (quote_mint) DO UPDATE SET price = EXCLUDED.price, conf = EXCLUDED.conf, expo = EXCLUDED.expo, publish_time = EXCLUDED.publish_time,
    posted_slot = EXCLUDED.posted_slot, read_slot = EXCLUDED.read_slot, read_at = EXCLUDED.read_at, account = EXCLUDED.account,
    feed_id = EXCLUDED.feed_id, cluster = EXCLUDED.cluster, source = EXCLUDED.source
  WHERE scan_quote_prices.publish_time < EXCLUDED.publish_time`;
const snapshot = async (c: pg.Client) => [
  (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).rows,
  (await c.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2")).rows,
  (await c.query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows,
];
type Col = { type: string; nullable: boolean; def: string | null };
async function columns(c: pg.Client, table: string): Promise<Record<string, Col>> {
  const r = await c.query("SELECT column_name, data_type, numeric_precision, numeric_scale, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [table]);
  return Object.fromEntries(r.rows.map((x) => [
    String(x.column_name),
    { type: x.data_type === "numeric" ? `numeric(${x.numeric_precision},${x.numeric_scale})` : String(x.data_type), nullable: x.is_nullable === "YES", def: x.column_default === null ? null : String(x.column_default) },
  ]));
}
const col = (type: string, nullable = false, def: string | null = null): Col => ({ type, nullable, def });

test("0009 follows 0008 and is followed by 0010 and 0011 and nothing else", () => {
  assert.deepEqual(all.slice(-4).map((m) => m.version), [SIGNALS, PRICES, GROUNDWORK, MARKET], "0010_groundwork and 0011_groundwork_market (the index's own tables) are the files after 0009");
});

test("0009 text: one new table and one new index, inserts no row, references no other table, changes nothing that exists, and names nothing that was ruled out", () => {
  // comments say what is left out, so look at the statements only
  const sql = file.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  for (const banned of [
    "partner", "referr", "click", "visit", "carry_", "early_list", "in_list", "claim_key", "claim_link", "secret", "api_key", "apikey", "token", "lottery", "points", "presale",
    "score", "rating", "verdict", "risk", "safe", "alert", "whale", "insider", "cabal", "bundle", "sniper", "dump", "suspect", "flag", "jito", "hermes", "http",
  ]) {
    assert.ok(!sql.includes(banned), `0009 must not create anything named like "${banned}"`);
  }
  assert.ok(!/\breferences\b/.test(sql), "no foreign key");
  assert.ok(!/\b(insert\s+into|copy\s+\w+\s+from)\b/.test(sql), "0009 inserts no row");
  assert.ok(!/\bdrop\b/.test(sql), "0009 drops nothing at all");
  assert.ok(!/\b(delete\s+from|update\s+\w+\s+set|truncate)\b/.test(sql), "0009 rewrites no row");
  assert.ok(!/\balter\b/.test(sql), "0009 changes no table that exists: it adds a table and an index");
  assert.deepEqual([...sql.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]), ["scan_quote_prices"]);
  assert.deepEqual([...sql.matchAll(/create (?:unique )?index if not exists (\w+)/g)].map((m) => m[1]), ["scan_coins_sender_idx"]);
  assert.equal([...sql.matchAll(/\bcreate\s+(unique\s+)?(table|index)\b(?!\s+if not exists)/g)].length, 0, "every CREATE is IF NOT EXISTS");
  assert.equal([...sql.matchAll(/\bcreate\b/g)].length, 2, "nothing else is created");
  assert.ok(!/\b(real|double precision|float\d*)\b/.test(sql), "no float column: every figure is an integer");
  // the columns of spec S2.1, in file order
  const body = /create table if not exists scan_quote_prices \(([\s\S]*?)\n\);/.exec(sql)![1]!;
  assert.deepEqual(
    body.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/)[0]),
    ["quote_mint", "price", "conf", "expo", "publish_time", "posted_slot", "read_slot", "read_at", "account", "feed_id", "cluster", "source"],
  );
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => file.sql.includes(d)), "no em or en dash");
});

test("0009 applies after 0008, twice in a row, can be piped in again by hand, and touches no row that was there", { skip }, async () => {
  await withDb(async (c) => {
    // a database that stopped at 0008, with a coin stored before 0008's facts and one after
    await migrate(c, upTo8);
    await c.query(COIN, ["old", 100, "C"]);
    await c.query(COIN, ["new", 101, "C"]);
    await c.query("UPDATE scan_coins SET creator_sender = 'S', created_tx_index = 3 WHERE mint = 'new'");
    const others = async () => [
      (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('scan_quote_prices', 'schema_migrations') ORDER BY 1, 2")).rows,
      (await c.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid::regclass::text <> 'scan_quote_prices' ORDER BY 1, 2")).rows,
    ];
    const indexes = async () => (await c.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename <> 'scan_quote_prices' ORDER BY 1")).rows.map((r) => String(r.indexname));
    const coins = async () => (await c.query("SELECT to_jsonb(s) AS row FROM scan_coins s ORDER BY mint")).rows;
    const had = await others();
    const hadIndexes = await indexes();
    const rows = await coins();

    const r = await migrate(c, upTo9);
    assert.deepEqual(r.applied, [PRICES]);
    assert.deepEqual(await others(), had, "no table that was there gained or lost a column or a constraint");
    assert.deepEqual(await indexes(), [...hadIndexes, "scan_coins_sender_idx"].sort(), "one new index on a table that was there");
    assert.deepEqual(await coins(), rows, "no row of scan_coins was rewritten");
    assert.equal((await c.query("SELECT count(*)::int AS n FROM scan_quote_prices")).rows[0]!.n, 0, "scan_quote_prices ships empty");

    assert.deepEqual((await migrate(c, upTo9)).applied, []);
    const before = await snapshot(c);
    await c.query(file.sql);
    await c.query(file.sql);
    assert.deepEqual(await snapshot(c), before, "running 0009 again changes nothing");
  });
});

test("0009 on an empty database is every file in order, and it does not apply without 0006 and 0008", { skip }, async () => {
  await withDb(async (c) => {
    assert.deepEqual((await migrate(c, all)).applied, all.map((m) => m.version));
  });
  await withDb(async (c) => {
    await assert.rejects(c.query(file.sql), /scan_coins.*does not exist/, "its index is on a table of 0006");
    assert.equal((await c.query("SELECT to_regclass('scan_quote_prices') IS NULL AS absent")).rows[0]!.absent, true, "a file that fails leaves no table behind");
  });
  await withDb(async (c) => {
    await migrate(c, upTo8.filter((m) => m.version !== SIGNALS));
    await assert.rejects(c.query(file.sql), /creator_sender.*does not exist/, "its index is over a column of 0008");
  });
});

test("scan_quote_prices: the columns, one row per quote mint, the checks, and every figure the integer Pyth stores", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.deepEqual(await columns(c, "scan_quote_prices"), {
      quote_mint: col("text"), price: col("numeric(20,0)"), conf: col("numeric(20,0)"), expo: col("integer"), publish_time: col("timestamp with time zone"),
      posted_slot: col("bigint", true), read_slot: col("bigint"), read_at: col("timestamp with time zone", false, "now()"),
      account: col("text"), feed_id: col("text"), cluster: col("text"), source: col("text"),
    });
    // read1 of the SDK's fixture, as the keeper would store it
    const ROW: Record<string, unknown> = {
      quote_mint: WSOL, price: "5900000100", conf: "1770800", expo: -8, publish_time: new Date(1_796_749_362_000), posted_slot: "479068872", read_slot: "479069004",
      account: "A1", feed_id: FEED, cluster: "mainnet-beta", source: "pyth",
    };
    const KEYS = ["quote_mint", "price", "conf", "expo", "publish_time", "posted_slot", "read_slot", "account", "feed_id", "cluster", "source"];
    const put = (over: Record<string, unknown> = {}) => c.query(PRICE, KEYS.map((k) => (k in over ? over[k] : ROW[k])));
    await put();
    assert.deepEqual(
      (await c.query("SELECT price::text, conf::text, expo, extract(epoch FROM publish_time)::bigint::text AS publish, posted_slot::text, read_slot::text, read_at IS NOT NULL AS read FROM scan_quote_prices")).rows,
      [{ price: "5900000100", conf: "1770800", expo: -8, publish: "1796749362", posted_slot: "479068872", read_slot: "479069004", read: true }],
    );
    await assert.rejects(put(), /duplicate key/, "one row per quote mint");
    // the widest figures a read can carry store exactly: an i64 price, a u64 conf, i64 slots
    await put({ quote_mint: "WIDE", price: I64_MAX, conf: U64, posted_slot: I64_MAX, read_slot: I64_MAX });
    assert.deepEqual((await c.query("SELECT price::text, conf::text, posted_slot::text, read_slot::text FROM scan_quote_prices WHERE quote_mint = 'WIDE'")).rows, [
      { price: I64_MAX, conf: U64, posted_slot: I64_MAX, read_slot: I64_MAX },
    ]);
    await put({ quote_mint: "NOSLOT", posted_slot: null });
    assert.equal((await c.query("SELECT posted_slot FROM scan_quote_prices WHERE quote_mint = 'NOSLOT'")).rows[0]!.posted_slot, null, "a posted slot the read did not give is not measured");
    for (const cluster of ["mainnet-beta", "devnet", "testnet", "localnet"]) await put({ quote_mint: `Q-${cluster}`, cluster });
    // what the decoder refuses, the table refuses too
    for (const price of ["0", "-1", "-9223372036854775808"]) await assert.rejects(put({ quote_mint: "BAD", price }), /scan_quote_prices_price_check/, `a price of ${price} is refused`);
    await assert.rejects(put({ quote_mint: "BAD", conf: "-1" }), /scan_quote_prices_conf_check/);
    await assert.rejects(put({ quote_mint: "BAD", posted_slot: "-1" }), /scan_quote_prices_posted_slot_check/);
    await assert.rejects(put({ quote_mint: "BAD", read_slot: "-1" }), /scan_quote_prices_read_slot_check/);
    await assert.rejects(put({ quote_mint: "BAD", price: "123456789012345678901" }), /numeric field overflow/, "a figure wider than 20 digits is refused, never rounded");
    for (const cluster of ["mainnet", "Mainnet-Beta", "", "mainnet-beta "]) await assert.rejects(put({ quote_mint: "BAD", cluster }), /scan_quote_prices_cluster_check/, `cluster "${cluster}" is refused`);
    for (const source of ["hermes", "PYTH", ""]) await assert.rejects(put({ quote_mint: "BAD", source }), /scan_quote_prices_source_check/, `source "${source}" is refused`);
    for (const k of ["price", "conf", "expo", "publish_time", "read_slot", "account", "feed_id", "cluster", "source"]) {
      await assert.rejects(put({ quote_mint: "BAD", [k]: null }), /not-null|null value/, `${k} is never missing`);
    }
    assert.equal((await c.query("SELECT count(*)::int AS n FROM scan_quote_prices WHERE quote_mint = 'BAD'")).rows[0]!.n, 0);
    const fks = (await c.query("SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = 'scan_quote_prices'::regclass OR confrelid = 'scan_quote_prices'::regclass)")).rows;
    assert.deepEqual(fks, [], "no foreign key from or to it");
  });
});

test("the keeper's upsert keeps the newest publish time: an older or an equal one changes nothing", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const row = async () => (await c.query("SELECT price::text, conf::text, expo, extract(epoch FROM publish_time)::bigint::text AS publish, posted_slot::text, read_slot::text, extract(epoch FROM read_at)::bigint::text AS read, account FROM scan_quote_prices WHERE quote_mint = $1", [WSOL])).rows;
    // read1 of the SDK's fixture
    await c.query(UPSERT, [WSOL, "5900000100", "1770800", -8, "1796749362", "479068872", "479069004", "1796749370", "A1", FEED, "mainnet-beta"]);
    const first = [{ price: "5900000100", conf: "1770800", expo: -8, publish: "1796749362", posted_slot: "479068872", read_slot: "479069004", read: "1796749370", account: "A1" }];
    assert.deepEqual(await row(), first);
    // an older read that arrives late, and the same publish time read again from the other account
    await c.query(UPSERT, [WSOL, "5800000000", "1000000", -8, "1796749300", "479068700", "479069100", "1796749380", "A2", FEED, "mainnet-beta"]);
    await c.query(UPSERT, [WSOL, "5800000000", "1000000", -8, "1796749362", "479068873", "479069101", "1796749381", "A2", FEED, "mainnet-beta"]);
    assert.deepEqual(await row(), first, "a read whose publish time is not newer never replaces the row");
    // read2's newest account replaces it, every column with it
    await c.query(UPSERT, [WSOL, "5893878076", "1891024", -8, "1796749405", "479069067", "479069087", "1796749410", "A2", FEED, "mainnet-beta"]);
    assert.deepEqual(await row(), [{ price: "5893878076", conf: "1891024", expo: -8, publish: "1796749405", posted_slot: "479069067", read_slot: "479069087", read: "1796749410", account: "A2" }]);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM scan_quote_prices")).rows[0]!.n, 1, "one row per quote mint");
  });
});

test("the site's read: a mainnet-beta row is usable up to 300 seconds after its publish time, and the dollar figure is exact", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const at = (secs: number) => new Date(secs * 1000);
    await c.query(PRICE, [WSOL, "5900000100", "1770800", -8, at(1796749362), "479068872", "479069004", "A1", FEED, "mainnet-beta", "pyth"]);
    await c.query(PRICE, ["DEVQUOTE", "5900000100", "1770800", -8, at(1796749362), null, "1", "A1", FEED, "devnet", "pyth"]);
    // $2 is the list's read time (now() inside its snapshot); PYTH_PRICE_MAX_AGE_SECS in the SDK is 300
    const USABLE = "SELECT price::text FROM scan_quote_prices WHERE quote_mint = $1 AND cluster = 'mainnet-beta' AND source = 'pyth' AND publish_time >= $2::timestamptz - interval '300 seconds'";
    assert.deepEqual((await c.query(USABLE, [WSOL, at(1796749362 + 300)])).rows, [{ price: "5900000100" }], "300 seconds after its publish time it is still usable");
    assert.deepEqual((await c.query(USABLE, [WSOL, at(1796749362 + 301)])).rows, [], "301 seconds after, the figure is printed in SOL");
    assert.deepEqual((await c.query(USABLE, ["DEVQUOTE", at(1796749362)])).rows, [], "a row read on another network is never used");
    assert.deepEqual((await c.query(USABLE, ["NONE", at(1796749362)])).rows, [], "no row is no price, never a price of 0");
    // micro US dollars = market cap in lamports * price * 10^6 / 10^(9 - expo), rounded down, in NUMERIC
    const USD = "SELECT div($1::numeric * price * 1000000, 10::numeric ^ (9 - expo))::text AS usd_micro FROM scan_quote_prices WHERE quote_mint = $2";
    assert.equal((await c.query(USD, ["31200000000", WSOL])).rows[0]!.usd_micro, "1840800031", "31.2 SOL at 59.000001 US dollars is 1840.800031 US dollars");
    const widest = "999999999999999999999999999999"; // a full NUMERIC(30,0) market_cap_after
    assert.equal((await c.query(USD, [widest, WSOL])).rows[0]!.usd_micro, ((BigInt(widest) * 5900000100n * 1_000_000n) / 10n ** 17n).toString(), "exact at the widest market cap: no overflow, no rounding up");
  });
});

test("scan_coins_sender_idx: the other coins one wallet sent the creation of, counted up to 21, read through the index", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.match(
      String((await c.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'scan_coins_sender_idx'")).rows[0]!.indexdef),
      /ON public\.scan_coins USING btree \(creator_sender, created_slot DESC, mint\) WHERE \(creator_sender IS NOT NULL\)$/,
    );
    // S1 sent three coins, one of them under another creator address; S2 sent 25; a coin stored before 0008 has no sender on file
    const coins: [string, number, string, string | null][] = [["a", 100, "C1", "S1"], ["b", 105, "C1", "S1"], ["c", 103, "C2", "S1"], ["old", 90, "C1", null]];
    for (let i = 0; i < 25; i++) coins.push([`m${String(i).padStart(2, "0")}`, 200 + i, "C9", "S2"]);
    for (const [mint, slot, creator, sender] of coins) {
      await c.query(COIN, [mint, slot, creator]);
      if (sender !== null) await c.query("UPDATE scan_coins SET creator_sender = $2, created_tx_index = 0 WHERE mint = $1", [mint, sender]);
    }
    const COUNT = "SELECT count(*)::int AS n FROM (SELECT 1 FROM scan_coins o WHERE o.creator_sender = $1 AND o.mint <> $2 LIMIT 21) x";
    assert.equal((await c.query(COUNT, ["S1", "a"])).rows[0]!.n, 2, "the sender's other coins, whatever creator address pump.fun recorded");
    assert.equal((await c.query(COUNT, ["S2", "m00"])).rows[0]!.n, 21, "counted up to 21, which reads more than 20");
    assert.equal((await c.query(COUNT, ["C1", "a"])).rows[0]!.n, 0, "a creator address is not a sender");
    const LIST = "SELECT mint FROM scan_coins WHERE creator_sender = $1 AND mint <> $2 ORDER BY created_slot DESC, mint LIMIT 50";
    assert.deepEqual((await c.query(LIST, ["S1", "a"])).rows.map((r) => r.mint), ["b", "c"], "newest first");
    await c.query("SET enable_seqscan = off");
    for (const sql of [COUNT, LIST]) {
      const plan = (await c.query(`EXPLAIN ${sql}`, ["S1", "a"])).rows.map((r) => r["QUERY PLAN"]).join(" ");
      assert.match(plan, /scan_coins_sender_idx/, sql);
    }
  });
});

test("nothing that was ruled out exists in scan_quote_prices, and no figure in it is a float", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const cols = (await c.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'scan_quote_prices'")).rows.map((r) => ({ n: String(r.column_name), t: String(r.data_type) }));
    assert.equal(cols.length, 12);
    for (const banned of [/score/, /rating/, /verdict/, /risk/, /safe/, /alert/, /whale/, /insider/, /cabal/, /bundle/, /sniper/, /suspect/, /flag/, /secret/, /api_?key/, /key$/]) {
      assert.deepEqual(cols.filter((x) => banned.test(x.n)).map((x) => x.n), [], `nothing matches ${banned}`);
    }
    assert.deepEqual(cols.filter((x) => /real|double|float/.test(x.t)).map((x) => x.n), [], "no float: every figure is the integer its source stores");
  });
});
