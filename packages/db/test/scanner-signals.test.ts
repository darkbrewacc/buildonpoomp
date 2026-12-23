// 0008_scanner_signals.sql against a real Postgres. Runs when TEST_DATABASE_URL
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
const SIGNALS = "0008_scanner_signals";
const file = all.find((m) => m.version === SIGNALS)!;
/** The file after it (test/scanner-prices.test.ts): its index is over scan_coins.creator_sender. The tests of 0008 on its own stop before it. */
const PRICES = "0009_scanner_prices";
/** And the last (test/groundwork.test.ts): the builder index's two tables, which touch no scanner table. */
const GROUNDWORK = "0010_groundwork";
const MARKET = "0011_groundwork_market";
const upTo8 = all.filter((m) => m.version !== PRICES && m.version !== GROUNDWORK && m.version !== MARKET);
const U64 = "18446744073709551615";

/** A fresh database for one test, dropped afterwards. */
async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_scan_signals_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
const TRADE = `INSERT INTO scan_trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after)
  VALUES ($1, $2, 0, $3, now(), 'curve', 'buy', $4, 10, 1, 1, 1)`;
const WALLET = "INSERT INTO scan_wallets (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)";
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

test("0008 is followed by 0009, 0010 and 0011 and nothing else", () => {
  assert.deepEqual(all.slice(-4).map((m) => m.version), [SIGNALS, PRICES, GROUNDWORK, MARKET], "0010_groundwork and 0011_groundwork_market (the index's own tables) are the files after 0009");
});

test("0008 text: additive, inserts no row, references no other table, drops nothing, and names nothing that was ruled out", () => {
  // comments say what is left out, so look at the statements only
  const sql = file.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  for (const banned of [
    "partner", "referr", "click", "visit", "carry_", "early_list", "in_list", "claim_key", "claim_link", "secret", "api_key", "apikey", "token", "lottery", "points", "presale",
    "score", "rating", "verdict", "risk", "safe", "alert", "whale", "insider", "cabal", "bundle", "sniper", "dump", "suspect", "flag", "jito",
  ]) {
    assert.ok(!sql.includes(banned), `0008 must not create anything named like "${banned}"`);
  }
  assert.ok(!/\breferences\b/.test(sql), "no foreign key");
  assert.ok(!/\b(insert\s+into|copy\s+\w+\s+from)\b/.test(sql), "0008 inserts no row");
  assert.ok(!/\bdrop\b/.test(sql), "0008 drops nothing at all");
  assert.ok(!/\b(delete\s+from|update\s+\w+\s+set|truncate)\b/.test(sql), "0008 rewrites no row");
  assert.ok(!/\bset\s+not\s+null\b|\balter\s+column\b/.test(sql), "0008 changes no column that existed");
  assert.deepEqual([...sql.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]), ["scan_funders", "scan_wallet_values"]);
  assert.deepEqual([...sql.matchAll(/create (?:unique )?index if not exists (\w+)/g)].map((m) => m[1]), ["scan_coins_creator_idx", "scan_funders_funder_idx"]);
  assert.equal([...sql.matchAll(/\bcreate\s+(unique\s+)?(table|index)\b(?!\s+if not exists)/g)].length, 0, "every CREATE is IF NOT EXISTS");
  assert.equal([...sql.matchAll(/\badd\s+column\b(?!\s+if not exists)/g)].length, 0, "every ADD COLUMN is IF NOT EXISTS");
  assert.equal([...sql.matchAll(/\badd\s+constraint\b/g)].length, 0, "every CHECK rides on its own ADD COLUMN IF NOT EXISTS, so a second run adds none twice");
  // every added column, in file order; all nullable but the one with a default
  const added = [...sql.matchAll(/alter table (\w+) add column if not exists (\w+) ([a-z]+(?:\(\d+,\d+\))?)( not null default \w+)?/g)].map((m) => `${m[1]}.${m[2]} ${m[3]}${m[4] ?? ""}`);
  assert.deepEqual(added, [
    "scan_trades.tx_index integer",
    "scan_trades.fee_payer text",
    "scan_coins.creator_sender text",
    "scan_coins.created_tx_index integer",
    "scan_wallets.first_buy_tx_index integer",
    "scan_wallets.first_buy_fee_payer text",
    "scan_wallets.first_buy_amount numeric(30,0)",
    "scan_wallets.first_buy_tip numeric(20,0)",
    "scan_wallets.first_sell_slot bigint",
    "scan_wallets.last_sell_slot bigint",
    "scan_holders.early jsonb",
    "scan_holders.early_capped boolean not null default false",
  ]);
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => file.sql.includes(d)), "no em or en dash");
});

test("0008 applies after 0007, twice in a row, can be piped in again by hand, and every row that was there reads as not measured", { skip }, async () => {
  await withDb(async (c) => {
    // a database that stopped at 0007, with a row in each of the four tables 0008 changes
    await migrate(c, upTo8.filter((m) => m.version !== SIGNALS));
    await c.query(COIN, ["old", 100, "C"]);
    await c.query(TRADE, ["old", "s1", 100, "W"]);
    await c.query(WALLET, ["old", "W", 10, 4, 1, 2, 100, 0, "s1"]);
    await c.query("INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top) VALUES ('old', 5, now(), 10, 1, '[{\"wallet\":\"W\",\"amount\":\"6\"}]')");
    const others = async () => (await c.query("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('scan_coins', 'scan_trades', 'scan_wallets', 'scan_holders', 'scan_funders', 'scan_wallet_values', 'schema_migrations') ORDER BY 1, 2")).rows;
    const had = await others();
    const rowsBefore = (await c.query("SELECT to_jsonb(w) AS w FROM scan_wallets w")).rows[0]!.w;

    const r = await migrate(c, upTo8);
    assert.deepEqual(r.applied, [SIGNALS], "0008 alone: 0009 (the owner's decision of 2026-12-09) has its own test of being applied after 0008");
    assert.deepEqual(await others(), had, "no other table gained or lost a column");
    // NULL = not measured, never zero
    assert.deepEqual((await c.query("SELECT tx_index, fee_payer FROM scan_trades")).rows, [{ tx_index: null, fee_payer: null }]);
    assert.deepEqual((await c.query("SELECT creator, creator_sender, created_tx_index FROM scan_coins")).rows, [{ creator: "C", creator_sender: null, created_tx_index: null }]);
    assert.deepEqual((await c.query("SELECT first_buy_tx_index, first_buy_fee_payer, first_buy_amount, first_buy_tip, first_sell_slot, last_sell_slot FROM scan_wallets")).rows, [
      { first_buy_tx_index: null, first_buy_fee_payer: null, first_buy_amount: null, first_buy_tip: null, first_sell_slot: null, last_sell_slot: null },
    ]);
    assert.deepEqual((await c.query("SELECT early, early_capped, top, labelled FROM scan_holders")).rows, [{ early: null, early_capped: false, top: [{ wallet: "W", amount: "6" }], labelled: [] }]);
    const after = (await c.query("SELECT to_jsonb(w) AS w FROM scan_wallets w")).rows[0]!.w;
    for (const [k, v] of Object.entries(rowsBefore)) assert.deepEqual(after[k], v, `scan_wallets.${k} is what it was`);
    for (const t of ["scan_funders", "scan_wallet_values"]) assert.equal((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, 0, `${t} ships empty`);

    assert.deepEqual((await migrate(c, upTo8)).applied, [], "0008 is applied once; 0009 stays out of this test");
    const before = await snapshot(c);
    await c.query(file.sql);
    await c.query(file.sql);
    assert.deepEqual(await snapshot(c), before, "running 0008 again changes nothing");
  });
});

test("0008 on an empty database is every file in order, and it does not apply without 0006", { skip }, async () => {
  await withDb(async (c) => {
    assert.deepEqual((await migrate(c, all)).applied, all.map((m) => m.version));
  });
  await withDb(async (c) => {
    await assert.rejects(c.query(file.sql), /scan_trades.*does not exist/, "it changes tables of 0006");
  });
});

test("scan_trades and scan_coins: the new columns, their checks, and the creator index", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    await c.query(COIN, ["a", 100, "C1"]);
    await c.query(COIN, ["b", 105, "C1"]);
    await c.query(COIN, ["c", 103, "C2"]);
    await c.query("UPDATE scan_coins SET creator_sender = 'S1', created_tx_index = 0 WHERE mint = 'a'");
    await c.query("UPDATE scan_coins SET creator_sender = creator, created_tx_index = 2147483647 WHERE mint = 'b'");
    await assert.rejects(c.query("UPDATE scan_coins SET created_tx_index = -1 WHERE mint = 'c'"), /scan_coins_created_tx_index_check/);
    await c.query(TRADE, ["a", "s1", 100, "W1"]);
    await c.query("UPDATE scan_trades SET tx_index = 0, fee_payer = 'P' WHERE signature = 's1'");
    await assert.rejects(c.query("UPDATE scan_trades SET tx_index = -1 WHERE signature = 's1'"), /scan_trades_tx_index_check/);
    // "other coins this creator address created", newest first, through the index
    const sql = "SELECT mint, created_slot::text AS slot, complete_slot FROM scan_coins WHERE creator = $1 AND mint <> $2 ORDER BY created_slot DESC, mint LIMIT 50";
    assert.deepEqual((await c.query(sql, ["C1", "a"])).rows, [{ mint: "b", slot: "105", complete_slot: null }]);
    assert.match(String((await c.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'scan_coins_creator_idx'")).rows[0]!.indexdef), /ON public\.scan_coins USING btree \(creator, created_slot DESC, mint\)$/);
    await c.query("SET enable_seqscan = off");
    const plan = (await c.query(`EXPLAIN ${sql}`, ["C1", "a"])).rows.map((r) => r["QUERY PLAN"]).join(" ");
    assert.match(plan, /scan_coins_creator_idx/);
  });
});

test("scan_wallets: the first buy's facts need a first buy, a tip of 0 is not NULL, and a first sale is never after the newest", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.deepEqual(
      Object.fromEntries(Object.entries(await columns(c, "scan_wallets")).filter(([k]) => /tx_index|fee_payer|amount|tip|sell_slot/.test(k))),
      {
        first_buy_tx_index: col("integer", true), first_buy_fee_payer: col("text", true), first_buy_amount: col("numeric(30,0)", true), first_buy_tip: col("numeric(20,0)", true),
        first_sell_slot: col("bigint", true), last_sell_slot: col("bigint", true),
      },
    );
    const FACTS = "UPDATE scan_wallets SET first_buy_tx_index = $2, first_buy_fee_payer = $3, first_buy_amount = $4, first_buy_tip = $5 WHERE wallet = $1";
    await c.query(WALLET, ["m", "buyer", 10, 0, 1, 0, 100, 0, "s1"]);
    await c.query(WALLET, ["m", "seller", 0, 5, 0, 1, null, null, null]);
    // independent of the three-column check: a first buy with none of the four, with some, with all
    await c.query(FACTS, ["buyer", 3, null, null, null]);
    await c.query(FACTS, ["buyer", 3, "P", "10", "0"]);
    assert.deepEqual((await c.query("SELECT first_buy_tx_index AS i, first_buy_fee_payer AS p, first_buy_amount::text AS a, first_buy_tip::text AS t FROM scan_wallets WHERE wallet = 'buyer'")).rows, [{ i: 3, p: "P", a: "10", t: "0" }]);
    await c.query(FACTS, ["buyer", 0, "P", `${U64}00`, U64]);
    assert.deepEqual((await c.query("SELECT first_buy_amount::text AS a, first_buy_tip::text AS t FROM scan_wallets WHERE wallet = 'buyer'")).rows, [{ a: `${U64}00`, t: U64 }], "a sum of u64 amounts and a full u64 both store");
    await assert.rejects(c.query(FACTS, ["buyer", -1, null, null, null]), /scan_wallets_first_buy_tx_index_check/);
    await assert.rejects(c.query(FACTS, ["buyer", 0, null, "-1", null]), /scan_wallets_first_buy_amount_check/);
    await assert.rejects(c.query(FACTS, ["buyer", 0, null, null, "-1"]), /scan_wallets_first_buy_tip_check/);
    // a wallet that only sold has no first buy, so none of the four
    for (const one of [[0, null, null, null], [null, "P", null, null], [null, null, "1", null], [null, null, null, "0"]]) {
      await assert.rejects(c.query(FACTS, ["seller", ...one]), /scan_wallets_first_buy_facts_check/);
    }
    // the old check still holds
    await assert.rejects(c.query("UPDATE scan_wallets SET first_buy_signature = NULL WHERE wallet = 'buyer'"), /scan_wallets_first_buy_check/);

    const SELLS = "UPDATE scan_wallets SET first_sell_slot = $2, last_sell_slot = $3 WHERE wallet = $1";
    await c.query(SELLS, ["seller", 120, 120]);
    await c.query(SELLS, ["seller", 120, 12345678901]);
    await c.query(SELLS, ["seller", null, 130]); // sold before the columns: the first sale was not measured, the newest is
    await c.query(SELLS, ["seller", null, null]);
    await assert.rejects(c.query(SELLS, ["seller", 131, 130]), /scan_wallets_sell_slots_check/);
    await assert.rejects(c.query(SELLS, ["seller", 120, null]), /scan_wallets_sell_slots_check/);

    // the upsert the scanner makes for the sale slots: LEAST and GREATEST, and a first sale that
    // was not measured (sells > 0, first_sell_slot NULL) stays not measured
    const UPSERT = `INSERT INTO scan_wallets AS w (mint, wallet, sold, sells, first_sell_slot, last_sell_slot) VALUES ('m', $1, 1, 1, $2, $2)
      ON CONFLICT (mint, wallet) DO UPDATE SET sold = w.sold + EXCLUDED.sold, sells = w.sells + EXCLUDED.sells,
        first_sell_slot = CASE WHEN w.sells > 0 AND w.first_sell_slot IS NULL THEN NULL ELSE LEAST(w.first_sell_slot, EXCLUDED.first_sell_slot) END,
        last_sell_slot = GREATEST(w.last_sell_slot, EXCLUDED.last_sell_slot)`;
    const slots = async (w: string) => (await c.query("SELECT sells, first_sell_slot::text AS f, last_sell_slot::text AS l FROM scan_wallets WHERE wallet = $1", [w])).rows[0];
    await c.query(UPSERT, ["seller", 140]);
    assert.deepEqual(await slots("seller"), { sells: 2, f: null, l: "140" });
    await c.query(UPSERT, ["buyer", 150]);
    await c.query(UPSERT, ["buyer", 145]);
    await c.query(UPSERT, ["buyer", 160]);
    assert.deepEqual(await slots("buyer"), { sells: 3, f: "145", l: "160" });
    await c.query(UPSERT, ["fresh", 170]);
    assert.deepEqual(await slots("fresh"), { sells: 1, f: "170", l: "170" });
  });
});

test("scan_holders.early: NULL is not measured, an empty array is none found, at most 500 entries", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const HOLDERS = "INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top, early, early_capped) VALUES ($1, 1, now(), 1000, 1, '[]', $2, $3)";
    const entries = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ wallet: `w${String(i).padStart(3, "0")}`, amount: String(1000 - i) })));
    await c.query("INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top) VALUES ('plain', 1, now(), 1, 0, '[]')");
    assert.deepEqual((await c.query("SELECT early, early_capped FROM scan_holders WHERE mint = 'plain'")).rows, [{ early: null, early_capped: false }], "a writer that does not know the column stores not measured");
    await c.query(HOLDERS, ["none", "[]", false]);
    await c.query(HOLDERS, ["full", entries(500), true]);
    assert.deepEqual((await c.query("SELECT mint, early IS NULL AS unmeasured, jsonb_array_length(early) AS n, early_capped FROM scan_holders ORDER BY mint")).rows, [
      { mint: "full", unmeasured: false, n: 500, early_capped: true },
      { mint: "none", unmeasured: false, n: 0, early_capped: false },
      { mint: "plain", unmeasured: true, n: null, early_capped: false },
    ]);
    await assert.rejects(c.query(HOLDERS, ["over", entries(501), true]), /scan_holders_early_check/, "501 entries are refused");
    for (const notArray of ["{}", '{"wallet":"w","amount":"1"}', '"text"', "5", "null", "true"]) {
      await assert.rejects(c.query(HOLDERS, ["bad", notArray, false]), /scan_holders_early_check/, `early = ${notArray} is refused`);
    }
    await assert.rejects(c.query("UPDATE scan_holders SET early_capped = NULL WHERE mint = 'none'"), /not-null|null value/);
    // what a set of wallets held in the snapshot, in coin base units, read from the list
    await c.query(HOLDERS, ["big", JSON.stringify([{ wallet: "a", amount: U64 }, { wallet: "b", amount: "5" }, { wallet: "c", amount: "7" }]), false]);
    const held = (await c.query("SELECT coalesce(sum((e ->> 'amount')::numeric), 0)::text AS held FROM scan_holders h, jsonb_array_elements(h.early) e WHERE h.mint = 'big' AND e ->> 'wallet' = ANY($1)", [["a", "c", "zz"]])).rows[0]!.held;
    assert.equal(held, (BigInt(U64) + 7n).toString());
  });
});

test("scan_funders: found with the funder, its slot and signature, or not found with nothing; one row per address", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.deepEqual(await columns(c, "scan_funders"), {
      address: col("text"), checked_at: col("timestamp with time zone"), found: col("boolean"),
      funder: col("text", true), funder_name: col("text", true), funder_type: col("text", true), funded_slot: col("bigint", true), funded_signature: col("text", true), funder_words_held: col("boolean", false, "false"),
    });
    const ROW = "INSERT INTO scan_funders (address, checked_at, found, funder, funder_name, funder_type, funded_slot, funded_signature) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)";
    const at = new Date(1_800_000_000_000);
    await c.query(ROW, ["W1", at, true, "F1", null, null, 116984883, "sig1"]);
    await c.query(ROW, ["W2", at, true, "F1", null, null, 116984884, "sig2"]);
    await c.query(ROW, ["W3", at, true, "X1", "Test exchange name", "Centralized Exchange", 5, "sig3"]);
    await c.query(ROW, ["W4", at, false, null, null, null, null, null]);
    // found: the three documented required facts are all there
    await assert.rejects(c.query(ROW, ["W5", at, true, null, null, null, 5, "s"]), /scan_funders_found_check/);
    await assert.rejects(c.query(ROW, ["W5", at, true, "F", null, null, null, "s"]), /scan_funders_found_check/);
    await assert.rejects(c.query(ROW, ["W5", at, true, "F", null, null, 5, null]), /scan_funders_found_check/);
    // not found: nothing of an answer
    for (const some of [["F", null, null, null, null], [null, "n", null, null, null], [null, null, "t", null, null], [null, null, null, 5, null], [null, null, null, null, "s"]]) {
      await assert.rejects(c.query(ROW, ["W5", at, false, ...some]), /scan_funders_found_check/);
    }
    // funder_words_held: false unless said; a record may say the provider's words for the funder are not stored,
    // with the word that passes kept or with none; "no record" never carries the mark
    assert.deepEqual((await c.query("SELECT DISTINCT funder_words_held FROM scan_funders")).rows, [{ funder_words_held: false }]);
    const HELD = "INSERT INTO scan_funders (address, checked_at, found, funder, funder_name, funder_type, funded_slot, funded_signature, funder_words_held) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)";
    await c.query(HELD, ["H1", at, true, "X2", null, "exchange", 6, "sigh1"]);
    await c.query(HELD, ["H2", at, true, "X2", null, null, 6, "sigh2"]);
    await assert.rejects(c.query(HELD, ["H3", at, false, null, null, null, null, null]), /scan_funders_found_check/);
    await c.query("DELETE FROM scan_funders WHERE address IN ('H1', 'H2')");
    await assert.rejects(c.query(ROW, ["W5", at, true, "F", null, null, -1, "s"]), /scan_funders_funded_slot_check/);
    await assert.rejects(c.query(ROW, ["W1", at, true, "F", null, null, 1, "s"]), /duplicate key/);
    await assert.rejects(c.query("INSERT INTO scan_funders (address, found) VALUES ('W5', false)"), /not-null|null value/, "a check always has its time");
    // overwritten by each answer: not found, asked again later, found
    const UPSERT = `${ROW} ON CONFLICT (address) DO UPDATE SET checked_at = EXCLUDED.checked_at, found = EXCLUDED.found, funder = EXCLUDED.funder, funder_name = EXCLUDED.funder_name, funder_type = EXCLUDED.funder_type, funded_slot = EXCLUDED.funded_slot, funded_signature = EXCLUDED.funded_signature`;
    await c.query(UPSERT, ["W4", new Date(1_802_592_000_000), true, "F1", null, null, 9, "sig4"]);
    // wallets on file with one funder, and the funders that two or more of a set of wallets share
    assert.deepEqual((await c.query("SELECT funder, count(*)::int AS n FROM scan_funders WHERE funder IS NOT NULL GROUP BY funder ORDER BY funder")).rows, [{ funder: "F1", n: 3 }, { funder: "X1", n: 1 }]);
    const shared = (await c.query("SELECT funder, funder_name, funder_type, array_agg(address ORDER BY address) AS wallets FROM scan_funders WHERE address = ANY($1) AND found GROUP BY funder, funder_name, funder_type HAVING count(*) >= 2", [["W1", "W2", "W3"]])).rows;
    assert.deepEqual(shared, [{ funder: "F1", funder_name: null, funder_type: null, wallets: ["W1", "W2"] }]);
    assert.match(String((await c.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'scan_funders_funder_idx'")).rows[0]!.indexdef), /\(funder, address\) WHERE \(funder IS NOT NULL\)$/);
    const fks = (await c.query("SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = 'scan_funders'::regclass OR confrelid = 'scan_funders'::regclass)")).rows;
    assert.deepEqual(fks, []);
  });
});

test("scan_wallet_values: a total in US dollars with whether it is whole, or not found with nothing", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.deepEqual(await columns(c, "scan_wallet_values"), {
      address: col("text"), checked_at: col("timestamp with time zone"), found: col("boolean"), total_usd: col("numeric(20,2)", true), complete: col("boolean", true),
    });
    const ROW = "INSERT INTO scan_wallet_values (address, checked_at, found, total_usd, complete) VALUES ($1, $2, $3, $4, $5)";
    const at = new Date(1_800_000_000_000);
    await c.query(ROW, ["W1", at, true, "10000.00", true]);
    await c.query(ROW, ["W2", at, true, "10000.01", true]);
    await c.query(ROW, ["W3", at, true, "0", true]);
    await c.query(ROW, ["W4", at, true, "25000.5", false]);
    await c.query(ROW, ["W5", at, true, "900", false]);
    await c.query(ROW, ["W6", at, false, null, null]);
    await c.query(ROW, ["W7", at, true, "123456789012345678.99", true]);
    assert.equal((await c.query("SELECT total_usd::text AS t FROM scan_wallet_values WHERE address = 'W4'")).rows[0]!.t, "25000.50", "two places, as dollars and cents");
    await assert.rejects(c.query(ROW, ["W8", at, true, "-0.01", true]), /scan_wallet_values_total_usd_check/);
    await assert.rejects(c.query(ROW, ["W8", at, true, null, true]), /scan_wallet_values_found_check/);
    await assert.rejects(c.query(ROW, ["W8", at, true, "1", null]), /scan_wallet_values_found_check/);
    await assert.rejects(c.query(ROW, ["W8", at, false, "1", null]), /scan_wallet_values_found_check/);
    await assert.rejects(c.query(ROW, ["W8", at, false, null, false]), /scan_wallet_values_found_check/);
    await assert.rejects(c.query(ROW, ["W1", at, true, "1", true]), /duplicate key/);
    // the rule the site prints: valued at MORE than 10,000 US dollars. A floor above the line decides it too;
    // a floor at or below the line, and a wallet never looked up, are not measured.
    const reading = (await c.query(
      `SELECT a AS address,
              CASE WHEN v.total_usd > 10000 THEN 'above' WHEN v.complete THEN 'not above' ELSE 'not measured' END AS reading
         FROM unnest($1::text[]) AS a LEFT JOIN scan_wallet_values v ON v.address = a AND v.found ORDER BY a`,
      [["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W9"]],
    )).rows.map((r) => `${r.address} ${r.reading}`);
    assert.deepEqual(reading, ["W1 not above", "W2 above", "W3 not above", "W4 above", "W5 not measured", "W6 not measured", "W7 above", "W9 not measured"]);
    const fks = (await c.query("SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = 'scan_wallet_values'::regclass OR confrelid = 'scan_wallet_values'::regclass)")).rows;
    assert.deepEqual(fks, []);
  });
});

test("nothing that was ruled out exists in the tables 0008 made or changed", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const names = (await c.query("SELECT table_name || '.' || column_name AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE 'scan\\_%'")).rows.map((r) => String(r.n));
    assert.ok(names.includes("scan_wallet_values.total_usd") && names.includes("scan_funders.funder"));
    for (const banned of [/score/, /rating/, /verdict/, /risk/, /safe/, /alert/, /whale/, /insider/, /cabal/, /bundle/, /sniper/, /suspect/, /flag/, /secret/, /api_?key/, /\.key$/]) {
      assert.deepEqual(names.filter((n) => banned.test(n)), [], `nothing matches ${banned}`);
    }
  });
});
