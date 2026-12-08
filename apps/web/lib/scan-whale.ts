// The scanner's whale rule (docs/SCANNER.md sections 4 and 8), in a file that imports nothing: the copy deck prints
// the figure in the rule's own line, and it may not import lib/scan.ts at load.
// The SDK holds the rule (packages/sdk/src/labels.ts: WHALE_MIN_USD, isWhale, whaleReading), and lib/scan.ts reads a
// wallet's reading through the SDK's own whaleReading. This is the figure's mirror for the words, as lib/scan.ts
// mirrors the sniper span, and test/scan.test.ts reads the SDK's file so the two cannot drift apart.

/** A wallet is a whale when a data provider values its whole holdings (SOL and tokens) at more than this many US dollars. The owner's rule of 2026-12-08. */
export const WHALE_MIN_USD = 10_000;

/** "10,000": the figure as the rule's line prints it. */
export const whaleFigure = (usd: number = WHALE_MIN_USD): string => usd.toLocaleString("en-US");
