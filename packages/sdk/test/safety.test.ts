// The coin scanner's safety score (src/safety.ts): a pure function over one
// coin's facts. Every wallet, signature and amount here is made up for the
// test; nothing is read from a chain and no network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import {
  MAYHEM_AGENT,
  SAFETY_CHECKS,
  SAFETY_CHECK_IDS,
  SAFETY_EARLY_SLOTS,
  SAFETY_LOW_BELOW,
  SAFETY_MAX,
  SNIPER_DISPLAY_SLOTS,
  safetyScore,
  type SafetyCheck,
  type SafetyCheckId,
  type SafetyEarlyBuy,
  type SafetyFacts,
  type SafetyResult,
} from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
/** S: 1,000,000,000 coins of 6 decimals, a pump.fun coin's supply in base units. */
const S = 1_000_000_000_000_000n;
/** `bps` basis points of S, plus `plus` base units. */
const share = (bps: number, plus = 0n) => (S * BigInt(bps)) / 10_000n + plus;
const CREATED = "createSig";

/** A coin with nothing on record: every check takes 0. */
const facts = (over: Partial<SafetyFacts> = {}): SafetyFacts => ({
  supply: S,
  snapshotSlot: 5000n,
  creator: "Creator",
  sender: null,
  creatorIsProgram: false,
  creatorHeld: 0n,
  senderHeld: 0n,
  earlyOthersHeld: 0n,
  otherTop: [],
  earlyBuys: [],
  createdSignature: CREATED,
  createdTxIndex: 10,
  otherCoins: 0,
  ...over,
});
/** An early buy in the creation slot with nothing tying it to anyone: its own transaction, its own fee, a place not measured. */
const buy = (wallet: string, over: Partial<SafetyEarlyBuy> = {}): SafetyEarlyBuy => ({
  wallet,
  offset: 0,
  signature: `sig-${wallet}`,
  txIndex: null,
  feePayer: wallet,
  firstBuyAmount: 0n,
  held: 0n,
  ...over,
});
const check = <I extends SafetyCheckId>(r: SafetyResult, id: I) => r.checks.find((c) => c.id === id) as Extract<SafetyCheck, { id: I }>;
/** The checks that took points, with their points. */
const fired = (r: SafetyResult) => Object.fromEntries(r.checks.filter((c) => c.points > 0).map((c) => [c.id, c.points]));
/** For each edge: the check's points one base unit under it, at it, and one base unit over it. */
function edges(id: SafetyCheckId, make: (part: bigint) => SafetyFacts, table: [bps: number, under: number, at: number, over: number][]): void {
  for (const [bps, under, at, over] of table) {
    const got = [share(bps, -1n), share(bps), share(bps, 1n)].map((p) => check(safetyScore(make(p)), id).points);
    assert.deepEqual(got, [under, at, over], `${id} around ${bps} bps: just under, at, just over`);
  }
}

// ---- the worked examples (find-checks Q5) ---------------------------------------------------------
test("example a: ten wallets with no tie to the creator bought in the creation slot and hold 30%, the creator 3%: 85", () => {
  const bots = Array.from({ length: 10 }, (_, i) => buy(`bot${i}`, { txIndex: 30 + i, firstBuyAmount: share(300), held: share(300) }));
  const r = safetyScore(facts({ creatorHeld: share(300), earlyOthersHeld: share(3_000), earlyBuys: bots, otherTop: bots.map((b) => ({ wallet: b.wallet, amount: b.held })) }));
  assert.deepEqual(fired(r), { earlyHold: 15 });
  assert.deepEqual([r.score, r.low, r.top?.id], [85, false, "earlyHold"]);
  assert.deepEqual(check(r, "earlyHold").figure, { shareBps: 3_000 });
  assert.deepEqual(check(r, "creatorHolds").figure, { shareBps: 300 });
  assert.deepEqual(check(r, "otherHolders").figure, { wallets: 0, shareBps: 0, largestBps: 0, by: "sum" }, "early wallets are not counted again as other holders");
  assert.equal(r.snapshotSlot, "5000");
});

test("example b: 4 wallets right behind the creation bought 17% and hold 16%, creator wallets 9%, early wallets 22%: 35", () => {
  const four = [11, 12, 13, 14].map((t, i) => buy(`behind${i}`, { txIndex: t, firstBuyAmount: share(425), held: share(400) }));
  const r = safetyScore(
    facts({ sender: "Sender", creatorHeld: share(600), senderHeld: share(300), earlyOthersHeld: share(2_200), earlyBuys: [...four, buy("slot3", { offset: 3, held: share(600) })] }),
  );
  assert.deepEqual(fired(r), { creatorHolds: 5, earlyHold: 5, rightBehind: 55 });
  assert.deepEqual([r.score, r.low, r.top?.id], [35, true, "rightBehind"]);
  assert.deepEqual(check(r, "rightBehind").figure, { wallets: 4, boughtBps: 1_700, heldBps: 1_600 });
  assert.deepEqual(check(r, "creatorHolds").figure, { shareBps: 900 }, "creator and sender together");
});

test("example c: 6 wallets shared one buy transaction at slot 1, bought 30% and hold 28%: 30", () => {
  const six = [500, 500, 500, 500, 400, 400].map((h, i) => buy(`shared${i}`, { offset: 1, signature: "oneTx", feePayer: "shared0", firstBuyAmount: share(500), held: share(h) }));
  const r = safetyScore(facts({ earlyOthersHeld: share(2_800), earlyBuys: six }));
  assert.deepEqual(fired(r), { earlyHold: 15, sharedTx: 55 });
  assert.deepEqual([r.score, r.low, r.top?.id], [30, true, "sharedTx"]);
  assert.deepEqual(check(r, "sharedTx").figure, { wallets: 6, groups: 1, boughtBps: 3_000, heldBps: 2_800 });
});

test("example d: one later wallet holds 33%: 70; above 40%: 45", () => {
  const r = safetyScore(facts({ otherTop: [{ wallet: "later", amount: share(3_300) }] }));
  assert.deepEqual(fired(r), { otherHolders: 30 });
  assert.deepEqual([r.score, r.low], [70, false]);
  assert.deepEqual(check(r, "otherHolders").figure, { wallets: 1, shareBps: 3_300, largestBps: 3_300, by: "largest" });
  const r2 = safetyScore(facts({ otherTop: [{ wallet: "later", amount: share(4_100) }] }));
  assert.deepEqual(fired(r2), { otherHolders: 55 });
  assert.deepEqual([r2.score, r2.low], [45, true]);
});

test("example e: a coin launched here with a 20% locked dev buy and nothing else: 100", () => {
  const INBOX = "VaultInboxOfTheCoin";
  // the snapshot names the inbox as the creator, in the early list and among the largest holders
  const here20 = { creator: INBOX, creatorIsProgram: true, sender: "Launcher", creatorHeld: share(2_000), otherTop: [{ wallet: INBOX, amount: share(2_000) }], earlyBuys: [buy(INBOX, { held: share(2_000), firstBuyAmount: share(2_000) })] };
  const r = safetyScore(facts(here20));
  assert.deepEqual([r.score, r.low, r.top], [100, false, null]);
  assert.ok(r.checks.every((c) => c.points === 0));
  assert.deepEqual(check(r, "creatorHolds").figure, { shareBps: 0 }, "the locked dev buy is nobody's holding");
  // the wallet that sent the creation still counts
  assert.deepEqual(fired(safetyScore(facts({ ...here20, senderHeld: share(600) }))), { creatorHolds: 5 });
  // the same 20% held by a creator that is not the vault takes points
  assert.deepEqual(fired(safetyScore(facts({ ...here20, creatorIsProgram: false }))), { creatorHolds: 15 });
});

// ---- program wallets ---------------------------------------------------------------------------
test("a Mayhem coin whose agent holds half of S loses nothing for it", () => {
  assert.equal(new PublicKey(MAYHEM_AGENT).toBase58(), MAYHEM_AGENT, "a 32-byte address written the one way");
  const S2 = 2n * S; // a Mayhem coin: 2,000,000,000 coins
  const r = safetyScore(
    facts({
      supply: S2,
      otherTop: [{ wallet: MAYHEM_AGENT, amount: S }, { wallet: "small", amount: S2 / 100n }],
      // the agent trades on the curve too; its buys count in no check
      earlyBuys: [buy(MAYHEM_AGENT, { txIndex: 11, signature: CREATED, firstBuyAmount: S / 2n, held: S }), buy("other", { txIndex: 40, feePayer: MAYHEM_AGENT })],
    }),
  );
  assert.deepEqual([r.score, r.top], [100, null]);
  assert.deepEqual(check(r, "otherHolders").figure, { wallets: 1, shareBps: 100, largestBps: 100, by: "sum" });
  assert.deepEqual(check(r, "creatorTx").figure, { wallets: 0, inCreation: 0, creatorPaid: 0, boughtBps: 0, heldBps: 0 });
  // without the agent's exception, the same half of S in any other wallet is severe
  const plain = safetyScore(facts({ supply: S2, otherTop: [{ wallet: "anyone", amount: S }] }));
  assert.deepEqual(fired(plain), { otherHolders: 55 });
});

// ---- every edge: just under, at, just over ----------------------------------------------------
test("creatorHolds: above 5%, 10%, 20%, 35%; creator and sender add up, and a sender equal to the creator counts once", () => {
  edges("creatorHolds", (p) => facts({ creatorHeld: p }), [[500, 0, 0, 5], [1_000, 5, 5, 15], [2_000, 15, 15, 30], [3_500, 30, 30, 55]]);
  edges("creatorHolds", (p) => facts({ sender: "Sender", creatorHeld: p / 2n, senderHeld: p - p / 2n }), [[500, 0, 0, 5], [3_500, 30, 30, 55]]);
  assert.deepEqual(fired(safetyScore(facts({ sender: "Creator", creatorHeld: share(400), senderHeld: share(400) }))), {}, "the same wallet twice is 4%, not 8%");
  assert.deepEqual(fired(safetyScore(facts({ sender: null, senderHeld: share(9_000) }))), {}, "no sender, nothing of a sender");
  assert.equal(check(safetyScore(facts({ creatorHeld: S })), "creatorHolds").points, 55);
});

test("earlyHold: above 15%, 25%, 40%, and never more than 30", () => {
  edges("earlyHold", (p) => facts({ earlyOthersHeld: p }), [[1_500, 0, 0, 5], [2_500, 5, 5, 15], [4_000, 15, 15, 30]]);
  const all = safetyScore(facts({ earlyOthersHeld: S }));
  assert.deepEqual([check(all, "earlyHold").points, all.score, all.low], [30, 70, false], "early buying alone cannot make a coin low");
});

test("otherHolders: the 10 largest above 25%, 40%, 60%, or the largest above 15%, 30%, 40%, whichever takes more", () => {
  const ten = (p: bigint) => facts({ otherTop: Array.from({ length: 10 }, (_, i) => ({ wallet: `o${i}`, amount: i === 0 ? p - 9n * (p / 10n) : p / 10n })) });
  edges("otherHolders", ten, [[2_500, 0, 0, 5], [4_000, 5, 5, 15], [6_000, 15, 15, 30]]);
  edges("otherHolders", (p) => facts({ otherTop: [{ wallet: "one", amount: p }] }), [[1_500, 0, 0, 15], [3_000, 15, 15, 30], [4_000, 30, 30, 55]]);
  // the higher of the two: a sum above 60% (30) beats one wallet above 15% (15), and the figure says which
  const mixed = safetyScore(facts({ otherTop: [{ wallet: "big", amount: share(1_600) }, ...Array.from({ length: 9 }, (_, i) => ({ wallet: `s${i}`, amount: share(500) }))] }));
  assert.deepEqual([check(mixed, "otherHolders").points, check(mixed, "otherHolders").figure], [30, { wallets: 10, shareBps: 6_100, largestBps: 1_600, by: "sum" }]);
  // only the 10 largest count: 12 wallets of 5.5% are 55% (15), not 66% (30); given in any order
  const twelve = Array.from({ length: 12 }, (_, i) => ({ wallet: `t${String(i).padStart(2, "0")}`, amount: share(550) })).reverse();
  assert.deepEqual(check(safetyScore(facts({ otherTop: twelve })), "otherHolders").figure, { wallets: 10, shareBps: 5_500, largestBps: 550, by: "sum" });
  assert.equal(check(safetyScore(facts({ otherTop: twelve })), "otherHolders").points, 15);
  // the creator wallets, the program wallets and the early wallets are not other holders; a wallet given twice counts once
  const left = safetyScore(
    facts({
      sender: "Sender",
      earlyBuys: [buy("early1", { offset: 9 })],
      otherTop: [
        { wallet: "Creator", amount: share(5_000) },
        { wallet: "Sender", amount: share(5_000) },
        { wallet: MAYHEM_AGENT, amount: share(5_000) },
        { wallet: "early1", amount: share(5_000) },
        { wallet: "later", amount: share(1_000) },
        { wallet: "later", amount: share(9_000) },
        { wallet: "nothing", amount: 0n },
      ],
    }),
  );
  assert.deepEqual(check(left, "otherHolders").figure, { wallets: 1, shareBps: 1_000, largestBps: 1_000, by: "sum" });
});

test("creatorTx: inside the creation transaction or a fee a creator wallet paid; one wallet 15, 5% bought 30, 25% bought 55, still holding 10% one step up", () => {
  const inTx = (p: bigint) => facts({ earlyBuys: [buy("w", { signature: CREATED, firstBuyAmount: p })] });
  edges("creatorTx", inTx, [[500, 15, 30, 30], [2_500, 30, 55, 55]]);
  const paid = (p: bigint) => facts({ sender: "Sender", earlyBuys: [buy("w", { feePayer: "Sender", firstBuyAmount: p })] });
  edges("creatorTx", paid, [[500, 15, 30, 30], [2_500, 30, 55, 55]]);
  // still holding 10% of S or more: one step up the ladder, never past 55
  edges("creatorTx", (p) => facts({ earlyBuys: [buy("w", { signature: CREATED, held: p })] }), [[1_000, 15, 30, 30]]);
  edges("creatorTx", (p) => facts({ earlyBuys: [buy("w", { signature: CREATED, firstBuyAmount: share(500), held: p })] }), [[1_000, 30, 55, 55]]);
  edges("creatorTx", (p) => facts({ earlyBuys: [buy("w", { signature: CREATED, firstBuyAmount: share(2_500), held: p })] }), [[1_000, 55, 55, 55]]);
  const both = safetyScore(facts({ earlyBuys: [buy("a", { signature: CREATED, firstBuyAmount: share(100) }), buy("b", { feePayer: "Creator", firstBuyAmount: share(200), held: share(50) })] }));
  assert.deepEqual(check(both, "creatorTx"), { id: "creatorTx", points: 15, figure: { wallets: 2, inCreation: 1, creatorPaid: 1, boughtBps: 300, heldBps: 50 } });
});

test("rightBehind: only in the creation slot, at places 1 to 4 after the creation; points as creatorTx", () => {
  edges("rightBehind", (p) => facts({ earlyBuys: [buy("w", { txIndex: 11, firstBuyAmount: p })] }), [[500, 15, 30, 30], [2_500, 30, 55, 55]]);
  edges("rightBehind", (p) => facts({ earlyBuys: [buy("w", { txIndex: 14, held: p })] }), [[1_000, 15, 30, 30]]);
  const at = (txIndex: number | null, offset = 0) => check(safetyScore(facts({ earlyBuys: [buy("w", { txIndex, offset })] })), "rightBehind").points;
  assert.deepEqual([at(10), at(11), at(14), at(15), at(9), at(0), at(null)], [0, 15, 15, 0, 0, 0, 0], "places 1 to 4 after position 10");
  assert.deepEqual([at(11, 1), at(12, 9)], [0, 0], "a place in another slot's block is not behind the creation");
});

test("sharedTx: two or more of the wallets left share a transaction, in any slot; points as creatorTx over every grouped wallet", () => {
  const pair = (p: bigint) => facts({ earlyBuys: [buy("w1", { offset: 4, signature: "pair", firstBuyAmount: p / 2n }), buy("w2", { offset: 4, signature: "pair", firstBuyAmount: p - p / 2n })] });
  edges("sharedTx", pair, [[500, 15, 30, 30], [2_500, 30, 55, 55]]);
  assert.equal(check(safetyScore(facts({ earlyBuys: [buy("alone", { signature: "single" })] })), "sharedTx").points, 0, "one wallet is not a group");
  const groups = safetyScore(
    facts({
      earlyBuys: [
        buy("a1", { signature: "A", firstBuyAmount: share(100), held: share(400) }),
        buy("a2", { signature: "A", firstBuyAmount: share(100), held: share(400) }),
        buy("b1", { offset: 7, signature: "B", firstBuyAmount: share(100), held: share(300) }),
        buy("b2", { offset: 7, signature: "B", firstBuyAmount: share(100) }),
        buy("b3", { offset: 7, signature: "B", firstBuyAmount: null }),
        buy("c1", { signature: null }),
        buy("c2", { signature: null }),
      ],
    }),
  );
  assert.deepEqual(check(groups, "sharedTx"), { id: "sharedTx", points: 30, figure: { wallets: 5, groups: 2, boughtBps: 400, heldBps: 1_100 } }, "two groups, held 11%: one step up; a signature not measured groups nobody");
});

test("onePayer: an address that is no early wallet and no creator wallet paid for 3 or more of the wallets left: 5, or 15 at 5% bought", () => {
  const three = (p: bigint) => facts({ earlyBuys: [0, 1, 2].map((i) => buy(`p${i}`, { offset: 2, feePayer: "Payer", firstBuyAmount: i === 0 ? p - 2n * (p / 3n) : p / 3n })) });
  edges("onePayer", three, [[500, 5, 15, 15]]);
  assert.equal(check(safetyScore(three(S)), "onePayer").points, 15, "never more than 15");
  const paidFor = (n: number, payer: string, over: Partial<SafetyFacts> = {}) =>
    check(safetyScore(facts({ ...over, earlyBuys: [...(over.earlyBuys ?? []), ...Array.from({ length: n }, (_, i) => buy(`q${i}`, { offset: 5, feePayer: payer }))] })), "onePayer").points;
  assert.deepEqual([paidFor(2, "Payer"), paidFor(3, "Payer")], [0, 5]);
  assert.equal(paidFor(3, "buyer", { earlyBuys: [buy("buyer", { offset: 8 })] }), 0, "a payer that is one of the coin's early wallets is not counted here");
  assert.equal(paidFor(3, "Creator"), 0, "a creator wallet that paid is creatorTx, not this");
  const two = safetyScore(
    facts({
      earlyBuys: [
        ...[0, 1, 2].map((i) => buy(`x${i}`, { offset: 6, feePayer: "PayerX", firstBuyAmount: share(30) })),
        ...[0, 1, 2, 3].map((i) => buy(`y${i}`, { offset: 6, feePayer: "PayerY", firstBuyAmount: share(150) })),
        buy("self", { offset: 6 }),
      ],
    }),
  );
  assert.deepEqual(check(two, "onePayer"), { id: "onePayer", points: 15, figure: { wallets: 4, payers: 2, boughtBps: 600 } }, "the address with the most points is the one printed");
});

test("otherCoins: 5 or more other coins 5, 20 or more 15; 21 reads more than 20, and more is taken as 21", () => {
  const of = (n: number) => check(safetyScore(facts({ otherCoins: n })), "otherCoins");
  assert.deepEqual([0, 4, 5, 19, 20, 21, 500].map((n) => of(n).points), [0, 0, 5, 5, 15, 15, 15]);
  assert.deepEqual([of(20).figure, of(21).figure, of(500).figure], [{ coins: 20, capped: false }, { coins: 21, capped: true }, { coins: 21, capped: true }]);
});

// ---- how the checks add up ---------------------------------------------------------------------
test("each early wallet counts in the first link check it matches, and in no later one", () => {
  const r = safetyScore(
    facts({
      earlyBuys: [
        // inside the creation transaction, so creatorTx; their fee payer and shared signature are not counted again
        buy("w1", { signature: CREATED, txIndex: 10, feePayer: "X" }),
        buy("w2", { signature: CREATED, txIndex: 10, feePayer: "X" }),
        // right behind the creation, one transaction for two wallets: rightBehind, not sharedTx
        buy("w3", { signature: "S3", txIndex: 11, feePayer: "X" }),
        buy("w4", { signature: "S3", txIndex: 11, feePayer: "X" }),
        // X paid for five wallets, but only this one is left: not onePayer
        buy("w5", { offset: 2, signature: "S5", feePayer: "X" }),
      ],
    }),
  );
  assert.deepEqual(fired(r), { creatorTx: 15, rightBehind: 15 });
  assert.deepEqual(
    r.checks.filter((c) => ["creatorTx", "rightBehind", "sharedTx", "onePayer"].includes(c.id)).map((c) => (c.figure as { wallets: number }).wallets),
    [2, 2, 0, 0],
  );
});

test("a wallet whose place in the block was not measured is never counted right behind the creation", () => {
  // a run of places 11, (not measured), 13 after a creation at 10: the unmeasured one is not filled in, and 15 is past the 4 places
  const r = safetyScore(
    facts({
      earlyBuys: [
        buy("a", { txIndex: 11, firstBuyAmount: share(100) }),
        buy("b", { txIndex: null, firstBuyAmount: share(4_000), held: share(4_000) }),
        buy("c", { txIndex: 13, firstBuyAmount: share(100) }),
        buy("d", { txIndex: 15, firstBuyAmount: share(100) }),
      ],
    }),
  );
  assert.deepEqual(check(r, "rightBehind"), { id: "rightBehind", points: 15, figure: { wallets: 2, boughtBps: 200, heldBps: 0 } });
  assert.deepEqual(fired(r), { rightBehind: 15 });
});

test("a first buy not measured counts as 0 of S, and its wallet still counts as one", () => {
  const r = safetyScore(facts({ earlyBuys: [buy("w", { signature: CREATED, firstBuyAmount: null })] }));
  assert.deepEqual(check(r, "creatorTx"), { id: "creatorTx", points: 15, figure: { wallets: 1, inCreation: 1, creatorPaid: 0, boughtBps: 0, heldBps: 0 } });
});

test("early buys: creator wallets, program wallets and rows outside slots 0 to 9 are left out; a wallet given twice counts once", () => {
  const r = safetyScore(
    facts({
      sender: "Sender",
      earlyBuys: [
        buy("Creator", { signature: CREATED, firstBuyAmount: share(3_000) }),
        buy("Sender", { signature: CREATED, firstBuyAmount: share(3_000) }),
        buy("late", { offset: SAFETY_EARLY_SLOTS, signature: CREATED, firstBuyAmount: share(3_000) }),
        buy("twice", { signature: CREATED, firstBuyAmount: share(100) }),
        buy("twice", { signature: CREATED, firstBuyAmount: share(3_000) }),
      ],
    }),
  );
  assert.deepEqual(check(r, "creatorTx").figure, { wallets: 1, inCreation: 1, creatorPaid: 0, boughtBps: 100, heldBps: 0 });
  // a row outside the window is not an early wallet: it may be another holder
  const outside = safetyScore(facts({ earlyBuys: [buy("late", { offset: 10 })], otherTop: [{ wallet: "late", amount: share(1_600) }] }));
  assert.equal(check(outside, "otherHolders").points, 15);
});

test("the score is 100 minus the points, never under 0; low is under 50; top is the most points, the first on a tie", () => {
  const worst = safetyScore(
    facts({
      creatorHeld: share(4_000),
      earlyOthersHeld: share(4_100),
      otherTop: [{ wallet: "big", amount: share(4_500) }],
      earlyBuys: [buy("w", { signature: CREATED, firstBuyAmount: share(3_000), held: share(4_100) })],
      otherCoins: 21,
    }),
  );
  assert.deepEqual(fired(worst), { creatorHolds: 55, earlyHold: 30, otherHolders: 55, creatorTx: 55, otherCoins: 15 });
  assert.deepEqual([worst.score, worst.low, worst.top?.id], [0, true, "creatorHolds"], "210 points is 0, and creatorHolds comes first among the 55s");
  // exactly 50 is not low, 45 is
  const fifty = safetyScore(facts({ creatorHeld: share(2_100), earlyOthersHeld: share(2_600), otherCoins: 5 }));
  assert.deepEqual([fired(fifty), fifty.score, fifty.low], [{ creatorHolds: 30, earlyHold: 15, otherCoins: 5 }, 50, false]);
  const fortyFive = safetyScore(facts({ creatorHeld: share(3_600) }));
  assert.deepEqual([fortyFive.score, fortyFive.low], [45, true]);
  // a tie between later checks goes to the earlier one
  const tie = safetyScore(facts({ otherTop: [{ wallet: "o", amount: share(3_100) }], earlyBuys: [buy("w", { txIndex: 11, firstBuyAmount: share(500) })] }));
  assert.deepEqual([fired(tie), tie.top?.id], [{ otherHolders: 30, rightBehind: 30 }, "otherHolders"]);
  // nothing fired: no top, and every check is listed with 0
  const clean = safetyScore(facts());
  assert.deepEqual([clean.score, clean.low, clean.top], [SAFETY_MAX, false, null]);
  assert.deepEqual(clean.checks.map((c) => [c.id, c.points]), SAFETY_CHECK_IDS.map((id) => [id, 0]));
});

test("amounts come as bigints, decimal text or safe whole numbers; anything else is refused, and so is a supply of 0", () => {
  const asText = safetyScore(
    facts({ supply: S.toString(), snapshotSlot: "479069004", creatorHeld: share(600).toString(), otherTop: [{ wallet: "o", amount: share(1_600).toString() }], earlyBuys: [buy("w", { signature: CREATED, firstBuyAmount: "0", held: "0" })] }),
  );
  assert.deepEqual([fired(asText), asText.snapshotSlot], [{ creatorHolds: 5, otherHolders: 15, creatorTx: 15 }, "479069004"]);
  assert.deepEqual(fired(safetyScore(facts({ supply: 1_000_000, creatorHeld: 60_000 }))), { creatorHolds: 5 }, "plain numbers");
  for (const bad of [{ supply: 0n }, { supply: "0" }, { supply: -5n }, { creatorHeld: -1n }, { creatorHeld: "1.5" }, { creatorHeld: "-1" }, { creatorHeld: " 1" }, { creatorHeld: 1.5 }, { creatorHeld: Number.MAX_SAFE_INTEGER + 1 }, { snapshotSlot: "x" }, { createdTxIndex: -1 }, { otherCoins: 2.5 }, { otherCoins: -1 }]) {
    assert.throws(() => safetyScore(facts(bad as Partial<SafetyFacts>)), RangeError, JSON.stringify(bad, (_, v) => (typeof v === "bigint" ? `${v}n` : v)));
  }
  assert.throws(() => safetyScore(facts({ earlyBuys: [buy("w", { offset: -1 })] })), RangeError);
  assert.throws(() => safetyScore(facts({ earlyBuys: [buy("w", { txIndex: 1.5 })] })), RangeError);
  assert.throws(() => safetyScore(facts({ otherTop: [{ wallet: "o", amount: "1e9" }] })), RangeError);
});

// ---- the table the rule lines are written from -------------------------------------------------
test("SAFETY_CHECKS holds the owner's starting numbers, in the order the checks are listed, and cannot be changed in place", () => {
  assert.deepEqual([...SAFETY_CHECK_IDS], ["creatorHolds", "earlyHold", "otherHolders", "creatorTx", "rightBehind", "sharedTx", "onePayer", "otherCoins"]);
  assert.deepEqual(Object.keys(SAFETY_CHECKS), [...SAFETY_CHECK_IDS]);
  for (const id of SAFETY_CHECK_IDS) assert.equal(SAFETY_CHECKS[id].id, id);
  assert.deepEqual([SAFETY_MAX, SAFETY_LOW_BELOW, SAFETY_EARLY_SLOTS], [100, 50, 10]);
  assert.equal(SAFETY_EARLY_SLOTS, SNIPER_DISPLAY_SLOTS, "the window of scan_holders.early");
  const steps = (s: readonly { bps: number; points: number }[]) => s.map((x) => [x.bps, x.points]);
  assert.deepEqual(steps(SAFETY_CHECKS.creatorHolds.heldOver), [[500, 5], [1_000, 15], [2_000, 30], [3_500, 55]]);
  assert.deepEqual(steps(SAFETY_CHECKS.earlyHold.heldOver), [[1_500, 5], [2_500, 15], [4_000, 30]]);
  assert.deepEqual(steps(SAFETY_CHECKS.otherHolders.sumOver), [[2_500, 5], [4_000, 15], [6_000, 30]]);
  assert.deepEqual(steps(SAFETY_CHECKS.otherHolders.largestOver), [[1_500, 15], [3_000, 30], [4_000, 55]]);
  assert.equal(SAFETY_CHECKS.otherHolders.wallets, 10);
  for (const id of ["creatorTx", "rightBehind", "sharedTx"] as const) {
    assert.deepEqual([SAFETY_CHECKS[id].anyWallet, steps(SAFETY_CHECKS[id].boughtFrom), SAFETY_CHECKS[id].stillHeldFromBps], [15, [[500, 30], [2_500, 55]], 1_000], id);
  }
  assert.deepEqual([SAFETY_CHECKS.rightBehind.places, SAFETY_CHECKS.sharedTx.minWallets], [4, 2]);
  assert.deepEqual([SAFETY_CHECKS.onePayer.minWallets, SAFETY_CHECKS.onePayer.anyGroup, steps(SAFETY_CHECKS.onePayer.boughtFrom)], [3, 5, [[500, 15]]]);
  assert.deepEqual([SAFETY_CHECKS.otherCoins.countFrom.map((s) => [s.count, s.points]), SAFETY_CHECKS.otherCoins.countedUpTo], [[[5, 5], [20, 15]], 21]);
  // the ladder: 5, 15, 30, and 55 only for the five severe steps
  const all = JSON.stringify(SAFETY_CHECKS);
  const pts = [...all.matchAll(/"(?:points|anyWallet|anyGroup)":(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(pts.every((p) => [5, 15, 30, 55].includes(p)));
  assert.equal(pts.filter((p) => p === 55).length, 5);
  // frozen all the way down
  const deep = (o: unknown): boolean => o === null || typeof o !== "object" || (Object.isFrozen(o) && Object.values(o).every(deep));
  assert.ok(deep(SAFETY_CHECKS));
  assert.throws(() => {
    (SAFETY_CHECKS.creatorHolds.heldOver[0] as { points: number }).points = 0;
  }, TypeError);
});

test("safety.ts is pure, names no endpoint, and none of its names or strings says what the site must not", () => {
  const code = fs.readFileSync(path.resolve(here, "../src/safety.ts"), "utf8");
  const statements = code.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const banned of [/\bfetch\s*\(/, /XMLHttpRequest/, /node:/, /process\.env/, /https?:\/\//, /Date\.now|new Date/, /Math\.random/, /parseFloat/, /\bimport\b/]) {
    assert.equal(banned.test(statements), false, `safety.ts must not hold ${banned}`);
  }
  for (const banned of [/rating/i, /verdict/i, /risk/i, /alert/i, /warn/i, /suspect/i, /suspicious/i, /insider/i, /cabal/i, /\bdump/i, /exit.?liquidity/i, /controlled/i, /same.?owner/i, /coordinat/i, /collud/i, /manipulat/i, /\bfake/i, /wash.?trad/i, /\brug/i, /scam/i, /sniper/i, /bundle/i, /whale/i, /\bkol/i, /sybil/i, /cluster/i, /should/i, /recommend/i]) {
    assert.equal(banned.test(statements), false, `safety.ts must not name anything like ${banned}`);
  }
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => code.includes(d)), "no em or en dash");
});

test("a signature, fee payer or sender that is absent rather than null is not measured: it never makes a shared transaction, a shared payer or a creator payment", () => {
  const strip = (b: SafetyEarlyBuy, key: "signature" | "feePayer") => {
    const copy: Record<string, unknown> = { ...b };
    delete copy[key];
    return copy as unknown as SafetyEarlyBuy;
  };
  const big = share(300);
  // two buys with no signature key, holding 6% each: as rows with signature null, nothing fires
  const noSig = safetyScore(facts({ earlyBuys: ["a", "b"].map((w) => strip(buy(w, { offset: 2, firstBuyAmount: big, held: share(600) }), "signature")) }));
  assert.equal(noSig.score, 100);
  // three buys with no fee payer key: no payer group, no creator payment (the sender is absent too)
  const noPayer = { ...facts({ earlyBuys: ["a", "b", "c"].map((w) => strip(buy(w, { offset: 2, firstBuyAmount: share(200) }), "feePayer")) }) } as Record<string, unknown>;
  delete noPayer.sender;
  assert.equal(safetyScore(noPayer as unknown as SafetyFacts).score, 100);
  // a buy with no signature key on a coin whose creation signature is also absent is not "in the creation transaction"
  const noCreated = { ...facts({ earlyBuys: [strip(buy("a", { firstBuyAmount: big }), "signature")] }) } as Record<string, unknown>;
  delete noCreated.createdSignature;
  assert.equal(safetyScore(noCreated as unknown as SafetyFacts).score, 100);
});
