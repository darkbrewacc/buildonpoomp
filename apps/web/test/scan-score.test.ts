// The list on home's view model (lib/scan.ts, spec S1 to S3 of the owner's decision of 2026-12-09) and its words
// (lib/copy/score.ts): the market cap, a coin's age, the safety score read from the SDK's own function and table, the
// tile, and the paging window. Pure: no database (test/scan-facts.test.ts runs the reads), no network.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import type { SafetyCheck, SafetyResult } from "@bop/sdk";
import {
  HOME_BATCH, HOME_LIST_PATH, PRICE_MAX_AGE_SECS, QUOTE_USDC, QUOTE_WSOL, TONES, ageParts, ageShort, ageSpoken, clockText, coinScoreView, compactFigure, factsParams, homeLinks, homeMessage,
  homePageStatus, homePastEnd, homePin, homeShortTop, homeTile, listPath, mcOf, mcRuleLine, reasonOf, rowKey, ruleLines, safetyFactsOf, scanCoinPath, scanPicturePath,
  scoreRead, tileScore, toneOf, usdMicro, visibleWindow,
  type HomeCoin, type HomeList, type HomeTile, type ScanPage, type ScanScoreFacts, type Scoring, type ScoreRead,
} from "../lib/scan";
import { AGE, ALL, CHECK_NAMES, MCAP, REASONS, SCORE } from "../lib/copy/score";
import { SCAN } from "../lib/copy/scan";

let sdk: typeof import("@bop/sdk");
let scoring: Scoring;
before(async () => {
  sdk = await import("@bop/sdk");
  const program = new PublicKey((sdk.BOP_VAULT_IDL_JSON as { address: string }).address);
  scoring = {
    safetyScore: sdk.safetyScore, checks: sdk.SAFETY_CHECKS, earlySlots: sdk.SAFETY_EARLY_SLOTS, mayhemAgent: sdk.MAYHEM_AGENT,
    launchedHere: (creator, mint) => sdk.inboxPda(program, new PublicKey(mint)).toBase58() === creator,
  };
});

/** A made-up address: the hash of a label. Nobody's wallet. */
const A = (label: string) => new PublicKey(createHash("sha256").update(`scan score test: ${label}`).digest()).toBase58();
const P = BigInt("10000000000000"); // 1% of 1,000,000,000 coins at 6 decimals
const pct = (n: number) => String(P * BigInt(n));
const SUPPLY = String(P * BigInt(100));
const MINT = A("mint");

/** A coin's facts row as FACTS_SQL gives it, scored and clean unless changed. */
const facts = (over: Partial<ScanScoreFacts> = {}): ScanScoreFacts => ({
  mint: MINT, creator: A("creator"), sender: A("sender"), createdSignature: "creation signature", createdTxIndex: 6,
  snapshot: true, earlyNull: false, earlyCapped: false, bad: 0, snapshotSlot: "500001234", supply: SUPPLY,
  creatorHeld: "0", senderHeld: "0", earlyOthersHeld: "0", otherTop: [], earlyBuys: [], otherCoins: 0, ...over,
});
const scored = (r: ScoreRead): SafetyResult => {
  assert.equal(r.state, "scored");
  return (r as { state: "scored"; result: SafetyResult }).result;
};

// ---- the fixed numbers of the words are the SDK's ---------------------------------------------------------------------
test("the numbers the score's words print are the SDK's constants, and the market cap's coin count is the SQL's", () => {
  assert.equal(sdk.SAFETY_MAX, 100);
  assert.ok(SCORE.badge("85").endsWith("of 100") && SCORE.disclaimer.startsWith("Safety score: 100 minus") && SCORE.rule("1").startsWith("Rule: 100 minus"), "the deck's 100 is SAFETY_MAX");
  assert.equal(sdk.SAFETY_LOW_BELOW, 50);
  assert.ok(SCORE.rule("1").endsWith("Under 50 is low."), "the deck's 50 is SAFETY_LOW_BELOW");
  assert.equal(sdk.SAFETY_EARLY_SLOTS, 10);
  assert.match(SCORE.unscored, /first 10 slots/, "the deck's 10 slots are SAFETY_EARLY_SLOTS");
  assert.equal(PRICE_MAX_AGE_SECS, sdk.PYTH_PRICE_MAX_AGE_SECS, "a US dollar figure uses a price no older than the SDK's limit");
  assert.equal(QUOTE_WSOL, sdk.WSOL_MINT.toBase58());
  assert.equal(QUOTE_USDC, sdk.USDC_MINT.toBase58());
  // "price times 1,000,000,000 coins": the curve's market cap is the reserves' ratio times 10^9 coins of 10^6 base units
  for (const rule of [MCAP.ruleUsd("14:02"), MCAP.ruleSol]) assert.match(rule, /times 1,000,000,000 coins/);
  assert.match(readFileSync("lib/scan-read.ts", "utf8"), /div\(c\.virtual_quote_reserves \* 1000000000000000, c\.virtual_token_reserves\)/);
  // no other figure is typed into the deck's own lines
  const fixed = [SCORE.label, SCORE.disclaimer, SCORE.badge("X"), SCORE.badgeLow("X"), SCORE.notScored, SCORE.notScoredSpoken, SCORE.title, SCORE.rule("X"), SCORE.none, SCORE.unscored, SCORE.unscoredPartial,
    ...Object.values(CHECK_NAMES), MCAP.label, MCAP.spoken, MCAP.notMeasured, MCAP.ruleUsd("X"), MCAP.ruleSol, MCAP.usd("X"), MCAP.sol("X"), MCAP.usdc("X")];
  for (const line of fixed) for (const figure of (line.match(/\d[\d,]*/g) ?? []).map((f) => f.replace(/,$/, ""))) assert.ok(["100", "0", "50", "10", "1,000,000,000"].includes(figure), `${figure} in: ${line}`);
});

// ---- the score's words (spec S3.5) ------------------------------------------------------------------------------------
test("the score's deck says what a check counts and nothing about anyone's intent, and says price only in the market cap's rule", async () => {
  const rules = Object.values(ruleLines(sdk.SAFETY_CHECKS, sdk.SAFETY_EARLY_SLOTS));
  const lines = [...ALL, ...rules];
  const RULE_LINES = [MCAP.ruleUsd("14:02"), MCAP.ruleSol];
  for (const line of lines) {
    const low = line.toLowerCase();
    if (/\bprice/.test(low)) assert.ok(RULE_LINES.includes(line), `price outside the market cap's rule: ${line}`);
    if (/not advice/.test(low)) assert.equal(line, SCORE.disclaimer, line);
    assert.ok(!/\bsafe/.test(low.replace(/safety score/g, "")), `safe outside "Safety score": ${line}`);
    for (const banned of [/\brating/, /\bverdict/, /\balert/, /\brisk/, /\bwarn/, /\brug/, /\bscam/, /\bsuspicious/, /\bbest\b/, /\btrending/, /\bpick/, /\bshould\b/, /\brecommend/, /\bbuy now/, /\bsell/]) {
      assert.ok(!banned.test(low), `${banned} in: ${line}`);
    }
    for (const never of ["insider", "cabal", "dump", "exit liquidity", "controlled by", "same owner", "coordinated", "collud", "manipulat", "fake", "wash trad"]) assert.ok(!low.includes(never), `${never} in: ${line}`);
    for (const word of [/bundl/, /sniper/, /\bkol/, /whale/]) assert.ok(!word.test(low), `${word} in: ${line}`);
  }
  // the deck never takes a coin's name or ticker as such (as lib/copy/scan.ts)
  assert.ok(!/\((?:name|symbol|ticker|label): string\)/.test(readFileSync("lib/copy/score.ts", "utf8")));
  // the reasons of the spec, word for word
  assert.equal(REASONS.creatorHolds("12.4%"), "Creator wallets hold 12.4% of supply");
  assert.equal(REASONS.otherHolders(1, "26.0%"), "One other wallet holds 26.0% of supply");
  assert.equal(REASONS.inCreation(1), "1 wallet bought in the creation transaction");
  assert.equal(REASONS.creatorPaid(1), "Creator paid buy fees for 1 wallet");
  assert.equal(REASONS.rightBehind(1), "1 wallet bought right behind creation");
  assert.equal(REASONS.otherCoinsOver("20"), "Creator wallet made more than 20 other coins");
  assert.equal(SCORE.moreSpoken(1), "and 1 more check took points");
  assert.equal(SCORE.moreSpoken(3), "and 3 more checks took points");
  assert.equal(AGE.spoken(1, "m"), "created 1 minute ago");
  assert.equal(AGE.spoken(3, "d"), "created 3 days ago");
});

// ---- the market cap (spec S2.3) ---------------------------------------------------------------------------------------
test("a figure in a few characters: to two decimals under 10, one under 100, whole under 1,000, then K, M and B, rounded half up", () => {
  const SOL = (text: string) => BigInt(text) * BigInt(1_000_000_000);
  const cases: [bigint, string][] = [
    [BigInt(0), "0.00"], [BigInt(1), "0.00"], [BigInt(5_000_000), "0.01"], [BigInt(9_870_000_000), "9.87"], [BigInt(9_995_000_000), "10.0"], [BigInt(31_200_000_000), "31.2"],
    [BigInt(99_950_000_000), "100"], [SOL("980"), "980"], [BigInt(999_499_999_999), "999"], [BigInt(999_500_000_000), "1.0K"], [SOL("12400"), "12.4K"], [SOL("12450"), "12.5K"],
    [SOL("12449"), "12.4K"], [SOL("99949"), "99.9K"], [SOL("99950"), "100K"], [SOL("123000"), "123K"], [SOL("999499"), "999K"], [SOL("999500"), "1.00M"],
    [SOL("1234000"), "1.23M"], [SOL("12300000"), "12.3M"], [SOL("123000000"), "123M"], [SOL("1230000000"), "1.23B"], [SOL("999499999999"), "999B"],
  ];
  for (const [units, text] of cases) assert.equal(compactFigure(units, 9), text, String(units));
  // a thousand billion and more is not printed at all, nor anything that is not an amount
  assert.equal(compactFigure(SOL("999500000000"), 9), null);
  assert.equal(compactFigure(BigInt(-1), 9), null);
  assert.equal(compactFigure(BigInt(1), -1), null);
  assert.equal(compactFigure(BigInt(1), 1.5), null);
  assert.equal(compactFigure(12 as unknown as bigint, 9), null);
  // whatever the amount: the pinned shape, never a negative, NaN or an empty string
  let seed = 7;
  for (let i = 0; i < 3000; i += 1) {
    seed = (seed * 48271) % 2147483647;
    const units = BigInt(seed) ** BigInt(1 + (i % 3)) / BigInt(1 + (i % 97));
    const text = compactFigure(units, [0, 6, 9][i % 3]);
    if (text !== null) assert.match(text, /^\d{1,3}(\.\d{1,2})?[KMB]?$/, `${units}: ${text}`);
  }
});

test("a market cap prints in US dollars only with a price, in SOL without one, in USDC for USDC, and any other quote is not measured", () => {
  const usd = { price: "10000000000", expo: -8 }; // 100 US dollars a SOL, made up
  assert.deepEqual(mcOf("31200000000", QUOTE_WSOL, null), { kind: "sol", text: "31.2 SOL" });
  assert.deepEqual(mcOf("31200000000", "11111111111111111111111111111111", null), { kind: "sol", text: "31.2 SOL" }, "the zero key is SOL");
  assert.deepEqual(mcOf("31200000000", QUOTE_WSOL, usd), { kind: "usd", text: "$3.1K" });
  assert.deepEqual(mcOf("412500000000", QUOTE_WSOL, usd), { kind: "usd", text: "$41.3K" });
  assert.deepEqual(mcOf("3727865796", QUOTE_USDC, usd), { kind: "usdc", text: "3.7K USDC" }, "USDC is never turned into another currency");
  for (const [cap, quote] of [[null, QUOTE_WSOL], ["", QUOTE_WSOL], ["-5", QUOTE_WSOL], ["1.5", QUOTE_WSOL], ["31200000000", A("a made-up quote")], ["999500000000000000000", QUOTE_WSOL]] as const) {
    assert.deepEqual(mcOf(cap, quote, null), { kind: "none", text: MCAP.notMeasured }, `${cap} ${quote}`);
  }
  // exact: cap * price * 10^6 / 10^(9 - expo), rounded down
  assert.equal(usdMicro(BigInt(31_200_000_000), { price: "5900000100", expo: -8 }), BigInt(1_840_800_031));
  assert.equal(usdMicro(BigInt(1), { price: "1", expo: 5 }), BigInt(100));
  for (const bad of [{ price: "0", expo: -8 }, { price: "-1", expo: -8 }, { price: "1e5", expo: -8 }, { price: "5", expo: 1.5 }, { price: "5", expo: -31 }]) assert.equal(usdMicro(BigInt(1), bad), null);
  assert.equal(clockText("2026-12-09T14:02:59.999Z"), "14:02");
  assert.equal(clockText("not a time"), null);
  assert.equal(mcRuleLine("14:02"), MCAP.ruleUsd("14:02"));
  assert.equal(mcRuleLine(null), MCAP.ruleSol);
});

// ---- a coin's age -----------------------------------------------------------------------------------------------------
test("a coin's age: whole seconds, minutes, hours, then days, always rounded down", () => {
  const at = Date.parse("2026-12-09T12:00:00.000Z");
  const ago = (seconds: number) => new Date(at - seconds * 1000).toISOString();
  const cases: [number, string, string][] = [
    [0, "0s", "created 0 seconds ago"], [1, "1s", "created 1 second ago"], [59.9, "59s", "created 59 seconds ago"], [60, "1m", "created 1 minute ago"], [3599, "59m", "created 59 minutes ago"],
    [3600, "1h", "created 1 hour ago"], [86_399, "23h", "created 23 hours ago"], [86_400, "1d", "created 1 day ago"], [86_400 * 1234, "1,234d", "created 1234 days ago"],
  ];
  for (const [seconds, short, spoken] of cases) {
    assert.equal(ageShort(ago(seconds), at), short, String(seconds));
    assert.equal(ageSpoken(ago(seconds), at), spoken, String(seconds));
  }
  assert.deepEqual(ageParts(ago(-30), at), { count: 0, unit: "s" }, "a creation ahead of the clock is 0 seconds old");
  for (const bad of ["", "yesterday", null, 5]) assert.equal(ageShort(bad, at), null);
  assert.equal(ageShort(ago(5), Number.NaN), null);
});

// ---- the score (spec S3.3) ----------------------------------------------------------------------------------------------
test("a coin is scored only with a snapshot that looked for its early wallets, its 0008 facts, a supply and lists that read; never from part of them", () => {
  assert.deepEqual(scoreRead(undefined, scoring), { state: "unscored", why: "snapshot" });
  assert.deepEqual(scoreRead(facts({ snapshot: false }), scoring), { state: "unscored", why: "snapshot" });
  assert.deepEqual(scoreRead(facts({ earlyNull: true }), scoring), { state: "unscored", why: "snapshot" });
  const partial: Partial<ScanScoreFacts>[] = [
    { earlyCapped: true }, { bad: 1 }, { createdTxIndex: null }, { otherCoins: null }, { supply: "0" }, { supply: null }, { supply: "1e15" }, { snapshotSlot: null },
    { otherTop: "[]" }, { otherTop: [["not an address", "5"]] }, { otherTop: [[A("w"), "-5"]] }, { otherTop: [[A("w")]] },
    { earlyBuys: [[A("w"), 0, "sig", 7, null, "5"]] }, { earlyBuys: [[A("w"), -1, "sig", 7, null, "5", "5"]] }, { earlyBuys: [[A("w"), 0, "sig", 7, null, "5", null]] },
    { creatorHeld: "x" }, { senderHeld: "-1" }, { earlyOthersHeld: "" },
  ];
  for (const over of partial) assert.deepEqual(scoreRead(facts(over), scoring), { state: "unscored", why: "partial" }, JSON.stringify(over));
  // what the SDK refuses is no score either, never a guess
  const throwing: Scoring = { ...scoring, safetyScore: () => { throw new RangeError("no"); } };
  assert.deepEqual(scoreRead(facts(), throwing), { state: "unscored", why: "partial" });
  // a clean coin: every check at 0 points
  const clean = scored(scoreRead(facts(), scoring));
  assert.equal(clean.score, 100);
  assert.equal(clean.top, null);
  assert.deepEqual(clean.checks.map((c) => c.id), [...sdk.SAFETY_CHECK_IDS]);
  // the facts handed to the SDK are the row's, unchanged: the same result as the SDK's own call
  const row = facts({
    creatorHeld: pct(12), otherTop: [[A("other"), pct(4)]], otherCoins: 6,
    earlyBuys: [[A("early 1"), 0, "creation signature", 6, A("sender"), pct(1), pct(1)], [A("early 2"), 0, "own", 8, A("early 2"), pct(1), "0"], [A("early 3"), 3, null, null, null, null, "0"]],
  });
  const viaRead = scored(scoreRead(row, scoring));
  const direct = sdk.safetyScore({
    supply: SUPPLY, snapshotSlot: "500001234", creator: row.creator, sender: row.sender, creatorIsProgram: false, creatorHeld: pct(12), senderHeld: "0", earlyOthersHeld: "0",
    otherTop: [{ wallet: A("other"), amount: pct(4) }], createdSignature: "creation signature", createdTxIndex: 6, otherCoins: 6,
    earlyBuys: [
      { wallet: A("early 1"), offset: 0, signature: "creation signature", txIndex: 6, feePayer: A("sender"), firstBuyAmount: pct(1), held: pct(1) },
      { wallet: A("early 2"), offset: 0, signature: "own", txIndex: 8, feePayer: A("early 2"), firstBuyAmount: pct(1), held: "0" },
      { wallet: A("early 3"), offset: 3, signature: null, txIndex: null, feePayer: null, firstBuyAmount: null, held: "0" },
    ],
  });
  assert.deepEqual(viaRead, direct);
  assert.equal(viaRead.score, 100 - 15 - 15 - 15 - 5, "creator holds 12%, one wallet in the creation, one right behind, 6 other coins");
  // a coin launched here: its creator is the vault's inbox for the coin, and the locked dev buy it holds takes no points
  const program = new PublicKey((sdk.BOP_VAULT_IDL_JSON as { address: string }).address);
  const inbox = sdk.inboxPda(program, new PublicKey(MINT)).toBase58();
  assert.equal(scored(scoreRead(facts({ creator: inbox, creatorHeld: pct(21) }), scoring)).score, 100);
  assert.equal(scored(scoreRead(facts({ creatorHeld: pct(21) }), scoring)).score, 70, "more than 20% held by any other creator takes 30 points");
  assert.deepEqual(factsParams(["m"], scoring), [["m"], sdk.MAYHEM_AGENT, 21, 10]);
  // the facts a row gives are passed as they are
  const ok = safetyFactsOf(facts(), false);
  assert.ok(typeof ok === "object" && ok.createdTxIndex === 6 && ok.creatorIsProgram === false);
});

test("a tile's score: the number, low under 50, and for a low one its top reason and how many other checks took points", () => {
  const low = scored(scoreRead(facts({ creatorHeld: pct(40), earlyOthersHeld: pct(45) }), scoring));
  assert.equal(low.score, 15);
  assert.deepEqual(tileScore({ state: "scored", result: low }), { kind: "scored", value: 15, low: true, reason: "Creator wallets hold 40.0% of supply", more: 1 });
  const fine = scored(scoreRead(facts({ creatorHeld: pct(12) }), scoring));
  assert.deepEqual(tileScore({ state: "scored", result: fine }), { kind: "scored", value: 85, low: false, reason: null, more: 0 });
  assert.deepEqual(tileScore({ state: "unscored", why: "partial" }), { kind: "unscored" });
  assert.deepEqual(tileScore({ state: "unscored", why: "snapshot" }), { kind: "unscored" });
});

test("each check's reason prints its figure: shares cut to one decimal, counts in words that fit", () => {
  const check = (c: unknown) => reasonOf(c as SafetyCheck);
  assert.equal(check({ id: "creatorHolds", points: 15, figure: { shareBps: 1239 } }), "Creator wallets hold 12.3% of supply", "cut, never rounded up");
  assert.equal(check({ id: "earlyHold", points: 30, figure: { shareBps: 10000 } }), "Early wallets hold 100.0% of supply");
  assert.equal(check({ id: "earlyHold", points: 5, figure: { shareBps: 9 } }), "Early wallets hold 0.0% of supply");
  assert.equal(check({ id: "otherHolders", points: 15, figure: { wallets: 10, shareBps: 4500, largestBps: 450, by: "sum" } }), "10 other wallets hold 45.0% of supply");
  assert.equal(check({ id: "otherHolders", points: 55, figure: { wallets: 4, shareBps: 4800, largestBps: 4500, by: "largest" } }), "One other wallet holds 45.0% of supply");
  assert.equal(check({ id: "otherHolders", points: 5, figure: { wallets: 1, shareBps: 2600, largestBps: 2600, by: "sum" } }), "One other wallet holds 26.0% of supply");
  assert.equal(check({ id: "creatorTx", points: 55, figure: { wallets: 3, inCreation: 3, creatorPaid: 0, boughtBps: 2700, heldBps: 1200 } }), "3 wallets bought in the creation transaction");
  assert.equal(check({ id: "creatorTx", points: 15, figure: { wallets: 3, inCreation: 1, creatorPaid: 2, boughtBps: 10, heldBps: 0 } }), "Creator paid buy fees for 2 wallets");
  assert.equal(check({ id: "rightBehind", points: 15, figure: { wallets: 2, boughtBps: 200, heldBps: 200 } }), "2 wallets bought right behind creation");
  assert.equal(check({ id: "sharedTx", points: 15, figure: { wallets: 3, groups: 1, boughtBps: 300, heldBps: 300 } }), "3 wallets shared one buy transaction");
  assert.equal(check({ id: "sharedTx", points: 30, figure: { wallets: 5, groups: 2, boughtBps: 600, heldBps: 0 } }), "5 wallets shared buy transactions");
  assert.equal(check({ id: "onePayer", points: 5, figure: { wallets: 3, payers: 1, boughtBps: 150 } }), "One address paid fees for 3 wallets");
  assert.equal(check({ id: "otherCoins", points: 5, figure: { coins: 5, capped: false } }), "Creator wallet made 5 other coins");
  assert.equal(check({ id: "otherCoins", points: 15, figure: { coins: 21, capped: true } }), "Creator wallet made more than 20 other coins");
});

test("each check's rule line is written from the SDK's table, so the words follow the numbers", () => {
  const lines = ruleLines(sdk.SAFETY_CHECKS, sdk.SAFETY_EARLY_SLOTS);
  assert.deepEqual(Object.keys(lines), [...sdk.SAFETY_CHECK_IDS]);
  for (const line of Object.values(lines)) assert.match(line, /^Rule: /);
  const share = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  const T = sdk.SAFETY_CHECKS;
  for (const s of T.creatorHolds.heldOver) assert.ok(lines.creatorHolds.includes(`more than ${share(s.bps)}, ${s.points} points`), lines.creatorHolds);
  for (const s of T.earlyHold.heldOver) assert.ok(lines.earlyHold.includes(`more than ${share(s.bps)}, ${s.points} points`), lines.earlyHold);
  assert.ok(lines.earlyHold.includes(`first ${sdk.SAFETY_EARLY_SLOTS} slots`));
  for (const s of [...T.otherHolders.sumOver, ...T.otherHolders.largestOver]) assert.ok(lines.otherHolders.includes(`more than ${share(s.bps)}, ${s.points} points`), lines.otherHolders);
  assert.ok(lines.otherHolders.includes(`the ${T.otherHolders.wallets} largest holders`));
  for (const id of ["creatorTx", "rightBehind", "sharedTx"] as const) {
    for (const s of T[id].boughtFrom) assert.ok(lines[id].includes(`${share(s.bps)} or more, ${s.points} points`), lines[id]);
    assert.ok(lines[id].includes(`Any such wallet: ${T[id].anyWallet} points`) && lines[id].includes(`hold ${share(T[id].stillHeldFromBps)} or more`), lines[id]);
  }
  assert.ok(lines.rightBehind.includes(`at most ${T.rightBehind.places} places behind`));
  assert.ok(lines.sharedTx.startsWith(`Rule: ${T.sharedTx.minWallets} or more`));
  assert.ok(lines.onePayer.includes(`${T.onePayer.minWallets} or more`) && lines.onePayer.includes(`: ${T.onePayer.anyGroup} points`));
  for (const s of T.otherCoins.countFrom) assert.ok(lines.otherCoins.includes(`${s.count} or more, ${s.points} points`), lines.otherCoins);
  assert.ok(lines.otherCoins.includes(`more than ${T.otherCoins.countedUpTo - 1}.`));
  // a table with other numbers gives other words: nothing of a rule is typed in the deck
  const moved = structuredClone(T) as unknown as { creatorHolds: { heldOver: { bps: number; points: number }[] } };
  moved.creatorHolds.heldOver[0] = { bps: 750, points: 7 };
  assert.match(ruleLines(moved as unknown as Scoring["checks"], 12).creatorHolds, /more than 7\.5%, 7 points/);
  assert.match(ruleLines(T, 12).earlyHold, /first 12 slots/);
});

test("the coin view's score section: every check in the SDK's order with its rule and points, or why there is no score", () => {
  const view = coinScoreView({ state: "scored", result: scored(scoreRead(facts({ creatorHeld: pct(40), earlyOthersHeld: pct(45) }), scoring)) }, scoring);
  assert.equal(view.title, SCORE.title);
  assert.equal(view.disclaimer, SCORE.disclaimer);
  assert.ok(view.state === "scored");
  assert.equal(view.badge, "Safety score 15 of 100, low");
  assert.equal(view.rule, SCORE.rule("500,001,234"));
  assert.deepEqual(view.checks.map((c) => c.id), [...sdk.SAFETY_CHECK_IDS]);
  assert.deepEqual(view.checks.map((c) => c.name), sdk.SAFETY_CHECK_IDS.map((id) => CHECK_NAMES[id]));
  const rules = ruleLines(sdk.SAFETY_CHECKS, sdk.SAFETY_EARLY_SLOTS);
  for (const c of view.checks) {
    assert.equal(c.rule, rules[c.id]);
    assert.equal(c.pointsText, SCORE.points(c.points));
    assert.equal(c.reason === null, c.points === 0, c.id);
  }
  assert.equal(view.checks[0].reason, "Creator wallets hold 40.0% of supply");
  assert.equal(view.none, null);
  const clean = coinScoreView({ state: "scored", result: scored(scoreRead(facts(), scoring)) }, scoring);
  assert.ok(clean.state === "scored" && clean.none === SCORE.none && clean.badge === "Safety score 100 of 100" && clean.checks.every((c) => c.points === 0 && c.pointsText === "0 points"));
  assert.deepEqual(coinScoreView({ state: "unscored", why: "snapshot" }, scoring), { title: SCORE.title, disclaimer: SCORE.disclaimer, state: "unscored", line: SCORE.unscored });
  assert.deepEqual(coinScoreView({ state: "unscored", why: "partial" }, scoring), { title: SCORE.title, disclaimer: SCORE.disclaimer, state: "unscored", line: SCORE.unscoredPartial });
  assert.deepEqual(coinScoreView(undefined, scoring), { title: SCORE.title, disclaimer: SCORE.disclaimer, state: "unscored", line: SCORE.unscored });
});

// ---- one tile ---------------------------------------------------------------------------------------------------------
const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const coin = (n: number, over: Partial<HomeCoin> = {}): HomeCoin => ({
  mint: A(`coin ${n}`), name: `sample coin ${n}`, symbol: `S${n}`, createdSlot: String(500_000_000 + n * 10), createdAt: new Date(NOW - n * 60_000).toISOString(),
  picture: true, quoteMint: QUOTE_WSOL, cap: "31200000000", ...over,
});
test("a tile carries the coin's key, link, name, letters, tone, picture path, age, market cap and score", () => {
  const c = coin(5);
  const tile = homeTile(c, { nowMs: NOW, usd: null }, { state: "unscored", why: "snapshot" });
  assert.deepEqual(tile, {
    key: `${c.createdSlot}.${c.mint}`, mint: c.mint, createdSlot: c.createdSlot, href: scanCoinPath(c.mint), name: "sample coin 5", ticker: "S5", letters: "S5", tone: toneOf(c.mint),
    picture: `/api/scan/image/${c.mint}`, shortMint: `${c.mint.slice(0, 4)}…${c.mint.slice(-4)}`, createdAt: c.createdAt, createdStamp: "2026-12-09 11:55", age: "5m", ageSpoken: "created 5 minutes ago",
    mc: { kind: "sol", text: "31.2 SOL" }, score: { kind: "unscored" },
  } satisfies HomeTile);
  assert.equal(scanPicturePath(c.mint), `/api/scan/image/${c.mint}`);
  // no picture named: the letters alone; no name or ticker that may be printed: the shortened mint and its first letters
  const bare = homeTile(coin(6, { picture: false, name: null, symbol: null }), { nowMs: NOW, usd: { price: "10000000000", expo: -8 } }, { state: "unscored", why: "partial" });
  assert.equal(bare.picture, null);
  assert.equal(bare.name, bare.shortMint);
  assert.equal(bare.ticker, null);
  assert.equal(bare.letters, A("coin 6").slice(0, 2));
  assert.deepEqual(bare.mc, { kind: "usd", text: "$3.1K" });
  // letters are whole characters, never half of one
  assert.equal(homeTile(coin(7, { symbol: "\u{1F9F1}XY" }), { nowMs: NOW, usd: null }, { state: "unscored", why: "snapshot" }).letters, "\u{1F9F1}X");
  // the tone is the platform's board rule (components/coin-showcase/CoinPicture.tsx), so a coin looks the same on both
  const board = readFileSync("components/coin-showcase/CoinPicture.tsx", "utf8");
  assert.match(board, /const TONES = \["green", "butter", "peach", "blush", "mint"\] as const;/);
  assert.match(board, /sum = \(sum \+ mint\.charCodeAt\(i\) \* \(i \+ 1\)\) % 9973;/);
  assert.deepEqual([...TONES], ["green", "butter", "peach", "blush", "mint"]);
  const seen = new Set(Array.from({ length: 50 }, (_, i) => toneOf(A(`tone ${i}`))));
  assert.equal(seen.size, TONES.length, "every tone is used");
});

// ---- the list and its pages (spec S1.3) -------------------------------------------------------------------------------
const tilesOf = (count: number, first = 0) => Array.from({ length: count }, (_, i) => homeTile(coin(first + i + 1), { nowMs: NOW, usd: null }, { state: "unscored", why: "snapshot" }));
const list = (page: ScanPage, tiles: HomeTile[], over: Partial<HomeList> = {}): HomeList => ({
  state: "ok", tiles, page, newerExists: false, olderExists: false, readAt: null, network: "localnet", priceAt: null, listedAt: new Date(NOW).toISOString(), ...over,
});
test("one read takes up to HOME_BATCH coins and the browser shows the whole rows that fit: the first ones, or the last after a turn towards newer coins", () => {
  assert.equal(HOME_BATCH, 80);
  assert.match(readFileSync("lib/scan-read.ts", "utf8"), /const limit = HOME_BATCH \+ 1;/);
  assert.deepEqual(visibleWindow("first", 80, 24), { start: 0, end: 24 });
  assert.deepEqual(visibleWindow("after", 80, 24.9), { start: 0, end: 24 });
  assert.deepEqual(visibleWindow("from", 10, 24), { start: 0, end: 10 });
  assert.deepEqual(visibleWindow("before", 80, 24), { start: 56, end: 80 });
  assert.deepEqual(visibleWindow("before", 10, 24), { start: 0, end: 10 });
  assert.deepEqual(visibleWindow("first", 80, 0), { start: 0, end: 1 }, "one shows whenever there is one");
  assert.deepEqual(visibleWindow("before", 80, -3), { start: 79, end: 80 });
  assert.deepEqual(visibleWindow("first", 0, 24), { start: 0, end: 0 });
  assert.deepEqual(visibleWindow("first", 80, Number.NaN), { start: 0, end: 80 }, "no measure yet: all of them");
  assert.deepEqual(visibleWindow("before", 80, Number.POSITIVE_INFINITY), { start: 0, end: 80 });
  assert.deepEqual(visibleWindow("first", -1, 5), { start: 0, end: 0 });
});

test("the pager's links come from the tiles shown, and a link with nowhere to go is off and points at the page itself", () => {
  const tiles = tilesOf(80);
  const first: ScanPage = { filter: "all", dir: "first" };
  const top = list(first, tiles, { olderExists: true });
  const shown = visibleWindow("first", tiles.length, 24);
  const links = homeLinks(top, shown);
  assert.deepEqual(links.newer, { href: "/", off: true });
  assert.deepEqual(links.older, { href: listPath({ filter: "all", dir: "after", cursor: rowKey(tiles[23]) }), off: false }, "older than the last tile shown, not the last tile read");
  assert.deepEqual(links.newest, { href: "/", off: true });
  // a page turned towards newer coins shows its last tiles: newer before the first of them
  const before: ScanPage = { filter: "curve", dir: "before", cursor: rowKey(tiles[79]) };
  const back = list(before, tiles, { newerExists: true, olderExists: true });
  const win = visibleWindow("before", tiles.length, 24);
  const b = homeLinks(back, win);
  assert.equal(b.newer.href, listPath({ filter: "curve", dir: "before", cursor: rowKey(tiles[56]) }));
  assert.equal(b.older.href, listPath({ filter: "curve", dir: "after", cursor: rowKey(tiles[79]) }));
  assert.deepEqual(b.newest, { href: "/?show=curve", off: false });
  // a short last page: nothing older
  const end = homeLinks(list({ filter: "all", dir: "after", cursor: rowKey(tiles[0]) }, tiles.slice(0, 5), { newerExists: true }), visibleWindow("after", 5, 24));
  assert.equal(end.older.off, true);
  assert.equal(end.newer.off, false);
  // nothing shown, or a list that did not read: every link is off
  for (const l of [list(first, [], {}), list(first, tiles, { state: "down" })]) {
    const none = homeLinks(l, visibleWindow("first", l.tiles.length, 24));
    assert.ok(none.newer.off && none.older.off);
  }
  // every address starts at the one path lib/scan-link.ts gives: home here, /scan with both switches on (test/groundwork-screens.test.ts)
  assert.equal(HOME_LIST_PATH, "/");
  // the pinned page at the newest end: "newest" is off there too
  const pinned = list({ filter: "all", dir: "from", cursor: rowKey(tiles[0]) }, tiles, { olderExists: true });
  assert.equal(homeLinks(pinned, shown).newest.off, true);
  assert.equal(homeLinks({ ...pinned, newerExists: true }, shown).newest.off, false);
});

test("a page at the newest end is pinned to its first tile, a short one fills at once, and every state has its line", () => {
  const tiles = tilesOf(30);
  const first: ScanPage = { filter: "all", dir: "first" };
  assert.deepEqual(homePin(list(first, tiles), visibleWindow("first", 30, 12)), { filter: "all", dir: "from", cursor: rowKey(tiles[0]) });
  assert.equal(homePin(list(first, tiles, { state: "down" }), visibleWindow("first", 30, 12)), null);
  assert.equal(homePin(list({ filter: "all", dir: "after", cursor: rowKey(tiles[0]) }, tiles), visibleWindow("after", 30, 12)), null);
  assert.equal(homePin(list({ filter: "all", dir: "before", cursor: rowKey(tiles[0]) }, tiles, { newerExists: true }), visibleWindow("before", 30, 12)), null);
  const short = list({ filter: "completed", dir: "before", cursor: rowKey(tiles[0]) }, tiles.slice(0, 4));
  assert.deepEqual(homeShortTop(short, 12), { filter: "completed", dir: "from", cursor: rowKey(tiles[0]) });
  assert.equal(homeShortTop(short, 4), null);
  assert.equal(homeShortTop({ ...short, newerExists: true }, 12), null);
  assert.equal(homeMessage(list(first, [], { state: "off" })), SCAN.off);
  assert.equal(homeMessage(list(first, [], { state: "down" })), SCAN.down);
  assert.equal(homeMessage(list(first, [])), SCAN.empty);
  assert.equal(homeMessage(list({ filter: "curve", dir: "first" }, [])), SCAN.emptyFilter);
  assert.equal(homeMessage(list({ filter: "all", dir: "after", cursor: rowKey(tiles[0]) }, [])), SCAN.pastEnd);
  assert.equal(homeMessage(list(first, tiles)), null);
  assert.equal(homePastEnd(list({ filter: "all", dir: "after", cursor: rowKey(tiles[0]) }, [])), true);
  assert.equal(homePastEnd(list(first, [])), false);
  assert.equal(homePageStatus(list(first, tiles), { start: 0, end: 3 }), SCAN.pageStatus("2026-12-09 11:59", "2026-12-09 11:57"));
  assert.equal(homePageStatus(list(first, tiles), { start: 0, end: 0 }), null);
  assert.equal(homePageStatus(list(first, tiles), { start: 0, end: 31 }), null);
});
