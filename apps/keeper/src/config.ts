// Everything the keeper reads from the environment, validated once at start.
import fs from "node:fs";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";
import {
  INBOX_RESERVE_LAMPORTS,
  LATCH_FALLBACK_SECS,
  MAX_SAMPLE_PERIOD_SLOTS,
  MILESTONE_REARM_COOLDOWN_SECS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  REWARDS_CLAIM_DELAY_SECS,
  REWARDS_STALL_FLOOR_LAMPORTS,
  REWARDS_STALL_FLOOR_SEED_DIVISOR,
  SAMPLES_PER_PERIOD,
  TRIAL_COMMIT_WINDOW_SECS,
} from "@bop/sdk";
import type { Level } from "./log.js";

export interface Config {
  rpcUrl: string;
  /** Null only in DRY_RUN. */
  databaseUrl: string | null;
  /** False for no TLS; otherwise TLS, verifying the server certificate unless DATABASE_SSL_REJECT_UNAUTHORIZED=false. */
  databaseSsl: false | { rejectUnauthorized: boolean };
  programId: PublicKey;
  keeper: Keypair;
  /** Signs post_rewards_epoch. Defaults to the keeper key. */
  rewardsKey: Keypair;
  dryRun: boolean;
  port: number;
  logLevel: Level;
  intervals: { discover: number; collect: number; buyback: number; payout: number; rewards: number; index: number; claims: number; trades: number; sampling: number; milestones: number; upstream: number; early: number; holders: number; stall: number };
  /** Up to this many extra seconds, chosen at random, are added to a coin's pause between two buybacks. */
  buybackJitterSecs: number;
  /** Tolerance below the fee-adjusted spot quote; clamped to each vault's own maximum. */
  buybackSlippageBps: number;
  minCollectLamports: bigint;
  minPayoutLamports: bigint;
  minRewardsEpochLamports: bigint;
  rewardsClaimWindowSecs: number;
  /** The program's challenge delay (24 h in production; a test build uses seconds). */
  rewardsClaimDelaySecs: number;
  crankClaims: boolean;
  maxClaimsPerTick: number;
  migrateGraduated: boolean;
  priorityFeeMicroLamports: number;
  /** Extra token owners never paid holder rewards. */
  extraExcludedOwners: string[];
  /** SR-02: off-curve owners that count as holders anyway (`ALLOWED_OFFCURVE_HOLDERS`). Empty by default. */
  allowedOffCurveOwners: string[];
  /**
   * Below this the keeper logs a warning at start, for its fee wallet and for
   * the rewards key when that is another wallet (the rewards key pays the rent
   * of every reward round it posts, so a dry one posts nothing).
   */
  minKeeperBalanceLamports: bigint;
  // ---- version 2 ----
  /** Token-quote coins: the collect and payout thresholds are the coin's seed divided by this (SOL coins use the *_LAMPORTS settings). */
  tokenQuoteThresholdDivisor: bigint;
  /** The program's wait between note_completion and latch_graduation (1 h in production; a test build uses seconds). */
  latchFallbackSecs: number;
  /** F2: length of a sampling period in slots (the program allows 9000 to 432000 in production). */
  samplePeriodSlots: number;
  /** A sample taken more than this many slots after its target is marked late in the published file. */
  sampleLateSlots: number;
  /** Fewest samples a loyalty-weighted fee epoch's window may have. */
  minWindowSamples: number;
  /** HMAC key the sampling seeds are derived from. Never logged. */
  sampleMasterSecret: Uint8Array;
  /** F4 / F5: while a confirmation window is open the next reading is sent after a random delay in this range (seconds). */
  observeMinDelaySecs: number;
  observeMaxDelaySecs: number;
  /** The program's cooldown before a disarmed milestone may arm again (15 min in production). */
  rearmCooldownSecs: number;
  /** The program's collect window after a hold ends, before anyone may settle it (14 days in production; a test build uses seconds). */
  trialCommitWindowSecs: number;
  /** How often a sent transaction's status is polled (ms). */
  confirmPollMs: number;
  /** Trades indexer: most transactions read per coin, venue and tick (the rest waits for the next tick). */
  maxTradeTxPerTick: number;
  /** SR-06: most vault transactions the event index reads for one coin in one pass (`MAX_INDEX_TX_PER_TICK`). */
  maxIndexTxPerTick: number;
  /** SR-06: longest one pass of one task may run before the rest of its coins wait for the next pass (`TASK_BUDGET_SECS`). */
  taskBudgetSecs: number;
  // ---- version 3 (P0) ----
  /** P0.7: coins whose fees waiting at pump.fun are read per `index` tick, longest-unrefreshed first. 0 turns the figure off. */
  maxPendingFeeCoinsPerTick: number;
  /**
   * P0.12b: a coin of this cluster whose bonding curve the hourly upstream
   * check measures (the only way to tell whether `created_at_slot` is there).
   * Null: the first coin the keeper knows, by address.
   */
  upstreamSampleMint: PublicKey | null;
  // ---- version 3 (F3) ----
  /** `early`: windows read per tick, and the most transactions of a curve or pool a window read walks. */
  earlyLimits: { maxCoinsPerTick: number; maxSignatures: number };
  /** `holders`: coins measured per tick, and the age (seconds) past which figures are measured again without a trade. */
  holdersLimits: { maxCoinsPerTick: number; maxAgeSecs: number };
  // ---- the coin scanner (docs/SCANNER.md) ----
  /** Off unless `SCANNER_ENABLED=true`, and off when one of its settings is wrong (`scannerConfigError`). */
  scanner: ScannerConfig;
  /**
   * `SCANNER_RPC_URL`: a node of its own for the scanner inside the keeper, so
   * that its block reads do not use up the rate limit the cranks need. Null:
   * `RPC_URL`. Never logged whole (the path or query may carry an API key).
   */
  scannerRpcUrl: string | null;
  /**
   * Why the scanner is off although it was configured: a `SCANNER_*` value
   * that is out of range or misspelt. The keeper starts and runs its own tasks
   * all the same; it says this in the log. Null when the settings are right.
   */
  scannerConfigError: string | null;
  /**
   * `HELIUS_API_KEY`, for the scanner's provider lookups (identity, funding,
   * wallet value) and nothing else. Null when it is not set or none of the
   * three is switched on, and then no lookup is made. It is held apart
   * from `scanner` because that object is logged whole.
   */
  scannerIdentityKey: ApiKey | null;
}

/**
 * A provider's API key, held so that it cannot end up in a log line by
 * accident: it prints as `[set]` through JSON, a template string and Node's
 * own inspection, and the text itself comes out of `reveal()` only. The one
 * file that calls `reveal()` is `src/scanner/identity.ts`, which puts it in a
 * request header for the scanner's three lookups.
 */
export class ApiKey {
  readonly #text: string;
  constructor(text: string) {
    this.#text = text;
  }
  reveal(): string {
    return this.#text;
  }
  toJSON(): string {
    return "[set]";
  }
  toString(): string {
    return "[set]";
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "[set]";
  }
}

/**
 * The coin scanner's settings (docs/SCANNER.md section 5). It reads pump.fun's
 * own programs and writes the `scan_*` tables. There is no key in here: the
 * scanner signs nothing and sends nothing.
 */
export interface ScannerConfig {
  /** `SCANNER_ENABLED`. False by default: nothing of the scanner runs, reads or writes. */
  enabled: boolean;
  /** `SCANNER_COMMITMENT`: the level blocks are read at. `confirmed` as the keeper's other readers, or `finalized`. */
  commitment: "confirmed" | "finalized";
  /** Seconds between two passes of each scanner task. */
  intervals: { scan: number; scanHolders: number; scanIdentity: number; scanFunders: number; scanValues: number; scanPrice: number; scanPrune: number };
  /** `SCANNER_MAX_BLOCKS_PER_TICK`: most blocks one `scan` pass reads; the rest waits for the next pass. */
  maxBlocksPerTick: number;
  /** `SCANNER_BLOCK_CONCURRENCY`: blocks asked for at once. They are still stored one by one, in chain order. */
  blockConcurrency: number;
  /** `TASK_BUDGET_SECS`, the keeper's own: longest one pass of one scanner task may run. */
  budgetSecs: number;
  /** `SCANNER_HOLDERS_MAX_COINS_PER_TICK`: holders snapshots taken per `scanHolders` pass. */
  holdersMaxCoinsPerTick: number;
  /** `SCANNER_TRADE_DAYS`: `scan_trades` rows older than this many days are deleted. The totals in `scan_wallets` stay. */
  tradeDays: number;
  /** `SCANNER_PRUNE_BATCH`: most rows one `scanPrune` pass deletes. */
  pruneBatch: number;
  /** The identity lookups (docs/SCANNER.md section 8). No key in here: this object is logged whole. */
  identity: ScannerIdentityConfig;
  /** The funding lookups (docs/SCANNER.md section 9). No key in here either. */
  funders: ScannerFundersConfig;
  /** The wallet value lookups (docs/SCANNER.md section 9). No key in here either. */
  values: ScannerValuesConfig;
  /** The SOL/USD price (migration 0009). It needs no key. */
  price: ScannerPriceConfig;
}

/**
 * The scanner's identity lookups: wallets the scanner already holds are asked
 * of a provider's documented lookup, and a wallet the provider lists as a
 * "Key Opinion Leader" gets a `wallet_labels` row. Off unless
 * `SCANNER_IDENTITY_ENABLED=true` AND `HELIUS_API_KEY` is set, and only on mainnet-beta.
 */
export interface ScannerIdentityConfig {
  /** `SCANNER_IDENTITY_ENABLED`. False by default: no request is ever made. */
  enabled: boolean;
  /** `IDENTITY_RECHECK_DAYS`: a wallet is asked about at most once in this many days. */
  recheckDays: number;
  /** `SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK`: most requests one `scanIdentity` pass makes, failed ones included. */
  maxRequestsPerTick: number;
  /** `SCANNER_IDENTITY_MAX_COINS_PER_TICK`: the coins, newest holders snapshot first, whose wallets one pass looks through. */
  maxCoinsPerTick: number;
}

/**
 * The scanner's funding lookups: wallets the scanner already holds (a coin's
 * early buyers, its creator, labelled wallets that bought or hold it) are
 * asked of a provider's documented lookup who sent them their first SOL. Off
 * unless `SCANNER_FUNDERS_ENABLED=true` AND `HELIUS_API_KEY` is set, and only
 * on mainnet-beta.
 */
export interface ScannerFundersConfig {
  /** `SCANNER_FUNDERS_ENABLED`. False by default: no request is ever made. */
  enabled: boolean;
  /** `FUNDER_RECHECK_DAYS`: a wallet the provider had no funding record for is asked about again after this many days. One with a record never is. */
  recheckDays: number;
  /** `SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK`: most requests one `scanFunders` pass makes, failed ones included. */
  maxRequestsPerTick: number;
  /** `SCANNER_FUNDERS_MAX_COINS_PER_TICK`: the coins, newest holders snapshot first, whose wallets one pass looks through. */
  maxCoinsPerTick: number;
}

/**
 * The scanner's wallet value lookups: holders the scanner already has on file
 * are asked of a provider's documented balances lookup, and one figure per
 * wallet is stored (what the provider values its holdings at, in US dollars).
 * Off unless `SCANNER_VALUES_ENABLED=true` AND `HELIUS_API_KEY` is set, and
 * only on mainnet-beta.
 */
export interface ScannerValuesConfig {
  /** `SCANNER_VALUES_ENABLED`. False by default: no request is ever made. */
  enabled: boolean;
  /** `VALUE_RECHECK_HOURS`: a wallet is asked about at most once in this many hours. */
  recheckHours: number;
  /** `SCANNER_VALUES_MAX_REQUESTS_PER_TICK`: most requests one `scanValues` pass makes, failed ones included. */
  maxRequestsPerTick: number;
  /** `SCANNER_VALUES_MAX_COINS_PER_TICK`: the coins, newest holders snapshot first, whose holders one pass looks through. */
  maxCoinsPerTick: number;
}

/**
 * The scanner's SOL/USD price: Pyth's price, read from the raw bytes of its two
 * sponsored SOL/USD price feed accounts through the scanner's own node, and
 * stored in `scan_quote_prices`, so the site can print a SOL coin's market cap
 * in US dollars. Off unless `SCANNER_PRICE_ENABLED=true`, and only on
 * mainnet-beta. No key and no request to anything but the node.
 */
export interface ScannerPriceConfig {
  /** `SCANNER_PRICE_ENABLED`. False by default: the price accounts are never read. */
  enabled: boolean;
}

/** True when one of the scanner's provider lookups is switched on: the only case in which `HELIUS_API_KEY` is read. */
export const scannerWantsKey = (s: ScannerConfig): boolean => s.identity.enabled || s.funders.enabled || s.values.enabled;

/** What the scanner needs when it runs as a service of its own (`src/scanner/main.ts`): a node and the database. No key. */
export interface ScannerServiceConfig extends DbConfig {
  /** `SCANNER_RPC_URL` when it is set, `RPC_URL` otherwise. */
  rpcUrl: string;
  port: number;
  logLevel: Level;
  scanner: ScannerConfig;
  /** `HELIUS_API_KEY`, or null. Not a signing key: it opens the provider's wallet lookups (identity, funding, balances) and nothing else. */
  identityKey: ApiKey | null;
}

/**
 * F1: a token-quote coin's smallest fee round is five collect thresholds,
 * that is 5 x seed / TOKEN_QUOTE_THRESHOLD_DIVISOR. The program's stall floor
 * is seed / REWARDS_STALL_FLOOR_SEED_DIVISOR. So the divisor may not go below
 * this, or the keeper would wait for more than the floor.
 */
export const MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR = REWARDS_STALL_FLOOR_SEED_DIVISOR * 5n;

/** What `ack-upstream` needs: the database, nothing else. No key, no RPC. */
export interface DbConfig {
  databaseUrl: string;
  databaseSsl: false | { rejectUnauthorized: boolean };
}

type Env = Record<string, string | undefined>;

function need(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}
function int(env: Env, name: string, def: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[name]?.trim();
  if (!raw) return def;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number, got "${raw}"`);
  const n = Number(raw);
  if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}, got ${n}`);
  return n;
}
function big(env: Env, name: string, def: bigint, min: bigint): bigint {
  const raw = env[name]?.trim();
  if (!raw) return def;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number of lamports, got "${raw}"`);
  const n = BigInt(raw);
  if (n < min) throw new Error(`${name} must be at least ${min}`);
  return n;
}
function bool(env: Env, name: string, def: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return def;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new Error(`${name} must be true or false, got "${raw}"`);
}
function pubkey(env: Env, name: string): PublicKey {
  const v = need(env, name);
  try {
    return new PublicKey(v);
  } catch {
    throw new Error(`${name} is not a valid address`);
  }
}

/** A keypair from a file path, a JSON byte array, or a base58 secret key. The value itself is never logged. */
export function parseKeypair(value: string, name: string, readFile: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): Keypair {
  let text = value.trim();
  const fromBytes = (b: Uint8Array) => {
    if (b.length !== 64) throw new Error(`${name}: a secret key is 64 bytes, got ${b.length}`);
    return Keypair.fromSecretKey(b);
  };
  try {
    if (!text.startsWith("[") && (text.includes("/") || text.includes("\\") || text.endsWith(".json"))) text = readFile(text).trim();
    if (text.startsWith("[")) {
      const arr: unknown = JSON.parse(text);
      if (!Array.isArray(arr) || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error("not a byte array");
      return fromBytes(Uint8Array.from(arr as number[]));
    }
    return fromBytes(bs58.decode(text));
  } catch (e) {
    const why = e instanceof Error && e.message.startsWith(name) ? e.message : `${name} is not a keypair file path, a JSON byte array or a base58 secret key`;
    throw new Error(why);
  }
}

function fixedProgram(env: Env, name: string, compiled: PublicKey) {
  const v = env[name]?.trim();
  if (v && v !== compiled.toBase58()) {
    throw new Error(`${name} is ${v}, but the vault program and @bop/sdk are built for ${compiled.toBase58()}. This id cannot be changed by configuration.`);
  }
}

function rpcUrlOf(env: Env, name = "RPC_URL"): string {
  const rpcUrl = need(env, name);
  try {
    const u = new URL(rpcUrl);
    if (!["http:", "https:"].includes(u.protocol)) throw new Error();
  } catch {
    // the value is not repeated: it may carry an API key
    throw new Error(`${name} must be an http(s) URL`);
  }
  return rpcUrl;
}
/** `SCANNER_RPC_URL`, or null when it is not set. */
const scannerRpcUrlOf = (env: Env): string | null => (env.SCANNER_RPC_URL?.trim() ? rpcUrlOf(env, "SCANNER_RPC_URL") : null);
function logLevelOf(env: Env): Level {
  const level = (env.LOG_LEVEL?.trim().toLowerCase() || "info") as Level;
  if (!["debug", "info", "warn", "error"].includes(level)) throw new Error("LOG_LEVEL must be debug, info, warn or error");
  return level;
}

/**
 * `HELIUS_API_KEY`, or null when it is not set. This is the only place the
 * variable is read. A value that could not be sent as a header (a space, a
 * line break, anything outside printable ASCII) is refused without being
 * repeated.
 *
 * `wanted` false (none of `SCANNER_IDENTITY_ENABLED`, `SCANNER_FUNDERS_ENABLED`
 * and `SCANNER_VALUES_ENABLED` is true): the key has no use,
 * so it is neither checked nor held, and the answer is null. A key pasted with
 * a line break must not stop the block scanning of a service whose lookups
 * are off.
 */
export function identityKeyOf(env: Env = process.env, wanted = true): ApiKey | null {
  if (!wanted) return null;
  const raw = env.HELIUS_API_KEY?.trim();
  if (!raw) return null;
  // the value is not repeated: it is a key
  if (!/^[\x21-\x7e]{8,200}$/.test(raw)) throw new Error("HELIUS_API_KEY must be 8 to 200 printable characters with no space");
  return new ApiKey(raw);
}

/**
 * The coin scanner's settings. Every one is optional and is validated whether
 * or not the scanner is on, so a typing mistake is found before the day it is
 * switched on. This throws; the scanner's own service lets it (it has nothing
 * else to run), and the keeper's `loadConfig` turns it into a scanner that is
 * off (`keeperScannerConfig`).
 */
export function loadScannerConfig(env: Env = process.env): ScannerConfig {
  const commitment = env.SCANNER_COMMITMENT?.trim().toLowerCase() || "confirmed";
  if (commitment !== "confirmed" && commitment !== "finalized") throw new Error(`SCANNER_COMMITMENT must be confirmed or finalized, got "${commitment}"`);
  return {
    enabled: bool(env, "SCANNER_ENABLED", false),
    commitment,
    intervals: {
      scan: int(env, "SCANNER_INTERVAL_SECS", 2, 1, 86_400),
      scanHolders: int(env, "SCANNER_HOLDERS_INTERVAL_SECS", 30, 1, 86_400),
      scanIdentity: int(env, "SCANNER_IDENTITY_INTERVAL_SECS", 300, 1, 86_400),
      scanFunders: int(env, "SCANNER_FUNDERS_INTERVAL_SECS", 300, 1, 86_400),
      scanValues: int(env, "SCANNER_VALUES_INTERVAL_SECS", 300, 1, 86_400),
      // one read of two accounts a pass: 1,440 a day at 60 s, 8,640 at the floor of 10 s
      scanPrice: int(env, "SCANNER_PRICE_INTERVAL_SECS", 60, 10, 3600),
      scanPrune: int(env, "SCANNER_PRUNE_INTERVAL_SECS", 60, 1, 86_400),
    },
    maxBlocksPerTick: int(env, "SCANNER_MAX_BLOCKS_PER_TICK", 60, 1, 10_000),
    blockConcurrency: int(env, "SCANNER_BLOCK_CONCURRENCY", 4, 1, 32),
    budgetSecs: int(env, "TASK_BUDGET_SECS", 120, 1, 86_400),
    holdersMaxCoinsPerTick: int(env, "SCANNER_HOLDERS_MAX_COINS_PER_TICK", 5, 1, 1000),
    tradeDays: int(env, "SCANNER_TRADE_DAYS", 7, 1, 3650),
    pruneBatch: int(env, "SCANNER_PRUNE_BATCH", 20_000, 1, 1_000_000),
    identity: {
      enabled: bool(env, "SCANNER_IDENTITY_ENABLED", false),
      recheckDays: int(env, "IDENTITY_RECHECK_DAYS", 30, 1, 3650),
      maxRequestsPerTick: int(env, "SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK", 10, 1, 1000),
      maxCoinsPerTick: int(env, "SCANNER_IDENTITY_MAX_COINS_PER_TICK", 20, 1, 1000),
    },
    funders: {
      enabled: bool(env, "SCANNER_FUNDERS_ENABLED", false),
      recheckDays: int(env, "FUNDER_RECHECK_DAYS", 30, 1, 3650),
      maxRequestsPerTick: int(env, "SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK", 10, 1, 1000),
      maxCoinsPerTick: int(env, "SCANNER_FUNDERS_MAX_COINS_PER_TICK", 20, 1, 1000),
    },
    values: {
      enabled: bool(env, "SCANNER_VALUES_ENABLED", false),
      recheckHours: int(env, "VALUE_RECHECK_HOURS", 24, 1, 87_600),
      maxRequestsPerTick: int(env, "SCANNER_VALUES_MAX_REQUESTS_PER_TICK", 10, 1, 1000),
      maxCoinsPerTick: int(env, "SCANNER_VALUES_MAX_COINS_PER_TICK", 20, 1, 1000),
    },
    price: {
      enabled: bool(env, "SCANNER_PRICE_ENABLED", false),
    },
  };
}

/**
 * The scanner as a service of its own: `RPC_URL`, `DATABASE_URL` and the
 * `SCANNER_*` settings. It reads no keypair and asks for none, and the vault
 * program's id is not needed: the scanner never looks at a vault.
 */
export function loadScannerServiceConfig(env: Env = process.env): ScannerServiceConfig {
  fixedProgram(env, "PUMP_PROGRAM_ID", PUMP_PROGRAM_ID);
  fixedProgram(env, "PUMP_AMM_PROGRAM_ID", PUMP_AMM_PROGRAM_ID);
  const scanner = loadScannerConfig(env);
  return { ...loadDbConfig(env), rpcUrl: scannerRpcUrlOf(env) ?? rpcUrlOf(env), port: int(env, "PORT", 8080, 0, 65535), logLevel: logLevelOf(env), scanner, identityKey: identityKeyOf(env, scannerWantsKey(scanner)) };
}

/**
 * The scanner's settings as the keeper takes them. A wrong `SCANNER_*` value
 * must never keep the keeper from starting: reward rounds and stall releases
 * would stop for a typing mistake in a part that is off by default. The
 * scanner is switched off instead, with its defaults, and the reason is kept
 * for the log.
 */
function keeperScannerConfig(env: Env): Pick<Config, "scanner" | "scannerRpcUrl" | "scannerConfigError" | "scannerIdentityKey"> {
  try {
    const scanner = loadScannerConfig(env);
    return { scanner, scannerRpcUrl: scannerRpcUrlOf(env), scannerConfigError: null, scannerIdentityKey: identityKeyOf(env, scannerWantsKey(scanner)) };
  } catch (e) {
    return { scanner: { ...loadScannerConfig({}), enabled: false }, scannerRpcUrl: null, scannerConfigError: e instanceof Error ? e.message : String(e), scannerIdentityKey: null };
  }
}

export function loadConfig(env: Env = process.env): Config {
  const dryRun = bool(env, "DRY_RUN", false);
  const rpcUrl = rpcUrlOf(env);
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  if (!databaseUrl && !dryRun) throw new Error("DATABASE_URL is required (it may be left out only with DRY_RUN=true)");
  fixedProgram(env, "PUMP_PROGRAM_ID", PUMP_PROGRAM_ID);
  fixedProgram(env, "PUMP_AMM_PROGRAM_ID", PUMP_AMM_PROGRAM_ID);
  fixedProgram(env, "PUMP_FEE_PROGRAM_ID", PUMP_FEE_PROGRAM_ID);
  const keeper = parseKeypair(need(env, "KEEPER_KEYPAIR"), "KEEPER_KEYPAIR");
  const rewardsKey = env.REWARDS_KEYPAIR?.trim() ? parseKeypair(env.REWARDS_KEYPAIR, "REWARDS_KEYPAIR") : keeper;
  const level = logLevelOf(env);
  // "The master secret lives with the rewards key": derived from it unless one is configured.
  const secretText = env.SAMPLE_MASTER_SECRET?.trim();
  if (secretText && secretText.length < 32) throw new Error("SAMPLE_MASTER_SECRET must be at least 32 characters");
  const sampleMasterSecret = Uint8Array.from(createHash("sha256").update(secretText ? `bop-sample-master:${secretText}` : Buffer.concat([Buffer.from("bop-sample-master-key:"), Buffer.from(rewardsKey.secretKey)])).digest());
  const observeMin = int(env, "OBSERVE_MIN_DELAY_SECS", 40, 0, 3600);
  const observeMax = int(env, "OBSERVE_MAX_DELAY_SECS", 80, 0, 3600);
  if (observeMax < observeMin) throw new Error("OBSERVE_MAX_DELAY_SECS must not be below OBSERVE_MIN_DELAY_SECS");
  // F1, the stall rule: a creator may switch on "rewards not posted for N days
  // go to buy and burn", and its clock runs once the holder bucket reaches the
  // program's floor. A keeper that waits for MORE than the floor before it
  // posts a round would let that clock run while it sits on its hands, and
  // anyone could then take the holders' money to the burn. So these two
  // settings may never put the keeper's own threshold above the floor.
  const minRewardsEpochLamports = big(env, "MIN_REWARDS_EPOCH_LAMPORTS", 50_000_000n, INBOX_RESERVE_LAMPORTS);
  if (minRewardsEpochLamports > REWARDS_STALL_FLOOR_LAMPORTS) {
    throw new Error(`MIN_REWARDS_EPOCH_LAMPORTS must not be above ${REWARDS_STALL_FLOOR_LAMPORTS} (the program's stall floor for SOL coins): a keeper that waits for more could be raced by the stall release`);
  }
  const tokenQuoteThresholdDivisor = big(env, "TOKEN_QUOTE_THRESHOLD_DIVISOR", 3_000n, 1n);
  if (tokenQuoteThresholdDivisor < MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR) {
    throw new Error(`TOKEN_QUOTE_THRESHOLD_DIVISOR must be at least ${MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR}: below it the keeper's smallest fee round on a token-quote coin is above the program's stall floor (seed / ${REWARDS_STALL_FLOOR_SEED_DIVISOR})`);
  }
  const extra = (env.EXCLUDED_HOLDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const e of extra) {
    try {
      new PublicKey(e);
    } catch {
      throw new Error(`EXCLUDED_HOLDERS contains an invalid address: ${e}`);
    }
  }
  // SR-02: owners off the ed25519 curve (no private key can exist) are never holders, unless named here.
  // The usual reason is a multisig vault that a real team controls and can sign for.
  const allowedOffCurve = (env.ALLOWED_OFFCURVE_HOLDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const a of allowedOffCurve) {
    let key: PublicKey;
    try {
      key = new PublicKey(a);
    } catch {
      throw new Error(`ALLOWED_OFFCURVE_HOLDERS contains an invalid address: ${a}`);
    }
    if (PublicKey.isOnCurve(key.toBytes())) throw new Error(`ALLOWED_OFFCURVE_HOLDERS names ${a}, which is an ordinary wallet address and needs no allowance`);
    if (extra.includes(a)) throw new Error(`${a} is in both EXCLUDED_HOLDERS and ALLOWED_OFFCURVE_HOLDERS`);
  }
  return {
    rpcUrl,
    databaseUrl,
    databaseSsl: bool(env, "DATABASE_SSL", false) ? { rejectUnauthorized: bool(env, "DATABASE_SSL_REJECT_UNAUTHORIZED", true) } : false,
    programId: pubkey(env, "BOP_VAULT_PROGRAM_ID"),
    keeper,
    rewardsKey,
    dryRun,
    port: int(env, "PORT", 8080, 0, 65535),
    logLevel: level,
    intervals: {
      discover: int(env, "DISCOVER_INTERVAL_SECS", 60, 1),
      collect: int(env, "COLLECT_INTERVAL_SECS", 120, 1),
      buyback: int(env, "BUYBACK_INTERVAL_SECS", 20, 1),
      payout: int(env, "PAYOUT_INTERVAL_SECS", 600, 1),
      rewards: int(env, "REWARDS_INTERVAL_SECS", 3600, 1),
      index: int(env, "INDEX_INTERVAL_SECS", 15, 1),
      claims: int(env, "CLAIMS_INTERVAL_SECS", 300, 1),
      trades: int(env, "TRADES_INTERVAL_SECS", 10, 1),
      sampling: int(env, "SAMPLING_INTERVAL_SECS", 20, 1),
      milestones: int(env, "MILESTONES_INTERVAL_SECS", 15, 1),
      upstream: int(env, "UPSTREAM_INTERVAL_SECS", 3600, 1),
      early: int(env, "EARLY_INTERVAL_SECS", 30, 1),
      holders: int(env, "HOLDERS_INTERVAL_SECS", 120, 1),
      stall: int(env, "STALL_INTERVAL_SECS", 3600, 1),
    },
    buybackJitterSecs: int(env, "BUYBACK_JITTER_SECS", 45, 0, 86_400),
    buybackSlippageBps: int(env, "BUYBACK_SLIPPAGE_BPS", 100, 1, 1000),
    minCollectLamports: big(env, "MIN_COLLECT_LAMPORTS", 5_000_000n, 1n),
    // a payout below the rent-exempt minimum cannot land on an empty wallet
    minPayoutLamports: big(env, "MIN_PAYOUT_LAMPORTS", 10_000_000n, INBOX_RESERVE_LAMPORTS),
    minRewardsEpochLamports,
    rewardsClaimWindowSecs: int(env, "REWARDS_CLAIM_WINDOW_SECS", 7 * 24 * 60 * 60, 1, 365 * 24 * 60 * 60),
    rewardsClaimDelaySecs: int(env, "REWARDS_CLAIM_DELAY_SECS", REWARDS_CLAIM_DELAY_SECS, 1),
    crankClaims: bool(env, "CRANK_CLAIMS", true),
    maxClaimsPerTick: int(env, "MAX_CLAIMS_PER_TICK", 25, 1, 1000),
    migrateGraduated: bool(env, "MIGRATE_GRADUATED", true),
    priorityFeeMicroLamports: int(env, "PRIORITY_FEE_MICROLAMPORTS", 0, 0),
    extraExcludedOwners: extra,
    allowedOffCurveOwners: allowedOffCurve,
    minKeeperBalanceLamports: big(env, "MIN_KEEPER_BALANCE_LAMPORTS", 50_000_000n, 0n),
    tokenQuoteThresholdDivisor,
    latchFallbackSecs: int(env, "LATCH_FALLBACK_SECS", LATCH_FALLBACK_SECS, 1),
    samplePeriodSlots: int(env, "SAMPLE_PERIOD_SLOTS", 54_000, SAMPLES_PER_PERIOD, MAX_SAMPLE_PERIOD_SLOTS),
    sampleLateSlots: int(env, "SAMPLE_LATE_SLOTS", 150, 1),
    minWindowSamples: int(env, "MIN_WINDOW_SAMPLES", SAMPLES_PER_PERIOD, 1, 10_000),
    sampleMasterSecret,
    observeMinDelaySecs: observeMin,
    observeMaxDelaySecs: observeMax,
    rearmCooldownSecs: int(env, "REARM_COOLDOWN_SECS", MILESTONE_REARM_COOLDOWN_SECS, 0),
    trialCommitWindowSecs: int(env, "TRIAL_COMMIT_WINDOW_SECS", TRIAL_COMMIT_WINDOW_SECS, 1),
    confirmPollMs: int(env, "CONFIRM_POLL_MS", 400, 50, 10_000),
    maxTradeTxPerTick: int(env, "MAX_TRADE_TX_PER_TICK", 500, 1, 100_000),
    maxIndexTxPerTick: int(env, "MAX_INDEX_TX_PER_TICK", 500, 1, 100_000),
    taskBudgetSecs: int(env, "TASK_BUDGET_SECS", 120, 1, 86_400),
    maxPendingFeeCoinsPerTick: int(env, "MAX_PENDING_FEE_COINS_PER_TICK", 100, 0, 10_000),
    upstreamSampleMint: env.UPSTREAM_SAMPLE_MINT?.trim() ? pubkey(env, "UPSTREAM_SAMPLE_MINT") : null,
    earlyLimits: { maxCoinsPerTick: int(env, "EARLY_MAX_COINS_PER_TICK", 5, 1), maxSignatures: int(env, "EARLY_MAX_SIGNATURES", 20_000, 1000) },
    holdersLimits: { maxCoinsPerTick: int(env, "HOLDERS_MAX_COINS_PER_TICK", 20, 1), maxAgeSecs: int(env, "HOLDERS_MAX_AGE_SECS", 3600, 1) },
    ...keeperScannerConfig(env),
  };
}

/**
 * The database alone, for `ack-upstream`: that CLI reads no key, talks to no
 * cluster and needs neither `RPC_URL` nor a program id.
 */
export function loadDbConfig(env: Env = process.env): DbConfig {
  return {
    databaseUrl: need(env, "DATABASE_URL"),
    databaseSsl: bool(env, "DATABASE_SSL", false) ? { rejectUnauthorized: bool(env, "DATABASE_SSL_REJECT_UNAUTHORIZED", true) } : false,
  };
}

/** The host of a URL that was validated earlier. Only the host is ever logged: the path or query may carry an API key. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "?";
  }
}

/** What may be logged about the configuration: no secret material. */
export function describeConfig(c: Config): Record<string, unknown> {
  const rpcHost = hostOf(c.rpcUrl);
  return {
    rpcHost,
    database: c.databaseUrl ? "configured" : "none",
    programId: c.programId.toBase58(),
    keeper: c.keeper.publicKey.toBase58(),
    rewardsKey: c.rewardsKey.publicKey.toBase58(),
    dryRun: c.dryRun,
    port: c.port,
    intervals: c.intervals,
    buybackJitterSecs: c.buybackJitterSecs,
    buybackSlippageBps: c.buybackSlippageBps,
    minCollectLamports: c.minCollectLamports.toString(),
    minPayoutLamports: c.minPayoutLamports.toString(),
    minRewardsEpochLamports: c.minRewardsEpochLamports.toString(),
    rewardsClaimWindowSecs: c.rewardsClaimWindowSecs,
    rewardsClaimDelaySecs: c.rewardsClaimDelaySecs,
    crankClaims: c.crankClaims,
    migrateGraduated: c.migrateGraduated,
    tokenQuoteThresholdDivisor: c.tokenQuoteThresholdDivisor.toString(),
    samplePeriodSlots: c.samplePeriodSlots,
    minWindowSamples: c.minWindowSamples,
    observeDelaySecs: [c.observeMinDelaySecs, c.observeMaxDelaySecs],
    maxPendingFeeCoinsPerTick: c.maxPendingFeeCoinsPerTick,
    upstreamSampleMint: c.upstreamSampleMint?.toBase58() ?? null,
    // the identity key is said as set or not set, never as its text
    scanner: c.scannerConfigError ? { enabled: false, configError: c.scannerConfigError } : c.scanner.enabled ? { ...c.scanner, ...(c.scannerRpcUrl ? { rpcHost: hostOf(c.scannerRpcUrl) } : {}), ...(scannerWantsKey(c.scanner) ? { identityKey: c.scannerIdentityKey ? "set" : "not set" } : {}) } : { enabled: false },
  };
}
