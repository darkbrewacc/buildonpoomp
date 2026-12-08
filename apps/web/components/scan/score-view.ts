import { SCAN } from "@/lib/copy/scan";
import { CHECK_NAMES, MCAP } from "@/lib/copy/score";
import { coinScoreView, mcRuleLine, ruleLines, toneOf, type CoinScoreView, type McView, type ScanCoinFacts, type Scoring, type Tone } from "@/lib/scan";

// What the coin's view (ScanCoin.tsx) prints of the safety score and the coin's picture and market cap, as plain
// data made on the server. Built only from lib/scan.ts and the copy decks: nothing is worded here.

type CheckId = keyof typeof CHECK_NAMES;
/** One check as the coin's view lists it: its name, its rule, and what it found (points and why) or "Not measured yet". */
export type CheckRow = { id: CheckId; name: string; rule: string; points: string | null; reason: string | null };
export type ScoreSection = { view: CoinScoreView; checks: CheckRow[] };

/**
 * The safety score's section: every check in the SDK's order, each with its rule built from SAFETY_CHECKS
 * (lib/scan.ts ruleLines). A coin with no score still lists every check and its rule, each "Not measured yet", so the
 * rules can be read before a score exists.
 */
export function scoreSection(facts: ScanCoinFacts, scoring: Pick<Scoring, "checks" | "earlySlots">): ScoreSection {
  const view = coinScoreView(facts.score, scoring);
  if (view.state === "scored") {
    return { view, checks: view.checks.map((c) => ({ id: c.id as CheckId, name: c.name, rule: c.rule, points: c.pointsText, reason: c.reason })) };
  }
  const rules = ruleLines(scoring.checks, scoring.earlySlots);
  const ids = Object.keys(CHECK_NAMES) as CheckId[];
  return { view, checks: ids.map((id) => ({ id, name: CHECK_NAMES[id], rule: rules[id], points: null, reason: SCAN.notMeasured })) };
}

/** The coin's picture (its route, or its two letters on a tone) and its market cap with the rule it is counted by. */
export type CoinMark = { mint: string; picture: boolean; letters: string; tone: Tone; mc: McView | null; mcLabel: string; mcSpoken: string; mcRule: string | null };
export function coinMark(facts: ScanCoinFacts): CoinMark {
  const { coin } = facts;
  return {
    mint: coin.mint, picture: Boolean(facts.picture), letters: Array.from(coin.symbol ?? coin.mint).slice(0, 2).join(""), tone: toneOf(coin.mint),
    mc: facts.mc ?? null, mcLabel: MCAP.label, mcSpoken: MCAP.spoken, mcRule: facts.mc ? mcRuleLine(facts.priceAt ?? null) : null,
  };
}
