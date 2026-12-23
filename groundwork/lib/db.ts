import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { TokenRow, Verdict } from "./types";

type G = typeof globalThis & { __groundworkDb?: DatabaseSync };

export function db(): DatabaseSync {
  const g = globalThis as G;
  if (g.__groundworkDb) return g.__groundworkDb;
  const dir = path.join(process.cwd(), "data");
  fs.mkdirSync(dir, { recursive: true });
  const d = new DatabaseSync(path.join(dir, "groundwork.db"));
  d.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS tokens (
      mint TEXT PRIMARY KEY,
      symbol TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      mcap REAL,
      priority INTEGER NOT NULL DEFAULT 0,
      score REAL,
      verdict TEXT NOT NULL DEFAULT 'scanning',
      complete INTEGER NOT NULL DEFAULT 0,
      market TEXT, links TEXT, site TEXT, dev TEXT, grades TEXT,
      market_at INTEGER, links_at INTEGER, site_at INTEGER, dev_at INTEGER, scored_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS tokens_rank ON tokens (complete DESC, score DESC, mcap DESC);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  g.__groundworkDb = d;
  return d;
}

const JSON_COLS = ["market", "links", "site", "dev", "grades"] as const;

function parse(row: Record<string, unknown> | undefined): TokenRow | null {
  if (!row) return null;
  const out = { ...row } as Record<string, unknown>;
  for (const c of JSON_COLS) out[c] = row[c] ? JSON.parse(row[c] as string) : null;
  return out as unknown as TokenRow;
}

export function getToken(mint: string): TokenRow | null {
  return parse(db().prepare("SELECT * FROM tokens WHERE mint = ?").get(mint) as Record<string, unknown> | undefined);
}

export function setFields(mint: string, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const vals = keys.map((k) => {
    const v = fields[k];
    if (v === undefined || v === null) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    return typeof v === "object" ? JSON.stringify(v) : (v as string | number);
  });
  db()
    .prepare(`UPDATE tokens SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE mint = ?`)
    .run(...vals, mint);
}

export function ensureToken(mint: string, priority = 0) {
  db()
    .prepare(
      "INSERT INTO tokens (mint, priority) VALUES (?, ?) ON CONFLICT(mint) DO UPDATE SET priority = MAX(priority, excluded.priority)",
    )
    .run(mint, priority);
}

export function getMeta(key: string): string | null {
  const r = db().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return r ? r.value : null;
}

export function setMeta(key: string, value: string) {
  db()
    .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export type IndexFilter = Verdict | "all";

export function listTokens(opts: { filter: IndexFilter; q: string; page: number; perPage: number }) {
  const where: string[] = ["symbol != ''"];
  const args: (string | number)[] = [];
  if (opts.filter !== "all") {
    where.push("verdict = ?");
    args.push(opts.filter);
  }
  if (opts.q) {
    where.push("(symbol LIKE ? OR name LIKE ? OR mint = ?)");
    args.push(`%${opts.q}%`, `%${opts.q}%`, opts.q);
  }
  const w = `WHERE ${where.join(" AND ")}`;
  const total = (db().prepare(`SELECT COUNT(*) AS n FROM tokens ${w}`).get(...args) as { n: number }).n;
  const rows = db()
    .prepare(
      `SELECT * FROM tokens ${w}
       ORDER BY complete DESC, score DESC, mcap DESC, mint ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...args, opts.perPage, (opts.page - 1) * opts.perPage) as Record<string, unknown>[];
  return { total, rows: rows.map((r) => parse(r)!) };
}

export function counts() {
  const rows = db()
    .prepare("SELECT verdict, COUNT(*) AS n FROM tokens WHERE symbol != '' GROUP BY verdict")
    .all() as { verdict: Verdict; n: number }[];
  const by: Record<Verdict, number> = { active: 0, some: 0, thin: 0, nocode: 0, scanning: 0 };
  for (const r of rows) by[r.verdict] = r.n;
  const tracked = by.active + by.some + by.thin + by.nocode + by.scanning;
  return { by, tracked, graded: tracked - by.scanning };
}

/** Rank among fully graded tokens, 1 = highest score. */
export function rankOf(score: number): number {
  const r = db().prepare("SELECT COUNT(*) AS n FROM tokens WHERE complete = 1 AND score > ?").get(score) as {
    n: number;
  };
  return r.n + 1;
}

export function nextFor(
  stage: "links" | "site" | "dev",
  staleMs: number,
  opts: { exclude?: string[]; withoutRepo?: boolean } = {},
): TokenRow | null {
  const now = Date.now();
  const cond = [
    stage === "links"
      ? "market_at IS NOT NULL"
      : stage === "site"
        ? "links_at IS NOT NULL"
        : "links_at IS NOT NULL AND site_at IS NOT NULL",
  ];
  const exclude = opts.exclude || [];
  if (exclude.length) cond.push(`mint NOT IN (${exclude.map(() => "?").join(",")})`);
  // Tokens with no candidate repository need no GitHub call at all.
  if (opts.withoutRepo)
    cond.push(`links LIKE '%"cgRepos":[]%' AND (site IS NULL OR site LIKE '%"githubLinks":[]%')`);
  return parse(
    db()
      .prepare(
        `SELECT * FROM tokens
         WHERE ${cond.join(" AND ")} AND (${stage}_at IS NULL OR ${stage}_at < ?)
         ORDER BY priority DESC, (${stage}_at IS NULL) DESC, mcap DESC
         LIMIT 1`,
      )
      .get(...exclude, now - staleMs) as Record<string, unknown> | undefined,
  );
}
