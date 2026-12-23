// Copy for the pulse index's list on home (components/groundwork/, the owner's change of 2026-12-23): the words
// around the rows. The verdicts, the filters, the score's own lines and the list's states are in lib/copy/groundwork.ts.
// Each line here follows the rules written at the top of that file: what was observed, never advice, never a price.
// A coin's name and ticker are a stranger's words: no line here is built around one (the row joins them itself).
import { compact, int, plural, span } from "../groundwork/format";
import { CRITERIA, type IndexTile } from "../groundwork/types";
import { CRITERIA_COPY, FINDING, SCORE, VERDICT_LABELS } from "./groundwork";

/** Home's strip while the index is home: the page's one h1 and poomp's line (his voice: lowercase, misspelled). */
export const STRIP = {
  title: "see which pump.fun coins still have a pulse",
  line: "i chek for a pulse. am brick.",
};

/** The page's own title and description while the index is home. The network's status sentence follows the description. */
export const META = {
  title: "build on poomp: see which pump.fun coins still have a pulse",
  description: "An index of pump.fun coins. It reads public sources for each coin's community links, wallets, age, own website and token settings, and says how many signs there are that people are still behind it. It is not advice.",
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
  aboutClose: "Close",
  /** The key to a row's five bars: short under the list, whole in the box of rules. */
  bars: "Bars: the five parts of the score.",
  barsNamed: `The five bars on a coin (the narrowest phones have no room for them) are the five parts of its score, from left to right: ${CRITERIA.map((key) => CRITERIA_COPY[key].name).join(", ")}. A full bar is 100.`,
  scanner: "coin scanner",
};

/** The wallets that hold a coin, as a row shows them: "8.7K wallets". */
export const walletsShort = (n: number): string => `${compact(n)} ${Math.round(n) === 1 ? "wallet" : "wallets"}`;
/** A coin's age as a row shows it: "14mo old", "new". `short` comes from agoShort (lib/groundwork/format.ts). */
export const oldShort = (short: string): string => (short === "now" ? "new" : `${short} old`);

/** What a screen reader is told when the list has changed: how many coins the filter and the search words leave. */
export const matches = (total: number, searched: boolean): string => `${plural(total, "coin")} ${!searched ? "listed" : total === 1 ? "matches" : "match"}.`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A row's facts in words, after the coin's name: the verdict, the score, the wallets that hold it, its age, and the
 * figure of each part. It says everything the badge, line 2 and the five bars show. The age on line 2 counts from the
 * first pool; when the coin graduated at another time, both are said.
 */
export function rowFacts(tile: Pick<IndexTile, "verdict" | "score" | "holders" | "openedAt" | "bornAt" | "born" | "criteria">, now: number): string {
  const out: string[] = [VERDICT_LABELS[tile.verdict]];
  const scored = tile.verdict !== "scanning" && tile.score !== null;
  if (scored) out.push(SCORE.spoken(tile.score as number));
  if (tile.holders !== null) out.push(FINDING.wallets(tile.holders));
  const [opened, age] = [span(tile.openedAt, now), span(tile.bornAt, now)];
  if (opened !== null && opened !== age) out.push(FINDING.age(opened, "pool"));
  if (age !== null) out.push(FINDING.age(age, tile.born));
  const parts = scored ? tile.criteria.filter((part) => part.score !== null) : [];
  if (parts.length > 0) out.push(`parts of the score: ${parts.map((part) => `${CRITERIA_COPY[part.key].name} ${int(part.score as number)}`).join(", ")}`);
  return `${out.map(capital).join(". ")}.`;
}

const AT = Date.parse("2026-12-01T00:00:00Z");
const PART_SCORES = CRITERIA.map((key, i) => ({ key, score: 90 - i * 15 }));
export const ALL: string[] = [
  ...SHARE.lines, SHARE.alt,
  ...Object.values(STRIP), ...Object.values(META), ...Object.values(SEARCH), ...Object.values(INDEX),
  walletsShort(1), walletsShort(8712), oldShort("14mo"), oldShort("now"),
  matches(1, true), matches(212, true), matches(1, false), matches(565, false),
  rowFacts({ verdict: "active", score: 78, holders: 8712, openedAt: "2024-10-01T00:00:00Z", bornAt: "2025-10-01T00:00:00Z", born: "graduated", criteria: PART_SCORES }, AT),
  rowFacts({ verdict: "thin", score: 22, holders: 1, openedAt: "2026-11-30T23:59:50Z", bornAt: "2026-11-30T23:59:50Z", born: "pool", criteria: PART_SCORES }, AT),
  rowFacts({ verdict: "scanning", score: null, holders: null, openedAt: null, bornAt: null, born: null, criteria: [] }, AT),
];
