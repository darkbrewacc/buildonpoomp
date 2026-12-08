// Copy for what the coin scanner's list on home and a coin's view say beside the facts (spec S3.5): the safety score
// and its reasons, the market cap, a coin's age and its address. The owner decided on 2026-12-09 that the scanner may
// show a safety score with its reasons, and a market cap in the list on home; nothing else of docs/SCANNER.md section 2
// changes. A wallet is a wallet, not a person: no line here says who is behind a wallet or what anyone meant.
// One file per package under lib/copy/. It exports its strings and `ALL` (every template called on sample values).
// test/copy-rules.test.ts holds each line to the house rules and lets one shape through that no other deck may print:
// a US dollar figure as MCAP.usd prints it ("$12.4K"). test/scan-score.test.ts holds this deck to its own words.
// Templates take figures already formatted (lib/scan.ts formats them). The rule lines of the checks are built in
// lib/scan.ts from the SDK's table of checks (SAFETY_CHECKS), so no step of a rule is typed here. The few numbers in
// the fixed lines below (100, 50, the first 10 slots, 1,000,000,000 coins) are the SDK's constants, and
// test/scan-score.test.ts holds each to its constant.
// No template here takes a coin's name or ticker as such: `coin` is whatever lib/scan.ts calls the coin (coinLabel).

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** The units of a coin's age: seconds, minutes, hours, days. */
export type AgeUnit = "s" | "m" | "h" | "d";
const AGE_WORDS: Record<AgeUnit, [string, string]> = { s: ["second", "seconds"], m: ["minute", "minutes"], h: ["hour", "hours"], d: ["day", "days"] };

export const SCORE = {
  label: "Safety score",
  disclaimer: "Safety score: 100 minus points for each on-chain check that fires. It is not advice.",
  /** The badge's spoken text: the number alone is on the pill, so colour never carries the meaning. */
  badge: (score: string) => `Safety score ${score} of 100`,
  badgeLow: (score: string) => `Safety score ${score} of 100, low`,
  notScored: "not scored yet",
  notScoredSpoken: "Safety score not measured yet",
  more: (count: string) => `+${count} more`,
  moreSpoken: (count: number) => `and ${count} more ${plural(count, "check", "checks")} took points`,
  // the coin's view
  title: "Safety score",
  rule: (slot: string) => `Rule: 100 minus the points of every check below that fires, never under 0, read at the holders snapshot of slot ${slot}. Under 50 is low.`,
  points: (count: number) => `${count} ${plural(count, "point", "points")}`,
  none: "No check took points.",
  unscored: "Not measured yet: a score needs a holders snapshot taken after the coin's first 10 slots were read.",
  /** A coin whose snapshot is there but whose facts are not all stored (rows from before 2026-12, an early list that was cut). */
  unscoredPartial: "Not measured: some facts a score is built from were not stored for this coin, and a score is never built from part of them.",
};

/** Each check's name, in the order the score lists them (the SDK's SAFETY_CHECK_IDS). */
export const CHECK_NAMES = {
  creatorHolds: "Creator wallets hold",
  earlyHold: "Early wallets hold",
  otherHolders: "Other large holders",
  creatorTx: "Bought with the creator",
  rightBehind: "Right behind the creation",
  sharedTx: "Shared buy transactions",
  onePayer: "One fee payer",
  otherCoins: "The creator wallet's other coins",
} as const;

/**
 * Why a check took points, from the figure it took them for. A share is of the supply in the holders snapshot, to one
 * decimal and cut, never rounded up (as lib/holders.ts prints shares).
 */
export const REASONS = {
  creatorHolds: (share: string) => `Creator wallets hold ${share} of supply`,
  earlyHold: (share: string) => `Early wallets hold ${share} of supply`,
  otherHolders: (count: number, share: string) => (count === 1 ? `One other wallet holds ${share} of supply` : `${count} other wallets hold ${share} of supply`),
  otherLargest: (share: string) => `One other wallet holds ${share} of supply`,
  inCreation: (count: number) => `${count} ${plural(count, "wallet", "wallets")} bought in the creation transaction`,
  creatorPaid: (count: number) => `Creator paid buy fees for ${count} ${plural(count, "wallet", "wallets")}`,
  rightBehind: (count: number) => `${count} ${plural(count, "wallet", "wallets")} bought right behind creation`,
  sharedOne: (count: number) => `${count} wallets shared one buy transaction`,
  sharedMany: (count: number) => `${count} wallets shared buy transactions`,
  onePayer: (count: number) => `One address paid fees for ${count} wallets`,
  otherCoins: (count: number) => `Creator wallet made ${count} other ${plural(count, "coin", "coins")}`,
  otherCoinsOver: (limit: string) => `Creator wallet made more than ${limit} other coins`,
};

/**
 * The rule line of each check, from formatted pieces of the SDK's table (lib/scan.ts, ruleLines). A step is one rung of
 * a ladder: a share or a count, and the points it takes. A check takes the highest rung it reaches.
 */
export const RULES = {
  over: (share: string, points: string) => `more than ${share}, ${points} points`,
  atLeast: (share: string, points: string) => `${share} or more, ${points} points`,
  countFrom: (count: string, points: string) => `${count} or more, ${points} points`,
  creatorHolds: (steps: string) =>
    `Rule: what the creator wallets hold in the holders snapshot, as a share of supply: ${steps}. The creator wallets are the creator and the wallet that sent the creation. For a coin launched here, the locked dev buy its vault holds is left out.`,
  earlyHold: (slots: string, steps: string) =>
    `Rule: what the early wallets hold in the holders snapshot, as a share of supply: ${steps}. Early wallets are those whose first buy was in the coin's first ${slots} slots, creator wallets left out.`,
  otherHolders: (count: string, together: string, largest: string) =>
    `Rule: the ${count} largest holders in the holders snapshot that are not creator wallets or early wallets. All of them together: ${together}. The largest one alone: ${largest}. The higher of the two counts.`,
  creatorTx: (any: string, bought: string, held: string) =>
    `Rule: early wallets whose first buy was in the creation transaction, or whose buy fee a creator wallet paid. Any such wallet: ${any} points. By the share of supply their first buys took: ${bought}. One step up when they still hold ${held} or more of supply.`,
  rightBehind: (places: string, any: string, bought: string, held: string) =>
    `Rule: early wallets whose first buy was in the creation slot, at most ${places} places behind the creation transaction in its block. A place that was not stored never counts. Any such wallet: ${any} points. By the share of supply their first buys took: ${bought}. One step up when they still hold ${held} or more of supply. A wallet counted in a check above is not counted again.`,
  sharedTx: (wallets: string, any: string, bought: string, held: string) =>
    `Rule: ${wallets} or more of the other early wallets whose first buys were in one transaction. Any such wallet: ${any} points. By the share of supply their first buys took: ${bought}. One step up when they still hold ${held} or more of supply. A wallet counted in a check above is not counted again.`,
  onePayer: (wallets: string, any: string, bought: string) =>
    `Rule: one address that is neither an early wallet nor a creator wallet paid the buy fees of ${wallets} or more of the other early wallets: ${any} points. By the share of supply their first buys took: ${bought}. A wallet counted in a check above is not counted again.`,
  otherCoins: (steps: string, limit: string) =>
    `Rule: the other coins the scanner read whose creation the same wallet sent (by the creator when no sender is stored): ${steps}. Counted up to more than ${limit}.`,
};

export const MCAP = {
  label: "MC",
  spoken: "Market cap",
  /** A figure in US dollars at Pyth's SOL price: "$12.4K". The one shape test/copy-rules.test.ts lets a "$" through in. */
  usd: (figure: string) => `$${figure}`,
  sol: (figure: string) => `${figure} SOL`,
  usdc: (figure: string) => `${figure} USDC`,
  notMeasured: "not measured",
  ruleUsd: (time: string) => `MC: market cap, the newest trade's price times 1,000,000,000 coins, at Pyth's SOL price read at ${time} UTC. A coin traded in USDC shows USDC.`,
  ruleSol: "MC: market cap, the newest trade's price times 1,000,000,000 coins, in SOL. A coin traded in USDC shows USDC.",
};

export const AGE = {
  short: (count: string, unit: AgeUnit) => `${count}${unit}`,
  spoken: (count: number, unit: AgeUnit) => `created ${count} ${plural(count, AGE_WORDS[unit][0], AGE_WORDS[unit][1])} ago`,
};

export const ADDRESS = {
  copy: (coin: string) => `Copy the address of ${coin}`,
  copied: "Address copied",
  copiedSpoken: (coin: string) => `Address of ${coin} copied to the clipboard.`,
  failed: "Copy failed",
};

export const ALL: string[] = [
  SCORE.label, SCORE.disclaimer, SCORE.badge("85"), SCORE.badgeLow("45"), SCORE.notScored, SCORE.notScoredSpoken, SCORE.more("2"), SCORE.moreSpoken(1), SCORE.moreSpoken(2),
  SCORE.title, SCORE.rule("412,345,678"), SCORE.points(15), SCORE.points(1), SCORE.none, SCORE.unscored, SCORE.unscoredPartial,
  ...Object.values(CHECK_NAMES),
  REASONS.creatorHolds("12.4%"), REASONS.earlyHold("31.0%"), REASONS.otherHolders(10, "44.2%"), REASONS.otherHolders(1, "26.0%"), REASONS.otherLargest("42.0%"),
  REASONS.inCreation(1), REASONS.inCreation(3), REASONS.creatorPaid(1), REASONS.creatorPaid(4), REASONS.rightBehind(1), REASONS.rightBehind(6),
  REASONS.sharedOne(2), REASONS.sharedMany(5), REASONS.onePayer(3), REASONS.otherCoins(1), REASONS.otherCoins(7), REASONS.otherCoinsOver("20"),
  RULES.over("5%", "5"), RULES.atLeast("25%", "55"), RULES.countFrom("5", "5"),
  RULES.creatorHolds("more than 5%, 5 points; more than 10%, 15 points"), RULES.earlyHold("10", "more than 15%, 5 points"),
  RULES.otherHolders("10", "more than 25%, 5 points", "more than 15%, 15 points"), RULES.creatorTx("15", "5% or more, 30 points; 25% or more, 55 points", "10%"),
  RULES.rightBehind("4", "15", "5% or more, 30 points", "10%"), RULES.sharedTx("2", "15", "5% or more, 30 points", "10%"), RULES.onePayer("3", "5", "5% or more, 15 points"),
  RULES.otherCoins("5 or more, 5 points; 20 or more, 15 points", "20"),
  MCAP.label, MCAP.spoken, MCAP.usd("12.4K"), MCAP.usd("980"), MCAP.usd("1.23M"), MCAP.sol("31.2"), MCAP.usdc("12.4K"), MCAP.notMeasured, MCAP.ruleUsd("14:02"), MCAP.ruleSol,
  AGE.short("12", "s"), AGE.short("5", "m"), AGE.short("3", "h"), AGE.short("2", "d"),
  AGE.spoken(1, "s"), AGE.spoken(12, "s"), AGE.spoken(1, "m"), AGE.spoken(5, "m"), AGE.spoken(1, "h"), AGE.spoken(3, "h"), AGE.spoken(1, "d"), AGE.spoken(2, "d"),
  ADDRESS.copy("sample coin 1"), ADDRESS.copied, ADDRESS.copiedSpoken("sample coin 1"), ADDRESS.failed,
];
