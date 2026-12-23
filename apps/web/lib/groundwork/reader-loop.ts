// The pulse index's background reader: the loop itself, with everything it touches handed in (the store, the
// sources, the scoring rule, the clock and the log), so test/groundwork-reader.test.ts runs every tick against
// made-up answers with no database and no network. lib/groundwork/reader.ts hands it the real ones and owns the timer.
//
// Each tick the process asks for the lease; without it the tick does nothing. With it, the tick starts whichever of
// these jobs is not already running, and does not wait for them, so a slow website never holds up the others:
//
//   market   Jupiter's verified list, whole, every 10 minutes: every pump.fun coin on it, its place in the reading order,
//            its prices, a point an hour for each coin's line, and which coins have left it
//   lookup   a token a visitor asked for: Jupiter is asked for that one address, and an address it does not know is
//            dropped. Once a day it is asked again for each token outside the list
//   expire   once an hour, the lookups nobody asked for again in 30 days are deleted
//   site     the coin's own website, one a tick. The coins that have none cost no request and are settled in the same tick
//   dev      GitHub, one coin at a time, within the hour's budget, and only for a coin whose own website links to code. Of
//            GitHub's turns, at most one in three goes to a visitor's lookup while listed coins wait
//   icon     the token's picture, one per tick at most, stored as this site's own small copy
//   launch   what the chain says of a coin's launch, once a coin: from the file that ships with the site at once, and for a
//            coin that is not in it from the chain, one coin a minute at most and not for an hour after the node refuses
//   kols     only with a key: Solana Tracker's known wallets, one coin every 26 minutes, not for a day after it refuses
//   thin     once an hour, the points older than 8 days are thinned to one a day
//   rescore  after the list was read or the rule changed, every scored row again, a batch per tick
//
// Every saved fact is followed by a rescore of that token. A job that throws is caught here: the token waits, the
// failure is logged at most once a minute as one line that names the job and the error's class, and the loop goes on.
import {
  DAY_MS, DEV_STALE_MS, DEV_TRIES, EXPIRE_EVERY_MS, GITHUB_CALLS_PER_TOKEN, ICON_STALE_MS, KOLS_EVERY_MS, KOLS_REFUSED_MS, LAUNCH_EVERY_MS, LAUNCH_LIMITED_MS, LAUNCH_RETRY_MS, LAUNCH_STALE_MS, LEASE_MS, LISTED_TURNS_PER_LOOKUP, LOOKUP_KEEP_MS, LOOKUP_STALE_MS, MARKET_RETRY_MS, NO_SITE_PER_TICK, POINTS_HOURLY_MS, POINTS_KEEP_MS, POINTS_THIN_EVERY_MS, QUIET_MS, SITE_STALE_MS,
  SWEEP_BATCH, SWEEP_BUDGET_MS, confirmedBy, describeError, iconUrlOf, limiter, marketDue, metaTime, rankPriorities, repoCandidates, retryDelay, shouldLog, siteUrlOf,
  staleBefore, stillWaiting, type Failure,
} from "./reader-rules";
import type { LaunchFacts } from "./launch-rules";
import type { Dev, Grades, Kols, Market, Site, TokenRow } from "./types";

/**
 * The gw_meta rows the reader keeps beside its lease. The lease row is the store's own (rows.ts META_KEYS.lease):
 * taking it each tick stamps its updated_at, which is what the site prints as when a reader last worked here, so the
 * loop writes no second "seen" row.
 */
export const META = {
  /**
   * When Jupiter's verified list was last read whole for its pump.fun coins, as an ISO time. The first list kept its own
   * time under "market_at": that one is not read, so the first process to run these rules reads the list at once.
   */
  market: "pump_market_at",
  /** GitHub's budget as the last answer gave it: `{ remaining, resetAt, token }`. `token` says only whether one is set. */
  github: "github",
  /** The RULES_VERSION every stored score was made with (the same key as rows.ts META_KEYS.rules). */
  rules: "rules_version",
  /** Solana Tracker is not asked before this ISO time, so a restart does not spend a request out of turn. */
  kols: "kols_next_at",
} as const;

type Queue = "site" | "dev" | "icon";

/** The store, as lib/groundwork/store.ts exports it, and the one read the rescore needs beside it. */
export type ReaderStore = {
  upsertListed(rows: { mint: string; market: Market; priority: number }[], at: Date): Promise<void>;
  /** Marks every stored listed token that is not among `mints` as gone from the list. Null: the answer was too short to go by. */
  unlistMissing(mints: string[]): Promise<number | null>;
  getToken(mint: string): Promise<TokenRow | null>;
  saveFacts(mint: string, facts: { market?: Market | null; site?: Site | null; dev?: Dev | null }, at: Date): Promise<void>;
  saveScore(mint: string, grades: Grades, dev: Dev | null, at: Date): Promise<void>;
  saveIcon(mint: string, webp: Buffer | null, at: Date): Promise<void>;
  nextFor(kind: Queue, staleBefore: Date, opts?: { exclude?: string[]; from?: "list" | "lookup" }): Promise<TokenRow | null>;
  pendingLookups(limit: number, staleBefore: Date, exclude: string[]): Promise<string[]>;
  dropLookup(mint: string): Promise<void>;
  /** Deletes the lookups nobody asked for since `before`. Says how many. */
  expireLookups(before: Date): Promise<number>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  takeLease(id: string, ttlMs: number, at: Date): Promise<boolean>;
  /** The mints of rows that have a score on file, in the order of the address, after `cursor`. */
  scoredAfter(cursor: string, limit: number): Promise<string[]>;
  /** Takes out the stored facts the rules of now cannot go by: a source no longer read, a page read before they were. */
  forgetRetired(): Promise<number>;
  /** Launches read beforehand, for the rows that have none that holds. Says how many it filled. */
  fillLaunches(entries: { mint: string; launch: LaunchFacts }[]): Promise<number>;
  nextLaunch(failedBefore: Date, exclude: string[]): Promise<{ mint: string; firstPoolAt: string | null } | null>;
  saveLaunch(mint: string, launch: LaunchFacts, at: Date): Promise<void>;
  nextKols(exclude: string[]): Promise<string | null>;
  saveKols(mint: string, kols: Kols, at: Date): Promise<void>;
  /** The hour's point of every coin the list read at `at` named. */
  savePoints(at: Date): Promise<void>;
  thinPoints(hourlyAfter: Date, keepAfter: Date): Promise<number>;
};

/** The outside, as lib/groundwork/sources.ts exports it. */
export type ReaderSources = {
  githubBudget: { remaining: number; resetAt: number };
  githubReady(calls: number): boolean;
  siteKey(u: string | null | undefined): string | null;
  jupiterVerified(): Promise<{ mint: string; market: Market; size: number }[]>;
  jupiterOne(mint: string): Promise<Market | null>;
  readSite(rawUrl: string, mint: string, coin: Pick<Market, "name" | "symbol"> | null): Promise<Site>;
  readRepo(candidate: string): Promise<Omit<Dev, "confirmed"> | null>;
  readIcon(rawUrl: string): Promise<Buffer | null>;
  /** The launches that ship with the site. */
  launches(): { mint: string; launch: LaunchFacts }[];
  readLaunch(mint: string, firstPoolAt: string | null): Promise<LaunchFacts>;
  /** True when a Solana Tracker key is set. Without one nothing of it is asked. */
  kolsOn(): boolean;
  readKols(mint: string): Promise<Kols>;
  /** Which of the expected failures an error is, if either: "limited" is any service saying not now (reader.ts). */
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
    pendingLookups: (limit, before, exclude) => gate(() => deps.store.pendingLookups(limit, before, exclude)),
    dropLookup: (mint) => gate(() => deps.store.dropLookup(mint)),
    expireLookups: (before) => gate(() => deps.store.expireLookups(before)),
    getMeta: (key) => gate(() => deps.store.getMeta(key)),
    setMeta: (key, value) => gate(() => deps.store.setMeta(key, value)),
    takeLease: (id, ttlMs, at) => gate(() => deps.store.takeLease(id, ttlMs, at)),
    scoredAfter: (cursor, limit) => gate(() => deps.store.scoredAfter(cursor, limit)),
    forgetRetired: () => gate(() => deps.store.forgetRetired()),
    fillLaunches: (entries) => gate(() => deps.store.fillLaunches(entries)),
    nextLaunch: (before, exclude) => gate(() => deps.store.nextLaunch(before, exclude)),
    saveLaunch: (mint, launch, at) => gate(() => deps.store.saveLaunch(mint, launch, at)),
    nextKols: (exclude) => gate(() => deps.store.nextKols(exclude)),
    saveKols: (mint, kols, at) => gate(() => deps.store.saveKols(mint, kols, at)),
    savePoints: (at) => gate(() => deps.store.savePoints(at)),
    thinPoints: (hourly, keep) => gate(() => deps.store.thinPoints(hourly, keep)),
  };

  const state = {
    ticking: false,
    /** Undefined: not read from gw_meta yet by this holder of the lease. Null: the list was never read. */
    marketAt: undefined as number | null | undefined,
    marketNext: 0,
    expireNext: 0,
    thinNext: 0,
    launchesFilled: false,
    launchNext: 0,
    /** Undefined: not read from gw_meta yet by this holder of the lease. */
    kolsNext: undefined as number | undefined,
    /** How many turns in a row GitHub gave to listed tokens since one went to a lookup. */
    listedTurns: LISTED_TURNS_PER_LOOKUP,
    rulesChecked: false,
    /** A rescore of every scored row that is under way. `rules`: it was started by a change of rule. */
    sweep: null as { cursor: string; rules: boolean } | null,
    retry: { lookup: new Map<string, number>(), site: new Map<string, number>(), dev: new Map<string, number>(), icon: new Map<string, number>(), launch: new Map<string, number>(), kols: new Map<string, number>() },
    /** How many times in a row GitHub did not give a coin's code, by the kind of failure. */
    devFails: new Map<string, { pending: number; other: number }>(),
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
  const next = async (kind: Queue, staleMs: number): Promise<TokenRow | null> => {
    const now = deps.now();
    if ((state.quiet.get(kind) ?? 0) > now) return null;
    const exclude = stillWaiting(state.retry[kind], now);
    const token = await store.nextFor(kind, staleBefore(now, staleMs), { exclude });
    if (!token) state.quiet.set(kind, now + QUIET_MS);
    return token;
  };

  /**
   * The next token for GitHub, whose turns are few. A lookup it was never read for goes first once two turns in a row
   * went to listed tokens; otherwise the listed tokens go first, and a lookup is read only when none of them waits. So a
   * stream of lookups never takes more than one turn in three from the list.
   */
  const nextTurn = async (): Promise<TokenRow | null> => {
    const now = deps.now();
    if ((state.quiet.get("dev") ?? 0) > now) return null;
    const exclude = stillWaiting(state.retry.dev, now);
    const ask = (from: "list" | "lookup") => store.nextFor("dev", staleBefore(now, DEV_STALE_MS), { exclude, from });
    const asked = state.listedTurns >= LISTED_TURNS_PER_LOOKUP ? await ask("lookup") : null;
    const listed = asked ? null : await ask("list");
    const token = asked ?? listed ?? (await next("dev", DEV_STALE_MS));
    if (token) state.listedTurns = listed ? state.listedTurns + 1 : 0;
    return token;
  };

  async function checkRules() {
    const stored = await store.getMeta(META.rules);
    if (stored !== String(deps.rulesVersion)) {
      await store.forgetRetired();
      state.sweep = { cursor: "", rules: true };
      // The rules read the list's facts, and new rules may read facts the last read of it did not keep: it is read now.
      state.marketAt = null;
      wake();
    }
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
    // A line without this hour's point is a smaller loss than a list that is not stamped as read.
    try {
      await store.savePoints(new Date(at));
    } catch (error) {
      note("points", error);
    }
    if ((await store.unlistMissing(ranked.map((r) => r.mint))) === null) note("unlist", new ShortList());
    await store.setMeta(META.market, new Date(at).toISOString());
    state.marketAt = at;
    state.launchesFilled = false; // a coin new to the list may be in the file
    // Four of the five parts are graded from the list, so every row that has a score is scored again.
    state.sweep = { cursor: "", rules: state.sweep?.rules ?? false };
    wake();
    await fillLaunches();
  }

  async function fillLaunches() {
    if (state.launchesFilled) return;
    state.launchesFilled = true; // once for each read of the list, whatever becomes of it
    await store.fillLaunches(sources.launches());
  }

  async function doLaunch() {
    const now = deps.now();
    // Not before the file was looked through: what it holds need not be read again.
    if (!state.launchesFilled || now < state.launchNext) return;
    const coin = await store.nextLaunch(staleBefore(now, LAUNCH_STALE_MS), stillWaiting(state.retry.launch, now));
    state.launchNext = now + LAUNCH_EVERY_MS;
    if (!coin) return;
    try {
      const launch = await sources.readLaunch(coin.mint, coin.firstPoolAt);
      // A node that does not answer has said nothing of the coin: nothing is stored, and the coin waits.
      if (launch.state === "failed" && launch.reason === "no-answer") state.retry.launch.set(coin.mint, deps.now() + LAUNCH_RETRY_MS);
      else await store.saveLaunch(coin.mint, launch, new Date(deps.now()));
    } catch (error) {
      if (sources.failureOf(error) === "limited") state.launchNext = deps.now() + LAUNCH_LIMITED_MS;
      else state.retry.launch.set(coin.mint, deps.now() + LAUNCH_RETRY_MS);
      throw error;
    }
  }

  async function doKols() {
    if (!sources.kolsOn()) return;
    const now = deps.now();
    state.kolsNext ??= metaTime(await store.getMeta(META.kols)) ?? 0;
    // A stamp further ahead than one turn was left by a clock that ran ahead.
    if (now < state.kolsNext && (state.kolsNext <= now + KOLS_REFUSED_MS)) return;
    const mint = await store.nextKols(stillWaiting(state.retry.kols, now));
    state.kolsNext = now + KOLS_EVERY_MS;
    if (!mint) return;
    // Stamped before the request: one that fails, or a process that stops, has spent its turn all the same.
    await store.setMeta(META.kols, new Date(state.kolsNext).toISOString());
    try {
      await store.saveKols(mint, await sources.readKols(mint), new Date(deps.now()));
    } catch (error) {
      // The day off is kept by this process alone, so a restart with a new key tries it at the next turn.
      if (sources.failureOf(error) === "limited") state.kolsNext = deps.now() + KOLS_REFUSED_MS;
      else state.retry.kols.set(mint, deps.now() + DAY_MS);
      throw error;
    }
  }

  async function thin() {
    const now = deps.now();
    if (now < state.thinNext) return;
    state.thinNext = now + POINTS_THIN_EVERY_MS;
    await store.thinPoints(staleBefore(now, POINTS_HOURLY_MS), staleBefore(now, POINTS_KEEP_MS));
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
    const [mint] = await store.pendingLookups(1, staleBefore(now, LOOKUP_STALE_MS), stillWaiting(state.retry.lookup, now));
    if (!mint) return;
    try {
      const market = await sources.jupiterOne(mint);
      if (!market) {
        await store.dropLookup(mint); // not a token Jupiter knows
        // One it knew once stays as it was read, and is not asked for again until tomorrow.
        state.retry.lookup.set(mint, now + LOOKUP_STALE_MS);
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

  async function doSite() {
    for (let settled = 0; settled < NO_SITE_PER_TICK; settled += 1) {
      const token = await next("site", SITE_STALE_MS);
      if (!token) return;
      const url = siteUrlOf(token.market);
      try {
        const site = url ? await sources.readSite(url, token.mint, token.market) : null;
        // Where the site links to no code there is none to look for: that is settled here, with no call and no wait.
        await store.saveFacts(token.mint, repoCandidates(site).length > 0 ? { site } : { site, dev: null }, new Date(deps.now()));
        await rescore(token.mint);
        wake();
      } catch (error) {
        state.retry.site.set(token.mint, deps.now() + retryDelay("other"));
        throw error;
      }
      if (url) return;
    }
  }

  async function doDev() {
    if (!sources.githubReady(GITHUB_CALLS_PER_TOKEN)) return;
    const token = await nextTurn();
    if (!token) return;
    try {
      let dev: Dev | null = null;
      for (const url of repoCandidates(token.site, token.market)) {
        const read = await sources.readRepo(url);
        if (!read) continue;
        dev = { ...read, confirmed: confirmedBy(read, token, sources.siteKey) };
        break;
      }
      state.devFails.delete(token.mint);
      await store.saveFacts(token.mint, { dev }, new Date(deps.now()));
      await rescore(token.mint);
      wake();
    } catch (error) {
      const failure = sources.failureOf(error);
      const fails = state.devFails.get(token.mint) ?? { pending: 0, other: 0 };
      if (failure !== "limited") fails[failure] += 1;
      state.devFails.set(token.mint, fails);
      if (fails.pending >= DEV_TRIES.pending || fails.other >= DEV_TRIES.other) await giveUpDev(token);
      else state.retry.dev.set(token.mint, deps.now() + retryDelay(failure, fails.pending));
      // GitHub still counting a repository's commits is the expected first answer, not a failure worth a line.
      if (failure !== "pending") throw error;
    }
  }

  /**
   * GitHub never finished answering for a coin's code. It is asked again tomorrow, and the coin is scored without code
   * meanwhile, so one repository never holds back a whole score. Code that was read before stays, with its own time.
   */
  async function giveUpDev(token: TokenRow) {
    state.devFails.delete(token.mint);
    state.retry.dev.set(token.mint, deps.now() + DEV_STALE_MS);
    if (token.devAt !== null) return;
    await store.saveFacts(token.mint, { dev: null }, new Date(deps.now()));
    await rescore(token.mint);
    wake();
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
      state.kolsNext = undefined;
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
    // One after the other: both may write many rows in one statement, and two such statements at once can lock each other out.
    kick("market", async () => {
      if (!state.rulesChecked) await checkRules();
      await fillLaunches();
      await refreshMarket();
    });
    kick("launch", doLaunch);
    kick("kols", doKols);
    kick("thin", thin);
    if (state.sweep) kick("rescore", sweepSome);
    kick("lookup", adoptLookup);
    kick("expire", expire);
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
