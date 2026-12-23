// The builder index's background reader: the loop itself, with everything it touches handed in (the store, the
// sources, the scoring rule, the clock and the log), so test/groundwork-reader.test.ts runs every tick against
// made-up answers with no database and no network. lib/groundwork/reader.ts hands it the real ones and owns the timer.
//
// Each tick the process asks for the lease; without it the tick does nothing. With it, the tick starts whichever of
// these jobs is not already running, and does not wait for them, so a slow website never holds up the others:
//
//   market   Jupiter's verified list, whole, every 30 minutes: every listed token and its place in the reading order
//            and which tokens have left it
//   lookup   a token a visitor asked for: Jupiter is asked for that one address, and an address it does not know is dropped
//   expire   once an hour, the lookups nobody asked for again in 30 days are deleted
//   links    CoinGecko, one token at a time at its public pace: where the token's code and site are
//   site     the project's own website, one token at a time
//   dev      GitHub, one token at a time, within the hour's budget: commits, contributors, releases. Of CoinGecko's and
//            of GitHub's turns, at most one in three goes to a visitor's lookup while listed tokens wait
//   icon     the token's picture, one per tick at most, stored as this site's own small copy
//   rescore  after the list was read or the rule changed, every scored row again, a batch per tick
//
// Every saved fact is followed by a rescore of that token. A job that throws is caught here: the token waits, the
// failure is logged at most once a minute as one line that names the job and the error's class, and the loop goes on.
import {
  CG_GAP_MS, DEV_STALE_MS, EXPIRE_EVERY_MS, GITHUB_CALLS_PER_TOKEN, ICON_STALE_MS, LEASE_MS, LIMITED_WAIT_MS, LINKS_STALE_MS, LISTED_TURNS_PER_LOOKUP, LOOKUP_KEEP_MS, LOOKUP_PEEK, MARKET_RETRY_MS, QUIET_MS, SITE_STALE_MS,
  SWEEP_BATCH, SWEEP_BUDGET_MS, confirmedBy, describeError, iconUrlOf, limiter, marketDue, metaTime, rankPriorities, repoCandidates, retryDelay, shouldLog, siteUrlOf,
  staleBefore, stillWaiting, type Failure,
} from "./reader-rules";
import type { Dev, Grades, Links, Market, Site, TokenRow } from "./types";

/**
 * The gw_meta rows the reader keeps beside its lease. The lease row is the store's own (rows.ts META_KEYS.lease):
 * taking it each tick stamps its updated_at, which is what the site prints as when a reader last worked here, so the
 * loop writes no second "seen" row.
 */
export const META = {
  /** When Jupiter's verified list was last read whole, as an ISO time. */
  market: "market_at",
  /** GitHub's budget as the last answer gave it: `{ remaining, resetAt, token }`. `token` says only whether one is set. */
  github: "github",
  /** The RULES_VERSION every stored score was made with (the same key as rows.ts META_KEYS.rules). */
  rules: "rules_version",
} as const;

type Queue = "links" | "site" | "dev" | "icon";

/** The store, as lib/groundwork/store.ts exports it, and the one read the rescore needs beside it. */
export type ReaderStore = {
  upsertListed(rows: { mint: string; market: Market; priority: number }[], at: Date): Promise<void>;
  /** Marks every stored listed token that is not among `mints` as gone from the list. Null: the answer was too short to go by. */
  unlistMissing(mints: string[]): Promise<number | null>;
  getToken(mint: string): Promise<TokenRow | null>;
  saveFacts(mint: string, facts: { market?: Market | null; links?: Links | null; site?: Site | null; dev?: Dev | null }, at: Date): Promise<void>;
  saveScore(mint: string, grades: Grades, dev: Dev | null, at: Date): Promise<void>;
  saveIcon(mint: string, webp: Buffer | null, at: Date): Promise<void>;
  nextFor(kind: Queue, staleBefore: Date, opts?: { exclude?: string[]; withoutRepo?: boolean; from?: "list" | "lookup" }): Promise<TokenRow | null>;
  pendingLookups(limit: number): Promise<string[]>;
  dropLookup(mint: string): Promise<void>;
  /** Deletes the lookups nobody asked for since `before`. Says how many. */
  expireLookups(before: Date): Promise<number>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  takeLease(id: string, ttlMs: number, at: Date): Promise<boolean>;
  /** The mints of rows that have a score on file, in the order of the address, after `cursor`. */
  scoredAfter(cursor: string, limit: number): Promise<string[]>;
};

/** The outside, as lib/groundwork/sources.ts exports it. */
export type ReaderSources = {
  githubBudget: { remaining: number; resetAt: number };
  githubReady(calls: number): boolean;
  siteKey(u: string | null | undefined): string | null;
  githubOwner(u: string): string | null;
  jupiterVerified(): Promise<{ mint: string; market: Market; size: number }[]>;
  jupiterOne(mint: string): Promise<Market | null>;
  coingeckoLinks(mint: string): Promise<Links>;
  readSite(rawUrl: string, mint: string): Promise<Site>;
  readRepo(candidate: string, source: Dev["source"]): Promise<Omit<Dev, "confirmed"> | null>;
  readIcon(rawUrl: string): Promise<Buffer | null>;
  /** Which of the two expected failures an error is, if either (sources.ts RateLimited and Pending). */
  failureOf(error: unknown): Failure;
};

export type ReaderDeps = {
  /** This process's name on the lease. */
  id: string;
  now: () => number;
  /** One line, already worded. It never carries a secret, an address with a key or a piece of an answer. */
  log: (line: string) => void;
  rulesVersion: number;
  /** True when a GitHub token is set. Only that fact is kept, never the token. */
  githubToken: () => boolean;
  store: ReaderStore;
  sources: ReaderSources;
  grade: (t: TokenRow, now: number) => Grades;
};

/** The verified list came back with no row. Nothing is stamped as read, and the list is asked for again shortly. */
class EmptyList extends Error {
  override name = "EmptyList";
}

/** The verified list came back with fewer than half the tokens stored as listed. What it named was stored; nothing was taken off the list. */
class ShortList extends Error {
  override name = "ShortList";
}

export type Reader = {
  /** One tick. Never throws. Resolves once the tick's own work is done, not when the jobs it started are. */
  tick(): Promise<void>;
  /** Resolves when no job is running. For tests and for nothing else. */
  settled(): Promise<void>;
};

export function createReader(deps: ReaderDeps): Reader {
  const { sources } = deps;
  // The reader shares the site's connection pool, so it asks the database at most two things at once.
  const gate = limiter(2);
  const store: ReaderStore = {
    upsertListed: (rows, at) => gate(() => deps.store.upsertListed(rows, at)),
    unlistMissing: (mints) => gate(() => deps.store.unlistMissing(mints)),
    getToken: (mint) => gate(() => deps.store.getToken(mint)),
    saveFacts: (mint, facts, at) => gate(() => deps.store.saveFacts(mint, facts, at)),
    saveScore: (mint, grades, dev, at) => gate(() => deps.store.saveScore(mint, grades, dev, at)),
    saveIcon: (mint, webp, at) => gate(() => deps.store.saveIcon(mint, webp, at)),
    nextFor: (kind, before, opts) => gate(() => deps.store.nextFor(kind, before, opts)),
    pendingLookups: (limit) => gate(() => deps.store.pendingLookups(limit)),
    dropLookup: (mint) => gate(() => deps.store.dropLookup(mint)),
    expireLookups: (before) => gate(() => deps.store.expireLookups(before)),
    getMeta: (key) => gate(() => deps.store.getMeta(key)),
    setMeta: (key, value) => gate(() => deps.store.setMeta(key, value)),
    takeLease: (id, ttlMs, at) => gate(() => deps.store.takeLease(id, ttlMs, at)),
    scoredAfter: (cursor, limit) => gate(() => deps.store.scoredAfter(cursor, limit)),
  };

  const state = {
    ticking: false,
    /** Undefined: not read from gw_meta yet by this holder of the lease. Null: the list was never read. */
    marketAt: undefined as number | null | undefined,
    marketNext: 0,
    cgNext: 0,
    expireNext: 0,
    /** How many turns in a row each paced service gave to listed tokens since one went to a lookup. */
    listedTurns: { links: LISTED_TURNS_PER_LOOKUP, dev: LISTED_TURNS_PER_LOOKUP },
    rulesChecked: false,
    /** A rescore of every scored row that is under way. `rules`: it was started by a change of rule. */
    sweep: null as { cursor: string; rules: boolean } | null,
    retry: { lookup: new Map<string, number>(), links: new Map<string, number>(), site: new Map<string, number>(), dev: new Map<string, number>(), icon: new Map<string, number>() },
    quiet: new Map<Queue, number>(),
    busy: new Map<string, Promise<void>>(),
    logged: new Map<string, number>(),
    githubWritten: "",
  };

  const note = (job: string, error: unknown) => {
    if (shouldLog(state.logged, job, deps.now())) deps.log(`groundwork: ${job} failed (${describeError(error)}). The reader goes on.`);
  };

  /** Starts a job unless the one started by an earlier tick is still running. A job never throws out of here. */
  const kick = (job: string, work: () => Promise<void>) => {
    if (state.busy.has(job)) return;
    const run = (async () => {
      try {
        await work();
      } catch (error) {
        note(job, error);
      } finally {
        state.busy.delete(job);
      }
    })();
    state.busy.set(job, run);
  };

  // Scores are written one at a time: a rescore reads the row as it stands and writes its score before the next one
  // starts, so the last score written for a token is always made from the newest facts saved for it.
  let scoring: Promise<void> = Promise.resolve();
  const rescore = (mint: string): Promise<void> => {
    const run = scoring.then(async () => {
      const token = await store.getToken(mint);
      if (!token) return;
      const at = deps.now();
      await store.saveScore(mint, deps.grade(token, at), token.dev, new Date(at));
    });
    scoring = run.catch(() => {});
    return run;
  };

  /** Something was saved, so a queue that had nothing due a moment ago may have something now. */
  const wake = () => state.quiet.clear();

  /** The next token of a queue, or null. A queue found empty is left alone for a few seconds. */
  const next = async (kind: Queue, staleMs: number, withoutRepo = false): Promise<TokenRow | null> => {
    const now = deps.now();
    if ((state.quiet.get(kind) ?? 0) > now) return null;
    const exclude = stillWaiting(state.retry[kind], now);
    const token = await store.nextFor(kind, staleBefore(now, staleMs), withoutRepo ? { exclude, withoutRepo: true } : { exclude });
    if (!token) state.quiet.set(kind, now + QUIET_MS);
    return token;
  };

  /**
   * The next token of a service with few turns to give. A lookup it was never read for goes first once two turns in a
   * row went to listed tokens; otherwise the listed tokens go first, and a lookup is read only when none of them
   * waits. So a stream of lookups never takes more than one turn in three from the list.
   */
  const nextTurn = async (kind: "links" | "dev", staleMs: number): Promise<{ token: TokenRow; listed: boolean } | null> => {
    const now = deps.now();
    if ((state.quiet.get(kind) ?? 0) > now) return null;
    const exclude = stillWaiting(state.retry[kind], now);
    const ask = (from: "list" | "lookup") => store.nextFor(kind, staleBefore(now, staleMs), { exclude, from });
    if (state.listedTurns[kind] >= LISTED_TURNS_PER_LOOKUP) {
      const asked = await ask("lookup");
      if (asked) return { token: asked, listed: false };
    }
    const listed = await ask("list");
    if (listed) return { token: listed, listed: true };
    const other = await next(kind, staleMs);
    return other ? { token: other, listed: false } : null;
  };
  const tookTurn = (kind: "links" | "dev", listed: boolean) => {
    state.listedTurns[kind] = listed ? state.listedTurns[kind] + 1 : 0;
  };

  async function checkRules() {
    const stored = await store.getMeta(META.rules);
    if (stored !== String(deps.rulesVersion)) state.sweep = { cursor: "", rules: true };
    state.rulesChecked = true;
  }

  async function refreshMarket() {
    const now = deps.now();
    if (now < state.marketNext) return;
    if (state.marketAt === undefined) state.marketAt = metaTime(await store.getMeta(META.market));
    if (!marketDue(state.marketAt, now)) return;
    // Whatever happens below, the list is not asked for again for two minutes.
    state.marketNext = now + MARKET_RETRY_MS;
    const list = await sources.jupiterVerified();
    if (list.length === 0) throw new EmptyList();
    const at = deps.now();
    const ranked = rankPriorities(list);
    await store.upsertListed(ranked.map(({ mint, market, priority }) => ({ mint, market, priority })), new Date(at));
    if ((await store.unlistMissing(ranked.map((r) => r.mint))) === null) note("unlist", new ShortList());
    await store.setMeta(META.market, new Date(at).toISOString());
    state.marketAt = at;
    // Token settings are graded from the list, so every row that has a score is scored again.
    state.sweep = { cursor: "", rules: state.sweep?.rules ?? false };
    wake();
  }

  async function sweepSome() {
    const sweep = state.sweep;
    if (!sweep) return;
    const until = deps.now() + SWEEP_BUDGET_MS;
    const mints = await store.scoredAfter(sweep.cursor, SWEEP_BATCH);
    for (const mint of mints) {
      // The list was read again meanwhile: that started a fresh sweep, which this one leaves to the next tick.
      if (state.sweep !== sweep) return;
      await rescore(mint);
      sweep.cursor = mint;
      if (deps.now() > until && mint !== mints[mints.length - 1]) return;
    }
    if (mints.length === SWEEP_BATCH || state.sweep !== sweep) return;
    if (sweep.rules) await store.setMeta(META.rules, String(deps.rulesVersion));
    if (state.sweep === sweep) state.sweep = null;
  }

  async function adoptLookup() {
    const now = deps.now();
    const waiting = stillWaiting(state.retry.lookup, now);
    const mint = (await store.pendingLookups(LOOKUP_PEEK + waiting.length)).find((m) => !waiting.includes(m));
    if (!mint) return;
    try {
      const market = await sources.jupiterOne(mint);
      if (!market) {
        await store.dropLookup(mint); // not a token Jupiter knows
        return;
      }
      await store.saveFacts(mint, { market }, new Date(deps.now()));
      await rescore(mint);
      wake();
    } catch (error) {
      state.retry.lookup.set(mint, deps.now() + retryDelay(sources.failureOf(error)));
      throw error;
    }
  }

  async function expire() {
    const now = deps.now();
    if (now < state.expireNext) return;
    state.expireNext = now + EXPIRE_EVERY_MS;
    await store.expireLookups(new Date(now - LOOKUP_KEEP_MS));
  }

  async function doLinks() {
    if (deps.now() < state.cgNext) return;
    const turn = await nextTurn("links", LINKS_STALE_MS);
    if (!turn) return;
    const { token } = turn;
    tookTurn("links", turn.listed);
    state.cgNext = deps.now() + CG_GAP_MS;
    try {
      const links = await sources.coingeckoLinks(token.mint);
      await store.saveFacts(token.mint, { links }, new Date(deps.now()));
      await rescore(token.mint);
      wake();
    } catch (error) {
      // "Too many" is about the pace, not the token: everything waits. Any other failure sets this one token aside.
      if (sources.failureOf(error) === "limited") state.cgNext = deps.now() + LIMITED_WAIT_MS;
      else state.retry.links.set(token.mint, deps.now() + retryDelay("other"));
      throw error;
    }
  }

  async function doSite() {
    const token = await next("site", SITE_STALE_MS);
    if (!token) return;
    try {
      const url = siteUrlOf(token.market, token.links);
      const site = url ? await sources.readSite(url, token.mint) : null;
      await store.saveFacts(token.mint, { site }, new Date(deps.now()));
      await rescore(token.mint);
      wake();
    } catch (error) {
      state.retry.site.set(token.mint, deps.now() + retryDelay("other"));
      throw error;
    }
  }

  async function doDev() {
    // With GitHub's budget spent, the tokens that have no repository to read are still graded: they need no call.
    const ready = sources.githubReady(GITHUB_CALLS_PER_TOKEN);
    const free = ready ? null : await next("dev", DEV_STALE_MS, true);
    const turn = ready ? await nextTurn("dev", DEV_STALE_MS) : free ? { token: free, listed: false } : null;
    if (!turn) return;
    const { token } = turn;
    const candidates = repoCandidates(token.links, token.site);
    // Only a token with a repository to read takes a turn of GitHub's: the others cost it nothing.
    if (candidates.length > 0) tookTurn("dev", turn.listed);
    try {
      let dev: Dev | null = null;
      for (const candidate of candidates) {
        const read = await sources.readRepo(candidate.url, candidate.source);
        if (!read) continue;
        dev = { ...read, confirmed: confirmedBy(read, token, sources.siteKey, sources.githubOwner) };
        break;
      }
      await store.saveFacts(token.mint, { dev }, new Date(deps.now()));
      await rescore(token.mint);
      wake();
    } catch (error) {
      const failure = sources.failureOf(error);
      state.retry.dev.set(token.mint, deps.now() + retryDelay(failure));
      // GitHub still counting a repository's commits is the expected first answer, not a failure worth a line.
      if (failure !== "pending") throw error;
    }
  }

  async function doIcon() {
    const token = await next("icon", ICON_STALE_MS);
    if (!token) return;
    try {
      const url = iconUrlOf(token.market);
      const webp = url ? await sources.readIcon(url) : null;
      await store.saveIcon(token.mint, webp, new Date(deps.now())); // null: tried, and there is none
    } catch (error) {
      state.retry.icon.set(token.mint, deps.now() + retryDelay("other"));
      throw error;
    }
  }

  async function work() {
    const now = deps.now();
    let held = false;
    try {
      held = await store.takeLease(deps.id, LEASE_MS, new Date(now));
    } catch (error) {
      note("lease", error);
      return;
    }
    if (!held) {
      // Another process reads. What this one remembered of the list and the rule is asked for again if it takes over.
      state.marketAt = undefined;
      state.rulesChecked = false;
      state.sweep = null;
      return;
    }
    try {
      const github = JSON.stringify({ remaining: sources.githubBudget.remaining, resetAt: sources.githubBudget.resetAt, token: deps.githubToken() });
      if (github !== state.githubWritten) {
        await store.setMeta(META.github, github);
        state.githubWritten = github;
      }
    } catch (error) {
      note("status", error);
    }
    if (!state.rulesChecked) kick("rules", checkRules);
    kick("market", refreshMarket);
    if (state.sweep) kick("rescore", sweepSome);
    kick("lookup", adoptLookup);
    kick("expire", expire);
    kick("links", doLinks);
    kick("site", doSite);
    kick("dev", doDev);
    kick("icon", doIcon);
  }

  return {
    async tick() {
      // A tick that is still running is never started twice.
      if (state.ticking) return;
      state.ticking = true;
      try {
        await work();
      } catch (error) {
        note("tick", error);
      } finally {
        state.ticking = false;
      }
    },
    async settled() {
      while (state.busy.size > 0) await Promise.all([...state.busy.values()]);
      await scoring;
    },
  };
}
