// The labels tool (src/labels.ts): a file the owner supplies is checked row by
// row and written to wallet_labels; a label is taken down with a reason; and
// the tool fetches nothing. Every address and name here is made up for the
// test. The SQL tests run when TEST_DATABASE_URL is set (scripts/with-test-db.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Keypair } from "@solana/web3.js";
import { LABEL_FILE_COLUMNS, LABELS_HELP, addedByProblem, importLabels, listLabels, main, parseCsv, parseLabelArgs, parseLabelFile, removeLabel, removedWhyProblem } from "../src/labels.js";
import type { PoolLike } from "../src/repo.js";
import { IDENTITY_RETIRE_REASONS } from "../src/repo-scan.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pk = () => Keypair.generate().publicKey.toBase58();
const HEADER = "address,kind,display_name,source_url,source_kind";
const line = (address: string, kind = "kol", name = "Test label", source = "https://example.test/one", sourceKind = "self") => [address, kind, name, source, sourceKind].join(",");

test("the CSV reader: quoted fields, a doubled quote, commas and line breaks inside quotes, CRLF, a byte order mark, blank lines", () => {
  assert.deepEqual(parseCsv("a,b\n1,2\n"), [{ line: 1, fields: ["a", "b"] }, { line: 2, fields: ["1", "2"] }]);
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n3,4'), [{ line: 1, fields: ["a", "b"] }, { line: 2, fields: ["x, y", 'say "hi"'] }, { line: 4, fields: ["3", "4"] }]);
  assert.deepEqual(parseCsv('a\n"two\nlines",z\nlast'), [{ line: 1, fields: ["a"] }, { line: 2, fields: ["two\nlines", "z"] }, { line: 4, fields: ["last"] }]);
  assert.deepEqual(parseCsv("a,,c\n,\n"), [{ line: 1, fields: ["a", "", "c"] }, { line: 2, fields: ["", ""] }]);
  assert.deepEqual(parseCsv('""\n'), [{ line: 1, fields: [""] }]);
  assert.deepEqual(parseCsv(""), []);
  assert.deepEqual(parseCsv("\n\n"), []);
  assert.throws(() => parseCsv('a\n"open,b\nc'), /ends inside a quoted field that starts on line 2/);
});

test("a label file: every row is checked, every problem is named by its line, and no reason repeats a value", () => {
  const [a, b, c] = [pk(), pk(), pk()];
  const good = parseLabelFile([HEADER, line(a), line(b, "trader", '"Name, with a comma"', "https://example.test/list", "list"), "", line(c, "kol", "Third")].join("\n"), "csv");
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.rows, [
    { address: a, kind: "kol", displayName: "Test label", sourceUrl: "https://example.test/one", sourceKind: "self" },
    { address: b, kind: "trader", displayName: "Name, with a comma", sourceUrl: "https://example.test/list", sourceKind: "list" },
    { address: c, kind: "kol", displayName: "Third", sourceUrl: "https://example.test/one", sourceKind: "self" },
  ]);
  assert.deepEqual(LABEL_FILE_COLUMNS, ["address", "kind", "display_name", "source_url", "source_kind"]);
  // the same rows as JSON
  const json = parseLabelFile(JSON.stringify(good.rows.map((r) => ({ address: r.address, kind: r.kind, display_name: r.displayName, source_url: r.sourceUrl, source_kind: r.sourceKind }))), "json");
  assert.deepEqual(json, good);

  const bad = parseLabelFile([
    HEADER,
    line("not-an-address"), // 2
    line(a, "whale"), // 3
    line(a, "kol", ""), // 4
    line(a, "kol", "see https://example.test"), // 5
    line(a, "kol", "Name", "http://example.test/one"), // 6
    line(a, "kol", "Name", "https://example.test/one", "provider"), // 7: a file never writes a provider label
    line(a, "kol", "Name", "https://example.test/one", "guess"), // 8
    `${a},kol,Name`, // 9: too few fields
    `${line(a)},extra`, // 10: too many
    line(a), // 11: fine
    line(a, "kol", "Another name"), // 12: the same address and kind again
    line(a, "trader", "Fine too", "https://example.test/t", "list"), // 13: another kind of the same address is its own label
    line("5".repeat(88)), // 14: a 64-byte value is not an address
  ].join("\n"), "csv");
  assert.deepEqual(bad.problems.map((p) => p.line), [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14]);
  const why = (n: number) => bad.problems.find((p) => p.line === n)!.why;
  assert.match(why(2), /32-byte address/);
  assert.match(why(3), /kind is not one of kol, trader/);
  assert.match(why(4), /name is empty/);
  assert.match(why(5), /name holds a link/);
  assert.match(why(6), /https/);
  assert.match(why(7), /source kind is not one of self, list/);
  assert.match(why(8), /source kind is not one of self, list/);
  assert.match(why(9), /3 fields, not 5/);
  assert.match(why(10), /6 fields, not 5/);
  assert.match(why(12), /the same address and kind as line 11/);
  assert.deepEqual(bad.rows.map((r) => r.kind), ["kol", "trader"], "rows 11 and 13 passed; the caller still writes nothing while there is a problem");
  for (const p of bad.problems) for (const value of ["not-an-address", "see https://example.test", "http://example.test/one", "5".repeat(88), a]) assert.equal(p.why.includes(value), false, "a reason never repeats a value");
  // every problem of one row at once
  assert.equal(parseLabelFile([HEADER, line("x", "whale", "", "ftp://x", "guess")].join("\n"), "csv").problems.length, 5);

  assert.match(parseLabelFile("wallet,name\nx,y", "csv").problems[0]!.why, /first line must be the header address,kind,display_name,source_url,source_kind/);
  assert.match(parseLabelFile(line(a), "csv").problems[0]!.why, /first line must be the header/);
  assert.match(parseLabelFile(HEADER, "csv").problems[0]!.why, /holds no label/);
  assert.match(parseLabelFile("", "csv").problems[0]!.why, /header/);
  assert.match(parseLabelFile(`${HEADER}\n"open`, "csv").problems[0]!.why, /quoted field/);
  assert.match(parseLabelFile("{not json", "json").problems[0]!.why, /not JSON/);
  assert.match(parseLabelFile('{"address":"x"}', "json").problems[0]!.why, /not a JSON array/);
  assert.match(parseLabelFile("[]", "json").problems[0]!.why, /holds no label/);
  assert.match(parseLabelFile('["x"]', "json").problems[0]!.why, /not an object/);
  const extra = parseLabelFile(JSON.stringify([{ address: a, kind: "kol", display_name: "n", source_url: "https://example.test/x", source_kind: "self", added_by: "someone", removed_at: null }]), "json");
  assert.match(extra.problems[0]!.why, /2 field\(s\) that are not one of/);
  assert.equal(extra.rows.length, 0);
});

test("--by is a name and --why a reason: never a key, an address or the lookup's own name", () => {
  for (const ok of ["tester", "Ops team", "j.doe"]) assert.equal(addedByProblem(ok), null, ok);
  for (const [bad, why] of [[undefined, /required/], ["", /required/], ["  ", /required/], [" padded", /one line/], ["x".repeat(65), /one line/], ["two\nlines", /one line/], ["helius-identity", /identity lookup's/], [pk(), /not an address or a key/], ["5".repeat(88), /one line/], ["5".repeat(50), /not an address or a key/], ["0a1b2c3d-0a1b-2c3d-4e5f-0a1b2c3d4e5f", /not an address or a key/], [true, /required/]] as const) {
    assert.match(addedByProblem(bad) ?? "", why, String(bad));
  }
  assert.equal(removedWhyProblem("its owner asked"), null);
  // the lookup's own reasons are refused: a label removed with one would be taken for a retirement and could come back
  for (const own of [...IDENTITY_RETIRE_REASONS, IDENTITY_RETIRE_REASONS[0]!.toUpperCase()]) assert.match(removedWhyProblem(own) ?? "", /identity lookup's own reasons/, own);
  assert.equal(removedWhyProblem(`${IDENTITY_RETIRE_REASONS[0]}, said its owner`), null);
  for (const bad of [undefined, "", "  ", " padded", "x".repeat(201), "two\nlines", true]) assert.notEqual(removedWhyProblem(bad), null, String(bad));
  assert.deepEqual(parseLabelArgs(["import", "f.csv", "--by", "tester", "--restore", "--dry-run"]), { words: ["import", "f.csv"], flags: { by: "tester", restore: true, "dry-run": true } });
  assert.deepEqual(parseLabelArgs(["remove", "A", "kol", "--why", "its owner asked"]), { words: ["remove", "A", "kol"], flags: { why: "its owner asked" } });
  assert.throws(() => parseLabelArgs(["list", "--fetch"]), /unknown option --fetch/);
  assert.throws(() => parseLabelArgs(["import", "f", "--by"]), /--by needs a value/);
});

test("the tool refuses before it opens the database, and its code fetches nothing and reads no key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bop-labels-"));
  try {
    const out: string[] = [];
    const print = (l: string) => void out.push(l);
    const file = path.join(dir, "bad.csv");
    fs.writeFileSync(file, [HEADER, line(pk()), line("nope", "whale")].join("\n"));
    // DATABASE_URL is not set in this test: getting past the checks would throw "DATABASE_URL is required"
    const had = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      assert.equal(await main(["import", file, "--by", "tester"], print), 1);
      assert.deepEqual(out, ["line 3: the address is not the base58 text of a 32-byte address", "line 3: the kind is not one of kol, trader", "2 problem(s): nothing was written"]);
      await assert.rejects(main(["import", file], print), /--by is required/);
      await assert.rejects(main(["import", file, "--by", pk()], print), /not an address or a key/);
      await assert.rejects(main(["import"], print), /import takes one file/);
      await assert.rejects(main(["import", path.join(dir, "missing.csv"), "--by", "tester"], print), /ENOENT/);
      await assert.rejects(main(["remove", "nope", "kol", "--why", "x"], print), /32-byte address/);
      await assert.rejects(main(["remove", pk(), "whale", "--why", "x"], print), /kind is not one of/);
      await assert.rejects(main(["remove", pk(), "kol"], print), /--why is required/);
      await assert.rejects(main(["fetch"], print), /unknown command "fetch"/);
      await assert.rejects(main(["list", "extra"], print), /list takes no argument/);
      // a file that passes goes on to the database, which this test has none of
      const good = path.join(dir, "good.csv");
      fs.writeFileSync(good, [HEADER, line(pk())].join("\n"));
      await assert.rejects(main(["import", good, "--by", "tester"], print), /DATABASE_URL is required/);
      out.length = 0;
      assert.equal(await main(["--help"], print), 0);
      assert.equal(await main([], print), 1);
      assert.deepEqual(out, [LABELS_HELP, LABELS_HELP]);
    } finally {
      if (had !== undefined) process.env.DATABASE_URL = had;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const code = fs.readFileSync(path.resolve(here, "../src/labels.ts"), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const banned of [/\bfetch\s*\(/, /node:https?"/, /from "https?"/, /@solana\/web3\.js/, /Connection\b/, /env\.RPC_URL/, /process\.env/, /_KEY\b/, /Keypair/, /api\.helius|helius\.xyz/, /identity\.js/, /child_process/, /new URL\(/]) {
    assert.equal(banned.test(code), false, `labels.ts must not use ${banned}`);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.resolve(here, "../package.json"), "utf8")).scripts.labels, "tsx src/labels.ts");
  assert.doesNotMatch(LABELS_HELP, /[–—]/);
});

// ============================================================================================
// the SQL, against a real PostgreSQL (when TEST_DATABASE_URL is set)
// ============================================================================================
const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)";
const dbDir = path.resolve(here, "../../../packages/db");
async function withDb(fn: (db: pg.Pool) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `keeper_labels_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: u.toString(), max: 3 });
  try {
    await pool.query(fs.readFileSync(path.join(dbDir, "schema.sql"), "utf8"));
    for (const f of fs.readdirSync(path.join(dbDir, "migrations")).filter((x) => x.endsWith(".sql")).sort()) await pool.query(fs.readFileSync(path.join(dbDir, "migrations", f), "utf8"));
    await fn(pool);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}

test("SQL: import adds, updates and leaves alone; a removal stands unless --restore; a dry run writes nothing; one bad row writes nothing", { skip }, async () => {
  await withDb(async (pool) => {
    const db = pool as unknown as PoolLike;
    const [a, b, c] = [pk(), pk(), pk()].sort((x, y) => (x < y ? -1 : 1));
    const row = (address: string, displayName = "Test label", over: object = {}) => ({ address, kind: "kol" as const, displayName, sourceUrl: "https://example.test/one", sourceKind: "self" as const, ...over });
    const t0 = new Date(1_800_000_000_000);
    const view = async (all = true) => (await listLabels(db, all)).map((l) => [l.address, l.kind, l.displayName, l.sourceKind, l.addedBy, l.removedAt !== null, l.removedWhy]);

    // a dry run says what it would do and writes nothing
    assert.deepEqual(await importLabels(db, [row(a), row(b)], { by: "tester", dryRun: true }), { added: 2, updated: 0, unchanged: 0, restored: 0, skippedRemoved: [] });
    assert.deepEqual(await view(), []);
    assert.deepEqual(await importLabels(db, [row(a), row(b), row(b, "Trader name", { kind: "trader", sourceKind: "list" })], { by: "tester", now: t0 }), { added: 3, updated: 0, unchanged: 0, restored: 0, skippedRemoved: [] });
    assert.deepEqual(await view(), [[a, "kol", "Test label", "self", "tester", false, null], [b, "kol", "Test label", "self", "tester", false, null], [b, "trader", "Trader name", "list", "tester", false, null]]);
    assert.equal((await listLabels(db))[0]!.addedAt.getTime(), t0.getTime());
    // the same file again changes nothing; a changed name is an update, by whoever ran it
    assert.deepEqual(await importLabels(db, [row(a), row(b, "New name")], { by: "second" }), { added: 0, updated: 1, unchanged: 1, restored: 0, skippedRemoved: [] });
    assert.deepEqual((await view()).slice(0, 2), [[a, "kol", "Test label", "self", "tester", false, null], [b, "kol", "New name", "self", "second", false, null]]);

    // removal: the row stays as the record, and is not listed as live
    await assert.rejects(removeLabel(db, a, "kol", ""), /--why is required/);
    await assert.rejects(removeLabel(db, "nope", "kol", "x"), /32-byte address/);
    await assert.rejects(removeLabel(db, a, "whale", "x"), /kind is not one of/);
    assert.equal(await removeLabel(db, a, "kol", "its owner asked", new Date(1_800_000_100_000)), true);
    assert.equal(await removeLabel(db, a, "kol", "again"), false, "there is no live label to remove");
    assert.equal(await removeLabel(db, c, "kol", "never there"), false);
    assert.deepEqual((await view(false)).map((l) => l[0]), [b, b]);
    assert.deepEqual((await view())[0], [a, "kol", "Test label", "self", "tester", true, "its owner asked"]);
    // A REMOVAL STANDS: the old file imported again does not put the label back
    assert.deepEqual(await importLabels(db, [row(a, "Back again"), row(c)], { by: "tester" }), { added: 1, updated: 0, unchanged: 0, restored: 0, skippedRemoved: [{ address: a, kind: "kol" }] });
    assert.deepEqual((await view())[0], [a, "kol", "Test label", "self", "tester", true, "its owner asked"]);
    // unless the owner says this one is meant
    assert.deepEqual(await importLabels(db, [row(a, "Back again")], { by: "tester", restore: true }), { added: 0, updated: 0, unchanged: 0, restored: 1, skippedRemoved: [] });
    assert.deepEqual((await view())[0], [a, "kol", "Back again", "self", "tester", false, null]);

    // the owner's file wins over a row the identity lookup wrote
    const d = pk();
    await pool.query("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by) VALUES ($1, 'kol', 'Provider name', 'https://docs.example.test/identity', 'provider', 'helius-identity')", [d]);
    assert.deepEqual(await importLabels(db, [row(d, "The owner's name", { sourceKind: "list" })], { by: "tester" }), { added: 0, updated: 1, unchanged: 0, restored: 0, skippedRemoved: [] });
    assert.deepEqual((await listLabels(db)).filter((l) => l.address === d).map((l) => [l.displayName, l.sourceKind, l.addedBy]), [["The owner's name", "list", "tester"]]);

    // one row that fails the rules, or the database's own checks, and nothing of the call is written
    const before = await view();
    await assert.rejects(importLabels(db, [row(pk()), row("nope")], { by: "tester" }), /did not pass the label rules.*nothing was written/);
    await assert.rejects(importLabels(db, [row(pk()), row(pk(), "Name", { sourceKind: "provider" })], { by: "tester" }), /did not pass the label rules/);
    await assert.rejects(importLabels(db, [row(pk())], { by: "helius-identity" }), /identity lookup's/);
    await assert.rejects(importLabels(db, [row(pk())], { by: "" }), /--by is required/);
    const dup = pk();
    await assert.rejects(importLabels(db, [row(dup), row(dup)], { by: "tester" }).then(async (r) => assert.deepEqual([r.added, r.unchanged], [1, 1])).then(() => Promise.reject(new Error("checked"))), /checked/, "a row given twice to the function is stored once; the file reader refuses it earlier");
    await pool.query("DELETE FROM wallet_labels WHERE address = $1", [dup]);
    assert.deepEqual(await view(), before);
  });
});
