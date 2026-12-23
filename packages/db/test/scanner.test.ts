// 0006_scanner.sql against a real Postgres. Runs when TEST_DATABASE_URL is
// set (bash scripts/with-test-db.sh npm --prefix packages/db test); skipped otherwise.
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
const SCAN = "0006_scanner";
/** The file after it (test/scanner-labels.test.ts): it adds columns to three of these tables, so it cannot be applied without 0006. */
const AFTER = "0007_scanner_labels";
/** And the one after that (test/scanner-signals.test.ts): it adds columns to four of these tables and two tables of its own. */
const SIGNALS = "0008_scanner_signals";
/** And the one after that (test/scanner-prices.test.ts): a table of its own and an index on scan_coins. */
const PRICES = "0009_scanner_prices";
/** And the last (test/groundwork.test.ts): the builder index's two tables, which touch none of these. */
const GROUNDWORK = "0010_groundwork";
const MARKET = "0011_groundwork_market";
const TABLES = ["scan_coins", "scan_trades", "scan_wallets", "scan_holders", "scan_cursors", "wallet_labels"];
const U64 = "18446744073709551615";

/** A fresh database for one test, dropped afterwards. */
async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_scan_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
  VALUES ($1, 'n', 's', 'u', 'C', $1 || 'curve', 'TP', 'Q', $2, now(), $1 || 'sig')`;
const TRADE = `INSERT INTO scan_trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, 1, 1)`;
const WALLET = "INSERT INTO scan_wallets (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)";
const HOLDERS = "INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top) VALUES ($1, $2, now(), 1000000000000000, $3, $4)";
const LABEL = "INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by) VALUES ($1, $2, $3, $4, $5, $6)";
/** The join the coin page reads: a coin's buyers, largest first, each with its live label of one kind or NULLs. */
const BUYERS = `SELECT w.wallet, w.bought::text AS bought, l.display_name, l.source_url, l.source_kind
    FROM scan_wallets w LEFT JOIN wallet_labels l ON l.address = w.wallet AND l.kind = $2 AND l.removed_at IS NULL
   WHERE w.mint = $1 AND w.buys > 0 ORDER BY w.bought DESC, w.wallet LIMIT 100`;

type Col = { type: string; nullable: boolean; def: string | null };
async function columns(c: pg.Client, table: string): Promise<Record<string, Col>> {
  const r = await c.query("SELECT column_name, data_type, numeric_precision, numeric_scale, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [table]);
  return Object.fromEntries(r.rows.map((x) => [
    String(x.column_name),
    { type: x.data_type === "numeric" ? `numeric(${x.numeric_precision},${x.numeric_scale})` : String(x.data_type), nullable: x.is_nullable === "YES", def: x.column_default === null ? null : String(x.column_default) },
  ]));
}
const col = (type: string, nullable = false, def: string | null = null): Col => ({ type, nullable, def });
const indexDef = async (c: pg.Client, name: string) => String((await c.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1", [name])).rows[0]?.indexdef);
const plan = async (c: pg.Client, sql: string, params: unknown[] = []) => (await c.query(`EXPLAIN ${sql}`, params)).rows.map((r) => r["QUERY PLAN"]).join(" ");

test("0006 is followed by 0007, 0008, 0009, 0010 and 0011 and nothing else", () => {
  assert.deepEqual(all.slice(-6).map((m) => m.version), [SCAN, AFTER, SIGNALS, PRICES, GROUNDWORK, MARKET], "0010_groundwork and 0011_groundwork_market (the index's own tables) are the files after 0009");
});

test("0006 text: additive, inserts no row, references no other table, and names nothing that was ruled out", () => {
  // comments say what is left out, so look at the statements only
  const sql = all.find((m) => m.version === SCAN)!.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  for (const banned of ["partner", "referr", "click", "visit", "carry_", "early_list", "in_list", "claim_key", "claim_link", "secret", "lottery", "points", "presale", "score", "rating", "verdict", "risk", "safe", "alert"]) {
    assert.ok(!sql.includes(banned), `0006 must not create anything named like "${banned}"`);
  }
  assert.ok(!/\breferences\b/.test(sql), "no foreign key: a pump.fun coin needs no coins row");
  assert.ok(!/\b(insert\s+into|copy\s+\w+\s+from)\b/.test(sql), "0006 inserts no row");
  assert.ok(!/\b(alter|drop)\s+(table|column|index|view)\b/.test(sql), "0006 changes and drops nothing that exists");
  assert.ok(!/\b(delete\s+from|update\s+\w+\s+set|truncate)\b/.test(sql), "0006 rewrites no row");
  const made = [...sql.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]);
  assert.deepEqual(made, TABLES, "the six tables of docs/SCANNER.md section 3");
  assert.equal([...sql.matchAll(/\bcreate\s+(unique\s+)?(table|index)\b(?!\s+if not exists)/g)].length, 0, "every CREATE is IF NOT EXISTS");
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => all.find((m) => m.version === SCAN)!.sql.includes(d)), "no em or en dash");
});

test("0006 applies on an empty database, twice in a row, and can be piped in again by hand", { skip }, async () => {
  await withDb(async (c) => {
    const first = await migrate(c, all);
    assert.deepEqual(first.applied, all.map((m) => m.version));
    const second = await migrate(c, all);
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.alreadyApplied, all.map((m) => m.version));
    const snapshot = async () => [
      (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).rows,
      (await c.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2")).rows,
      (await c.query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows,
    ];
    const before = await snapshot();
    const scan = all.find((m) => m.version === SCAN)!;
    await c.query(scan.sql);
    await c.query(scan.sql);
    assert.deepEqual(await snapshot(), before, "running 0006 again changes nothing");
    assert.equal((await c.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0]!.n, all.length);
  });
});

test("0006 needs nothing but itself, and applies on top of a database that stopped at 0005 without touching a row", { skip }, async () => {
  await withDb(async (c) => {
    // on a database with no other table at all
    await c.query(all.find((m) => m.version === SCAN)!.sql);
    const tables = (await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).rows.map((r) => r.table_name);
    assert.deepEqual(tables, [...TABLES].sort());
  });
  await withDb(async (c) => {
    await migrate(c, all.filter((m) => m.version !== SCAN && m.version !== AFTER && m.version !== SIGNALS && m.version !== PRICES));
    await c.query(`INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps, buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, created_at)
      VALUES ('old', 'oldv', 'oldi', 'L', 'C', 100, 5000, 3000, 2000, 1000, 60, 300, now())`);
    await c.query("INSERT INTO trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after) VALUES ('old', 'oldsig', 0, 5, now(), 'curve', 'buy', 'W', 1000, 1, 1, 1)");
    const shape = async () => (await c.query("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('scan_coins', 'scan_trades', 'scan_wallets', 'scan_holders', 'scan_cursors', 'wallet_labels', 'scan_identity_checks', 'scan_funders', 'scan_wallet_values', 'scan_quote_prices', 'schema_migrations') ORDER BY 1, 2")).rows;
    const had = await shape();
    const r = await migrate(c, all);
    assert.deepEqual(r.applied, [SCAN, AFTER, SIGNALS, PRICES], "the scanner's files in order, 0009 (the owner's decision of 2026-12-09) last");
    assert.deepEqual(await shape(), had, "no table that existed gained or lost a column");
    assert.deepEqual((await c.query("SELECT (SELECT count(*) FROM coins)::int AS coins, (SELECT count(*) FROM trades)::int AS trades")).rows[0], { coins: 1, trades: 1 });
  });
});

test("the tables ship empty, and none of them references another table", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    for (const t of TABLES) assert.equal((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, 0, `${t} ships empty`);
    const fks = (await c.query("SELECT conrelid::regclass::text AS t, confrelid::regclass::text AS f FROM pg_constraint WHERE contype = 'f' AND (conrelid::regclass::text = ANY($1) OR confrelid::regclass::text = ANY($1))", [TABLES])).rows;
    assert.deepEqual(fks, [], "no foreign key from or to a scanner table");
  });
});

test("column shapes: every column, its type, whether it may be NULL, its default", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.deepEqual(await columns(c, "scan_coins"), {
      mint: col("text"), name: col("text"), symbol: col("text"), uri: col("text"), creator: col("text"), bonding_curve: col("text"), token_program: col("text"), quote_mint: col("text"),
      created_slot: col("bigint"), created_at: col("timestamp with time zone"), created_signature: col("text"),
      complete_slot: col("bigint", true), pool: col("text", true), last_trade_slot: col("bigint", true),
      virtual_token_reserves: col("numeric(20,0)", true), virtual_quote_reserves: col("numeric(20,0)", true), real_token_reserves: col("numeric(20,0)", true), real_quote_reserves: col("numeric(20,0)", true),
      reserves_slot: col("bigint", true), inserted_at: col("timestamp with time zone", false, "now()"), updated_at: col("timestamp with time zone", false, "now()"),
      creator_sender: col("text", true), created_tx_index: col("integer", true), // 0008
    });
    const scanTrades = await columns(c, "scan_trades");
    assert.deepEqual(scanTrades, {
      mint: col("text"), signature: col("text"), event_index: col("integer"), slot: col("bigint"), block_time: col("timestamp with time zone"), venue: col("text"), side: col("text"), trader: col("text", true),
      token_amount: col("numeric(20,0)"), quote_amount: col("numeric(20,0)"), price: col("numeric(40,12)"), market_cap_after: col("numeric(30,0)"),
      fee_protocol: col("numeric(20,0)", false, "0"), fee_creator: col("numeric(20,0)", false, "0"), fee_lp: col("numeric(20,0)", false, "0"), fee_block0: col("numeric(20,0)", false, "0"), fee_buyback: col("numeric(20,0)", false, "0"),
      inserted_at: col("timestamp with time zone", false, "now()"),
      tx_index: col("integer", true), fee_payer: col("text", true), // 0008
    });
    // "as trades, without the vault columns": the same columns with the same shapes, minus is_vault, plus the two
    // columns 0008 gave the scanner's rows only (where the transaction sat in its block, and who paid its fee)
    const trades = await columns(c, "trades");
    delete trades.is_vault;
    const { tx_index: _txIndex, fee_payer: _feePayer, ...asTrades } = scanTrades;
    assert.deepEqual(Object.fromEntries(Object.entries(asTrades).sort()), Object.fromEntries(Object.entries(trades).sort()));
    assert.deepEqual(await columns(c, "scan_wallets"), {
      mint: col("text"), wallet: col("text"), bought: col("numeric(30,0)", false, "0"), sold: col("numeric(30,0)", false, "0"), buys: col("integer", false, "0"), sells: col("integer", false, "0"),
      first_buy_slot: col("bigint", true), first_buy_offset: col("bigint", true), first_buy_signature: col("text", true),
      // 0008
      first_buy_tx_index: col("integer", true), first_buy_fee_payer: col("text", true), first_buy_amount: col("numeric(30,0)", true), first_buy_tip: col("numeric(20,0)", true),
      first_sell_slot: col("bigint", true), last_sell_slot: col("bigint", true),
    });
    assert.deepEqual(await columns(c, "scan_holders"), {
      mint: col("text"), slot: col("bigint"), taken_at: col("timestamp with time zone"), supply: col("numeric(20,0)"), holders: col("integer"), top: col("jsonb"),
      labelled: col("jsonb", false, "'[]'::jsonb"), // 0007
      early: col("jsonb", true), early_capped: col("boolean", false, "false"), // 0008
    });
    assert.deepEqual(await columns(c, "scan_cursors"), { source: col("text"), slot: col("bigint"), start_slot: col("bigint"), updated_at: col("timestamp with time zone", false, "now()"), cluster: col("text", true) /* 0007 */ });
    assert.deepEqual(await columns(c, "wallet_labels"), {
      address: col("text"), kind: col("text"), display_name: col("text"), source_url: col("text"), source_kind: col("text"), added_at: col("timestamp with time zone", false, "now()"), added_by: col("text"),
      removed_at: col("timestamp with time zone", true), removed_why: col("text", true),
    });

    // primary keys
    const pks = (await c.query("SELECT conrelid::regclass::text AS t, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'p' AND conrelid::regclass::text = ANY($1) ORDER BY 1", [TABLES])).rows;
    assert.deepEqual(pks, [
      { t: "scan_coins", def: "PRIMARY KEY (mint)" },
      { t: "scan_cursors", def: "PRIMARY KEY (source)" },
      { t: "scan_holders", def: "PRIMARY KEY (mint)" },
      { t: "scan_trades", def: "PRIMARY KEY (signature, event_index)" },
      { t: "scan_wallets", def: "PRIMARY KEY (mint, wallet)" },
      { t: "wallet_labels", def: "PRIMARY KEY (address, kind)" },
    ]);

    // indexes
    assert.match(await indexDef(c, "scan_coins_created_idx"), /ON public\.scan_coins USING btree \(created_slot DESC, mint\)$/);
    assert.match(await indexDef(c, "scan_coins_last_trade_idx"), /\(last_trade_slot DESC, mint\) WHERE \(last_trade_slot IS NOT NULL\)$/);
    assert.match(await indexDef(c, "scan_coins_pool_idx"), /^CREATE UNIQUE INDEX .*\(pool\) WHERE \(pool IS NOT NULL\)$/);
    assert.match(await indexDef(c, "scan_trades_mint_slot_idx"), /\(mint, slot DESC, event_index DESC\)$/);
    assert.match(await indexDef(c, "scan_trades_time_idx"), /\(block_time\)$/);
    assert.match(await indexDef(c, "scan_wallets_bought_idx"), /\(mint, bought DESC, wallet\)$/);
    assert.match(await indexDef(c, "scan_wallets_first_buy_idx"), /\(mint, first_buy_offset\) WHERE \(first_buy_offset IS NOT NULL\)$/);
    const names = (await c.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1) ORDER BY 1", [TABLES])).rows.map((r) => r.indexname);
    assert.deepEqual(names, [
      "scan_coins_created_idx", "scan_coins_creator_idx" /* 0008 */, "scan_coins_last_trade_idx", "scan_coins_pkey", "scan_coins_pool_idx", "scan_coins_sender_idx" /* 0009 */, "scan_cursors_pkey", "scan_holders_pkey",
      "scan_trades_mint_slot_idx", "scan_trades_pkey", "scan_trades_time_idx", "scan_wallets_bought_idx", "scan_wallets_first_buy_idx", "scan_wallets_pkey", "wallet_labels_pkey",
    ], "every index on these tables, scan_coins_sender_idx of 0009 (the owner's decision of 2026-12-09: other coins by the wallet that sent the creation) among them; nothing else may appear");
  });
});

test("scan_coins: a row needs no coins row; the pool belongs to one coin; the lists read through their indexes", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM coins")).rows[0]!.n, 0);
    await c.query(COIN, ["a", 100]);
    await c.query(COIN, ["b", 101]);
    await c.query(COIN, ["c", 101]);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM coins")).rows[0]!.n, 0, "still no coins row: no vault is needed");
    const fresh = (await c.query("SELECT complete_slot, pool, last_trade_slot, virtual_token_reserves, virtual_quote_reserves, real_token_reserves, real_quote_reserves, reserves_slot FROM scan_coins WHERE mint = 'a'")).rows[0];
    assert.deepEqual(fresh, { complete_slot: null, pool: null, last_trade_slot: null, virtual_token_reserves: null, virtual_quote_reserves: null, real_token_reserves: null, real_quote_reserves: null, reserves_slot: null });
    await assert.rejects(c.query(COIN, ["a", 100]), /duplicate key/, "a coin is stored once");
    for (const missing of ["name", "symbol", "uri", "creator", "bonding_curve", "token_program", "quote_mint", "created_slot", "created_at", "created_signature"]) {
      await assert.rejects(c.query(`UPDATE scan_coins SET ${missing} = NULL WHERE mint = 'a'`), /not-null|null value/, `${missing} is never NULL`);
    }
    await c.query("UPDATE scan_coins SET name = '', symbol = '', uri = '' WHERE mint = 'c'"); // empty text is what the creator typed
    await c.query(`UPDATE scan_coins SET virtual_token_reserves = ${U64}, virtual_quote_reserves = ${U64}, real_token_reserves = ${U64}, real_quote_reserves = ${U64}, reserves_slot = 12345678901, last_trade_slot = 12345678901 WHERE mint = 'a'`);
    assert.equal((await c.query("SELECT virtual_quote_reserves::text AS v FROM scan_coins WHERE mint = 'a'")).rows[0]!.v, U64, "a full u64 round-trips");

    // pool: unique where set, many coins may have none
    await c.query("UPDATE scan_coins SET pool = 'P1', complete_slot = 200 WHERE mint = 'a'");
    await assert.rejects(c.query("UPDATE scan_coins SET pool = 'P1' WHERE mint = 'b'"), /scan_coins_pool_idx/, "one pool, one coin");
    assert.deepEqual((await c.query("SELECT mint FROM scan_coins WHERE pool = 'P1'")).rows, [{ mint: "a" }]);

    // newest coins, ties by mint; coins by last trade leave out the ones with no trade
    assert.deepEqual((await c.query("SELECT mint FROM scan_coins ORDER BY created_slot DESC, mint LIMIT 50")).rows.map((r) => r.mint), ["b", "c", "a"]);
    await c.query("UPDATE scan_coins SET last_trade_slot = 300 WHERE mint = 'b'");
    assert.deepEqual((await c.query("SELECT mint FROM scan_coins WHERE last_trade_slot IS NOT NULL ORDER BY last_trade_slot DESC, mint LIMIT 50")).rows.map((r) => r.mint), ["a", "b"]);
    await c.query("SET enable_seqscan = off");
    assert.match(await plan(c, "SELECT mint FROM scan_coins ORDER BY created_slot DESC, mint LIMIT 50"), /scan_coins_created_idx/);
    assert.match(await plan(c, "SELECT mint FROM scan_coins WHERE last_trade_slot IS NOT NULL ORDER BY last_trade_slot DESC, mint LIMIT 50"), /scan_coins_last_trade_idx/);
    assert.match(await plan(c, "SELECT mint FROM scan_coins WHERE pool = 'P1'"), /scan_coins_pool_idx/);
  });
});

test("scan_trades: stored once, the mint is never NULL, both CHECK lists refuse a bad row, pruning by time", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const t0 = new Date("2026-01-01T00:00:00Z"); // any fixed instant
    // no scan_coins row and no coins row is needed either
    await c.query(TRADE, ["m", "s1", 0, 10, t0, "curve", "buy", "W1", 1000]);
    await c.query(TRADE, ["m", "s1", 1, 10, t0, "curve-completion", "buy", "W1", 5]);
    await c.query(TRADE, ["m", "s2", 0, 11, new Date(t0.getTime() + 86_400_000), "pool", "sell", "W1", U64]);
    await c.query(TRADE, ["m", "s3", 0, 12, new Date(t0.getTime() + 2 * 86_400_000), "pool", "boost", null, 9]); // no trader
    await assert.rejects(c.query(TRADE, ["m", "s1", 0, 10, t0, "curve", "buy", "W1", 1000]), /duplicate key/, "a trade is stored once");
    await c.query(`${TRADE} ON CONFLICT DO NOTHING`, ["m", "s1", 0, 10, t0, "curve", "buy", "W1", 1000]);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM scan_trades")).rows[0]!.n, 4);
    await assert.rejects(c.query(TRADE, [null, "s9", 0, 10, t0, "curve", "buy", "W1", 1]), /not-null|null value/, "the mint is resolved before the insert");
    await assert.rejects(c.query(TRADE, ["m", "s9", 0, 10, null, "curve", "buy", "W1", 1]), /not-null|null value/);
    for (const venue of ["amm", "", "Curve", "vault"]) await assert.rejects(c.query(TRADE, ["m", `v-${venue}`, 0, 10, t0, venue, "buy", "W1", 1]), /scan_trades_venue_check/, `venue "${venue}" is refused`);
    for (const side of ["swap", "", "Buy", "burn"]) await assert.rejects(c.query(TRADE, ["m", `s-${side}`, 0, 10, t0, "curve", side, "W1", 1]), /scan_trades_side_check/, `side "${side}" is refused`);
    const fees = (await c.query("SELECT fee_protocol::text, fee_creator::text, fee_lp::text, fee_block0::text, fee_buyback::text FROM scan_trades WHERE signature = 's2'")).rows[0];
    assert.deepEqual(fees, { fee_protocol: "0", fee_creator: "0", fee_lp: "0", fee_block0: "0", fee_buyback: "0" });
    await c.query(`UPDATE scan_trades SET fee_protocol = ${U64}, fee_block0 = 7 WHERE signature = 's2'`);
    await assert.rejects(c.query("UPDATE scan_trades SET fee_block0 = NULL WHERE signature = 's2'"), /not-null|null value/);

    assert.deepEqual((await c.query("SELECT signature, event_index FROM scan_trades WHERE mint = 'm' ORDER BY slot DESC, event_index DESC LIMIT 50")).rows.map((r) => `${r.signature}/${r.event_index}`), ["s3/0", "s2/0", "s1/1", "s1/0"]);
    // pruning: everything older than a cut-off goes, the rest stays
    const cut = new Date(t0.getTime() + 43_200_000);
    await c.query("SET enable_seqscan = off");
    assert.match(await plan(c, "SELECT * FROM scan_trades WHERE mint = 'm' ORDER BY slot DESC, event_index DESC LIMIT 50"), /scan_trades_mint_slot_idx/);
    assert.match(await plan(c, "DELETE FROM scan_trades WHERE block_time < now()"), /scan_trades_time_idx/);
    assert.equal((await c.query("DELETE FROM scan_trades WHERE block_time < $1", [cut])).rowCount, 2);
    assert.deepEqual((await c.query("SELECT signature FROM scan_trades ORDER BY slot")).rows.map((r) => r.signature), ["s2", "s3"]);
  });
});

test("scan_wallets: one row per coin and wallet, the first buy is all there or all NULL, every CHECK refuses a bad row", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    // no scan_coins row is needed for the totals either
    await c.query(WALLET, ["m", "bundleA", 500, 0, 1, 0, 100, 0, "sigX"]); // creation slot, shares a transaction with bundleB
    await c.query(WALLET, ["m", "bundleB", 400, 0, 1, 0, 100, 0, "sigX"]);
    await c.query(WALLET, ["m", "alone0", 300, 0, 1, 0, 100, 0, "sigY"]); // creation slot, its own transaction
    await c.query(WALLET, ["m", "early3", 900, 100, 2, 1, 103, 3, "sigZ"]);
    await c.query(WALLET, ["m", "late", 900, 0, 1, 0, 150, 50, "sigL"]);
    await c.query(WALLET, ["m", "seller", 0, 250, 0, 1, null, null, null]); // only sold: no first buy
    await c.query(WALLET, ["other", "late", 1, 0, 1, 0, 9, 9, "sigO"]); // the same wallet on another coin
    await assert.rejects(c.query(WALLET, ["m", "late", 1, 0, 1, 0, 150, 50, "sigL"]), /duplicate key/);
    await c.query("INSERT INTO scan_wallets (mint, wallet) VALUES ('m', 'blank')");
    assert.deepEqual((await c.query("SELECT bought::text, sold::text, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature FROM scan_wallets WHERE wallet = 'blank'")).rows[0],
      { bought: "0", sold: "0", buys: 0, sells: 0, first_buy_slot: null, first_buy_offset: null, first_buy_signature: null });

    // the first buy: three columns set together or not at all
    await assert.rejects(c.query(WALLET, ["m", "x1", 1, 0, 1, 0, 100, null, null]), /scan_wallets_first_buy_check/);
    await assert.rejects(c.query(WALLET, ["m", "x2", 1, 0, 1, 0, null, 0, null]), /scan_wallets_first_buy_check/);
    await assert.rejects(c.query(WALLET, ["m", "x3", 1, 0, 1, 0, null, null, "sig"]), /scan_wallets_first_buy_check/);
    await assert.rejects(c.query(WALLET, ["m", "x4", 1, 0, 1, 0, 100, 0, null]), /scan_wallets_first_buy_check/);
    await assert.rejects(c.query(WALLET, ["m", "x5", 1, 0, 1, 0, 99, -1, "sig"]), /scan_wallets_first_buy_offset_check/, "a buy before the creation slot is refused");
    await assert.rejects(c.query(WALLET, ["m", "x6", -1, 0, 1, 0, null, null, null]), /scan_wallets_bought_check/);
    await assert.rejects(c.query(WALLET, ["m", "x7", 0, -1, 0, 1, null, null, null]), /scan_wallets_sold_check/);
    await assert.rejects(c.query(WALLET, ["m", "x8", 0, 0, -1, 0, null, null, null]), /scan_wallets_buys_check/);
    await assert.rejects(c.query(WALLET, ["m", "x9", 0, 0, 0, -1, null, null, null]), /scan_wallets_sells_check/);
    await assert.rejects(c.query("INSERT INTO scan_wallets (mint, wallet, bought) VALUES ('m', 'x10', NULL)"), /not-null|null value/);

    // the running total as the scanner writes it: add to the row, keep the first buy that is already there
    const add = `INSERT INTO scan_wallets (mint, wallet, bought, buys, first_buy_slot, first_buy_offset, first_buy_signature) VALUES ('m', $1, $2, 1, $3, $4, $5)
      ON CONFLICT (mint, wallet) DO UPDATE SET bought = scan_wallets.bought + EXCLUDED.bought, buys = scan_wallets.buys + 1,
        first_buy_slot = coalesce(scan_wallets.first_buy_slot, EXCLUDED.first_buy_slot), first_buy_offset = coalesce(scan_wallets.first_buy_offset, EXCLUDED.first_buy_offset),
        first_buy_signature = coalesce(scan_wallets.first_buy_signature, EXCLUDED.first_buy_signature)`;
    await c.query(add, ["seller", 40, 160, 60, "sigS"]); // a wallet that had only sold now buys
    await c.query(add, ["late", U64, 170, 70, "sigL2"]);
    await c.query(add, ["late", U64, 171, 71, "sigL3"]);
    assert.deepEqual((await c.query("SELECT wallet, bought::text, buys, first_buy_slot::text, first_buy_offset::text, first_buy_signature FROM scan_wallets WHERE mint = 'm' AND wallet IN ('seller', 'late') ORDER BY wallet")).rows, [
      { wallet: "late", bought: "36893488147419104130", buys: 3, first_buy_slot: "150", first_buy_offset: "50", first_buy_signature: "sigL" },
      { wallet: "seller", bought: "40", buys: 1, first_buy_slot: "160", first_buy_offset: "60", first_buy_signature: "sigS" },
    ], "two full u64 buys add up without an error, and the first buy stays the first");

    // the 100 largest buyers of a coin, ties by address
    const top = "SELECT wallet FROM scan_wallets WHERE mint = $1 AND buys > 0 ORDER BY bought DESC, wallet LIMIT 100";
    assert.deepEqual((await c.query(top, ["m"])).rows.map((r) => r.wallet), ["late", "early3", "bundleA", "bundleB", "alone0", "seller"]);
    // first buys in the creation slot, and of those the groups of two or more in one transaction
    const slot0 = "SELECT wallet FROM scan_wallets WHERE mint = $1 AND first_buy_offset = 0 ORDER BY wallet";
    assert.deepEqual((await c.query(slot0, ["m"])).rows.map((r) => r.wallet), ["alone0", "bundleA", "bundleB"]);
    const groups = (await c.query("SELECT first_buy_signature AS sig, count(*)::int AS wallets FROM scan_wallets WHERE mint = $1 AND first_buy_offset = 0 GROUP BY 1 HAVING count(*) >= 2", ["m"])).rows;
    assert.deepEqual(groups, [{ sig: "sigX", wallets: 2 }]);
    // first buys in slots 1 to 9 after creation
    const after = "SELECT wallet FROM scan_wallets WHERE mint = $1 AND first_buy_offset BETWEEN 1 AND 9 ORDER BY wallet";
    assert.deepEqual((await c.query(after, ["m"])).rows.map((r) => r.wallet), ["early3"]);
    await c.query("SET enable_seqscan = off");
    await c.query("SET enable_bitmapscan = off");
    assert.match(await plan(c, top, ["m"]), /scan_wallets_bought_idx/);
    // Planned without the ORDER BY: on a table of a few rows the primary key, which is already in wallet order, costs
    // the planner the same as this index plus a sort, and which one it picks moved when 0008 made the rows wider.
    // What is checked is that the index answers the two conditions.
    const unordered = (sql: string) => sql.replace(" ORDER BY wallet", "");
    assert.match(await plan(c, unordered(slot0), ["m"]), /scan_wallets_first_buy_idx/);
    assert.match(await plan(c, unordered(after), ["m"]), /scan_wallets_first_buy_idx/);
  });
});

test("scan_holders: one row per coin, overwritten; top is an array of at most 100 entries", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const entries = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ wallet: `w${String(i).padStart(3, "0")}`, amount: String(1000 - i) })));
    const upsert = `${HOLDERS} ON CONFLICT (mint) DO UPDATE SET slot = EXCLUDED.slot, taken_at = EXCLUDED.taken_at, supply = EXCLUDED.supply, holders = EXCLUDED.holders, top = EXCLUDED.top`;
    await c.query(upsert, ["m", 1, 0, "[]"]); // no scan_coins row needed; a coin nobody holds
    await c.query(upsert, ["m", 2, 250, entries(100)]);
    const row = (await c.query("SELECT slot::text, supply::text, holders, jsonb_array_length(top) AS n, top -> 0 AS first FROM scan_holders")).rows;
    assert.deepEqual(row, [{ slot: "2", supply: "1000000000000000", holders: 250, n: 100, first: { wallet: "w000", amount: "1000" } }]);
    await assert.rejects(c.query(HOLDERS, ["m", 3, 1, "[]"]), /duplicate key/);
    await assert.rejects(c.query(HOLDERS, ["m2", 1, 101, entries(101)]), /scan_holders_top_check/, "101 entries are refused");
    for (const notArray of ["{}", '{"wallet":"w","amount":"1"}', '"text"', "5", "null", "true"]) {
      await assert.rejects(c.query(HOLDERS, ["m2", 1, 1, notArray]), /scan_holders_top_check/, `top = ${notArray} is refused`);
    }
    await assert.rejects(c.query(HOLDERS, ["m2", 1, 1, null]), /not-null|null value/);
    await assert.rejects(c.query(HOLDERS, ["m2", 1, -1, "[]"]), /scan_holders_holders_check/);
    await assert.rejects(c.query("INSERT INTO scan_holders (mint, slot, supply, holders, top) VALUES ('m2', 1, 1, 1, '[]')"), /not-null|null value/, "a figure always has the time it was read at");
    await assert.rejects(c.query("INSERT INTO scan_holders (mint, taken_at, supply, holders, top) VALUES ('m2', now(), 1, 1, '[]')"), /not-null|null value/, "and the slot");
    // an amount is a decimal string, so a full u64 survives the JSON
    await c.query(HOLDERS, ["big", 1, 1, JSON.stringify([{ wallet: "w", amount: U64 }])]);
    assert.equal((await c.query("SELECT (top -> 0 ->> 'amount')::numeric::text AS a FROM scan_holders WHERE mint = 'big'")).rows[0]!.a, U64);
  });
});

test("scan_cursors: one row per source, moved by an upsert that keeps the slot the source started after", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const move = "INSERT INTO scan_cursors (source, slot, start_slot) VALUES ($1, $2, $2) ON CONFLICT (source) DO UPDATE SET slot = EXCLUDED.slot, updated_at = now()";
    await c.query(move, ["blocks", 10]);
    await c.query(move, ["blocks", 12345678901]);
    await c.query(move, ["stream", 5]);
    assert.deepEqual((await c.query("SELECT source, slot::text, start_slot::text, updated_at IS NOT NULL AS stamped FROM scan_cursors ORDER BY source")).rows, [
      { source: "blocks", slot: "12345678901", start_slot: "10", stamped: true },
      { source: "stream", slot: "5", start_slot: "5", stamped: true },
    ]);
    // "has another source read this slot": above the slot it started after, at or below its cursor
    const readByAnother = async (source: string, slot: number) => (await c.query("SELECT 1 FROM scan_cursors WHERE source <> $1 AND start_slot < $2 AND slot >= $2", [source, slot])).rows.length > 0;
    assert.deepEqual([await readByAnother("stream", 10), await readByAnother("stream", 11), await readByAnother("stream", 12345678901), await readByAnother("stream", 12345678902), await readByAnother("blocks", 11)], [false, true, true, false, false]);
    await assert.rejects(c.query("INSERT INTO scan_cursors (source, slot, start_slot) VALUES ('blocks', 1, 1)"), /duplicate key/);
    await assert.rejects(c.query("INSERT INTO scan_cursors (source) VALUES ('none')"), /not-null|null value/);
    await assert.rejects(c.query("INSERT INTO scan_cursors (source, slot) VALUES ('none', 5)"), /not-null|null value/, "a source always says where it started");
    await assert.rejects(c.query("INSERT INTO scan_cursors (source, slot, start_slot) VALUES ('none', 5, 6)"), /scan_cursors_start_check/);
  });
});

test("wallet_labels: one row per address and kind, and every CHECK refuses a bad row", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const ok = ["A1", "kol", "Test label one", "https://example.test/one", "self", "tester"];
    await c.query(LABEL, ok);
    await c.query(LABEL, ["A1", "trader", "Test label one", "https://example.test/list", "list", "tester"]); // the same address under the other kind
    await assert.rejects(c.query(LABEL, ok), /duplicate key/);
    const live = (await c.query("SELECT added_at IS NOT NULL AS stamped, removed_at, removed_why FROM wallet_labels WHERE address = 'A1' AND kind = 'kol'")).rows[0];
    assert.deepEqual(live, { stamped: true, removed_at: null, removed_why: null });

    const bad = (i: number, v: unknown) => ["A2", ...ok.slice(1)].map((x, at) => (at === i ? v : x));
    for (const kind of ["KOL", "influencer", "", "whale", "dev"]) await assert.rejects(c.query(LABEL, bad(1, kind)), /wallet_labels_kind_check/, `kind "${kind}" is refused`);
    for (const name of ["", "   ", "\t\n"]) await assert.rejects(c.query(LABEL, bad(2, name)), /wallet_labels_display_name_check/, "an empty name is refused");
    for (const src of ["http://example.test/one", "example.test/one", "", "https://", "ftp://example.test", "HTTPS://example.test", " https://example.test", "https://example.test/a b", "javascript:alert(1)", "x https://example.test"]) {
      await assert.rejects(c.query(LABEL, bad(3, src)), /wallet_labels_source_url_check/, `source "${src}" is refused`);
    }
    for (const sk in { Self: 0, "": 0, third_party: 0, guess: 0 }) await assert.rejects(c.query(LABEL, bad(4, sk)), /wallet_labels_source_kind_check/, `source kind "${sk}" is refused`);
    // a label without a name, a source or the one who added it is not a label
    for (const i of [0, 1, 2, 3, 4, 5]) await assert.rejects(c.query(LABEL, bad(i, null)), /not-null|null value/, `column ${i} is never NULL`);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM wallet_labels")).rows[0]!.n, 2, "no bad row got in");

    // removal: the row stays as the record; a reason needs a removal time
    await assert.rejects(c.query("UPDATE wallet_labels SET removed_why = 'asked to be removed' WHERE address = 'A1' AND kind = 'kol'"), /wallet_labels_removed_check/);
    await c.query("UPDATE wallet_labels SET removed_at = now(), removed_why = 'asked to be removed' WHERE address = 'A1' AND kind = 'kol'");
    await c.query("UPDATE wallet_labels SET removed_at = now() WHERE address = 'A1' AND kind = 'trader'"); // a removal with no reason written down is allowed
    assert.equal((await c.query("SELECT count(*)::int AS n FROM wallet_labels WHERE removed_at IS NULL")).rows[0]!.n, 0);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM wallet_labels")).rows[0]!.n, 2);
  });
});

test("the labels join for a coin's buyers: NULL label columns with no label, and none for a removed label", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    await c.query(COIN, ["m", 100]);
    await c.query(WALLET, ["m", "W1", 900, 0, 1, 0, 100, 0, "s1"]);
    await c.query(WALLET, ["m", "W2", 800, 0, 1, 0, 101, 1, "s2"]);
    await c.query(WALLET, ["m", "W3", 700, 0, 1, 0, 150, 50, "s3"]);
    await c.query(WALLET, ["m", "W4", 0, 600, 0, 1, null, null, null]); // only sold: not a buyer
    await c.query(WALLET, ["elsewhere", "W5", 999, 0, 1, 0, 1, 1, "s5"]); // a buyer of another coin

    // the table ships empty, so every buyer reads with NULL label columns and the page prints its marked slot
    const none = { display_name: null, source_url: null, source_kind: null };
    assert.deepEqual((await c.query(BUYERS, ["m", "kol"])).rows, [
      { wallet: "W1", bought: "900", ...none },
      { wallet: "W2", bought: "800", ...none },
      { wallet: "W3", bought: "700", ...none },
    ]);

    await c.query(LABEL, ["W1", "kol", "Test label one", "https://example.test/one", "self", "tester"]);
    await c.query(LABEL, ["W2", "kol", "Test label two", "https://example.test/two", "list", "tester"]);
    await c.query(LABEL, ["W3", "trader", "Test label three", "https://example.test/three", "list", "tester"]); // the other kind
    await c.query(LABEL, ["W5", "kol", "Test label five", "https://example.test/five", "self", "tester"]); // not a buyer of this coin
    await c.query("UPDATE wallet_labels SET removed_at = now(), removed_why = 'asked to be removed' WHERE address = 'W2' AND kind = 'kol'");

    const rows = (await c.query(BUYERS, ["m", "kol"])).rows;
    assert.deepEqual(rows, [
      { wallet: "W1", bought: "900", display_name: "Test label one", source_url: "https://example.test/one", source_kind: "self" },
      { wallet: "W2", bought: "800", ...none }, // removed: never printed
      { wallet: "W3", bought: "700", ...none }, // labelled under the other kind only
    ]);
    assert.equal(rows.length, 3, "a label never adds or drops a buyer");
    // "labelled wallets that bought": the same join, kept to the rows that have a live label
    const labelled = (await c.query(`SELECT wallet, display_name FROM (${BUYERS}) b WHERE display_name IS NOT NULL`, ["m", "kol"])).rows;
    assert.deepEqual(labelled, [{ wallet: "W1", display_name: "Test label one" }]);
    assert.deepEqual((await c.query(BUYERS, ["m", "trader"])).rows.map((r) => r.display_name), [null, null, "Test label three"]);

    // a removed label that is put back reads as live again
    await c.query("UPDATE wallet_labels SET removed_at = NULL, removed_why = NULL WHERE address = 'W2' AND kind = 'kol'");
    assert.deepEqual((await c.query(BUYERS, ["m", "kol"])).rows.map((r) => r.display_name), ["Test label one", "Test label two", null]);
  });
});

test("nothing that was ruled out exists in the scanner tables", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const names = (await c.query("SELECT table_name || '.' || column_name AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1)", [TABLES])).rows.map((r) => String(r.n));
    assert.ok(names.length > 0);
    for (const banned of [/partner/, /referr/, /click/, /visit/, /^carry_/, /early_list/, /\.in_list$/, /claim_key/, /claim_link/, /secret/, /lottery/, /points/, /presale/, /score/, /rating/, /verdict/, /risk/, /safe/, /alert/, /is_vault/]) {
      assert.deepEqual(names.filter((n) => banned.test(n)), [], `nothing matches ${banned}`);
    }
  });
});
