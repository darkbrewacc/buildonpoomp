// labels: the owner's own wallet labels, from a file the owner supplies.
//
//   npm run labels -- import <file> --by <name> [--restore] [--dry-run]
//   npm run labels -- remove <address> <kind> --why "<reason>"
//   npm run labels -- list [--all]
//
// A label is a name for an address, printed on the site only next to its
// public source (docs/SCANNER.md section 8). This tool is the way a list the
// owner has (addresses a person published themselves, or a list somebody
// published and the owner may use) gets into `wallet_labels`, and the way a
// label is taken down again when its owner asks.
//
// IT FETCHES NOTHING. It reads one file from this machine and talks to our own
// database: no page, no API, no node. It does not read pump.fun, fomo or any
// other site; neither publishes a list of wallets, and their terms forbid
// taking one by machine. It reads no signing key and no API key.
//
// THE FILE. CSV with the header line
//   address,kind,display_name,source_url,source_kind
// (a field with a comma or a quote is wrapped in double quotes, a quote inside
// it doubled), or a JSON array of objects with those five fields.
//   address       the base58 text of a 32-byte address
//   kind          kol | trader
//   display_name  one line of plain text, at most 64 characters, no link
//   source_url    the public https page the label comes from
//   source_kind   self (published by the named person or team itself)
//                 | list (from somebody else's published list)
// Every row is checked before anything is written; one bad row and nothing
// is written at all. `provider` is not a source kind a file may use: those
// rows are the identity lookup's own.
//
// A REMOVAL STANDS. A label that was removed (here, or by hand) is not put
// back by a later import of a file that still holds it: the import skips it
// and says so. `--restore` is the owner saying this one is meant.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { HELIUS_IDENTITY_ADDED_BY, LABEL_KINDS, LABEL_NAME_MAX, isWalletAddress, labelRowProblems, type LabelKind, type LabelRow } from "@bop/sdk";
import { loadDbConfig } from "./config.js";
import { errorMessage } from "./log.js";
import { IDENTITY_RETIRE_REASONS } from "./repo-scan.js";
import type { PoolLike, Queryable } from "./repo.js";

export const LABELS_HELP = `labels: wallet labels from a file the owner supplies. It fetches nothing.

Usage:
  node dist/labels.js import <file> --by <name> [--restore] [--dry-run]
  node dist/labels.js remove <address> <kind> --why "<reason>"
  node dist/labels.js list [--all]

  import     checks every row of <file>, then writes them in one transaction.
             One bad row and nothing is written.
  --by       who adds the rows: an operator's name, never a key
  --restore  also put back labels that were removed (a removal stands otherwise)
  --dry-run  check the file and say what would be written; write nothing
  remove     takes a live label down. The row stays as the record of it.
  --why      why it is removed (for example: its owner asked)
  list       the live labels; --all also lists removed ones

The file: CSV with the header address,kind,display_name,source_url,source_kind
or a JSON array of objects with those fields. kind: kol or trader.
source_kind: self or list. source_url: a public https page.

Needs DATABASE_URL (and DATABASE_SSL / DATABASE_SSL_REJECT_UNAUTHORIZED when the
server wants TLS). No keypair, no API key, no RPC_URL, no request to any site.
`;

/** The columns of a label file, in order. */
export const LABEL_FILE_COLUMNS = ["address", "kind", "display_name", "source_url", "source_kind"] as const;
/** Most rows one file may hold. */
export const LABEL_FILE_MAX_ROWS = 20_000;
/** What a file may name as a source kind. `provider` rows are the identity lookup's own. */
export const LABEL_FILE_SOURCE_KINDS = ["self", "list"] as const;

/** A problem with one row of a file. `line` counts from 1, the header included (for JSON: the entry's position). No reason repeats a value of the row. */
export interface LabelFileProblem {
  line: number;
  why: string;
}
export interface ParsedLabelFile {
  rows: LabelRow[];
  problems: LabelFileProblem[];
}

/** RFC 4180 as far as a label file needs it: commas, double quotes, a doubled quote inside quotes, CRLF or LF. Returns the records with the line each one starts on. */
export function parseCsv(text: string): { line: number; fields: string[] }[] {
  const out: { line: number; fields: string[] }[] = [];
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let startedAt = 1;
  let any = false;
  const endRecord = () => {
    fields.push(field);
    // a line with nothing on it is not a record
    if (any || fields.length > 1 || field !== "") out.push({ line: startedAt, fields });
    fields = [];
    field = "";
    any = false;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      any = true;
    } else if (ch === ",") {
      fields.push(field);
      field = "";
      any = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRecord();
      line++;
      startedAt = line;
    } else field += ch;
  }
  if (quoted) throw new Error(`the file ends inside a quoted field that starts on line ${startedAt}`);
  if (field !== "" || fields.length > 0 || any) endRecord();
  return out;
}

const fromFields = (o: Record<string, unknown>) => ({ address: o.address, kind: o.kind, displayName: o.display_name, sourceUrl: o.source_url, sourceKind: o.source_kind });

/**
 * Pure: a label file's text as rows, with every problem of every row. `format`
 * is `json` for a JSON array and `csv` otherwise. A row that names an address
 * and kind a row above it named is a problem too: the file says one thing per
 * label.
 */
export function parseLabelFile(text: string, format: "csv" | "json"): ParsedLabelFile {
  const problems: LabelFileProblem[] = [];
  const candidates: { line: number; row: ReturnType<typeof fromFields> }[] = [];
  if (format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { rows: [], problems: [{ line: 1, why: "the file is not JSON" }] };
    }
    if (!Array.isArray(parsed)) return { rows: [], problems: [{ line: 1, why: "the file is not a JSON array of label objects" }] };
    parsed.forEach((entry, i) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return void problems.push({ line: i + 1, why: "the entry is not an object" });
      const extra = Object.keys(entry).filter((k) => !(LABEL_FILE_COLUMNS as readonly string[]).includes(k));
      if (extra.length > 0) return void problems.push({ line: i + 1, why: `the entry holds ${extra.length} field(s) that are not one of ${LABEL_FILE_COLUMNS.join(", ")}` });
      candidates.push({ line: i + 1, row: fromFields(entry as Record<string, unknown>) });
    });
  } else {
    let records: { line: number; fields: string[] }[];
    try {
      records = parseCsv(text);
    } catch (e) {
      return { rows: [], problems: [{ line: 1, why: errorMessage(e) }] };
    }
    const header = records[0];
    if (!header || header.fields.map((f) => f.trim()).join(",") !== LABEL_FILE_COLUMNS.join(",")) return { rows: [], problems: [{ line: 1, why: `the first line must be the header ${LABEL_FILE_COLUMNS.join(",")}` }] };
    for (const r of records.slice(1)) {
      if (r.fields.length !== LABEL_FILE_COLUMNS.length) {
        problems.push({ line: r.line, why: `the line holds ${r.fields.length} fields, not ${LABEL_FILE_COLUMNS.length}` });
        continue;
      }
      candidates.push({ line: r.line, row: fromFields(Object.fromEntries(LABEL_FILE_COLUMNS.map((c, i) => [c, r.fields[i]]))) });
    }
  }
  if (candidates.length + problems.length === 0) problems.push({ line: 1, why: "the file holds no label" });
  if (candidates.length > LABEL_FILE_MAX_ROWS) problems.push({ line: 1, why: `the file holds more than ${LABEL_FILE_MAX_ROWS} rows` });
  const rows: LabelRow[] = [];
  const seen = new Map<string, number>();
  for (const c of candidates) {
    const why = labelRowProblems(c.row, LABEL_FILE_SOURCE_KINDS);
    for (const w of why) problems.push({ line: c.line, why: w });
    if (why.length > 0) continue;
    const row = c.row as unknown as LabelRow;
    const id = `${row.address} ${row.kind}`;
    const first = seen.get(id);
    if (first !== undefined) {
      problems.push({ line: c.line, why: `the same address and kind as line ${first}` });
      continue;
    }
    seen.set(id, c.line);
    rows.push(row);
  }
  problems.sort((a, b) => a.line - b.line);
  return { rows, problems };
}

/** Why `--by` cannot be stored as `added_by`, or null. It is a person's or a team's name for the record: never a key, never an address, never the lookup's own name. */
export function addedByProblem(by: unknown): string | null {
  if (typeof by !== "string" || by.trim() === "") return "--by is required: who adds these rows";
  if (by !== by.trim() || by.length > LABEL_NAME_MAX || /[\p{Cc}\p{Cf}]/u.test(by)) return `--by must be one line of at most ${LABEL_NAME_MAX} characters`;
  if (by === HELIUS_IDENTITY_ADDED_BY) return `--by must not be ${HELIUS_IDENTITY_ADDED_BY}: that name is the identity lookup's`;
  // an address is 32 to 44 base58 characters, a key twice that: neither is a name
  if (isWalletAddress(by) || /^[1-9A-HJ-NP-Za-km-z]{32,}$/.test(by) || /^[0-9a-f-]{32,}$/i.test(by)) return "--by must be a name, not an address or a key";
  return null;
}

/** Why a removal's reason cannot be stored, or null. */
export function removedWhyProblem(why: unknown): string | null {
  if (typeof why !== "string" || why.trim() === "") return '--why is required: why the label is removed (for example "its owner asked")';
  if (why !== why.trim() || why.length > 200 || /[\p{Cc}\p{Cf}]/u.test(why)) return "--why must be one line of at most 200 characters";
  // The lookup's own reasons mark a retirement it may undo when the provider lists the wallet again. A person's removal stands.
  if (IDENTITY_RETIRE_REASONS.some((r) => r.toLowerCase() === why.toLowerCase())) return "--why must not be one of the identity lookup's own reasons: a label removed with one would come back when the provider lists the wallet again. Say in other words why it is removed";
  return null;
}

export interface LabelImportResult {
  /** Labels that had no row. */
  added: number;
  /** Live labels whose name or source changed. */
  updated: number;
  /** Live labels the file leaves as they are. */
  unchanged: number;
  /** Removed labels that were put back (`--restore`). */
  restored: number;
  /** Removed labels the file still holds and that stay removed: a removal stands. */
  skippedRemoved: { address: string; kind: LabelKind }[];
}
export interface StoredLabel extends LabelRow {
  addedBy: string;
  addedAt: Date;
  removedAt: Date | null;
  removedWhy: string | null;
}

const stored = (x: Record<string, unknown>): StoredLabel => ({
  address: x.address as string,
  kind: x.kind as LabelKind,
  displayName: x.display_name as string,
  sourceUrl: x.source_url as string,
  sourceKind: x.source_kind as StoredLabel["sourceKind"],
  addedBy: x.added_by as string,
  addedAt: x.added_at as Date,
  removedAt: (x.removed_at as Date | null) ?? null,
  removedWhy: (x.removed_why as string | null) ?? null,
});
const same = (a: StoredLabel, b: LabelRow): boolean => a.displayName === b.displayName && a.sourceUrl === b.sourceUrl && a.sourceKind === b.sourceKind;

/**
 * Writes checked rows in one database transaction (with `dryRun` the
 * transaction is rolled back, so the counts are real and nothing is written). A row of the file wins over what is stored, the
 * identity lookup's own row included: the owner's file is the owner's word.
 * A removed label stays removed unless `restore` is set.
 */
export async function importLabels(db: PoolLike, rows: readonly LabelRow[], opts: { by: string; restore?: boolean; dryRun?: boolean; now?: Date }): Promise<LabelImportResult> {
  const out: LabelImportResult = { added: 0, updated: 0, unchanged: 0, restored: 0, skippedRemoved: [] };
  const by = addedByProblem(opts.by);
  if (by) throw new Error(by);
  for (const r of rows) {
    const why = labelRowProblems(r, LABEL_FILE_SOURCE_KINDS);
    if (why.length > 0) throw new Error(`a row did not pass the label rules (${why[0]}): nothing was written`);
  }
  const now = opts.now ?? new Date();
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    for (const r of rows) {
      const had = (await c.query("SELECT * FROM wallet_labels WHERE address = $1 AND kind = $2 FOR UPDATE", [r.address, r.kind])).rows[0] as Record<string, unknown> | undefined;
      if (!had) {
        out.added += 1;
        await c.query("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_at, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [r.address, r.kind, r.displayName, r.sourceUrl, r.sourceKind, now, opts.by]);
        continue;
      }
      const old = stored(had);
      if (old.removedAt !== null && !opts.restore) {
        out.skippedRemoved.push({ address: r.address, kind: r.kind });
        continue;
      }
      if (old.removedAt === null && same(old, r)) {
        out.unchanged += 1;
        continue;
      }
      if (old.removedAt !== null) out.restored += 1;
      else out.updated += 1;
      await c.query("UPDATE wallet_labels SET display_name = $3, source_url = $4, source_kind = $5, added_at = $6, added_by = $7, removed_at = NULL, removed_why = NULL WHERE address = $1 AND kind = $2", [r.address, r.kind, r.displayName, r.sourceUrl, r.sourceKind, now, opts.by]);
    }
    await c.query(opts.dryRun ? "ROLLBACK" : "COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Takes a live label down: `removed_at` and `removed_why` are set, the row stays as the record. False when there is no live label of that address and kind. */
export async function removeLabel(db: Queryable, address: string, kind: string, why: string, now: Date = new Date()): Promise<boolean> {
  if (!isWalletAddress(address)) throw new Error("the address is not the base58 text of a 32-byte address");
  if (!(LABEL_KINDS as readonly string[]).includes(kind)) throw new Error(`the kind is not one of ${LABEL_KINDS.join(", ")}`);
  const bad = removedWhyProblem(why);
  if (bad) throw new Error(bad);
  const r = await db.query("UPDATE wallet_labels SET removed_at = $3, removed_why = $4 WHERE address = $1 AND kind = $2 AND removed_at IS NULL", [address, kind, now, why]);
  return (r.rowCount ?? 0) > 0;
}

/** The labels, by address and kind. Live ones only unless `all`. */
export async function listLabels(db: Queryable, all = false): Promise<StoredLabel[]> {
  const r = await db.query(`SELECT * FROM wallet_labels ${all ? "" : "WHERE removed_at IS NULL"} ORDER BY address COLLATE "C", kind`);
  return r.rows.map(stored);
}

/** The command line as flags and the words that are not flags. `--by` and `--why` take the next word. */
export function parseLabelArgs(args: readonly string[]): { words: string[]; flags: Record<string, string | true> } {
  const words: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--by" || a === "--why") {
      const v = args[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      flags[a.slice(2)] = v;
      i++;
    } else if (a === "--restore" || a === "--dry-run" || a === "--all" || a === "--help") flags[a.slice(2)] = true;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else words.push(a);
  }
  return { words, flags };
}

export async function main(args: string[] = process.argv.slice(2), print: (line: string) => void = (l) => void process.stdout.write(l + "\n")): Promise<number> {
  const { words, flags } = parseLabelArgs(args);
  const command = words[0];
  if (flags.help || command === undefined) {
    print(LABELS_HELP);
    return command === undefined && !flags.help ? 1 : 0;
  }
  if (command !== "import" && command !== "remove" && command !== "list") throw new Error(`unknown command "${command}": import, remove or list`);

  // everything that can be refused without the database is refused before it is opened
  let rows: LabelRow[] = [];
  if (command === "import") {
    const file = words[1];
    if (file === undefined || words.length !== 2) throw new Error("import takes one file");
    const by = addedByProblem(flags.by);
    if (by) throw new Error(by);
    const parsed = parseLabelFile(fs.readFileSync(file, "utf8"), file.toLowerCase().endsWith(".json") ? "json" : "csv");
    if (parsed.problems.length > 0) {
      for (const p of parsed.problems) print(`line ${p.line}: ${p.why}`);
      print(`${parsed.problems.length} problem(s): nothing was written`);
      return 1;
    }
    rows = parsed.rows;
  } else if (command === "remove") {
    if (words.length !== 3) throw new Error("remove takes an address and a kind");
    if (!isWalletAddress(words[1])) throw new Error("the address is not the base58 text of a 32-byte address");
    if (!(LABEL_KINDS as readonly string[]).includes(words[2]!)) throw new Error(`the kind is not one of ${LABEL_KINDS.join(", ")}`);
    const bad = removedWhyProblem(flags.why);
    if (bad) throw new Error(bad);
  } else if (words.length !== 1) throw new Error("list takes no argument");

  const cfg = loadDbConfig();
  const pool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 1, ssl: cfg.databaseSsl === false ? undefined : cfg.databaseSsl });
  try {
    const db = pool as unknown as PoolLike;
    if (command === "import") {
      const r = await importLabels(db, rows, { by: flags.by as string, restore: flags.restore === true, dryRun: flags["dry-run"] === true });
      print(`${flags["dry-run"] ? "dry run, nothing written: " : ""}${rows.length} row(s) read: ${r.added} added, ${r.updated} updated, ${r.restored} restored, ${r.unchanged} unchanged, ${r.skippedRemoved.length} left removed`);
      for (const s of r.skippedRemoved) print(`left removed (a removal stands; --restore puts it back): ${s.address} ${s.kind}`);
    } else if (command === "remove") {
      const done = await removeLabel(db, words[1]!, words[2]!, flags.why as string);
      print(done ? `removed: ${words[1]} ${words[2]}` : `no live label of that address and kind: nothing changed`);
      return done ? 0 : 1;
    } else {
      const list = await listLabels(db, flags.all === true);
      for (const l of list) print(JSON.stringify({ address: l.address, kind: l.kind, displayName: l.displayName, sourceUrl: l.sourceUrl, sourceKind: l.sourceKind, addedBy: l.addedBy, addedAt: l.addedAt, removedAt: l.removedAt, removedWhy: l.removedWhy }));
      print(`${list.length} label(s)${flags.all ? ", removed ones included" : ""}`);
    }
    return 0;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`labels: ${errorMessage(e)}\n`);
      process.exit(1);
    },
  );
}
