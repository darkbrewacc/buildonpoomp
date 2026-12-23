// The pulse index's background reader. Server only. It runs inside the web server for as long as the server is up
// (instrumentation.ts starts it, and only when GROUNDWORK_READER is exactly "true" and a database is configured), and
// works through the pump.fun coins of Jupiter's verified list, each coin's own website, GitHub where that website links to
// code, the coins' pictures, what the chain says of their launches and, with a key, what known wallets bought, each at its
// own pace, writing what it reads to gw_tokens and gw_points (packages/db/migrations/0010_groundwork.sql and 0011).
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
import { readFileSync } from "node:fs";
import path from "node:path";
import { databaseConfigured, query } from "../server/db";
import { KolsRefused, kolsOn, readKols } from "./kols";
import { LaunchRateLimited, PUBLIC_RPC_URL, readLaunch } from "./launch";
import { META, createReader } from "./reader-loop";
import { TICK_MS } from "./reader-rules";
import { META_KEYS, launchesOf } from "./rows";
import { RULES_VERSION, grade } from "./score";
import {
  Pending, RateLimited, githubBudget, githubReady, jupiterOne, jupiterVerified, readIcon, readRepo, readSite, siteKey,
} from "./sources";
import {
  dropLookup, expireLookups, fillLaunches, forgetRetired, getMeta, getToken, nextFor, nextKols, nextLaunch, pendingLookups, saveFacts, saveIcon, saveKols, saveLaunch, savePoints, saveScore, scoredAfter, setMeta,
  takeLease, thinPoints, unlistMissing, upsertListed,
} from "./store";

declare global {
  // one reader per server process, kept across hot reloads in development
  var __groundworkReader: boolean | undefined;
}

/** True when a GitHub token is set. The token itself is read only by sources.ts and is never logged or stored. */
const githubToken = () => Boolean(process.env.GITHUB_TOKEN?.trim());

/** The launches read beforehand (scripts/read-launches.ts). It lies in the folder the server is started in, like every file of the site. */
const LAUNCHES_FILE = ["data", "groundwork-launches.json"];
/** What the file holds of coins whose launch was made out. A file that is not there or does not read holds none: the chain is then read at its own pace. */
function launches() {
  try {
    return launchesOf(JSON.parse(readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), ...LAUNCHES_FILE), "utf8")));
  } catch {
    console.error("groundwork: the launches that ship with the site could not be read (data/groundwork-launches.json). The reader goes on.");
    return [];
  }
}
/** The node the launches are read from: the owner's own when one is set (its address may hold a key, so it is never logged), else the public one. */
function launchNode(): string {
  const own = process.env.LAUNCH_RPC_URL?.trim() ?? "";
  return /^https:\/\//i.test(own) && URL.canParse(own) ? own : PUBLIC_RPC_URL;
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
    store: { upsertListed, unlistMissing, getToken, saveFacts, saveScore, saveIcon, nextFor, pendingLookups, dropLookup, expireLookups, getMeta, setMeta, takeLease, scoredAfter, forgetRetired, fillLaunches, nextLaunch, saveLaunch, nextKols, saveKols, savePoints, thinPoints },
    sources: {
      githubBudget, githubReady, siteKey, jupiterVerified, jupiterOne, readSite, readRepo, readIcon,
      launches, readLaunch: (mint, firstPoolAt) => readLaunch(mint, firstPoolAt, { rpcUrl: launchNode() }), kolsOn, readKols,
      failureOf: (error) => (error instanceof RateLimited || error instanceof LaunchRateLimited || error instanceof KolsRefused ? "limited" : error instanceof Pending ? "pending" : "other"),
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
