// Holder rewards off chain: how one epoch is cut (fee epochs and dev-token
// epochs), F2's loyalty weights, the sampling schedule, and the published
// files from which anyone can recompute an epoch's merkle root.
// Pure: no database, and no network except one optional read in
// `verifyEpochFile` (a `resets` marker is confirmed on the caller's own
// connection). Used by the keeper and by verifiers.
//
// The epoch-file types live in `epoch-file.ts` (one settled shape for the
// planner, the verifier and the keeper). `early.ts` and this file import each
// other; neither uses the other while loading.
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { keccak_256 } from "@noble/hashes/sha3";
import { Buffer } from "buffer";
import { type Connection, PublicKey } from "@solana/web3.js";
import { DEV_MIN_LEAF_DIVISOR, MAX_DEV_LEAVES, MAX_SUPPORTED_TRANSACTION_VERSION, MAX_EPOCH_BUCKET_BPS, MAX_REWARD_LEAVES, MAX_SNIPER_WINDOW_SLOTS, SAMPLES_PER_PERIOD } from "./constants.js";
import { computeEarlyWeights, type CountedBuys } from "./early.js";
import { OWNER_EXCLUSION_REASONS, isOnCurveAddress } from "./holders.js";
import { epochFileVersion, type EpochFilePrevious, type EpochFile, type EpochFileEarly, type EpochFileSample } from "./epoch-file.js";
import { parseVaultEvents } from "./events.js";
import { epochAddress, type EpochAsset } from "./state.js";
import { buildRewardTree, fromHex, nodeHash, toHex } from "./merkle.js";

const enc = new TextEncoder();
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function u64le(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

// ---- sampling periods (F2) ---------------------------------------------------------
/** Seed of a sampling period, derived so a restored database can always reveal: HMAC-SHA256(master, "bop-sample-seed" || vault || index u64 LE). */
export function deriveSampleSeed(masterSecret: Uint8Array, vault: PublicKey, index: bigint): Uint8Array {
  return hmac(sha256, masterSecret, concat(enc.encode("bop-sample-seed"), vault.toBytes(), u64le(index)));
}
/** What `commit_samples` stores: keccak256(seed || vault || index u64 LE). `index` is the vault's `samplePeriodIndex + 1` when committing. */
export function sampleCommitment(seed: Uint8Array, vault: PublicKey, index: bigint): Uint8Array {
  return keccak_256(concat(seed, vault.toBytes(), u64le(index)));
}
/**
 * The slots a period is sampled at: one per stratum, at an offset only the
 * seed determines. target_i = start + i * stratum + (u64 LE of keccak(seed || i)[0..8] mod stratum).
 */
export function sampleTargetSlots(seed: Uint8Array, startSlot: bigint, periodSlots: bigint, samples: number = SAMPLES_PER_PERIOD): bigint[] {
  const m = BigInt(Math.max(1, Math.min(samples, Number(periodSlots))));
  const stratum = periodSlots / m;
  const out: bigint[] = [];
  for (let i = 0; i < Number(m); i++) {
    const h = keccak_256(concat(seed, new Uint8Array([i])));
    const r = new DataView(h.buffer, h.byteOffset, 8).getBigUint64(0, true);
    out.push(startSlot + BigInt(i) * stratum + (stratum > 0n ? r % stratum : 0n));
  }
  return out;
}

// ---- sample files ----------------------------------------------------------------------
/** A sample: eligible wallets and their balances at one slot. The file is 40-byte records (wallet, balance u64 LE) sorted by wallet bytes. */
export function encodeSampleFile(balances: ReadonlyMap<string, bigint>): Uint8Array {
  const rows = [...balances.entries()].filter(([, b]) => b > 0n).map(([w, b]) => ({ key: new PublicKey(w).toBytes(), b }));
  rows.sort((x, y) => {
    for (let i = 0; i < 32; i++) if (x.key[i] !== y.key[i]) return x.key[i]! - y.key[i]!;
    return 0;
  });
  const out = new Uint8Array(rows.length * 40);
  rows.forEach((r, i) => {
    out.set(r.key, i * 40);
    out.set(u64le(r.b), i * 40 + 32);
  });
  return out;
}
export function decodeSampleFile(body: Uint8Array): Map<string, bigint> {
  if (body.length % 40 !== 0) throw new Error("a sample file is a whole number of 40-byte records");
  const out = new Map<string, bigint>();
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  for (let o = 0; o < body.length; o += 40) out.set(new PublicKey(body.subarray(o, o + 32)).toBase58(), view.getBigUint64(o + 32, true));
  return out;
}
/** Merkle root over keccak256(0x00 || record) in file order, built like the reward tree. 32 zero bytes for an empty file. */
export function sampleFileRoot(body: Uint8Array): Uint8Array {
  if (body.length % 40 !== 0) throw new Error("a sample file is a whole number of 40-byte records");
  let level: Uint8Array[] = [];
  for (let o = 0; o < body.length; o += 40) level.push(keccak_256(concat(new Uint8Array([0]), body.subarray(o, o + 40))));
  if (level.length === 0) return new Uint8Array(32);
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
  }
  return level[0]!;
}

// ---- weights (F2) -----------------------------------------------------------------------
export interface HolderWeight {
  /** Average balance over the window's samples (rounded down). */
  avg: bigint;
  /** Smallest balance over the lookback's samples: what the wallet held without a break. */
  floor: bigint;
  /** avg x 10000 + floor x boost bps. */
  weight: bigint;
}
/**
 * F2: weight = average sampled balance + boost x the smallest balance held
 * through the lookback. `lookback` must contain every sample of `window`, so
 * floor <= avg and nobody weighs more than (1 + boost) x their average.
 * With one sample and no boost this is the plain balance (one-snapshot rewards).
 */
export function computeLoyaltyWeights(window: readonly ReadonlyMap<string, bigint>[], lookback: readonly ReadonlyMap<string, bigint>[], boostBps: number): Map<string, HolderWeight> {
  if (window.length === 0) throw new Error("a window with no samples cannot be weighted");
  if (!Number.isInteger(boostBps) || boostBps < 0 || boostBps > 10_000) throw new Error("boost must be 0 to 10000 bps");
  const sums = new Map<string, bigint>();
  for (const s of window) for (const [w, b] of s) if (b > 0n) sums.set(w, (sums.get(w) ?? 0n) + b);
  const out = new Map<string, HolderWeight>();
  const n = BigInt(window.length);
  for (const [w, sum] of sums) {
    const avg = sum / n;
    let floor: bigint | null = null;
    for (const s of lookback) {
      const b = s.get(w) ?? 0n;
      if (floor === null || b < floor) floor = b;
      if (floor === 0n) break;
    }
    const f = floor !== null && floor < avg ? floor : floor === null ? 0n : avg;
    const weight = avg * 10_000n + f * BigInt(boostBps);
    if (weight > 0n) out.set(w, { avg, floor: f, weight });
  }
  return out;
}

// ---- cutting a fee epoch ---------------------------------------------------------------------
export interface EpochPlanInput {
  /** The vault's unassigned holder bucket (rewards_amount) right now, in quote units. */
  bucket: bigint;
  /** Eligible holders and their weights (balances for one-snapshot rewards, loyalty weights otherwise). */
  balances: ReadonlyMap<string, bigint>;
  /** Lamports earned in earlier epochs that were too small to pay yet. */
  accruals: ReadonlyMap<string, bigint>;
  /** Smallest leaf the program pays (the epoch's min_leaf_amount: the rent-exempt minimum for SOL). */
  minLeaf: bigint;
  /** Share of the bucket one epoch may reserve; the program's cap is 5000. */
  maxEpochBps?: bigint;
  maxLeaves?: number;
}
export interface PlannedLeaf {
  index: number;
  holder: string;
  amount: bigint;
}
export interface EpochPlan {
  leaves: PlannedLeaf[];
  /** Sum of the leaves: the epoch's total_amount. */
  total: bigint;
  /** What every holder is still owed after this epoch (holders at zero are left out). */
  accrualsAfter: Map<string, bigint>;
  /** New money shared out in this plan. */
  distributed: bigint;
  /** Accruals dropped because their holder no longer holds the coin; that money is shared out again. */
  forfeited: bigint;
  /** True when stored accruals exceeded the bucket and were discarded (the database did not match the chain). */
  accrualsReset: boolean;
}

/**
 * Cuts one epoch.
 *  1. Accruals of wallets that no longer hold are forfeited back to the pot.
 *  2. The bucket minus what is already owed is shared pro rata by balance,
 *     each share rounded down (the remainder stays in the bucket).
 *  3. Holders owed at least `minLeaf` get a leaf. When their sum is
 *     above the epoch cap, each is paid the same fraction of what they are
 *     owed and keeps the rest accrued (a payment that would fall below the
 *     minimum is skipped for this epoch).
 *  4. Everyone else keeps accruing until they cross the minimum.
 * Deterministic: the same inputs give the same leaves in the same order.
 */
export function planEpoch(input: EpochPlanInput): EpochPlan {
  const { bucket, balances, minLeaf } = input;
  if (bucket < 0n || minLeaf <= 0n) throw new Error("bad plan input");
  const capBps = input.maxEpochBps ?? MAX_EPOCH_BUCKET_BPS;
  if (capBps <= 0n || capBps > MAX_EPOCH_BUCKET_BPS) throw new Error(`epoch cap must be 1 to ${MAX_EPOCH_BUCKET_BPS} bps`);
  const maxLeaves = Math.min(input.maxLeaves ?? MAX_REWARD_LEAVES, MAX_REWARD_LEAVES);

  let forfeited = 0n;
  let owedBefore = 0n;
  const owed = new Map<string, bigint>();
  for (const [holder, amount] of input.accruals) {
    if (amount <= 0n) continue;
    if ((balances.get(holder) ?? 0n) > 0n) {
      owed.set(holder, amount);
      owedBefore += amount;
    } else forfeited += amount;
  }
  let accrualsReset = false;
  if (owedBefore > bucket) {
    owed.clear();
    owedBefore = 0n;
    forfeited = 0n;
    accrualsReset = true;
  }

  let totalBalance = 0n;
  for (const b of balances.values()) if (b > 0n) totalBalance += b;
  const fresh = bucket - owedBefore;
  let distributed = 0n;
  if (totalBalance > 0n && fresh > 0n) {
    for (const [holder, bal] of balances) {
      if (bal <= 0n) continue;
      const share = (fresh * bal) / totalBalance;
      if (share === 0n) continue;
      owed.set(holder, (owed.get(holder) ?? 0n) + share);
      distributed += share;
    }
  }

  const cap = (bucket * capBps) / 10_000n;
  // Largest first only decides who is considered when there are more payable holders than leaves.
  const payable = [...owed.entries()]
    .filter(([, v]) => v >= minLeaf)
    .sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) : a[1] > b[1] ? -1 : 1))
    .slice(0, maxLeaves);
  let payableSum = 0n;
  for (const [, v] of payable) payableSum += v;
  const leaves: PlannedLeaf[] = [];
  let total = 0n;
  for (const [holder, amount] of payable) {
    // Everything fits: pay in full. Otherwise everyone gets the same fraction of
    // what they are owed, so a large holder cannot use up the cap and starve the
    // small ones. Since all that is owed sits in the bucket and the cap is half
    // of it, that fraction is never much below one half.
    const pay = payableSum <= cap ? amount : (amount * cap) / payableSum;
    if (pay < minLeaf) continue;
    leaves.push({ index: leaves.length, holder, amount: pay });
    total += pay;
    if (pay === amount) owed.delete(holder);
    else owed.set(holder, amount - pay);
  }
  for (const [h, v] of owed) if (v <= 0n) owed.delete(h);
  return { leaves, total, accrualsAfter: owed, distributed, forfeited, accrualsReset };
}


// ---- cutting a dev-token epoch (F5) --------------------------------------------------------------
export interface DevEpochPlan {
  leaves: PlannedLeaf[];
  /** Always the whole tranche when there is at least one leaf. */
  total: bigint;
  /** max(total / 10000, 1): the epoch's min_leaf_amount. */
  minLeaf: bigint;
  /** Wallets whose share fell under the minimum leaf; their weight went to the others. */
  dropped: number;
}
/**
 * Hands out a whole tranche of dev tokens by weight with no dust leaves:
 * shares under one ten-thousandth of the tranche are dropped and their weight
 * redistributed until none is left, then the rounding remainder goes one unit
 * each to the largest remainders (ties by wallet address ascending).
 * Leaves are ordered by amount descending, then address. At most 10000 leaves.
 */
export function planDevShares(total: bigint, weights: ReadonlyMap<string, bigint>): DevEpochPlan {
  if (total <= 0n) throw new Error("nothing to hand out");
  const minLeaf = total / DEV_MIN_LEAF_DIVISOR > 1n ? total / DEV_MIN_LEAF_DIVISOR : 1n;
  let live = [...weights.entries()].filter(([, w]) => w > 0n);
  let dropped = 0;
  for (;;) {
    const sum = live.reduce((n, [, w]) => n + w, 0n);
    if (sum === 0n) return { leaves: [], total: 0n, minLeaf, dropped };
    const keep = live.filter(([, w]) => (total * w) / sum >= minLeaf);
    if (keep.length === live.length) break;
    dropped += live.length - keep.length;
    live = keep;
  }
  if (live.length > MAX_DEV_LEAVES) throw new Error(`more than ${MAX_DEV_LEAVES} wallets qualify for one tranche`);
  const sum = live.reduce((n, [, w]) => n + w, 0n);
  const rows = live.map(([holder, w]) => ({ holder, amount: (total * w) / sum, rem: (total * w) % sum }));
  let left = total - rows.reduce((n, r) => n + r.amount, 0n);
  const byRem = [...rows].sort((a, b) => (a.rem === b.rem ? (a.holder < b.holder ? -1 : 1) : a.rem > b.rem ? -1 : 1));
  for (const r of byRem) {
    if (left === 0n) break;
    r.amount += 1n;
    left -= 1n;
  }
  rows.sort((a, b) => (a.amount === b.amount ? (a.holder < b.holder ? -1 : 1) : a.amount > b.amount ? -1 : 1));
  return { leaves: rows.map((r, index) => ({ index, holder: r.holder, amount: r.amount })), total, minLeaf, dropped };
}

// ---- published epoch files -------------------------------------------------------------------------
/** Canonical JSON: keys sorted, no whitespace, bigint as decimal strings. The bytes whose keccak256 is the epoch's on-chain `commitment`. */
export function canonicalJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (typeof v === "bigint") return v.toString();
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, walk((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(walk(value));
}
export const epochFileCommitment = (text: string): Uint8Array => keccak_256(enc.encode(text));

export interface VerifyEpochFileOptions {
  /** Returns the bytes of a sample file (fetch `sample.path` from the keeper, or read your own copy). */
  fetchSample: (sample: EpochFileSample) => Promise<Uint8Array>;
  /**
   * The epoch account's `commitment` and `merkleRoot`, to tie the file to the
   * chain. `sniperWindowSlots` is the vault's own field: with it a file that
   * leaves the early rule out of a coin that has one (or brings one to a coin
   * that has none, or names another window) is refused.
   */
  onChain?: {
    commitment: Uint8Array;
    merkleRoot: Uint8Array;
    sniperWindowSlots?: number;
    /**
     * SR-04: `bucket_before` of the round's `RewardsEpochPosted` event (`fetchPostedBucketBefore`): the vault's
     * unassigned holder bucket just before the round was taken from it. With it a fee file that shares out a
     * larger bucket than the chain held is refused. A file that states a smaller one is accepted and noted:
     * fees booked between the keeper's plan and its post make the chain's bucket larger, and a smaller stated
     * bucket only makes the round smaller. Without it the result says so in `notChecked`.
     */
    bucketBefore?: bigint;
  };
  /**
   * Needed for a file that carries a `resets` marker: the marker is accepted
   * only when this connection confirms that its signature holds a
   * `StalledRewardsReleased` event for the file's mint. Without a connection
   * such a file is refused, never taken on trust.
   */
  connection?: Pick<Connection, "getTransaction">;
  /** The program the caller trusts. A file naming another one is refused (a `resets` marker is looked up under the file's program). */
  programId?: PublicKey;
  /**
   * Each wallet's own buys and sells after the coin's window, up to the
   * file's `early.lastSlot` (your own read of the trades, or
   * `fetchCountedBuys` per wallet). With it every `countable` is recomputed
   * exactly and a wallet left out or let in wrongly is found. Without it the
   * file is checked against itself: `countable` can then only be shown to be
   * no more than the sampled average.
   */
  countedBuys?: ReadonlyMap<string, CountedBuys>;
  /**
   * SR-02: the off-curve owners the CALLER accepts as holders (a multisig
   * vault a real team controls, say). A file may name its own
   * `offCurveAllowed`; with this option every name there that the caller did
   * not also allow is reported. Without it the file's own list is accepted
   * and nothing else: an off-curve owner outside it is always a problem.
   */
  offCurveAllowed?: ReadonlySet<string>;
  /**
   * SR-04: the chain of rounds. A version 3 fee file names the round before
   * it (`previous`). With this option the previous file is fetched and the
   * round is refused unless its opening accruals are exactly what the
   * previous one closed with. The only two exceptions are the ones the file
   * can prove: a stall release (its `resets` marker, confirmed on chain) and
   * closing accruals of wallets with a weight that add up to more than the
   * bucket (the plan itself then starts from nothing).
   *
   * `fetchFile` returns the text of that file, or null when it cannot be
   * had. `onChainCommitment` returns the commitment the previous epoch
   * account carries, or null when the account is gone (closed after expiry):
   * give it whenever you can, since without it the previous file is only as
   * good as the place it was fetched from.
   *
   * Without this option a file is checked against itself only, and the
   * result says so in `notChecked`.
   */
  previous?: {
    fetchFile: (ref: EpochFilePrevious, file: Pick<EpochFile, "mint" | "programId">) => Promise<string | null>;
    onChainCommitment?: (epochId: bigint) => Promise<Uint8Array | null>;
  };
  /**
   * The round the caller is checking: the coin, the kind and the id of the
   * epoch account whose `commitment` is in `onChain`. A file says these
   * about itself, and whoever posts a round chooses its commitment, so
   * without this option a file can call itself round 0 (which needs no
   * previous round) or name another coin. With it, a file whose mint, asset
   * or epoch id differ, or whose `epoch` is not that round's address, is
   * refused. Give it whenever the file was fetched FOR a known round.
   */
  expected?: { mint: PublicKey | string; asset: EpochAsset; epochId: bigint };
  /**
   * The oldest file version the caller accepts. A version 1 or 2 fee file
   * does not carry the chain of rounds, so it can state any opening
   * accruals. On a program that never wrote older files (mainnet), set 3:
   * an older file is then a problem. Without it an older fee file is
   * accepted and the result says in `notChecked` that the chain was not
   * checked.
   */
  minVersion?: 1 | 2 | 3;
}

const isCount = (v: unknown): v is string => typeof v === "string" && /^(0|[1-9]\d{0,38})$/.test(v);

/** Problems with a version 2 file's `early` block, checked against the file's own samples. */
function earlyBlockProblems(e: EpochFileEarly, newestSampleSlot: bigint | null): string[] {
  const out: string[] = [];
  if (!Number.isInteger(e.windowSlots) || e.windowSlots < 1 || e.windowSlots > MAX_SNIPER_WINDOW_SLOTS) out.push(`the early window is not 1 to ${MAX_SNIPER_WINDOW_SLOTS} slots`);
  if (e.createdSlotSource !== "curve" && e.createdSlotSource !== "create-transaction") out.push("the early rule names no source for the creation slot");
  if (!isCount(e.createdSlot) || !isCount(e.lastSlot) || !isCount(e.tradesThroughSlot)) return [...out, "the early rule's slots are not numbers"];
  if (BigInt(e.createdSlot) <= 0n) out.push("the early rule has no creation slot");
  if (BigInt(e.tradesThroughSlot) < BigInt(e.lastSlot)) out.push("the trade history stops before the round's last slot: buys after it were not counted");
  if (newestSampleSlot !== null && BigInt(e.lastSlot) < newestSampleSlot) out.push("the early rule stops before the round's newest sample");
  return out;
}

/**
 * SR-04: `bucket_before` of the `RewardsEpochPosted` event that made the fee epoch account `epoch`, for
 * `verifyEpochFile`'s `onChain.bucketBefore`. The event is read from the oldest successful transaction in the
 * epoch account's history that carries it, which is the one that created the account.
 *
 * Returns null when it cannot be found: the node no longer serves that transaction, the history is longer than
 * `maxSignatures` (default 5,000: anyone can add transactions to an address), or the program that posted the round
 * is a build from before the event carried the field, or more than 200 older transactions name the address (an
 * epoch address can be worked out, and named, before its round exists). Null means "not checked", never "fine".
 */
/** Bytes of a logged `RewardsEpochPosted` that carries `bucket_before`: the 8 byte tag, then 32+32+8+32+8+4+8+8+8+32+1+1 and the field's own 8. */
const POSTED_EVENT_BYTES_WITH_BUCKET = 190;

export async function fetchPostedBucketBefore(
  connection: Pick<Connection, "getSignaturesForAddress" | "getTransaction">,
  programId: PublicKey,
  epoch: PublicKey,
  o: { maxSignatures?: number } = {},
): Promise<bigint | null> {
  const max = o.maxSignatures ?? 5_000;
  const all: { signature: string; failed: boolean }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await connection.getSignaturesForAddress(epoch, { limit: 1_000, ...(before ? { before } : {}) }, "confirmed");
    for (const s of page) all.push({ signature: s.signature, failed: s.err !== null && s.err !== undefined });
    if (page.length < 1_000) break;
    if (all.length >= max) return null;
    before = page[page.length - 1]!.signature;
  }
  // newest first from the node: the account's creation is among the oldest, so walk from the end
  for (let i = all.length - 1; i >= 0 && i >= all.length - 200; i--) {
    if (all[i]!.failed) continue;
    const tx = await connection.getTransaction(all[i]!.signature, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION });
    if (!tx || !tx.meta || tx.meta.err) continue;
    for (const e of parseVaultEvents(programId, tx.meta.logMessages ?? [])) {
      if (e.name !== "RewardsEpochPosted" || !(e.data.epoch instanceof PublicKey) || !e.data.epoch.equals(epoch)) continue;
      // An event from a build before the field existed is 8 bytes shorter, and the decoder reads the missing
      // bytes as 0. So the field counts only when the event as logged is long enough to hold it.
      const whole = (tx.meta.logMessages ?? []).some((line) => {
        if (!line.startsWith("Program data: ")) return false;
        const raw = Buffer.from(line.slice("Program data: ".length), "base64");
        return raw.length >= POSTED_EVENT_BYTES_WITH_BUCKET && raw.subarray(40, 72).equals(epoch.toBuffer());
      });
      return whole && typeof e.data.bucketBefore === "bigint" ? e.data.bucketBefore : null;
    }
  }
  return null;
}

/** True when `signature` succeeded and carries a `StalledRewardsReleased` of `programId` for `mint`. */
async function stallReleaseConfirmed(connection: Pick<Connection, "getTransaction">, programId: PublicKey, mint: string, signature: string): Promise<boolean> {
  let tx;
  try {
    tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION });
  } catch {
    return false;
  }
  if (!tx || !tx.meta || tx.meta.err) return false;
  // Anchor's parser follows the invoke stack in the logs, so only data the program itself logged decodes: a line
  // another program printed in the same transaction is not an event of ours.
  return parseVaultEvents(programId, tx.meta.logMessages ?? []).some((e) => e.name === "StalledRewardsReleased" && e.data.mint instanceof PublicKey && e.data.mint.toBase58() === mint);
}

/**
 * Recomputes an epoch from its published file: sample roots, seeds against
 * their commitments, scheduled slots, weights, shares, leaves and the merkle
 * root. Returns every mismatch found; an empty list means the file is
 * consistent with itself (and with the chain when `onChain` is given).
 *
 * Version 1 files verify as they always did. Version 2 adds two things:
 *  - `early`: the coin has the early rule. Every weight line carries
 *    `countable`, the part of the sampled average that counts, and the weight
 *    is taken from it: weight = countable x 10000 + min(floor as sampled,
 *    countable) x boost. Pass `countedBuys` to recompute `countable` itself.
 *  - `resets`: a stall release emptied the bucket since the last round, so
 *    the round starts from no accruals. Accepted only when `connection`
 *    confirms the release on chain.
 * A version this build does not know is refused, not guessed at.
 *
 * It cannot check that a sample's balances are what the chain held at that
 * slot: that needs an archive node.
 */
export async function verifyEpochFile(text: string, opts: VerifyEpochFileOptions): Promise<{ ok: boolean; problems: string[]; notChecked?: string[] }> {
  const notChecked: string[] = [];
  const problems: string[] = [];
  let f: EpochFile;
  try {
    f = JSON.parse(text) as EpochFile;
  } catch {
    return { ok: false, problems: ["the file is not JSON"] };
  }
  const version = epochFileVersion(f);
  if (version === null) return { ok: false, problems: ["the file is a version this build does not know"] };
  if (canonicalJson(f) !== text) problems.push("the file is not in canonical form");
  if (opts.minVersion !== undefined && version < opts.minVersion) problems.push(`the file is version ${version}, and nothing older than version ${opts.minVersion} is accepted here`);
  if (opts.expected) {
    const want = opts.expected;
    const wantMint = typeof want.mint === "string" ? want.mint : want.mint.toBase58();
    if (f.mint !== wantMint) problems.push(`the file is for coin ${String(f.mint)}, not for ${wantMint}`);
    if (f.asset !== want.asset) problems.push(`the file says it is a ${f.asset === 1 ? "dev-token" : "fee"} round, and the round checked is a ${want.asset === 1 ? "dev-token" : "fee"} round`);
    if (!isCount(f.epochId) || BigInt(f.epochId) !== want.epochId) problems.push(`the file says it is round ${String(f.epochId)}, and the round checked is round ${want.epochId}`);
    let program: PublicKey | null = null;
    try {
      program = opts.programId ?? new PublicKey(f.programId);
    } catch {
      problems.push("the file's program id is not an address");
    }
    if (program && f.epoch !== epochAddress(program, new PublicKey(wantMint), want.epochId, want.asset).toBase58()) problems.push("the file's epoch address is not the address of the round checked");
  }
  if (opts.onChain) {
    if (toHex(opts.onChain.commitment) !== toHex(epochFileCommitment(text))) problems.push("the on-chain commitment is not the hash of this file");
    if (toHex(opts.onChain.merkleRoot) !== f.merkleRoot) problems.push("the on-chain merkle root is not the file's root");
  }
  if (opts.programId && opts.programId.toBase58() !== f.programId) problems.push("the file is for another program");
  if (opts.onChain && f.asset === 0) {
    const chainBucket = opts.onChain.bucketBefore;
    if (chainBucket === undefined) notChecked.push("the file's bucket was not compared with the chain: the round's posted event was not given");
    else if (!isCount(f.bucket)) problems.push("the file's bucket is not a number");
    else if (BigInt(f.bucket) > chainBucket) problems.push(`the file shares out a bucket of ${f.bucket} and the chain held ${chainBucket} before the round`);
    else if (BigInt(f.bucket) < chainBucket) notChecked.push(`the file's bucket (${f.bucket}) is smaller than the chain's before the round (${chainBucket}): fees booked between the plan and the post, which only makes the round smaller`);
  }
  const early = version >= 2 && f.early ? f.early : null;
  const resets = version >= 2 && f.resets ? f.resets : [];
  if (version === 1 && (f.early !== undefined || f.resets !== undefined || f.weights.some((w) => w.countable !== undefined))) problems.push("a version 1 file carries version 2 fields");
  if (opts.onChain?.sniperWindowSlots !== undefined) {
    const want = opts.onChain.sniperWindowSlots;
    if (want > 0 && !early) problems.push("the coin has an early rule and the file does not apply it");
    else if (want === 0 && early) problems.push("the file applies an early rule the coin does not have");
    else if (early && early.windowSlots !== want) problems.push("the file's early window is not the vault's");
  }
  if (!Array.isArray(resets)) return { ok: false, problems: [...problems, "the reset marker is not a list"] };
  // SR-02: who may be a holder at all. An owner off the ed25519 curve has no private key, so money sent to it is
  // lost; it counts only when the file names it, and a version 3 file must say why every excluded owner is excluded.
  if (version < 3 && (f.excludedReasons !== undefined || f.offCurveAllowed !== undefined)) problems.push(`a version ${version} file carries version 3 fields`);
  let fileAllowed = new Set<string>();
  if (version === 3) {
    if (!Array.isArray(f.offCurveAllowed) || f.offCurveAllowed.some((a) => typeof a !== "string")) return { ok: false, problems: [...problems, "a version 3 file has no list of allowed off-curve owners"] };
    fileAllowed = new Set(f.offCurveAllowed);
    const reasons = f.excludedReasons;
    if (!reasons || typeof reasons !== "object" || Array.isArray(reasons)) return { ok: false, problems: [...problems, "a version 3 file does not say why its excluded owners are excluded"] };
    for (const o of f.excludedOwners) if (!(OWNER_EXCLUSION_REASONS as readonly string[]).includes(reasons[o] ?? "")) problems.push(`excluded owner ${o} has no reason this build knows`);
    for (const o of Object.keys(reasons)) if (!f.excludedOwners.includes(o)) problems.push(`a reason is given for ${o}, which is not an excluded owner`);
    for (const a of fileAllowed) {
      if (isOnCurveAddress(a)) problems.push(`${a} is on the allowed off-curve list and is an ordinary wallet address`);
      else if (opts.offCurveAllowed && !opts.offCurveAllowed.has(a)) problems.push(`the file counts the off-curve owner ${a} as a holder and the caller did not allow it`);
      if (f.excludedOwners.includes(a)) problems.push(`${a} is both excluded and allowed`);
    }
  }
  const notAWallet = (w: string): boolean => !fileAllowed.has(w) && !isOnCurveAddress(w);
  for (const r of resets) {
    if (!r || r.kind !== "stall_release" || typeof r.signature !== "string" || r.signature.length === 0) problems.push("the file carries a reset marker of a kind this build does not know");
    else if (!opts.connection) problems.push(`reset ${r.signature}: no connection was given, so the stall release cannot be confirmed`);
    else if (!(await stallReleaseConfirmed(opts.connection, new PublicKey(f.programId), f.mint, r.signature))) problems.push(`reset ${r.signature}: the chain holds no stall release of this coin under that signature`);
  }
  if (resets.length > 0 && f.asset === 0 && Object.keys(f.accrualsBefore).length > 0) problems.push("a round that follows a stall release starts from no accruals");
  const vault = new PublicKey(f.vault);
  for (const p of f.periods) {
    if (p.status !== "revealed") continue;
    if (!p.seed || toHex(sampleCommitment(fromHex(p.seed), vault, BigInt(p.index))) !== p.commitment) problems.push(`period ${p.index}: the seed does not match its commitment`);
  }
  const byId = new Map<string, Map<string, bigint>>();
  for (const s of f.samples) {
    const body = await opts.fetchSample(s);
    if (toHex(sampleFileRoot(body)) !== s.root) problems.push(`sample ${s.id}: the file does not match its root`);
    const balances = decodeSampleFile(body);
    if (balances.size !== s.wallets) problems.push(`sample ${s.id}: ${balances.size} wallets, the file says ${s.wallets}`);
    const min = BigInt(f.minEligibleBalance);
    for (const [w, b] of balances) {
      if (b < min) problems.push(`sample ${s.id}: ${w} is under the minimum eligible balance`);
      if (f.excludedOwners.includes(w)) problems.push(`sample ${s.id}: ${w} is an excluded owner`);
      if (notAWallet(w)) problems.push(`sample ${s.id}: ${w} is off the ed25519 curve, so no key can spend what it is paid`);
    }
    byId.set(s.id, balances);
    const m = /^p(\d+)-(\d+)$/.exec(s.id);
    if (m) {
      const p = f.periods.find((x) => x.index === m[1]);
      if (!p || p.status !== "revealed" || !p.seed) problems.push(`sample ${s.id}: its period was not revealed`);
      else if (sampleTargetSlots(fromHex(p.seed), BigInt(p.startSlot), BigInt(p.periodSlots))[Number(m[2])]?.toString() !== s.targetSlot) problems.push(`sample ${s.id}: the target slot is not the one its seed gives`);
      if (BigInt(s.slot) < BigInt(s.targetSlot)) problems.push(`sample ${s.id}: taken before its target slot`);
    }
    if (f.asset === 1 && f.windowStartSlot !== null && BigInt(s.slot) >= BigInt(f.windowStartSlot)) problems.push(`sample ${s.id}: taken after the milestone's window opened`);
  }
  const pick = (ids: string[]) => ids.map((id) => byId.get(id)).filter((x): x is Map<string, bigint> => !!x);
  const window = pick(f.window);
  const lookback = pick(f.lookback);
  if (window.length !== f.window.length || lookback.length !== f.lookback.length || window.length === 0) return { ok: false, problems: [...problems, "the window or the lookback names a sample the file does not list"] };
  if (f.window.some((id) => !f.lookback.includes(id))) problems.push("the lookback does not contain the window");
  const boost = f.loyaltyMode === 1 ? f.loyaltyBoostBps : 0;
  const sampled = computeLoyaltyWeights(window, lookback, boost);
  const listed = new Map(f.weights.map((w) => [w.wallet, w]));
  if (listed.size !== f.weights.length) problems.push("a wallet has more than one weight line");
  let plain: Map<string, bigint>;
  if (!early) {
    if (listed.size !== sampled.size) problems.push(`${sampled.size} wallets have a weight, the file lists ${listed.size}`);
    for (const [w, x] of sampled) {
      const l = listed.get(w);
      if (!l || l.avg !== x.avg.toString() || l.floor !== x.floor.toString() || l.weight !== x.weight.toString()) problems.push(`weight of ${w} differs`);
      else if (version >= 2 && l.countable !== undefined && l.countable !== l.avg) problems.push(`weight of ${w}: a countable part on a coin with no early rule`);
    }
    plain = new Map([...sampled].map(([w, x]) => [w, x.weight]));
  } else {
    const usedIds = new Set([...f.window, ...f.lookback]);
    const newest = f.samples.filter((s) => usedIds.has(s.id)).reduce<bigint | null>((n, s) => (n === null || BigInt(s.slot) > n ? BigInt(s.slot) : n), null);
    problems.push(...earlyBlockProblems(early, newest));
    plain = new Map();
    // what the file says, checked against the samples: the average as sampled, then the weight from the countable part
    for (const [w, l] of listed) {
      const x = sampled.get(w);
      if (!x) {
        problems.push(`weight of ${w} differs: the wallet is in no sample of the window`);
        continue;
      }
      if (!isCount(l.countable) || BigInt(l.countable) === 0n) {
        problems.push(`weight of ${w}: no countable part on a coin with the early rule`);
        continue;
      }
      const countable = BigInt(l.countable);
      const floor = x.floor < countable ? x.floor : countable;
      const weight = countable * 10_000n + floor * BigInt(boost);
      if (countable > x.avg) problems.push(`weight of ${w}: more coins count than the wallet held`);
      if (l.avg !== x.avg.toString() || l.floor !== floor.toString() || l.weight !== weight.toString()) problems.push(`weight of ${w} differs`);
      plain.set(w, weight);
    }
    if (opts.countedBuys) {
      const exact = computeEarlyWeights(window, lookback, boost, opts.countedBuys);
      for (const [w, x] of exact) {
        const l = listed.get(w);
        if (!l) problems.push(`${w} bought after the window and has no weight line`);
        else if (l.countable !== x.countable.toString()) problems.push(`weight of ${w}: ${x.countable} coins count by its trades, the file says ${l.countable}`);
      }
      for (const w of listed.keys()) if (!exact.has(w)) problems.push(`weight of ${w}: by its trades none of its coins count`);
    }
  }
  let leaves: PlannedLeaf[];
  const sameAmounts = (a: ReadonlyMap<string, bigint>, b: ReadonlyMap<string, bigint>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter((w) => (a.get(w) ?? 0n) !== (b.get(w) ?? 0n)).sort();
  const amounts = (r: Record<string, string>): Map<string, bigint> => new Map(Object.entries(r).map(([w, a]) => [w, BigInt(a)] as [string, bigint]).filter(([, a]) => a > 0n));
  const isAmountRecord = (r: unknown): r is Record<string, string> => !!r && typeof r === "object" && !Array.isArray(r) && Object.values(r).every(isCount);
  const before = amounts(f.accrualsBefore);
  if (f.asset === 1) leaves = planDevShares(BigInt(f.bucket), plain).leaves;
  else {
    const plan = planEpoch({ bucket: BigInt(f.bucket), balances: plain, accruals: before, minLeaf: BigInt(f.minLeaf) });
    leaves = plan.leaves;
    // SR-04: what the round closes with is part of the file, so the next round can be held to it
    if (version === 3) {
      if (!isAmountRecord(f.accrualsAfter)) problems.push("a version 3 fee file does not state its closing accruals");
      else {
        const off = sameAmounts(amounts(f.accrualsAfter), plan.accrualsAfter);
        if (off.length > 0) problems.push(`the closing accruals are not what the round leaves owed (${off.length} wallets differ, first ${off[0]})`);
      }
    }
  }
  if (version < 3 && (f.accrualsAfter !== undefined || f.previous !== undefined)) problems.push(`a version ${version} file carries version 3 fields`);
  if (version < 3 && f.asset === 0) notChecked.push(`a version ${version} file does not name the round before it, so its opening accruals were not checked against the chain of rounds`);
  if (version === 3) {
    const prev = f.previous;
    const wellFormed = prev === null || (!!prev && typeof prev === "object" && isCount(prev.epochId) && typeof prev.commitment === "string" && /^[0-9a-f]{64}$/.test(prev.commitment));
    if (prev === undefined || !wellFormed) problems.push("a version 3 file does not say which round came before it");
    else if (f.asset === 1) {
      if (prev !== null || (f.accrualsAfter !== undefined && Object.keys(f.accrualsAfter).length > 0)) problems.push("a dev-token round carries no accruals and follows no round");
    } else if (!isCount(f.epochId)) problems.push("the epoch id is not a number");
    else if (prev === null) {
      // fee epoch ids count up from 0 on chain, one per posted round: only round 0 has nothing before it
      if (BigInt(f.epochId) !== 0n) problems.push(`round ${f.epochId} names no previous round, and only a coin's first round has none`);
      else if (before.size > 0) problems.push("a coin's first round starts from no accruals");
    } else if (BigInt(prev.epochId) + 1n !== BigInt(f.epochId)) problems.push(`round ${f.epochId} names round ${prev.epochId} as the one before it`);
    else if (!opts.previous) notChecked.push("the opening accruals were not checked against the previous round's file: no way to fetch it was given");
    else {
      const prevText = await opts.previous.fetchFile(prev, f).catch(() => null);
      if (prevText === null) problems.push(`the previous round's file (round ${prev.epochId}) could not be fetched, so the opening accruals are unproven`);
      else if (toHex(epochFileCommitment(prevText)) !== prev.commitment) problems.push(`the previous round's file does not hash to the commitment this file names`);
      else {
        if (opts.previous.onChainCommitment) {
          const onChainPrev = await opts.previous.onChainCommitment(BigInt(prev.epochId)).catch(() => null);
          if (onChainPrev === null) notChecked.push(`round ${prev.epochId}'s epoch account could not be read, so its file was not tied to the chain`);
          else if (toHex(onChainPrev) !== prev.commitment) problems.push(`round ${prev.epochId} on chain does not carry the commitment this file names for it`);
        } else notChecked.push(`round ${prev.epochId}'s file was not tied to the chain: no on-chain commitment was given`);
        let p: EpochFile | null = null;
        try {
          p = JSON.parse(prevText) as EpochFile;
        } catch {
          p = null;
        }
        if (!p || epochFileVersion(p) !== 3 || !isAmountRecord(p.accrualsAfter)) problems.push(`the previous round's file states no closing accruals, so this round cannot be chained to it`);
        else if (p.mint !== f.mint || p.programId !== f.programId || p.asset !== 0 || p.epochId !== prev.epochId) problems.push("the previous round's file is not the fee round of this coin that this file names");
        else {
          const closed = amounts(p.accrualsAfter);
          const off = sameAmounts(before, closed);
          if (off.length > 0) {
            // the two starts from nothing a file can prove
            let owedToWeighted = 0n;
            for (const [w, a] of closed) if ((plain.get(w) ?? 0n) > 0n) owedToWeighted += a;
            const fromNothing = before.size === 0 && (resets.length > 0 || owedToWeighted > BigInt(f.bucket));
            if (!fromNothing) problems.push(`the opening accruals are not what round ${prev.epochId} closed with (${off.length} wallets differ, first ${off[0]})`);
          } else if (resets.length > 0 && before.size > 0) problems.push("a round that follows a stall release starts from no accruals");
        }
      }
    }
  }
  if (leaves.length !== f.leaves.length || leaves.some((l, i) => l.holder !== f.leaves[i]!.holder || l.amount.toString() !== f.leaves[i]!.amount || f.leaves[i]!.index !== i)) problems.push("the leaves are not what the weights give");
  for (const l of f.leaves) if (typeof l.holder === "string" && notAWallet(l.holder)) problems.push(`leaf ${l.index}: ${l.holder} is off the ed25519 curve, so no key can spend what it is paid`);
  if (f.leaves.length > 0) {
    const tree = buildRewardTree(new PublicKey(f.epoch), f.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: BigInt(l.amount) })));
    if (toHex(tree.root) !== f.merkleRoot) problems.push("the merkle root is not the root of the listed leaves");
  }
  return { ok: problems.length === 0, problems, ...(notChecked.length > 0 ? { notChecked } : {}) };
}
