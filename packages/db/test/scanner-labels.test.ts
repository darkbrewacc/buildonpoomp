// 0007_scanner_labels.sql against a real Postgres. Runs when TEST_DATABASE_URL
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
const LABELS = "0007_scanner_labels";
const file = all.find((m) => m.version === LABELS)!;
/** The files after it (test/scanner-signals.test.ts, test/scanner-prices.test.ts, test/groundwork.test.ts). The tests of 0007 on its own stop before them. */
const SIGNALS = "0008_scanner_signals";
const PRICES = "0009_scanner_prices";
const GROUNDWORK = "0010_groundwork";
const MARKET = "0011_groundwork_market";
const upTo7 = all.filter((m) => m.version !== SIGNALS && m.version !== PRICES && m.version !== GROUNDWORK && m.version !== MARKET);

/** A fresh database for one test, dropped afterwards. */
async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_scan_labels_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
const HOLDERS = "INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top, labelled) VALUES ($1, $2, now(), 1000000000000000, $3, '[]', $4)";
const LABEL = "INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by) VALUES ($1, $2, $3, $4, $5, $6)";
const snapshot = async (c: pg.Client) => [
  (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).rows,
  (await c.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2")).rows,
  (await c.query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows,
];

test("0007 is followed by 0008, 0009, 0010 and 0011 and nothing else", () => {
  assert.deepEqual(all.slice(-5).map((m) => m.version), [LABELS, SIGNALS, PRICES, GROUNDWORK, MARKET], "0010_groundwork and 0011_groundwork_market (the index's own tables) are the files after 0009");
});

test("0007 text: additive, inserts no row, references no other table, and names nothing that was ruled out", () => {
  // comments say what is left out, so look at the statements only
  const sql = file.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  for (const banned of ["partner", "referr", "click", "visit", "carry_", "early_list", "in_list", "claim_key", "claim_link", "secret", "api_key", "apikey", "token", "lottery", "points", "presale", "score", "rating", "verdict", "risk", "safe", "alert", "whale"]) {
    assert.ok(!sql.includes(banned), `0007 must not create anything named like "${banned}"`);
  }
  assert.ok(!/\breferences\b/.test(sql), "no foreign key");
  assert.ok(!/\b(insert\s+into|copy\s+\w+\s+from)\b/.test(sql), "0007 inserts no row");
  assert.ok(!/\bdrop\s+(table|column|index|view)\b/.test(sql), "0007 drops no table, column, index or view");
  assert.ok(!/\b(delete\s+from|update\s+\w+\s+set|truncate)\b/.test(sql), "0007 rewrites no row");
  assert.deepEqual([...sql.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]), ["scan_identity_checks"]);
  assert.equal([...sql.matchAll(/\bcreate\s+(unique\s+)?(table|index)\b(?!\s+if not exists)/g)].length, 0, "every CREATE is IF NOT EXISTS");
  assert.equal([...sql.matchAll(/\badd\s+column\b(?!\s+if not exists)/g)].length, 0, "every ADD COLUMN is IF NOT EXISTS");
  // the one constraint it drops is the one it puts back in the same block
  assert.deepEqual([...sql.matchAll(/drop constraint if exists (\w+)/g)].map((m) => m[1]), ["wallet_labels_source_kind_check"]);
  assert.deepEqual([...sql.matchAll(/add constraint (\w+)/g)].map((m) => m[1]), ["wallet_labels_source_kind_check"]);
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => file.sql.includes(d)), "no em or en dash");
});

test("0007 applies after 0006, twice in a row, can be piped in again by hand, and touches no row that was there", { skip }, async () => {
  await withDb(async (c) => {
    // a database that stopped at 0006, with rows in the three tables 0007 changes
    await migrate(c, upTo7.filter((m) => m.version !== LABELS));
    await c.query("INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top) VALUES ('old', 5, now(), 10, 1, '[{\"wallet\":\"w\",\"amount\":\"10\"}]')");
    await c.query("INSERT INTO scan_cursors (source, slot, start_slot) VALUES ('blocks', 9, 3)");
    await c.query(LABEL, ["A1", "kol", "Test label one", "https://example.test/one", "self", "tester"]);
    await c.query(LABEL, ["A2", "trader", "Test label two", "https://example.test/two", "list", "tester"]);
    await assert.rejects(c.query(LABEL, ["A3", "kol", "Test label three", "https://example.test/three", "provider", "tester"]), /wallet_labels_source_kind_check/, "before 0007 a provider label is refused");
    const others = async () => (await c.query("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('scan_holders', 'scan_cursors', 'scan_identity_checks', 'schema_migrations') ORDER BY 1, 2")).rows;
    const had = await others();

    const r = await migrate(c, upTo7);
    assert.deepEqual(r.applied, [LABELS]);
    assert.deepEqual(await others(), had, "no other table gained or lost a column");
    // the rows that were there read as "nothing was looked for" and "nothing says which network"
    assert.deepEqual((await c.query("SELECT mint, slot::text, holders, top, labelled FROM scan_holders")).rows, [{ mint: "old", slot: "5", holders: 1, top: [{ wallet: "w", amount: "10" }], labelled: [] }]);
    assert.deepEqual((await c.query("SELECT source, slot::text, start_slot::text, cluster FROM scan_cursors")).rows, [{ source: "blocks", slot: "9", start_slot: "3", cluster: null }]);
    assert.deepEqual((await c.query("SELECT address, source_kind FROM wallet_labels ORDER BY 1")).rows, [{ address: "A1", source_kind: "self" }, { address: "A2", source_kind: "list" }]);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM scan_identity_checks")).rows[0]!.n, 0, "the new table ships empty");

    assert.deepEqual((await migrate(c, upTo7)).applied, []);
    const before = await snapshot(c);
    await c.query(file.sql);
    await c.query(file.sql);
    assert.deepEqual(await snapshot(c), before, "running 0007 again changes nothing");
    assert.equal((await c.query("SELECT count(*)::int AS n FROM wallet_labels")).rows[0]!.n, 2);
  });
});

test("0007 on an empty database is every file in order, and it does not apply without 0006", { skip }, async () => {
  await withDb(async (c) => {
    assert.deepEqual((await migrate(c, all)).applied, all.map((m) => m.version));
  });
  await withDb(async (c) => {
    await assert.rejects(c.query(file.sql), /scan_holders.*does not exist/, "it changes tables of 0006");
  });
});

test("scan_holders.labelled: an array of at most 500 entries, empty by default", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const entries = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ wallet: `w${String(i).padStart(3, "0")}`, amount: String(1000 - i) })));
    await c.query("INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top) VALUES ('plain', 1, now(), 1, 0, '[]')");
    assert.deepEqual((await c.query("SELECT labelled FROM scan_holders WHERE mint = 'plain'")).rows[0]!.labelled, [], "a writer that does not know the column stores an empty list");
    await c.query(HOLDERS, ["m", 2, 900, entries(500)]);
    assert.deepEqual((await c.query("SELECT jsonb_array_length(labelled) AS n, labelled -> 0 AS first FROM scan_holders WHERE mint = 'm'")).rows, [{ n: 500, first: { wallet: "w000", amount: "1000" } }]);
    await assert.rejects(c.query(HOLDERS, ["m2", 1, 900, entries(501)]), /scan_holders_labelled_check/, "501 entries are refused");
    for (const notArray of ["{}", '{"wallet":"w","amount":"1"}', '"text"', "5", "null", "true"]) {
      await assert.rejects(c.query(HOLDERS, ["m2", 1, 1, notArray]), /scan_holders_labelled_check/, `labelled = ${notArray} is refused`);
    }
    await assert.rejects(c.query(HOLDERS, ["m2", 1, 1, null]), /not-null|null value/);
    // an amount is a decimal string, so a full u64 survives the JSON
    await c.query(HOLDERS, ["big", 1, 1, JSON.stringify([{ wallet: "w", amount: "18446744073709551615" }])]);
    assert.equal((await c.query("SELECT (labelled -> 0 ->> 'amount')::numeric::text AS a FROM scan_holders WHERE mint = 'big'")).rows[0]!.a, "18446744073709551615");
    // the read the coin view makes: the labelled holders of one coin with their live label, in the stored order
    await c.query(LABEL, ["w000", "kol", "Test label one", "https://example.test/one", "self", "tester"]);
    await c.query(LABEL, ["w001", "kol", "Test label two", "https://example.test/two", "list", "tester"]);
    await c.query("UPDATE wallet_labels SET removed_at = now(), removed_why = 'asked to be removed' WHERE address = 'w001'");
    const rows = (await c.query(
      `SELECT e.value ->> 'wallet' AS wallet, e.value ->> 'amount' AS amount, l.kind, l.display_name, l.source_url, l.source_kind
         FROM scan_holders h CROSS JOIN LATERAL jsonb_array_elements(h.labelled) WITH ORDINALITY AS e(value, at)
         JOIN wallet_labels l ON l.address = e.value ->> 'wallet' AND l.removed_at IS NULL
        WHERE h.mint = $1 ORDER BY e.at`,
      ["m"],
    )).rows;
    assert.deepEqual(rows, [{ wallet: "w000", amount: "1000", kind: "kol", display_name: "Test label one", source_url: "https://example.test/one", source_kind: "self" }], "a label removed after the snapshot is not printed");
  });
});

test("scan_cursors.cluster: one of four names or NULL, and the read the site makes", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const row = "INSERT INTO scan_cursors (source, slot, start_slot, cluster) VALUES ($1, 5, 5, $2)";
    for (const [i, ok] of ["mainnet-beta", "devnet", "testnet", "localnet"].entries()) await c.query(row, [`s${i}`, ok]);
    for (const bad of ["mainnet", "local", "Mainnet-Beta", "", "unknown", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"]) await assert.rejects(c.query(row, ["bad", bad]), /scan_cursors_cluster_check/, `cluster "${bad}" is refused`);
    await c.query("DELETE FROM scan_cursors");
    assert.deepEqual((await c.query("SELECT DISTINCT cluster FROM scan_cursors")).rows, [], "no source has run: nothing says a network");
    await c.query(row, ["blocks", "mainnet-beta"]);
    await c.query(row, ["stream", "mainnet-beta"]);
    assert.deepEqual((await c.query("SELECT DISTINCT cluster FROM scan_cursors")).rows, [{ cluster: "mainnet-beta" }]);
  });
});

test("wallet_labels: 'provider' is a source kind now, and the old ones and every other CHECK are what they were", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    await c.query(LABEL, ["A1", "kol", "Test label one", "https://example.test/lookup", "provider", "helius-identity"]);
    await c.query(LABEL, ["A2", "kol", "Test label two", "https://example.test/two", "self", "tester"]);
    await c.query(LABEL, ["A3", "trader", "Test label three", "https://example.test/three", "list", "tester"]);
    for (const sk of ["Provider", "", "third_party", "guess", "api"]) await assert.rejects(c.query(LABEL, ["A4", "kol", "n", "https://example.test/x", sk, "tester"]), /wallet_labels_source_kind_check/, `source kind "${sk}" is refused`);
    await assert.rejects(c.query(LABEL, ["A4", "whale", "n", "https://example.test/x", "provider", "tester"]), /wallet_labels_kind_check/, "a whale is a rule on a holders snapshot, never a label");
    await assert.rejects(c.query(LABEL, ["A4", "kol", " ", "https://example.test/x", "provider", "tester"]), /wallet_labels_display_name_check/);
    await assert.rejects(c.query(LABEL, ["A4", "kol", "n", "http://example.test/x", "provider", "tester"]), /wallet_labels_source_url_check/);
    const defs = (await c.query("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'wallet_labels'::regclass AND contype = 'c' ORDER BY 1")).rows.map((r) => r.conname);
    assert.deepEqual(defs, ["wallet_labels_display_name_check", "wallet_labels_kind_check", "wallet_labels_removed_check", "wallet_labels_source_kind_check", "wallet_labels_source_url_check"], "one CHECK per rule: none was doubled");
  });
});

test("scan_identity_checks: one row per address, overwritten, and it holds an address, a time and yes or no only", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const cols = (await c.query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'scan_identity_checks' ORDER BY ordinal_position")).rows;
    assert.deepEqual(cols, [
      { column_name: "address", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "checked_at", data_type: "timestamp with time zone", is_nullable: "NO", column_default: null },
      { column_name: "found", data_type: "boolean", is_nullable: "NO", column_default: null },
    ]);
    const upsert = "INSERT INTO scan_identity_checks (address, checked_at, found) VALUES ($1, $2, $3) ON CONFLICT (address) DO UPDATE SET checked_at = EXCLUDED.checked_at, found = EXCLUDED.found";
    await c.query(upsert, ["W1", new Date(1_800_000_000_000), false]);
    await c.query(upsert, ["W1", new Date(1_800_086_400_000), true]);
    assert.deepEqual((await c.query("SELECT address, extract(epoch FROM checked_at)::bigint::text AS at, found FROM scan_identity_checks")).rows, [{ address: "W1", at: "1800086400", found: true }]);
    await assert.rejects(c.query("INSERT INTO scan_identity_checks (address, checked_at, found) VALUES ('W1', now(), true)"), /duplicate key/);
    await assert.rejects(c.query("INSERT INTO scan_identity_checks (address, found) VALUES ('W2', true)"), /not-null|null value/, "a check always has its time");
    await assert.rejects(c.query("INSERT INTO scan_identity_checks (address, checked_at) VALUES ('W2', now())"), /not-null|null value/);
    const fks = (await c.query("SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = 'scan_identity_checks'::regclass OR confrelid = 'scan_identity_checks'::regclass)")).rows;
    assert.deepEqual(fks, []);
  });
});
