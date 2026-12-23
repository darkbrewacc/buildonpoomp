// The builder index's background reader. Server only. It runs inside the web server for as long as the server is up
// (instrumentation.ts starts it, and only when GROUNDWORK_READER is exactly "true" and a database is configured), and
// works through Jupiter's verified list, CoinGecko's links, each project's own website, GitHub and the tokens'
// pictures, each at its own pace, writing what it reads to gw_tokens (packages/db/migrations/0010_groundwork.sql).
// A page view never waits for it and never asks an outside service anything: the site prints only stored rows.
//
// This file is the wiring and the timer. The loop is lib/groundwork/reader-loop.ts and its rules are
// lib/groundwork/reader-rules.ts, both free of the database and the network so the tests can run them.
//
// Nothing here may crash or slow the web server: the timer is unref'ed, a tick never throws, a tick that is still
// running is never started twice, one process reads at a time (a 60 second lease in gw_meta), and a failure is logged
// at most once a minute as one line starting "groundwork:" that carries no secret and no piece of anyone's answer.
import "server-only";
import { randomUUID } from "node:crypto";
import { databaseConfigured, query } from "../server/db";
import { META, createReader } from "./reader-loop";
import { TICK_MS } from "./reader-rules";
import { META_KEYS } from "./rows";
import { RULES_VERSION, grade } from "./score";
import {
  Pending, RateLimited, coingeckoLinks, githubBudget, githubOwner, githubReady, jupiterOne, jupiterVerified, readIcon, readRepo, readSite, siteKey,
} from "./sources";
import { dropLookup, expireLookups, getMeta, getToken, nextFor, pendingLookups, saveFacts, saveIcon, saveScore, setMeta, takeLease, unlistMissing, upsertListed } from "./store";

declare global {
  // one reader per server process, kept across hot reloads in development
  var __groundworkReader: boolean | undefined;
}

/** True when a GitHub token is set. The token itself is read only by sources.ts and is never logged or stored. */
const githubToken = () => Boolean(process.env.GITHUB_TOKEN?.trim());

/**
 * The mints of every row that has a score on file, in the order of the address, after `cursor`. The rescore after a
 * change of rule or a fresh read of the list walks the table with it, a batch at a time.
 */
async function scoredAfter(cursor: string, limit: number): Promise<string[]> {
  const rows = await query<{ mint: string }>("SELECT mint FROM gw_tokens WHERE scored_at IS NOT NULL AND mint > $1 ORDER BY mint LIMIT $2", [cursor, limit]);
  return rows.map((row) => row.mint);
}

/** Starts the loop once in this process. Returns at once; the first tick comes a second later. */
export function startReader(): void {
  if (globalThis.__groundworkReader || !databaseConfigured()) return;
  globalThis.__groundworkReader = true;
  const reader = createReader({
    id: randomUUID(),
    now: () => Date.now(),
    log: (line) => console.error(line),
    rulesVersion: RULES_VERSION,
    githubToken,
    store: { upsertListed, unlistMissing, getToken, saveFacts, saveScore, saveIcon, nextFor, pendingLookups, dropLookup, expireLookups, getMeta, setMeta, takeLease, scoredAfter },
    sources: {
      githubBudget, githubReady, siteKey, githubOwner, jupiterVerified, jupiterOne, coingeckoLinks, readSite, readRepo, readIcon,
      failureOf: (error) => (error instanceof RateLimited ? "limited" : error instanceof Pending ? "pending" : "other"),
    },
    grade,
  });
  // The next tick is set only when this one has ended, and the timer never keeps the process alive on its own.
  const loop = () => {
    void reader.tick().finally(() => {
      setTimeout(loop, TICK_MS).unref();
    });
  };
  setTimeout(loop, 1_000).unref();
}

/**
 * What the reader last left in gw_meta: when it last ticked here (the time its lease was last taken or renewed, the
 * same time lib/groundwork/read.ts gives the list), and GitHub's budget as its last answer gave it. Nulls when it has
 * not run against this database, when no database is configured, or when the read fails.
 */
export async function readerStatus(): Promise<{ seenAt: string | null; github: { remaining: number; resetAt: number; token: boolean } | null }> {
  if (!databaseConfigured()) return { seenAt: null, github: null };
  try {
    const [seen, budget] = await Promise.all([query<{ updated_at: Date | null }>("SELECT updated_at FROM gw_meta WHERE key = $1", [META_KEYS.lease]), getMeta(META.github)]);
    const at = seen[0]?.updated_at instanceof Date ? seen[0].updated_at.getTime() : Number.NaN;
    return { seenAt: Number.isFinite(at) ? new Date(at).toISOString() : null, github: githubOf(budget) };
  } catch {
    return { seenAt: null, github: null };
  }
}

function githubOf(value: string | null): { remaining: number; resetAt: number; token: boolean } | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { remaining, resetAt, token } = parsed as Record<string, unknown>;
    if (typeof remaining !== "number" || !Number.isFinite(remaining) || typeof resetAt !== "number" || !Number.isFinite(resetAt)) return null;
    return { remaining, resetAt, token: token === true };
  } catch {
    return null;
  }
}
