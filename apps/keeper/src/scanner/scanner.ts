// The coin scanner (docs/SCANNER.md): a second indexer beside the vault
// keeper. It reads pump.fun's own programs, so it sees every pump.fun coin
// whether or not it was launched here, and writes the `scan_*` tables the
// site reads.
//
// Seven tasks, each on its own interval, never two at once:
//   scan         asks the source for the slots after the cursor and stores
//                each one in its own database transaction (ingest.ts)
//   scanHolders  holders snapshots for a few coins that traded (holders.ts)
//   scanIdentity asks a provider's documented identity lookup about a few
//                wallets the scanner already holds (identity.ts). Off unless
//                SCANNER_IDENTITY_ENABLED=true, a key is set and the scanner
//                reads mainnet-beta; it then does nothing at all
//   scanFunders  asks the same provider's documented funding lookup who sent a
//                few early buyers, creators and labelled wallets their first
//                SOL (funders.ts). Off unless SCANNER_FUNDERS_ENABLED=true, a
//                key is set and the scanner reads mainnet-beta
//   scanValues   asks the same provider's documented balances lookup what it
//                values a few holders' holdings at (values.ts). Off unless
//                SCANNER_VALUES_ENABLED=true, a key is set and the scanner
//                reads mainnet-beta
//   scanPrice    reads Pyth's SOL/USD price from its two price feed accounts
//                in one call through the scanner's own node, and stores the
//                newest valid read when it is newer than the stored one
//                (price.ts). Off unless SCANNER_PRICE_ENABLED=true and the
//                scanner reads mainnet-beta. No key
//   scanPrune    deletes `scan_trades` rows older than SCANNER_TRADE_DAYS, a
//                bounded batch per pass; `scan_wallets` is never touched
//
// What it could not read it does not pass: a block the node did not serve, a
// block that does not follow the last one read, a pump.fun transaction with
// no metadata, and an event this build does not decode all hold the cursor at
// that slot, with an ALERT in the log and a field on /healthz, until the slot
// reads whole. Moving on would lose those rows for good, because a slot at or
// below the cursor is never read again.
//
// ONE DATABASE, ONE NETWORK. The scanner is told which cluster its node is
// (from the genesis hash its guard checked) and writes it on its cursor row.
// Before it reads or writes anything it asks `scan_cursors` whether every row
// there is of that cluster; if not, every task fails with an ALERT and
// nothing is read: the site prints the scan tables as one network's coins.
//
// It is OFF unless SCANNER_ENABLED=true. It holds no signing key and is
// handed none: its dependencies are a read-only connection, a source and its
// own SQL (and, for the three provider lookups alone, a provider's API key that
// only identity.ts ever reads). It signs nothing and sends nothing. It runs in a loop of its own, so a failure
// here, or a long pass, never holds up or stops a keeper task.
import type { Connection } from "@solana/web3.js";
import { MAX_SUPPORTED_TRANSACTION_VERSION, PYTH_PRICE_MAX_AGE_SECS } from "@bop/sdk";
import type { ScannerConfig } from "../config.js";
import type { TaskReport } from "../health.js";
import { errorMessage, type Logger } from "../log.js";
import type { ScanCluster, ScanCoinRef, ScanRepo } from "../repo-scan.js";
import { clusterRefusal } from "./guards.js";
import { scanFunders, type ScanFundersResult } from "./funders.js";
import { scanHolders, type ScanHoldersResult } from "./holders.js";
import { newIdentityState, scanIdentity, type IdentityFetch, type IdentityKey, type IdentityPauseReason, type IdentityState, type ScanIdentityResult } from "./identity.js";
import { addSkips, applySlot, noSkips, parseSlot, planSlot, slotRefs, type SlotSkips, type SlotUndecoded } from "./ingest.js";
import { scanPrice, type ScanPriceRefusal, type ScanPriceResult } from "./price.js";
import type { ScanPumpResult, ScanSlot, ScanSource, ScanStop } from "./source.js";
import { scanValues, type ScanValuesResult } from "./values.js";

/** In the order one pass runs them. */
export const SCANNER_TASKS = ["scan", "scanHolders", "scanIdentity", "scanFunders", "scanValues", "scanPrice", "scanPrune"] as const;
export type ScannerTask = (typeof SCANNER_TASKS)[number];

/** Coins and pools the scanner remembers between slots. Past this many it forgets them all and asks the database again. */
export const SCAN_MEMORY_LIMIT = 200_000;
/** Passes in a row stopped at one and the same slot before the log line becomes an ALERT. */
export const SCAN_STALL_ALERT_AFTER = 10;
/** Undecoded events named in one log line; the count is always the full one. */
export const SCAN_UNDECODED_LOGGED = 10;

/** A slot with an event that did not decode: thrown out of the slot's ingest so the source counts it as not delivered. */
class UndecodedSlot extends Error {
  constructor(
    readonly slot: number,
    readonly events: SlotUndecoded[],
  ) {
    super(`slot ${slot} holds ${events.length} pump.fun event(s) this build does not decode`);
  }
}

export interface ScannerDeps {
  cfg: ScannerConfig;
  source: ScanSource;
  repo: ScanRepo;
  log: Logger;
  /**
   * Read-only calls only: the holders snapshots (up to three per coin) and the SOL/USD price (one call for its two
   * accounts a pass, only while `priceOn`). No key comes with it.
   */
  connection: Connection;
  /** The cluster the node really is, from the genesis hash the guard checked (`scanClusterOf`). Written on the cursor row. */
  cluster: ScanCluster;
  /**
   * What the provider lookups (identity, funding, wallet value) need: the request function and the provider's key.
   * Left out or null: no lookup of any kind is ever made, whatever the settings say. Only `scanner/identity.ts`
   * reads the key.
   */
  identity?: { fetch: IdentityFetch; key: IdentityKey } | null;
  /** Unix seconds; a test passes its own clock. */
  now?: () => number;
}

export interface ScanTickResult extends ScanPumpResult {
  /** True when the pass did nothing but write the starting cursor: a scanner that has never run starts at the newest slot. */
  started: boolean;
  transactions: number;
  coins: number;
  trades: number;
  wallets: number;
  skips: SlotSkips;
}

/** What /healthz says about the scanner: counts, slots and fixed words. No address, no text from a node. */
export interface ScannerReport {
  source: string;
  /** The cluster the scanner reads, as its cursor row says it. */
  cluster: ScanCluster;
  commitment: string;
  /** The identity lookups: whether they run at all, and the fixed word for why they rest (null when they do not). */
  identity: { on: boolean; paused: IdentityPauseReason | null };
  /** The funding lookups and the wallet value lookups, said the same way. */
  funders: { on: boolean; paused: IdentityPauseReason | null };
  values: { on: boolean; paused: IdentityPauseReason | null };
  /**
   * The SOL/USD price: whether it is read at all (`priceOn`), the publish time of the newest price this scanner read
   * (ISO; null before the first), passes in a row that ended with no price the site can print (none taken, or the
   * newest older than 300 seconds), and the fixed word of each account the last pass refused. No address. A pass whose
   * node read or database write throws is not counted here: it shows as `tasks.scanPrice` failing, like every scanner task.
   */
  price: { on: boolean; publishedAt: string | null; missedPasses: number; refused: ScanPriceRefusal[] };
  /** The last slot fully read; null before the first pass. */
  cursorSlot: number | null;
  /** The source's newest slot at the last pass. */
  tipSlot: number | null;
  /** How far the cursor was behind at the last pass. */
  behindSlots: number | null;
  /** Why the last pass ended before the newest slot; null when it reached it. */
  lastStop: ScanStop;
  /** Passes in a row that stopped at one and the same slot. */
  stalledPasses: number;
  /** The slot the scanner is held at by an event it does not decode (it needs an SDK update); null when there is none. */
  undecodedSlot: number | null;
  /** `priceReads`: price calls in passes that completed (one a pass); `priceSaved`: rows written; `priceRefused`: accounts that gave no price. */
  totals: { slots: number; transactions: number; events: number; coins: number; trades: number; holdersSnapshots: number; identityRequests: number; identityLabels: number; fundersRequests: number; fundersStored: number; valuesRequests: number; valuesStored: number; priceReads: number; priceSaved: number; priceRefused: number; prunedTrades: number } & SlotSkips;
  tasks: Record<ScannerTask, TaskReport>;
}

/** The fixed word for why a lookup task rests at `at`; null when it does not. */
const pausedWord = (state: IdentityState, at: number): IdentityPauseReason | null => (state.pause && state.pause.until > at ? state.pause.reason : null);

export class Scanner {
  readonly status: Record<ScannerTask, TaskReport>;
  private readonly now: () => number;
  /** Coins with a row, by mint, and pool to mint. Filled only from slots that were stored and from the database. */
  private coins = new Map<string, ScanCoinRef>();
  private pools = new Map<string, string>();
  private holdersPaused = new Map<string, number>();
  private readonly identityState = newIdentityState();
  private readonly fundersState = newIdentityState();
  private readonly valuesState = newIdentityState();
  /** The SOL/USD price: the newest publish time read (unix seconds), passes in a row with no price the site can print, and the last pass's refusals. */
  private pricePublishedAt: number | null = null;
  private priceMissed = 0;
  private priceRefused: ScanPriceRefusal[] = [];
  /** True once `scan_cursors` was found to be of this scanner's cluster and nothing else. */
  private clusterClaimed = false;
  private clusterRefusals = 0;
  private cursorSlot: number | null = null;
  private tipSlot: number | null = null;
  private lastStop: ScanStop = null;
  private stall: { slot: number; passes: number } | null = null;
  private undecodedSlot: number | null = null;
  private readonly totals = { slots: 0, transactions: 0, events: 0, coins: 0, trades: 0, holdersSnapshots: 0, identityRequests: 0, identityLabels: 0, fundersRequests: 0, fundersStored: 0, valuesRequests: 0, valuesStored: 0, priceReads: 0, priceSaved: 0, priceRefused: 0, prunedTrades: 0, ...noSkips() };
  private stopping = false;
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;
  lastLoopAt = Date.now();

  constructor(private readonly deps: ScannerDeps) {
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
    this.status = Object.fromEntries(SCANNER_TASKS.map((t) => [t, { runs: 0, lastStartedAt: null, lastFinishedAt: null, lastOkAt: null, lastError: null, lastDurationMs: null }])) as Record<ScannerTask, TaskReport>;
  }

  private get deadline(): number {
    return Date.now() + this.deps.cfg.budgetSecs * 1000;
  }

  // ---- one database, one network -----------------------------------------------------------------
  /**
   * Asks `scan_cursors` once whether every row there is of this scanner's cluster. Throws when it is not, on every
   * call, so no task reads or writes; the service of its own calls it before it starts and stops there.
   */
  async ensureCluster(): Promise<void> {
    const { repo, log, cluster } = this.deps;
    if (this.clusterClaimed || !repo.writable) return;
    const claim = await repo.claimCluster(cluster);
    const refusal = clusterRefusal(cluster, claim);
    if (refusal === null) {
      this.clusterClaimed = true;
      return;
    }
    // said at once, then every SCAN_STALL_ALERT_AFTER passes: waiting cures it no more than it cures a fork
    if (this.clusterRefusals % SCAN_STALL_ALERT_AFTER === 0) log.error("ALERT: the scan tables belong to another network; the scanner reads and writes nothing", { cluster, others: claim.others, unrecorded: claim.unrecorded });
    this.clusterRefusals += 1;
    throw new Error(refusal);
  }

  /** True when the identity lookups run at all: switched on, handed a key, and on mainnet-beta (the provider's entries are of mainnet wallets). */
  get identityOn(): boolean {
    return this.deps.cfg.identity.enabled && !!this.deps.identity && this.deps.cluster === "mainnet-beta";
  }
  /** The same three conditions for the funding lookups, with their own switch. */
  get fundersOn(): boolean {
    return this.deps.cfg.funders.enabled && !!this.deps.identity && this.deps.cluster === "mainnet-beta";
  }
  /** The same three conditions for the wallet value lookups, with their own switch. */
  get valuesOn(): boolean {
    return this.deps.cfg.values.enabled && !!this.deps.identity && this.deps.cluster === "mainnet-beta";
  }
  /**
   * True when the SOL/USD price is read at all: switched on, and on mainnet-beta. SOL on another network has no US
   * dollar price, and Pyth's accounts there promise no fresh one. No key is needed.
   */
  get priceOn(): boolean {
    return this.deps.cfg.price.enabled && this.deps.cluster === "mainnet-beta";
  }

  // ---- scan --------------------------------------------------------------------------------------
  /** Stores one slot: one database transaction, the cursor move included. */
  private async ingest(slot: ScanSlot, tick: ScanTickResult): Promise<void> {
    const { source, repo } = this.deps;
    const events = parseSlot(slot);
    const refs = slotRefs(events);
    const known: ScanCoinRef[] = [];
    const askMints: string[] = [];
    for (const m of refs.mints) {
      const hit = this.coins.get(m);
      if (hit) known.push(hit);
      else askMints.push(m);
    }
    const askPools: string[] = [];
    for (const p of refs.pools) {
      const mint = this.pools.get(p);
      const hit = mint === undefined ? undefined : this.coins.get(mint);
      if (hit) known.push(hit);
      else askPools.push(p);
    }
    // what the scanner does not remember is asked of the database: a coin or a pool with no row is in neither
    const found = await repo.lookupCoins(askMints, askPools);
    const plan = planSlot(source.name, slot, events, [...known, ...found]);
    // Storing the slot without these events and moving on would lose them for good: a creation that did not decode
    // is a coin that is never listed, a trade is a wallet total that is short. The slot is held until it reads whole.
    if (plan.undecoded.length > 0) throw new UndecodedSlot(slot.slot, plan.undecoded);
    const result = await repo.tx((t) => applySlot(t, plan));
    if (result.applied) {
      if (this.coins.size + plan.learned.coins.length > SCAN_MEMORY_LIMIT || this.pools.size + plan.learned.pools.length > SCAN_MEMORY_LIMIT) {
        this.coins.clear();
        this.pools.clear();
      }
      for (const c of plan.learned.coins) this.coins.set(c.mint, c);
      for (const [pool, mint] of plan.learned.pools) this.pools.set(pool, mint);
    }
    tick.transactions += slot.transactions.length;
    tick.coins += result.coins;
    tick.trades += result.trades;
    tick.wallets += result.wallets;
    addSkips(tick.skips, plan.skips);
    this.totals.events += plan.events;
  }

  /**
   * One pass: every slot the source has after the cursor, up to the per-tick
   * cap and the time budget. A scanner that has never run writes the newest
   * slot as its cursor and reads nothing older: coins created before it
   * started have no creation row (docs/SCANNER.md section 5).
   */
  async scan(): Promise<ScanTickResult> {
    const { cfg, source, repo, log } = this.deps;
    const tick: ScanTickResult = { started: false, blocks: 0, tip: 0, deliveredThrough: 0, stopped: null, transactions: 0, coins: 0, trades: 0, wallets: 0, skips: noSkips() };
    // nowhere to write: nothing is read either
    if (!repo.writable) return tick;
    await this.ensureCluster();
    let cursor = await repo.cursor(source.name);
    if (cursor === null) {
      const tip = await source.tip();
      cursor = await repo.startCursor(source.name, tip);
      this.cursorSlot = cursor;
      this.tipSlot = tip;
      log.info("scanner starts at the newest slot; coins created before it are not listed", { source: source.name, slot: cursor });
      return { ...tick, started: true, tip, deliveredThrough: cursor };
    }
    this.cursorSlot = cursor;
    // A slot with no pump.fun transaction writes nothing of its own. The cursor is moved past a run of them
    // by the next slot that has one, or once at the end of the pass.
    let emptyThrough: number | null = null;
    let pumped: ScanPumpResult;
    let delivered = 0;
    let undecoded: UndecodedSlot | null = null;
    try {
      pumped = await source.pump(
        cursor,
        async (slot) => {
          if (slot.transactions.length === 0) emptyThrough = slot.slot;
          else {
            await this.ingest(slot, tick);
            emptyThrough = null;
          }
          this.cursorSlot = slot.slot;
          delivered += 1;
          this.totals.slots += 1;
          // a long pass is still a live loop
          this.lastLoopAt = Date.now();
        },
        { maxBlocks: cfg.maxBlocksPerTick, deadline: this.deadline, stopping: () => this.stopping },
      );
    } catch (e) {
      if (!(e instanceof UndecodedSlot)) throw e;
      // the pass ends here as it does at a block the node did not serve: everything before the slot is stored
      undecoded = e;
      pumped = { blocks: delivered, tip: Math.max(this.tipSlot ?? 0, e.slot), deliveredThrough: this.cursorSlot ?? cursor, stopped: "undecoded", stoppedAt: e.slot, why: e.message };
    } finally {
      const through: number | null = emptyThrough;
      if (through !== null) {
        await repo.tx(async (t) => {
          const at = await t.lockCursor(source.name);
          if (at === null || at < through) await t.moveCursor(source.name, through);
        });
      }
      this.totals.transactions += tick.transactions;
      this.totals.coins += tick.coins;
      this.totals.trades += tick.trades;
      addSkips(this.totals, tick.skips);
    }
    Object.assign(tick, pumped);
    this.tipSlot = pumped.tip;
    this.lastStop = pumped.stopped;
    const behind = Math.max(0, pumped.tip - pumped.deliveredThrough);
    const fields = { source: source.name, slots: tick.blocks, transactions: tick.transactions, coins: tick.coins, trades: tick.trades, cursor: pumped.deliveredThrough, behindSlots: behind };
    this.undecodedSlot = undecoded ? undecoded.slot : null;
    if (pumped.stopped === "missing_block" || pumped.stopped === "gap" || pumped.stopped === "fork" || pumped.stopped === "tip_below_cursor" || pumped.stopped === "no_metadata" || pumped.stopped === "undecoded") {
      // nothing is skipped: the next pass asks for the same slot again. A node that never serves it holds the
      // scanner there, and that has to be seen.
      this.stall = this.stall && this.stall.slot === pumped.stoppedAt ? { slot: this.stall.slot, passes: this.stall.passes + 1 } : { slot: pumped.stoppedAt ?? -1, passes: 1 };
      const detail = { ...fields, stopped: pumped.stopped, slot: pumped.stoppedAt, why: pumped.why, passes: this.stall.passes };
      // said at once, then every SCAN_STALL_ALERT_AFTER passes: waiting cures neither of these two
      const loud = this.stall.passes === 1 || this.stall.passes % SCAN_STALL_ALERT_AFTER === 0;
      if (pumped.unsupportedVersion) log.error("ALERT: the node refused a block as holding a transaction newer than this build reads; the scanner is stuck there until the keeper is updated", { ...detail, maxSupported: MAX_SUPPORTED_TRANSACTION_VERSION });
      else if (undecoded) {
        if (this.stall.passes === 1) this.totals.undecoded += undecoded.events.length;
        tick.skips.undecoded = undecoded.events.length;
        const said = { ...detail, undecoded: undecoded.events.length, events: undecoded.events.slice(0, SCAN_UNDECODED_LOGGED) };
        if (loud) log.error("ALERT: a pump.fun event did not decode; the scanner stores nothing of that slot and waits there until this build reads the event (an SDK update), so no coin or trade is lost", said);
        else log.warn("scanner is held at a slot with a pump.fun event that did not decode", said);
      } else if (pumped.stopped === "fork") {
        if (loud) log.error("ALERT: the next block does not follow the last block the scanner read: that block was dropped by the cluster, or the ledger was reset. Its rows are still stored; the scanner waits for the operator", detail);
        else log.warn("scanner is held: the next block does not follow the last block read", detail);
      } else if (this.stall.passes % SCAN_STALL_ALERT_AFTER === 0) log.error("ALERT: the scanner cannot get past a slot; it skips nothing and waits, so its figures are falling behind", detail);
      else if (pumped.stopped === "tip_below_cursor") log.warn("the node's newest slot is below the last slot the scanner read; nothing is read until it is past it", detail);
      else if (pumped.stopped === "no_metadata") log.warn("scanner stopped at a block with a pump.fun transaction the node returned without its metadata; it is asked for again on the next pass", detail);
      else log.warn("scanner stopped at a block the node did not serve; it is asked for again on the next pass", detail);
    } else {
      this.stall = null;
      if (pumped.stopped === "budget") log.warn("scanner used up its time budget; the rest waits for the next pass", { ...fields, budgetSecs: cfg.budgetSecs });
      else if (tick.trades > 0 || tick.coins > 0) log.info("scanned", { ...fields, stopped: pumped.stopped });
      else log.debug("scanned", { ...fields, stopped: pumped.stopped });
    }
    // events of coins and pools the scanner has no row for (created before it started): expected, so said quietly
    const skipped = tick.skips.poolTradesWithoutCoin + tick.skips.curveTradesWithoutCoin + tick.skips.eventsWithoutCoin;
    if (skipped > 0) log.debug("scanner events not stored", { ...tick.skips });
    return tick;
  }

  // ---- holders and pruning -----------------------------------------------------------------------
  /** Holders snapshots for coins that traded since their last one. Capped per pass; sends nothing. */
  async scanHolders(): Promise<ScanHoldersResult> {
    const { cfg, repo, log, connection } = this.deps;
    await this.ensureCluster();
    const r = await scanHolders({ connection, repo, log, maxCoinsPerTick: cfg.holdersMaxCoinsPerTick, deadline: this.deadline, stopping: () => this.stopping, now: this.now, paused: this.holdersPaused });
    this.totals.holdersSnapshots += r.written;
    if (r.outOfBudget) log.warn("holders snapshots used up the time budget; the rest waits for the next pass", { picked: r.picked, written: r.written, budgetSecs: cfg.budgetSecs });
    return r;
  }

  /**
   * Identity lookups for a few wallets the scanner already holds. Null, and no request, unless they are on
   * (`identityOn`). Capped per pass; a request that fails stores nothing and rests the task.
   */
  async scanIdentity(): Promise<ScanIdentityResult | null> {
    const { cfg, repo, log, identity } = this.deps;
    if (!this.identityOn || !identity) return null;
    await this.ensureCluster();
    const r = await scanIdentity({
      repo, log, fetch: identity.fetch, key: identity.key, maxRequests: cfg.identity.maxRequestsPerTick, maxCoins: cfg.identity.maxCoinsPerTick, recheckDays: cfg.identity.recheckDays,
      deadline: this.deadline, stopping: () => this.stopping, now: this.now, state: this.identityState,
    });
    this.totals.identityRequests += r.requests;
    this.totals.identityLabels += r.labels;
    if (r.outOfBudget) log.warn("identity lookups used up the time budget; the rest waits for the next pass", { due: r.due, requests: r.requests, budgetSecs: cfg.budgetSecs });
    return r;
  }

  /**
   * Funding lookups for a few wallets the scanner already holds. Null, and no request, unless they are on
   * (`fundersOn`). Capped per pass; a request that fails stores nothing and rests the task.
   */
  async scanFunders(): Promise<ScanFundersResult | null> {
    const { cfg, repo, log, identity } = this.deps;
    if (!this.fundersOn || !identity) return null;
    await this.ensureCluster();
    const r = await scanFunders({
      repo, log, fetch: identity.fetch, key: identity.key, maxRequests: cfg.funders.maxRequestsPerTick, maxCoins: cfg.funders.maxCoinsPerTick, recheckDays: cfg.funders.recheckDays,
      deadline: this.deadline, stopping: () => this.stopping, now: this.now, state: this.fundersState,
    });
    this.totals.fundersRequests += r.requests;
    this.totals.fundersStored += r.found + r.notFound;
    if (r.outOfBudget) log.warn("funding lookups used up the time budget; the rest waits for the next pass", { due: r.due, requests: r.requests, budgetSecs: cfg.budgetSecs });
    return r;
  }

  /**
   * Wallet value lookups for a few holders the scanner already has on file. Null, and no request, unless they are
   * on (`valuesOn`). Capped per pass; a request that fails stores nothing and rests the task.
   */
  async scanValues(): Promise<ScanValuesResult | null> {
    const { cfg, repo, log, identity } = this.deps;
    if (!this.valuesOn || !identity) return null;
    await this.ensureCluster();
    const r = await scanValues({
      repo, log, fetch: identity.fetch, key: identity.key, maxRequests: cfg.values.maxRequestsPerTick, maxCoins: cfg.values.maxCoinsPerTick, recheckHours: cfg.values.recheckHours,
      deadline: this.deadline, stopping: () => this.stopping, now: this.now, state: this.valuesState,
    });
    this.totals.valuesRequests += r.requests;
    this.totals.valuesStored += r.found + r.notFound;
    if (r.outOfBudget) log.warn("wallet value lookups used up the time budget; the rest waits for the next pass", { due: r.due, requests: r.requests, budgetSecs: cfg.budgetSecs });
    return r;
  }

  /**
   * The SOL/USD price: one read of Pyth's two price feed accounts, and the wrapped SOL row of `scan_quote_prices`
   * when the newest valid read is newer than it. Null, and no read, unless it is on (`priceOn`). A pass that ends
   * with no price the site can print is said at once, and as an ALERT every SCAN_STALL_ALERT_AFTER passes in a row:
   * until a price comes, the site prints market caps in SOL.
   */
  async scanPrice(): Promise<ScanPriceResult | null> {
    const { repo, log, connection, cluster } = this.deps;
    if (!this.priceOn) return null;
    await this.ensureCluster();
    const r = await scanPrice({ connection, repo, cluster, now: this.now });
    this.totals.priceReads += r.reads;
    this.totals.priceRefused += r.refused.length;
    if (r.saved) this.totals.priceSaved += 1;
    // nowhere to write: nothing was read, so nothing is said either
    if (r.reads === 0) return r;
    this.priceRefused = r.refused.map((x) => x.why);
    if (r.kept && (this.pricePublishedAt === null || r.kept.publishTime > this.pricePublishedAt)) this.pricePublishedAt = r.kept.publishTime;
    const fields = { account: r.kept?.account ?? null, publishTime: r.kept ? new Date(r.kept.publishTime * 1000).toISOString() : null, saved: r.saved, refused: r.refused };
    if (r.fresh) {
      if (this.priceMissed > 0) log.info("the SOL/USD price is back", { ...fields, missedPasses: this.priceMissed });
      else log.debug(r.saved ? "SOL/USD price stored" : "SOL/USD price read; the stored one is as new", fields);
      this.priceMissed = 0;
      return r;
    }
    this.priceMissed += 1;
    const said = { ...fields, missedPasses: this.priceMissed, maxAgeSecs: PYTH_PRICE_MAX_AGE_SECS };
    if (this.priceMissed % SCAN_STALL_ALERT_AFTER === 0) log.error("ALERT: no SOL/USD price the site can print, pass after pass; it prints market caps in SOL until one comes. Look at Pyth's two price accounts and the scanner's node", said);
    else log.warn("no SOL/USD price the site can print in this pass: none was taken, or the newest is older than the site prints; the stored one ages out", said);
    return r;
  }

  /** Deletes one bounded batch of `scan_trades` rows past the retention period. Returns how many went. */
  async scanPrune(): Promise<number> {
    const { cfg, repo, log } = this.deps;
    if (!repo.writable) return 0;
    const before = new Date((this.now() - cfg.tradeDays * 86_400) * 1000);
    const deleted = await repo.pruneTrades(before, cfg.pruneBatch);
    this.totals.prunedTrades += deleted;
    if (deleted > 0) log.info("old scan trades pruned", { deleted, before: before.toISOString(), tradeDays: cfg.tradeDays, more: deleted >= cfg.pruneBatch });
    return deleted;
  }

  // ---- scheduling --------------------------------------------------------------------------------
  /** Runs one task and records how it went. Never throws: a failed pass is a line in the log and a field in the report. */
  async runTask(name: ScannerTask): Promise<boolean> {
    const st = this.status[name];
    const t0 = Date.now();
    st.runs++;
    st.lastStartedAt = new Date(t0).toISOString();
    try {
      await this[name]();
      st.lastOkAt = new Date().toISOString();
      st.lastError = null;
      return true;
    } catch (e) {
      st.lastError = errorMessage(e);
      this.deps.log.error("scanner task failed", { task: name, error: st.lastError });
      return false;
    } finally {
      st.lastFinishedAt = new Date().toISOString();
      st.lastDurationMs = Date.now() - t0;
    }
  }

  /** Runs until stop() is called. */
  start(): void {
    if (this.loop) return;
    const nextAt = new Map<ScannerTask, number>(SCANNER_TASKS.map((t) => [t, 0]));
    this.loop = (async () => {
      while (!this.stopping) {
        this.lastLoopAt = Date.now();
        for (const t of SCANNER_TASKS) {
          if (this.stopping) break;
          if (Date.now() < (nextAt.get(t) ?? 0)) continue;
          await this.runTask(t);
          this.lastLoopAt = Date.now();
          nextAt.set(t, Date.now() + this.deps.cfg.intervals[t] * 1000);
        }
        if (this.stopping) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = null;
      }
    })();
  }

  /** Asks the loop to stop and waits for the task in flight to finish (up to `timeoutMs`). */
  async stop(timeoutMs = 30_000): Promise<boolean> {
    this.stopping = true;
    this.wake?.();
    if (!this.loop) return true;
    const done = this.loop.then(() => true);
    const timeout = new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs).unref());
    return Promise.race([done, timeout]);
  }

  get isStopping(): boolean {
    return this.stopping;
  }

  /** For /healthz. */
  report(): ScannerReport {
    return {
      source: this.deps.source.name,
      cluster: this.deps.cluster,
      commitment: this.deps.cfg.commitment,
      identity: { on: this.identityOn, paused: pausedWord(this.identityState, this.now()) },
      funders: { on: this.fundersOn, paused: pausedWord(this.fundersState, this.now()) },
      values: { on: this.valuesOn, paused: pausedWord(this.valuesState, this.now()) },
      price: { on: this.priceOn, publishedAt: this.pricePublishedAt === null ? null : new Date(this.pricePublishedAt * 1000).toISOString(), missedPasses: this.priceMissed, refused: [...this.priceRefused] },
      cursorSlot: this.cursorSlot,
      tipSlot: this.tipSlot,
      behindSlots: this.cursorSlot !== null && this.tipSlot !== null ? Math.max(0, this.tipSlot - this.cursorSlot) : null,
      lastStop: this.lastStop,
      stalledPasses: this.stall?.passes ?? 0,
      undecodedSlot: this.undecodedSlot,
      totals: { ...this.totals },
      tasks: this.status,
    };
  }
}
