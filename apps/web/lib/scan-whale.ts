// The scanner's whale rule (docs/SCANNER.md sections 4 and 8), in a file that imports nothing: the copy deck prints
// the share in the rule's own line and lib/scan.ts counts by it, and neither may import the other at load.
// The SDK holds the rule (packages/sdk/src/labels.ts: WHALE_SHARE_BPS, isWhale, whaleRuleFitsTop). This is its mirror,
// as lib/scan.ts mirrors the sniper span, and test/scan.test.ts reads the SDK's file so the two cannot drift apart.

/** The least share of a snapshot's supply that makes a holder a whale, in basis points (100 = 1%). The owner has still to confirm it. */
export const WHALE_SHARE_BPS = 100;

/** "1%", "0.5%": the share as the rule's line prints it. */
export const whalePercent = (bps: number = WHALE_SHARE_BPS): string => `${bps / 100}%`;

/** True when `amount` is at least `bps` basis points of `supply`. Whole-number arithmetic; a supply of zero has no whale. */
export function isWhale(amount: bigint, supply: bigint, bps: number = WHALE_SHARE_BPS): boolean {
  const zero = BigInt(0);
  if (!Number.isInteger(bps) || bps < 1 || bps > 10_000) return false;
  return supply > zero && amount > zero && amount * BigInt(10_000) >= supply * BigInt(bps);
}

/** True when a list of the `topSize` largest holders is sure to hold every whale: at most `10000 / bps` wallets can each hold that share. */
export const whaleRuleFitsTop = (bps: number = WHALE_SHARE_BPS, topSize = 100): boolean => Number.isInteger(bps) && bps >= 1 && bps * topSize >= 10_000;
