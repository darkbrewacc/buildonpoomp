// Copy for the pulse index's list on home (components/groundwork/, the owner's change of 2026-12-23): the words
// around the rows. The verdicts, the filters, the score's own lines and the list's states are in lib/copy/groundwork.ts.
// Each line here follows the rules written at the top of that file: what was observed, never advice. A price and its
// change are printed as figures (the owner's decision of 2026-12-23) and nothing is said about them.
// A coin's name and ticker are a stranger's words: no line here is built around one (the row joins them itself).
import { ago, change, compact, plural, usdFull, way } from "../groundwork/format";
import { VERDICTS, type IndexTile, type Verdict } from "../groundwork/types";
import { SCORE, VERDICT_LABELS } from "./groundwork";

/** Home's strip while the index is home: the page's one h1 and poomp's line (his voice: lowercase, misspelled). */
export const STRIP = {
  title: "see which pump.fun coins still have a pulse",
  line: "i chek for a pulse. am brick.",
};

/** The page's own title and description while the index is home. The network's status sentence follows the description. */
export const META = {
  title: "build on poomp: see which pump.fun coins still have a pulse",
  description: "An index of pump.fun coins: each one's price, market cap, holders and launch, and a score for how many public signs there are that people are still behind it. The price is never in the score. It is not advice.",
};

/** The share picture while the index is home: its three short lines, and the picture in words. */
export const SHARE = {
  lines: ["which pump.fun", "coins still have", "a pulse?"],
  alt: "build on poomp: which pump.fun coins still have a pulse? Poomp, a two-tone brick with googly eyes, beside three soft bricks in green, peach and butter.",
};

export const SEARCH = {
  label: "Search the index",
  placeholder: "name, ticker or address",
  clear: "Clear the search",
  /** The hint while the coin scanner's list is under the field: it still searches the index. */
  fromScanner: "search the pulse index",
};

export const INDEX = {
  title: "pulse index",
  reading: "Reading the index.",
  /** Where scripts are off: the list is there, at the end of the page. */
  noScript: "Scripts are off here. The list is at the end of this page.",
  /** The list's name for a screen reader. */
  caption: "Coins in the pulse index, highest score first",
  filters: "Which coins to list",
  pager: "Pages of the index",
  previous: "Previous page",
  next: "Next page",
  /** After a filter's count, for a screen reader: "46 coins". */
  coins: "coins",
  /** A filter nothing is under right now. */
  noneHere: "No coin is under this heading right now.",
  showAll: "Show every coin",
  /** The same link when search words are what found nothing under one filter: it keeps the words. */
  searchAll: "Search every coin",
  about: "About these scores",
  /** The same button where a third link, to the coin scanner, stands on its line: a phone has room for all three then. */
  aboutShort: "About",
  aboutClose: "Close",
  /** The key to a tile's figures: under the list on a wide screen, and in the box of rules on every screen. */
  key: "Under a price: its change in 24 hours, or its age past a day.",
  scanner: "coin scanner",
};

/** The wallets that hold a coin, as a tile shows them: "8.7K holders", the owner's word for them here. */
export const holdersShort = (n: number): string => `${compact(n)} ${Math.round(n) === 1 ? "holder" : "holders"}`;

/** Under an old price on a tile: that it is the price that is old. `short` comes from agoShort (lib/groundwork/format.ts). */
export const oldPrice = {
  wide: (short: string): string => `priced ${short} ago`,
  /** Where the tile has no room for that (the stylesheet decides). */
  narrow: (short: string): string => `old, ${short}`,
};

/** A verdict in its two words, so the narrowest tile can show the first alone: ["strong", " signs"]. Any other stays whole. */
export function verdictWords(verdict: Verdict): [string, string] {
  const label = VERDICT_LABELS[verdict];
  return label.endsWith(" signs") ? [label.slice(0, -6), " signs"] : [label, ""];
}

/** What a screen reader is told when the list has changed: how many coins the filter and the search words leave. */
export const matches = (total: number, searched: boolean): string => `${plural(total, "coin")} ${!searched ? "listed" : total === 1 ? "matches" : "match"}.`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What stands beside a price, in words: "up 2.3% in 24 hours", "not moved in 24 hours", "priced 3 days ago", "no 24h figure". */
export function priceFacts(tile: Pick<IndexTile, "priceAt" | "priceOld" | "change24h">, now: number): string {
  if (tile.priceOld) return `priced ${ago(tile.priceAt, now) ?? "more than a day ago"}`;
  if (tile.change24h === null) return "no 24h figure";
  const to = way(tile.change24h);
  return to === "flat" ? "not moved in 24 hours" : `${to} ${change(tile.change24h)?.slice(1)} in 24 hours`;
}

/**
 * A row's facts in words, after the coin's name: the verdict, the score, its holders, the price in full and what stands
 * under it. It says everything the tile shows, and that a price has no 24 hour figure where the tile shows none.
 */
export function rowFacts(tile: Pick<IndexTile, "verdict" | "score" | "holders" | "priceUsd" | "priceAt" | "priceOld" | "change24h">, now: number): string {
  const out: string[] = [VERDICT_LABELS[tile.verdict]];
  if (tile.verdict !== "scanning" && tile.score !== null) out.push(SCORE.spoken(tile.score));
  if (tile.holders !== null) out.push(plural(tile.holders, "holder"));
  const price = usdFull(tile.priceUsd);
  out.push(price === null ? "no price given" : `price ${price}, ${priceFacts(tile, now)}`);
  return `${out.map(capital).join(". ")}.`;
}

const AT = Date.parse("2026-12-01T00:00:00Z");
const NO_PRICE = { priceUsd: null, priceAt: null, priceOld: null, change24h: null };
const PRICED = { priceUsd: 0.02267392422928215, priceAt: "2026-11-30T21:00:00Z", priceOld: false, change24h: 2.25 };
const OLD = { priceUsd: 0.00000165, priceAt: "2026-11-28T00:00:00Z", priceOld: true, change24h: null };
export const ALL: string[] = [
  ...SHARE.lines, SHARE.alt,
  ...Object.values(STRIP), ...Object.values(META), ...Object.values(SEARCH), ...Object.values(INDEX),
  ...VERDICTS.map((v) => verdictWords(v).join("")), oldPrice.wide("3d"), oldPrice.narrow("3d"), holdersShort(1), holdersShort(53_211),
  matches(1, true), matches(212, true), matches(1, false), matches(565, false),
  priceFacts(PRICED, AT), priceFacts({ ...PRICED, change24h: -12.14 }, AT), priceFacts({ ...PRICED, change24h: 0 }, AT), priceFacts({ ...PRICED, change24h: null }, AT), priceFacts(OLD, AT),
  rowFacts({ verdict: "active", score: 78, holders: 8712, ...PRICED }, AT), rowFacts({ verdict: "thin", score: 22, holders: 1, ...OLD }, AT), rowFacts({ verdict: "scanning", score: null, holders: null, ...NO_PRICE }, AT),
];
