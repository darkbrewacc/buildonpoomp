// Copy for the builder index's list on home (components/groundwork/, the owner's change of 2026-12-23): the words
// around the rows. The verdicts, the filters, the score's own lines and the list's states are in lib/copy/groundwork.ts.
// Each line here follows the rules written at the top of that file: what was observed, never advice, never a price.
// A token's name and ticker are a stranger's words: no line here is built around one (the row joins them itself).
import { ago, int, plural } from "../groundwork/format";
import type { Verdict } from "../groundwork/types";
import { SCORE, VERDICT_LABELS } from "./groundwork";

/** Home's strip while the index is home: the page's one h1 and poomp's line (his voice: lowercase, misspelled). */
export const STRIP = {
  title: "see which coins are still being built",
  line: "i red the repos so u dont have to. am brick.",
};

/** The page's own title and description while the index is home. The network's status sentence follows the description. */
export const META = {
  title: "build on poomp: see which coins are still being built",
  description: "An index of Solana tokens that reads public code, project websites and token settings, and says how much public evidence there is that somebody is still building. It is not advice.",
};

/** The share picture while the index is home: its three short lines, and the picture in words. */
export const SHARE = {
  lines: ["see which", "coins are still", "being built."],
  alt: "build on poomp: see which coins are still being built. Poomp, a two-tone brick with googly eyes, beside three soft bricks in green, peach and butter.",
};

export const SEARCH = {
  label: "Search the index",
  placeholder: "name, ticker or address",
  clear: "Clear the search",
  /** The hint while the coin scanner's list is under the field: it still searches the index. */
  fromScanner: "search the builder index",
};

export const INDEX = {
  title: "builder index",
  reading: "Reading the index.",
  /** Where scripts are off: the list is there, at the end of the page. */
  noScript: "Scripts are off here. The list is at the end of this page.",
  /** The list's name for a screen reader. */
  caption: "Tokens in the builder index, highest score first",
  filters: "Which tokens to list",
  pager: "Pages of the index",
  previous: "Previous page",
  next: "Next page",
  /** After a filter's count, for a screen reader: "46 tokens". */
  tokens: "tokens",
  /** A filter nothing is under right now. */
  noneHere: "No token is under this heading right now.",
  showAll: "Show every token",
  /** The same link when search words are what found nothing under one filter: it keeps the words. */
  searchAll: "Search every token",
  /** Row, line 2: the code was found, and the link between it and the token is not confirmed. */
  unconfirmed: "link unconfirmed",
  unconfirmedMeans: "Link unconfirmed: the link between the token and this code is not confirmed.",
  about: "About these scores",
  aboutClose: "Close",
  /** The key to a row's strip of bars. */
  bars: "Bars: commits over the last 52 weeks, two weeks to a bar.",
  scale: "Every token's bars are drawn on one scale, so two tokens can be compared.",
  scanner: "coin scanner",
};

/** The newest push as a row shows it: "push 3h ago", "push just now". `short` comes from agoShort (lib/groundwork/format.ts). */
export const pushedShort = (short: string): string => (short === "now" ? "push just now" : `push ${short} ago`);

/** What a screen reader is told when the list has changed: how many tokens the filter and the search words leave. */
export const matches = (total: number, searched: boolean): string => `${plural(total, "token")} ${!searched ? "listed" : total === 1 ? "matches" : "match"}.`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A row's facts in words, after the token's name: the verdict, the score, the newest push, the commits, and whether
 * the link to the code is confirmed. It says everything the badge and the strip of bars show.
 */
export function rowFacts(tile: { verdict: Verdict; score: number | null; commits90: number | null; pushedAt: string | null; confirmed: boolean | null }, now: number): string {
  const out = [capital(VERDICT_LABELS[tile.verdict])];
  if (tile.verdict !== "scanning" && tile.score !== null) out.push(SCORE.spoken(tile.score));
  const pushed = ago(tile.pushedAt, now);
  if (pushed) out.push(`Last push ${pushed}`);
  if (tile.commits90 !== null && tile.verdict !== "nocode") out.push(`${tile.commits90 === 0 ? "No commits" : `${int(tile.commits90)} ${tile.commits90 === 1 ? "commit" : "commits"}`} in the last 90 days`);
  if (tile.confirmed === false) out.push("The link between this token and this code is not confirmed");
  return `${out.join(". ")}.`;
}

const AT = Date.parse("2026-12-01T00:00:00Z");
const PUSHED = "2026-11-30T21:00:00Z";
export const ALL: string[] = [
  ...SHARE.lines, SHARE.alt,
  ...Object.values(STRIP), ...Object.values(META), ...Object.values(SEARCH), ...Object.values(INDEX),
  pushedShort("3h"), pushedShort("now"),
  matches(1, true), matches(212, true), matches(1, false), matches(1528, false),
  rowFacts({ verdict: "active", score: 94, commits90: 347, pushedAt: PUSHED, confirmed: true }, AT),
  rowFacts({ verdict: "some", score: 52, commits90: 1, pushedAt: PUSHED, confirmed: false }, AT),
  rowFacts({ verdict: "thin", score: 31, commits90: 0, pushedAt: "2026-05-01T00:00:00Z", confirmed: true }, AT),
  rowFacts({ verdict: "nocode", score: 22, commits90: null, pushedAt: null, confirmed: null }, AT),
  rowFacts({ verdict: "scanning", score: null, commits90: null, pushedAt: null, confirmed: null }, AT),
];
