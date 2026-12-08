// The coin scanner's safety score (docs/SCANNER.md; the owner's decision of
// 2026-12-09): 100 minus the points of each on-chain check below that fires,
// never under 0, and low under 50. It counts on-chain facts. It is not advice,
// and the site prints that beside it.
//
// Pure: no network, no clock, no database. The caller reads one coin's facts
// (its holders snapshot, its early first buys, its creation) and decides "not
// scored yet" BEFORE calling: a score needs a holders snapshot with an early
// list (the keeper writes one only after one source read the coin's first 10
// slots whole), the creation's place in its block, and a supply above 0.
// Points only subtract, so a check left out would raise the number: a partial
// score is never made.
//
// Every share is of S, the supply in the snapshot, compared as exact
// integers: never a float. Each check's figure carries what its reason
// prints: shares in basis points, rounded down, and counts of wallets,
// groups and coins. The points and every threshold are in SAFETY_CHECKS, the
// one table the site's rule lines are written from.
//
// Each check is a fact anyone can check on chain, with the points it takes.
// None says who is behind a wallet or what anyone meant: a wallet is a
// wallet, not a person.
//
// Program wallets never count as anyone's holding, and their buys count in no
// check: pump.fun's Mayhem Mode agent (MAYHEM_AGENT), and for a coin launched
// on this platform the vault's inbox, which is pump.fun's recorded creator of
// the coin and the owner of its locked dev buy.

// ---- the program wallets -----------------------------------------------------------------------
/**
 * pump.fun's Mayhem Mode agent wallet, from pump.fun's Mayhem Mode page: it
 * receives a Mayhem coin's extra 1,000,000,000 coins, trades for 24 hours,
 * then burns what it did not sell. pump.fun runs it, so what it holds is no
 * one's holding, and none of its buys counts in a check.
 */
export const MAYHEM_AGENT = "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s";

// ---- the table ---------------------------------------------------------------------------------
/** The checks, in the order they are listed, added up and tie-broken. */
export const SAFETY_CHECK_IDS = ["creatorHolds", "earlyHold", "otherHolders", "creatorTx", "rightBehind", "sharedTx", "onePayer", "otherCoins"] as const;
export type SafetyCheckId = (typeof SAFETY_CHECK_IDS)[number];

/** The most a score can be: every check took 0 points. */
export const SAFETY_MAX = 100;
/** A score under this is low. */
export const SAFETY_LOW_BELOW = 50;
/**
 * Early buys are first buys in the creation slot and the 9 slots after it
 * (`scan_wallets.first_buy_offset` 0 to 9): the window of `scan_holders.early`
 * (the SDK's `SNIPER_DISPLAY_SLOTS`).
 */
export const SAFETY_EARLY_SLOTS = 10;

function frozen<T>(o: T): T {
  if (o !== null && typeof o === "object" && !Object.isFrozen(o)) {
    for (const v of Object.values(o)) frozen(v);
    Object.freeze(o);
  }
  return o;
}

/**
 * Every check's thresholds and points. Shares are in basis points of S (500 =
 * 5%). Two ways to compare, kept apart by name:
 *
 *   `heldOver`, `sumOver`, `largestOver`  the share must be strictly ABOVE `bps` ("above 5%")
 *   `boughtFrom`, `stillHeldFromBps`       the share must be `bps` OR MORE ("5% or more")
 *   `countFrom`                            the count must be `count` OR MORE
 *
 * A check takes the highest step it reaches. The ladder is 5, 15, 30, and 55
 * for a severe step.
 *
 * creatorHolds  what the creator wallets (pump.fun's creator and the wallet
 *               that sent the creation) hold in the snapshot. A creator that is
 *               this platform's vault inbox holds the locked dev buy, which is
 *               left out; the sender still counts.
 * earlyHold     what the early wallets hold (the early list less the creator
 *               wallets and program wallets). Never a severe step: early buying
 *               with no link to the creator cannot make a coin low by itself.
 * otherHolders  the `wallets` largest holders that are none of the above, by
 *               their sum or by the largest one, whichever takes more.
 * creatorTx     early wallets whose first buy was inside the creation
 *               transaction, or whose fee a creator wallet paid.
 * rightBehind   early wallets whose first buy was in the creation slot at one
 *               of the `places` positions right after the creation transaction.
 * sharedTx      `minWallets` or more of the early wallets left whose first buys
 *               are one transaction.
 * onePayer      an address that is none of the early wallets and no creator
 *               wallet paid the fees of the first buys of `minWallets` or more
 *               of the early wallets left.
 * otherCoins    the other coins sent by the same creation wallet (by the
 *               creator when no sender is stored), counted up to `countedUpTo`
 *               (which reads "more than 20").
 *
 * creatorTx, rightBehind and sharedTx: `anyWallet` points for one wallet or
 * more, then the `boughtFrom` steps on the share their first buys took, then
 * one step up the same ladder (15, 30, 55) when they still hold
 * `stillHeldFromBps` or more. Each early wallet counts in the first of
 * creatorTx, rightBehind, sharedTx, onePayer it matches, in that order.
 */
export const SAFETY_CHECKS = frozen({
  creatorHolds: {
    id: "creatorHolds",
    heldOver: [
      { bps: 500, points: 5 },
      { bps: 1_000, points: 15 },
      { bps: 2_000, points: 30 },
      { bps: 3_500, points: 55 },
    ],
  },
  earlyHold: {
    id: "earlyHold",
    heldOver: [
      { bps: 1_500, points: 5 },
      { bps: 2_500, points: 15 },
      { bps: 4_000, points: 30 },
    ],
  },
  otherHolders: {
    id: "otherHolders",
    wallets: 10,
    sumOver: [
      { bps: 2_500, points: 5 },
      { bps: 4_000, points: 15 },
      { bps: 6_000, points: 30 },
    ],
    largestOver: [
      { bps: 1_500, points: 15 },
      { bps: 3_000, points: 30 },
      { bps: 4_000, points: 55 },
    ],
  },
  creatorTx: {
    id: "creatorTx",
    anyWallet: 15,
    boughtFrom: [
      { bps: 500, points: 30 },
      { bps: 2_500, points: 55 },
    ],
    stillHeldFromBps: 1_000,
  },
  rightBehind: {
    id: "rightBehind",
    places: 4,
    anyWallet: 15,
    boughtFrom: [
      { bps: 500, points: 30 },
      { bps: 2_500, points: 55 },
    ],
    stillHeldFromBps: 1_000,
  },
  sharedTx: {
    id: "sharedTx",
    minWallets: 2,
    anyWallet: 15,
    boughtFrom: [
      { bps: 500, points: 30 },
      { bps: 2_500, points: 55 },
    ],
    stillHeldFromBps: 1_000,
  },
  onePayer: {
    id: "onePayer",
    minWallets: 3,
    anyGroup: 5,
    boughtFrom: [{ bps: 500, points: 15 }],
  },
  otherCoins: {
    id: "otherCoins",
    countFrom: [
      { count: 5, points: 5 },
      { count: 20, points: 15 },
    ],
    countedUpTo: 21,
  },
} as const);

// ---- the facts ---------------------------------------------------------------------------------
/** A whole number of 0 or more: a bigint, its decimal text (as a NUMERIC column gives it back), or a safe whole JavaScript number. */
export type SafetyAmount = bigint | string | number;

/** One holder of a snapshot's list (`scan_holders.top`): coin base units. */
export interface SafetyHolding {
  wallet: string;
  amount: SafetyAmount;
}

/** One early wallet: its first buy (`scan_wallets.first_buy_*`) and what it held in the snapshot. */
export interface SafetyEarlyBuy {
  wallet: string;
  /** `first_buy_offset`: slots after the creation slot, 0 to 9. A row outside that window is left out. */
  offset: number;
  /** `first_buy_signature`. */
  signature: string | null;
  /** `first_buy_tx_index`: the first buy's position in its block. null = not measured: then it is never right behind the creation. */
  txIndex: number | null;
  /** `first_buy_fee_payer`: the account that paid the first buy's fee. null = not measured. */
  feePayer: string | null;
  /** `first_buy_amount`: coin base units the first buy took. null = not measured: 0 in a share, and the wallet still counts as one. */
  firstBuyAmount: SafetyAmount | null;
  /** What it held in the snapshot (from `early`, else `top`); 0 when it is in neither. */
  held: SafetyAmount;
}

/**
 * Everything one coin's score is made from. The caller has already decided
 * the coin is scored (see the top of this file).
 */
export interface SafetyFacts {
  /** S: `scan_holders.supply`, coin base units. Above 0. */
  supply: SafetyAmount;
  /** `scan_holders.slot`: the slot the score is as of. Returned as text in the result. */
  snapshotSlot: SafetyAmount;
  /** `scan_coins.creator`: pump.fun's recorded creator. */
  creator: string;
  /** `scan_coins.creator_sender`: the wallet that sent the creation. null when not stored or the same as `creator`. */
  sender: string | null;
  /** True when `creator` is this platform's vault inbox of the coin (`inboxPda`): its holding is the locked dev buy and never counts. */
  creatorIsProgram: boolean;
  /** What `creator` held in the snapshot; 0 when absent. */
  creatorHeld: SafetyAmount;
  /** What `sender` held in the snapshot; 0 when absent (or when there is no sender). */
  senderHeld: SafetyAmount;
  /** What the early list held in the snapshot, less the creator wallets and the program wallets. */
  earlyOthersHeld: SafetyAmount;
  /**
   * The snapshot's largest holders. The whole `top` list may be given: the
   * creator wallets, the program wallets and the early wallets are left out
   * here, and the `SAFETY_CHECKS.otherHolders.wallets` largest of the rest are
   * counted.
   */
  otherTop: readonly SafetyHolding[];
  /** One row per wallet whose first buy was in slots 0 to 9 after the creation, creator wallets left out (they are left out here too). */
  earlyBuys: readonly SafetyEarlyBuy[];
  /** `scan_coins.created_signature`. */
  createdSignature: string;
  /** `scan_coins.created_tx_index`: the creation's position in its block. */
  createdTxIndex: number;
  /** Other coins with the same creation sender (by creator when no sender is stored), counted up to 21; 21 reads "more than 20". A larger count is taken as 21. */
  otherCoins: number;
}

// ---- the result --------------------------------------------------------------------------------
/** What each check's reason prints. Shares are basis points of S, rounded down. */
export interface SafetyFigures {
  creatorHolds: { shareBps: number };
  earlyHold: { shareBps: number };
  /**
   * `wallets` other wallets (at most 10) hold `shareBps` together, and the
   * largest of them `largestBps`. `by`: which rule took the points, "sum"
   * (also when neither did, or both took the same) or "largest".
   */
  otherHolders: { wallets: number; shareBps: number; largestBps: number; by: "sum" | "largest" };
  /** `inCreation` wallets bought inside the creation transaction and a creator wallet paid the fee of `creatorPaid` more. */
  creatorTx: { wallets: number; inCreation: number; creatorPaid: number; boughtBps: number; heldBps: number };
  rightBehind: { wallets: number; boughtBps: number; heldBps: number };
  /** `wallets` wallets in `groups` shared buy transactions. */
  sharedTx: { wallets: number; groups: number; boughtBps: number; heldBps: number };
  /** The address with the most points paid the fees of `wallets` wallets, whose first buys took `boughtBps`; `payers` addresses paid for `minWallets` or more. */
  onePayer: { wallets: number; payers: number; boughtBps: number };
  /** `capped`: `coins` is `countedUpTo`, which reads "more than 20". */
  otherCoins: { coins: number; capped: boolean };
}

/** One check's outcome: its points (0 when it did not fire) and its figure. */
export type SafetyCheck = { [I in SafetyCheckId]: { id: I; points: number; figure: SafetyFigures[I] } }[SafetyCheckId];

export interface SafetyResult {
  /** 100 minus the points of every check, never under 0. */
  score: number;
  /** `score` under `SAFETY_LOW_BELOW`. */
  low: boolean;
  /** Every check, in `SAFETY_CHECK_IDS` order, 0 points included. */
  checks: SafetyCheck[];
  /** The check with the most points, the first in order on a tie; null when no check took points. */
  top: SafetyCheck | null;
  /** The snapshot's slot, as decimal text: the score is as of this slot. */
  snapshotSlot: string;
}

// ---- reading the facts -------------------------------------------------------------------------
function amountOf(v: SafetyAmount, what: string): bigint {
  if (typeof v === "bigint") {
    if (v >= 0n) return v;
  } else if (typeof v === "number") {
    if (Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  } else if (typeof v === "string" && /^\d{1,40}$/.test(v)) return BigInt(v);
  throw new RangeError(`${what} must be a whole number of 0 or more`);
}
function countOf(v: number, what: string): number {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return v;
  throw new RangeError(`${what} must be a whole number of 0 or more`);
}
/** As `scan.ts`: by the address as text, code unit by code unit. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** part / S strictly above bps / 10000, exactly. */
const above = (part: bigint, bps: number, S: bigint): boolean => part * 10_000n > BigInt(bps) * S;
/** part / S at bps / 10000 or more, exactly. */
const atLeast = (part: bigint, bps: number, S: bigint): boolean => part * 10_000n >= BigInt(bps) * S;
/** part as basis points of S, rounded down. */
const bpsOf = (part: bigint, S: bigint): number => Number((part * 10_000n) / S);
const sum = (xs: Iterable<bigint>): bigint => {
  let t = 0n;
  for (const x of xs) t += x;
  return t;
};
/** The points of the highest `over` step the share passes; 0 when it passes none. */
const overPoints = (steps: readonly { bps: number; points: number }[], part: bigint, S: bigint): number => {
  let p = 0;
  for (const s of steps) if (above(part, s.bps, S)) p = s.points;
  return p;
};

interface Early {
  wallet: string;
  offset: number;
  signature: string | null;
  txIndex: number | null;
  feePayer: string | null;
  bought: bigint;
  held: bigint;
}

type LinkRule = { readonly anyWallet: number; readonly boughtFrom: readonly { bps: number; points: number }[]; readonly stillHeldFromBps: number };
/** Points of creatorTx, rightBehind and sharedTx for a set of wallets. */
function linkPoints(rule: LinkRule, wallets: readonly Early[], S: bigint): number {
  if (wallets.length === 0) return 0;
  const ladder = [rule.anyWallet, ...rule.boughtFrom.map((s) => s.points)];
  const bought = sum(wallets.map((w) => w.bought));
  let step = 0;
  rule.boughtFrom.forEach((s, i) => {
    if (atLeast(bought, s.bps, S)) step = i + 1;
  });
  if (atLeast(sum(wallets.map((w) => w.held)), rule.stillHeldFromBps, S)) step = Math.min(step + 1, ladder.length - 1);
  return ladder[step]!;
}
const linkFigure = (wallets: readonly Early[], S: bigint) => ({
  wallets: wallets.length,
  boughtBps: bpsOf(sum(wallets.map((w) => w.bought)), S),
  heldBps: bpsOf(sum(wallets.map((w) => w.held)), S),
});

// ---- the score ---------------------------------------------------------------------------------
/**
 * Pure: one coin's safety score from its facts, with every check's points
 * and figure. Throws a RangeError on facts no snapshot can give (a supply of
 * 0, a negative or broken amount or count): the caller prints "not scored
 * yet" then, never a number.
 */
export function safetyScore(facts: SafetyFacts): SafetyResult {
  const S = amountOf(facts.supply, "supply");
  if (S <= 0n) throw new RangeError("supply must be above 0 for a coin to be scored");
  const snapshotSlot = amountOf(facts.snapshotSlot, "snapshotSlot");
  const createdTxIndex = countOf(facts.createdTxIndex, "createdTxIndex");
  const creatorHeld = amountOf(facts.creatorHeld, "creatorHeld");
  const senderHeld = amountOf(facts.senderHeld, "senderHeld");
  const earlyOthersHeld = amountOf(facts.earlyOthersHeld, "earlyOthersHeld");
  const R = SAFETY_CHECKS;

  const sender = typeof facts.sender === "string" && facts.sender !== facts.creator ? facts.sender : null;
  const creatorWallets = new Set<string>(sender === null ? [facts.creator] : [facts.creator, sender]);
  // the vault inbox of a coin launched here is its creator, so it is a creator wallet already
  const programWallets = new Set<string>([MAYHEM_AGENT]);
  const leftOut = (w: string) => creatorWallets.has(w) || programWallets.has(w);

  // the early buys: one per wallet (the first row given), inside the window, no creator or program wallet
  const earlyWallets = new Set<string>();
  const early: Early[] = [];
  for (const b of facts.earlyBuys) {
    const offset = countOf(b.offset, "an early buy's offset");
    const txIndex = b.txIndex === null ? null : countOf(b.txIndex, "an early buy's txIndex");
    const bought = b.firstBuyAmount === null ? 0n : amountOf(b.firstBuyAmount, "an early buy's firstBuyAmount");
    const held = amountOf(b.held, "an early buy's held");
    if (offset >= SAFETY_EARLY_SLOTS) continue;
    if (earlyWallets.has(b.wallet)) continue;
    earlyWallets.add(b.wallet);
    if (leftOut(b.wallet)) continue;
    early.push({ wallet: b.wallet, offset, signature: b.signature, txIndex, feePayer: b.feePayer, bought, held });
  }

  // ---- holdings in the snapshot
  const creatorsHeld = (facts.creatorIsProgram ? 0n : creatorHeld) + (sender === null ? 0n : senderHeld);
  const creatorHolds: SafetyCheck = { id: "creatorHolds", points: overPoints(R.creatorHolds.heldOver, creatorsHeld, S), figure: { shareBps: bpsOf(creatorsHeld, S) } };
  const earlyHold: SafetyCheck = { id: "earlyHold", points: overPoints(R.earlyHold.heldOver, earlyOthersHeld, S), figure: { shareBps: bpsOf(earlyOthersHeld, S) } };

  const seenTop = new Set<string>();
  const others: { wallet: string; amount: bigint }[] = [];
  for (const h of facts.otherTop) {
    const amount = amountOf(h.amount, "a holder's amount");
    if (seenTop.has(h.wallet)) continue;
    seenTop.add(h.wallet);
    if (amount <= 0n || leftOut(h.wallet) || earlyWallets.has(h.wallet)) continue;
    others.push({ wallet: h.wallet, amount });
  }
  others.sort((a, b) => (a.amount === b.amount ? byText(a.wallet, b.wallet) : a.amount > b.amount ? -1 : 1));
  const counted = others.slice(0, R.otherHolders.wallets);
  const otherSum = sum(counted.map((h) => h.amount));
  const largest = counted[0]?.amount ?? 0n;
  const bySum = overPoints(R.otherHolders.sumOver, otherSum, S);
  const byLargest = overPoints(R.otherHolders.largestOver, largest, S);
  const otherHolders: SafetyCheck = {
    id: "otherHolders",
    points: Math.max(bySum, byLargest),
    figure: { wallets: counted.length, shareBps: bpsOf(otherSum, S), largestBps: bpsOf(largest, S), by: byLargest > bySum ? "largest" : "sum" },
  };

  // ---- links, over the early buys; each wallet counts in the first link check it matches
  const inCreation: Early[] = [];
  const creatorPaid: Early[] = [];
  let rest: Early[] = [];
  for (const b of early) {
    if (typeof b.signature === "string" && b.signature === facts.createdSignature) inCreation.push(b);
    else if (typeof b.feePayer === "string" && creatorWallets.has(b.feePayer)) creatorPaid.push(b);
    else rest.push(b);
  }
  const l1 = [...inCreation, ...creatorPaid];
  const creatorTx: SafetyCheck = {
    id: "creatorTx",
    points: linkPoints(R.creatorTx, l1, S),
    figure: { ...linkFigure(l1, S), inCreation: inCreation.length, creatorPaid: creatorPaid.length },
  };

  // a place that was not measured (txIndex null) is never counted: a miss, never an invention
  const behind = (b: Early) => b.offset === 0 && b.txIndex !== null && b.txIndex - createdTxIndex >= 1 && b.txIndex - createdTxIndex <= R.rightBehind.places;
  const l2 = rest.filter(behind);
  rest = rest.filter((b) => !behind(b));
  const rightBehind: SafetyCheck = { id: "rightBehind", points: linkPoints(R.rightBehind, l2, S), figure: linkFigure(l2, S) };

  const bySignature = new Map<string, Early[]>();
  for (const b of rest) {
    if (typeof b.signature !== "string") continue; // null or absent: not measured, never a shared transaction
    const g = bySignature.get(b.signature);
    if (g) g.push(b);
    else bySignature.set(b.signature, [b]);
  }
  const shared = [...bySignature.values()].filter((g) => g.length >= R.sharedTx.minWallets);
  const l3 = shared.flat();
  const inShared = new Set(l3);
  rest = rest.filter((b) => !inShared.has(b));
  const sharedTx: SafetyCheck = { id: "sharedTx", points: linkPoints(R.sharedTx, l3, S), figure: { ...linkFigure(l3, S), groups: shared.length } };

  const byPayer = new Map<string, Early[]>();
  for (const b of rest) {
    const p = b.feePayer;
    if (typeof p !== "string" || p === b.wallet || earlyWallets.has(p) || creatorWallets.has(p)) continue;
    const g = byPayer.get(p);
    if (g) g.push(b);
    else byPayer.set(p, [b]);
  }
  const payers = [...byPayer]
    .filter(([, g]) => g.length >= R.onePayer.minWallets)
    .map(([payer, g]) => {
      const bought = sum(g.map((b) => b.bought));
      let points: number = R.onePayer.anyGroup;
      for (const s of R.onePayer.boughtFrom) if (atLeast(bought, s.bps, S)) points = s.points;
      return { payer, wallets: g.length, bought, points };
    })
    .sort((a, b) => b.points - a.points || b.wallets - a.wallets || byText(a.payer, b.payer));
  const most = payers[0];
  const onePayer: SafetyCheck = {
    id: "onePayer",
    points: most?.points ?? 0,
    figure: { wallets: most?.wallets ?? 0, payers: payers.length, boughtBps: most ? bpsOf(most.bought, S) : 0 },
  };

  // ---- the creation wallet's record
  const coins = Math.min(countOf(facts.otherCoins, "otherCoins"), R.otherCoins.countedUpTo);
  let coinPoints = 0;
  for (const s of R.otherCoins.countFrom) if (coins >= s.count) coinPoints = s.points;
  const otherCoins: SafetyCheck = { id: "otherCoins", points: coinPoints, figure: { coins, capped: coins >= R.otherCoins.countedUpTo } };

  const checks: SafetyCheck[] = [creatorHolds, earlyHold, otherHolders, creatorTx, rightBehind, sharedTx, onePayer, otherCoins];
  const taken = checks.reduce((t, c) => t + c.points, 0);
  const score = Math.max(0, SAFETY_MAX - taken);
  let top: SafetyCheck | null = null;
  for (const c of checks) if (c.points > 0 && (top === null || c.points > top.points)) top = c;
  return { score, low: score < SAFETY_LOW_BELOW, checks, top, snapshotSlot: snapshotSlot.toString() };
}
