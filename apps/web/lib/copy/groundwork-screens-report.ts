// Copy for a coin's report in the pulse index (/check/<mint>): the words around the facts. The facts themselves
// (the verdict, the finding, every check, the score's rule) are worded in lib/copy/groundwork.ts, and this deck holds
// to the same rules: each line says what was read and from where, none says what anyone meant, none is advice, and
// none speaks of a price. A coin's name is a stranger's words: no line here is built around one.
import { int, plural } from "../groundwork/format";
import type { Tone } from "../groundwork/types";

export const REPORT = {
  /** The page's title: the site's words and the shortened address only, never the token's name. */
  pageTitle: (address: string) => `Pulse report, ${address}`,
  description: "What public sources show about whether a coin still has people behind it: its community, age, website, creator's wallet and token settings. It is not advice.",
  back: "back to the index",
  outOf: "score out of 100",
  newTab: " (opens in a new tab)",
};

/** The report's two small dialogs: nothing is held for the address, or nothing could be read. */
export const NO_REPORT = {
  notAddressTitle: "That is not a token address",
  notAddress: "Check the address, or look for the coin by its name in the index.",
  missingTitle: "This address is not in the index yet",
  missing: "The index has no record of this address. Ask for it, and the reader looks it up in the public sources.",
  downTitle: "This report could not be read just now",
  down: "The index's records did not answer, so there is nothing true to show here. Reload in a moment.",
  offTitle: "The index is not connected here",
};

export const LOOKUP_ASK = {
  ask: "ask the index to read it",
  asking: "asking",
  notAnAddress: "This does not read as a token address.",
  failed: "The index did not answer. Try again in a moment.",
};

/** The year of commits, drawn as 52 bars, and the same facts in words. */
export const YEAR = {
  title: "the code its site links to",
  caption: "commits a week over the last 52 weeks",
  start: "a year ago",
  recent: "last 90 days",
  /** The text alternative: `before` is how many weeks the busiest one lies before the latest. */
  spoken: (y: { total: number; recent: number; active: number; weeks: number; max: number; before: number }) =>
    y.total === 0
      ? `. No commits in any of the ${int(y.weeks)} weeks.`
      : `. ${plural(y.total, "commit")} in all, ${int(y.recent)} of them in the last 90 days. ${int(y.active)} of ${int(y.weeks)} weeks had commits. The busiest week had ${int(y.max)}: ${y.before === 0 ? "the latest week" : `${plural(y.before, "week")} before the latest`}.`,
};

export const PARTS = {
  title: "what the score is made of",
  caption: "five parts, each from 0 to 100. Open one to see its checks.",
  weight: (weight: number) => `counts ${int(weight)}%`,
  /** Said after a check's value, so the mark beside it never carries its meaning alone. Neutral says nothing. */
  tones: { good: " (adds to the score)", bad: " (adds little or nothing to the score)" } satisfies Partial<Record<Tone, string>>,
};

export const SOURCES = {
  title: "where this was read",
  website: "website",
  repository: "repository",
  /** The coin's own pages elsewhere, as Jupiter's list names them. The index links to them and does not read them. */
  pages: "its other pages",
  pagesNone: "none listed",
  pagesFrom: "linked, not read",
  x: { profile: "X profile", community: "X community", post: "X post" } as Record<string, string>,
  telegram: "Telegram",
  discord: "Discord",
  pumpfun: "pump.fun page",
  figures: "wallets, age, settings",
  jupiter: "Jupiter's token list",
  /** The coin names no website, or only a page on somebody else's site: nothing was read, so no time stands under it. */
  none: "none of its own",
  /** Its own site has no https address and its host is not printed. */
  plain: "a site without HTTPS",
  /** Its site links to code that GitHub was not asked about yet. */
  linked: "linked from its site",
  /** A link whose host is not printed: the host holds a word this site does not print. */
  unnamed: "open the site",
  read: (when: string) => `read ${when}`,
  notRead: "not read yet",
  address: "token address",
  copy: "Copy the token address",
};

export const ALL: string[] = [
  REPORT.pageTitle("Ab12…Yz89"), REPORT.description, REPORT.back, REPORT.outOf, REPORT.newTab,
  ...Object.values(NO_REPORT), ...Object.values(LOOKUP_ASK),
  YEAR.title, YEAR.caption, YEAR.start, YEAR.recent,
  YEAR.spoken({ total: 0, recent: 0, active: 0, weeks: 52, max: 0, before: 0 }),
  YEAR.spoken({ total: 1204, recent: 347, active: 48, weeks: 52, max: 37, before: 2 }),
  YEAR.spoken({ total: 1, recent: 1, active: 1, weeks: 52, max: 1, before: 0 }),
  PARTS.title, PARTS.caption, PARTS.weight(30), ...Object.values(PARTS.tones),
  SOURCES.title, SOURCES.website, SOURCES.repository, SOURCES.pages, SOURCES.pagesNone, SOURCES.pagesFrom, ...Object.values(SOURCES.x), SOURCES.telegram, SOURCES.discord, SOURCES.pumpfun, SOURCES.figures, SOURCES.jupiter, SOURCES.none, SOURCES.plain, SOURCES.linked, SOURCES.unnamed,
  SOURCES.read("3 hours ago"), SOURCES.notRead, SOURCES.address, SOURCES.copy,
];
