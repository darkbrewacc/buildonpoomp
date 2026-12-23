import { db, ensureToken, getMeta, getToken, nextFor, setFields, setMeta } from "./db";
import { grade } from "./score";
import {
  coingeckoLinks,
  githubBudget,
  githubReady,
  jupiterOne,
  jupiterVerified,
  Pending,
  RateLimited,
  githubOwner,
  readRepo,
  readSite,
  siteKey,
} from "./sources";
import type { Dev, Market } from "./types";

/*
 * The background scanner. It runs inside the web server for as long as the
 * server is up, and works through four jobs:
 *
 *   market  one bulk call refreshes every tracked token (price data, safety)
 *   links   CoinGecko, one token at a time: where the token's code lives
 *   site    the project's website, one token at a time
 *   dev     GitHub, one token at a time: commit history, contributors, releases
 *
 * Each source has its own pace so a slow or rate-limited one never blocks the
 * others. Tokens someone asked for by address jump the queue (priority).
 */

const MIN = 60_000;
const MARKET_EVERY = 30 * MIN;
const LINKS_STALE = 7 * 24 * 60 * MIN;
const SITE_STALE = 24 * 60 * MIN;
const DEV_STALE = 24 * 60 * MIN;
const CG_GAP = 13_000; // CoinGecko's public limit is a few calls a minute
const TICK = 2_500;

type G = typeof globalThis & { __groundworkScanner?: boolean };

const state = { cgNext: 0, devRetry: new Map<string, number>(), rescored: false };

function log(msg: string) {
  setMeta("last_event", JSON.stringify({ at: Date.now(), msg }));
}

function rescore(mint: string) {
  const t = getToken(mint);
  if (!t) return;
  const g = grade(t);
  setFields(mint, {
    grades: g,
    score: g.score,
    verdict: g.verdict,
    complete: g.score !== null ? 1 : 0,
    scored_at: Date.now(),
  });
}

function saveMarket(mint: string, market: Market) {
  ensureToken(mint);
  setFields(mint, { market, symbol: market.symbol, name: market.name, mcap: market.mcap, market_at: Date.now() });
}

async function refreshMarket() {
  const list = await jupiterVerified();
  const d = db();
  d.exec("BEGIN");
  try {
    for (const { mint, market } of list) saveMarket(mint, market);
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  // Safety grades depend on market data, so tokens already graded are re-scored.
  const graded = d.prepare("SELECT mint FROM tokens WHERE complete = 1").all() as { mint: string }[];
  for (const r of graded) rescore(r.mint);
  setMeta("market_at", String(Date.now()));
  log(`Refreshed market data for ${list.length.toLocaleString("en-US")} tokens`);
}

/** A token pasted into the search box that the bulk list does not cover. */
async function adoptRequested() {
  const r = db()
    .prepare("SELECT mint FROM tokens WHERE market_at IS NULL AND priority > 0 LIMIT 1")
    .get() as { mint: string } | undefined;
  if (!r) return;
  try {
    const market = await jupiterOne(r.mint);
    if (market) saveMarket(r.mint, market);
    else db().prepare("DELETE FROM tokens WHERE mint = ?").run(r.mint); // not a token Jupiter knows
  } catch {
    /* try again on a later tick */
  }
}

async function doLinks() {
  if (Date.now() < state.cgNext) return;
  const t = nextFor("links", LINKS_STALE);
  if (!t) return;
  state.cgNext = Date.now() + CG_GAP;
  try {
    const links = await coingeckoLinks(t.mint);
    setFields(t.mint, { links, links_at: Date.now() });
  } catch (e) {
    if (e instanceof RateLimited) state.cgNext = Date.now() + 2 * MIN;
    // Other failures: leave the stage open and move on.
  }
}

async function doSite() {
  const t = nextFor("site", SITE_STALE);
  if (!t) return;
  const url = t.market?.website || t.links?.cgHomepage || null;
  const site = url ? await readSite(url, t.mint) : null;
  setFields(t.mint, { site, site_at: Date.now() });
  rescore(t.mint);
}

async function doDev() {
  const now = Date.now();
  for (const [mint, until] of state.devRetry) if (until < now) state.devRetry.delete(mint);
  const waiting = [...state.devRetry.keys()];
  // With GitHub's budget spent, keep grading the tokens that have no repository to read.
  const t = githubReady(5)
    ? nextFor("dev", DEV_STALE, { exclude: waiting })
    : nextFor("dev", DEV_STALE, { exclude: waiting, withoutRepo: true });
  if (!t) return;
  const candidates: [string, Dev["source"]][] = [
    ...(t.links?.cgRepos || []).map((u) => [u, "coingecko"] as [string, Dev["source"]]),
    ...(t.site?.githubLinks || []).map((u) => [u, "website"] as [string, Dev["source"]]),
  ];
  try {
    let dev: Dev | null = null;
    for (const [url, source] of candidates.slice(0, 2)) {
      const read = await readRepo(url, source);
      if (!read) continue;
      // Confirmed when the project's site links to the same GitHub account, or
      // the repository names the project's site as its homepage.
      const owner = read.repo.split("/")[0].toLowerCase();
      const siteLinksOwner = (t.site?.githubLinks || []).some((u) => githubOwner(u) === owner);
      const home = siteKey(read.homepage);
      const repoNamesSite = !!home && home === siteKey(t.site?.url || t.market?.website || t.links?.cgHomepage);
      dev = { ...read, confirmed: siteLinksOwner || repoNamesSite };
      break;
    }
    setFields(t.mint, { dev, dev_at: Date.now(), priority: 0 });
    rescore(t.mint);
    log(`Graded ${t.symbol}`);
  } catch (e) {
    // Pending: GitHub is still computing statistics. Anything else: retry later.
    state.devRetry.set(t.mint, Date.now() + (e instanceof Pending ? 45_000 : e instanceof RateLimited ? 2 * MIN : 10 * MIN));
  }
}

async function tick() {
  setMeta("heartbeat", String(Date.now()));
  if (!state.rescored) {
    // The scoring rules may have changed since the last run: re-grade what is stored.
    state.rescored = true;
    const done = db().prepare("SELECT mint FROM tokens WHERE dev_at IS NOT NULL").all() as { mint: string }[];
    for (const r of done) rescore(r.mint);
  }
  const marketAt = Number(getMeta("market_at") || 0);
  if (Date.now() - marketAt > MARKET_EVERY) {
    try {
      await refreshMarket();
    } catch {
      setMeta("market_at", String(Date.now() - MARKET_EVERY + 2 * MIN)); // retry in two minutes
      log("Could not refresh market data; trying again shortly");
    }
  }
  await Promise.allSettled([adoptRequested(), doLinks(), doSite(), doDev()]);
  setMeta("heartbeat", String(Date.now()));
  setMeta("github", JSON.stringify({ ...githubBudget, token: !!process.env.GITHUB_TOKEN }));
}

export function startScanner() {
  const g = globalThis as G;
  if (g.__groundworkScanner || process.env.GROUNDWORK_SCANNER === "0") return;
  g.__groundworkScanner = true;
  const loop = async () => {
    try {
      await tick();
    } catch {
      /* a failed tick must never stop the loop */
    }
    setTimeout(loop, TICK).unref?.();
  };
  setTimeout(loop, 1000).unref?.();
}

export function scannerStatus() {
  const heartbeat = Number(getMeta("heartbeat") || 0);
  const ev = getMeta("last_event");
  const gh = getMeta("github");
  return {
    running: Date.now() - heartbeat < 30_000,
    heartbeat,
    lastEvent: ev ? (JSON.parse(ev) as { at: number; msg: string }) : null,
    github: gh ? (JSON.parse(gh) as { remaining: number; resetAt: number; token: boolean }) : null,
  };
}
