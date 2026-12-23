// Copy for a coin's report in the pulse index (/check/<mint>): the words around the facts. The facts themselves
// (the verdict, the finding, every check, the score's rule) are worded in lib/copy/groundwork.ts, and this deck holds
// to the same rules: each line says what was read and from where, none says what anyone meant, none is advice.
// A price is printed as a figure and nothing is said about it. A coin's name is a stranger's words: no line here is
// built around one.
import { change, int, percent, plural, way } from "../groundwork/format";
import { HISTORY_MIN_POINTS, type Tone } from "../groundwork/types";

export const REPORT = {
  /** The page's title: the site's words and the shortened address only, never the token's name. */
  pageTitle: (address: string) => `Pulse report, ${address}`,
  description: "What public sources show about whether a coin still has people behind it, with its price, holders and launch beside it. It is not advice.",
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

/** The coin's figures now. Each rule stands behind the "?" of its group. */
export const FIGURES = {
  title: "the market now",
  help: "these figures",
  read: (when: string) => `read ${when}`,
  notGiven: "not given",
  no24h: "no 24h figure",
  price: "price",
  priced: (when: string) => `priced ${when}`,
  cap: "market cap",
  change24h: "price change, 24h",
  change1h: (text: string) => `${text} in the last hour`,
  holders: "holders",
  /** After a change with its sign: "+1.2% in 24h". */
  in24h: "in 24h",
  trades: "buys / sells, 24h",
  liquidity: "liquidity",
  creator: "creator holds",
  top10: "ten largest wallets hold",
  /** A change in words for a screen reader; the sign and the arrow say it to everyone else. */
  moved: (value: number): string => (way(value) === "flat" ? "not moved" : `${way(value)} ${change(value)?.slice(1)}`),
  rules: [
    ["price", "of one coin, as Jupiter's list gives it. How long ago it was made is an estimate."],
    ["market cap", "the price times the coins in circulation."],
    ["price change", "over 24 hours. A price older than that has none."],
    ["holders", "wallets that hold it now. One person can have many."],
    ["buys / sells", "trades, not wallets. Some may be bots."],
    ["liquidity", "what Jupiter counts as lying in the coin's pools. Other sites often print about twice as much: Jupiter seems to count one side of each pool."],
    ["creator, ten largest", "the share of the supply that those wallets hold."],
    ["the score", "uses the holders and the shares, never the price."],
  ],
};

/** A share of the supply: "12.3%", "none", and never "0.0%" for a wallet that holds a little. */
export const share = (pct: number): string => (pct === 0 ? "none" : pct < 0.05 ? "under 0.1%" : percent(pct));

/** What the chain says of the coin's first ten slots (lib/groundwork/launch-rules.ts). */
export const LAUNCH = {
  title: "at launch",
  help: "the launch figures",
  on: (date: string) => `on ${date}`,
  notMeasured: "not measured yet",
  bundled: "bundled",
  snipers: "snipers",
  creator: "creator bought",
  wallets: (n: number) => (n === 0 ? "none" : plural(n, "wallet")),
  supply: "of the supply",
  ofSupply: (pct: number) => `${share(pct)} of the supply`,
  together: (n: number) => `${int(n)} shared a transaction or a payer`,
  /** Said in place of all three figures: who bought cannot be told apart then. */
  wholeCurve: (soldOutAfter: number) => `The whole curve was bought ${soldOutAfter === 0 ? "at creation" : `within ${plural(soldOutAfter, "slot")} of creation`}, so bundled wallets and snipers are not counted.`,
  caveat: "A timing rule, not proof of intent. It says nothing about who holds the coin now.",
  rules: [
    ["bundled", "wallets, not the creator's, that first bought in the slot the coin was created in. A slot is the chain's smallest step of time."],
    ["snipers", "wallets, not the creator's, that first bought in the nine slots after that (about two to four seconds)."],
    ["creator bought", "what the creator's wallet bought in those ten slots."],
    ["shares", "all that was bought in those ten slots, even if it was sold back at once. Coins sold back and bought again count each time, so the shares can add up to more than 100%."],
    ["what it cannot see", "a wallet is not a person, and a stranger's bot can land in the same slot."],
  ],
};

/** What a list of known wallets bought. Counts only: no name and no address is kept or shown. */
export const KOL = {
  title: "KOL wallets",
  bought: "bought it",
  /** When the list was asked: a count can be days old. */
  read: (when: string) => `read ${when}`,
  source: "on Solana Tracker's KOL list, in the trades it returned",
  older: "older trades may be missing",
  newest: (when: string) => `newest trade ${when}`,
  rules: [
    ["KOL", "short for key opinion leader: a wallet that Solana Tracker's list ties to a known trader or poster."],
    ["the count", "wallets on that list that bought the coin, in the trades the list returned. No name and no address is kept here."],
    ["what it cannot see", "a wallet that is not on the list, and why anybody bought."],
  ],
};

/** The stored readings of price and holders, drawn as two lines. */
export const TREND = {
  title: "trend",
  /** The closed row, named after the line it draws: "trend: price". */
  of: (line: "price" | "holders") => `trend: ${line}`,
  price: "price",
  holders: "holders",
  days: (n: number) => plural(Math.max(1, Math.round(n)), "day"),
  high: (value: string) => `highest ${value}`,
  low: (value: string) => `lowest ${value}`,
  caption: "One reading an hour for the last eight days, one a day before that. Nothing is filled in where readings are missing, and a price made more than a day before its reading is left out.",
  spoken: (t: { from: string; to: string; first: string; last: string }) => ` from ${t.from} to ${t.to}: first ${t.first}, last ${t.last}.`,
  /** With too few readings for a line. */
  waiting: (points: number, since: string | null) =>
    points === 0 || since === null ? `No reading is stored yet. The line starts at ${HISTORY_MIN_POINTS} readings.` : `The line starts at ${HISTORY_MIN_POINTS} readings. There ${points === 1 ? "is" : "are"} ${int(points)} so far, the first on ${since}.`,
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
  figures: "price, holders, settings",
  /** The link to jup.ag, here and under the list on home: Jupiter's licence asks for these words. */
  jupiter: "Powered by Jupiter",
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

const words = (deck: Record<string, unknown>): string[] => Object.values(deck).flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? (v as string[][]).flat() : []));
export const ALL: string[] = [
  ...words(FIGURES), FIGURES.read("5 minutes ago"), FIGURES.priced("3 hours ago"), FIGURES.change1h("+0.4%"), FIGURES.moved(2.25), FIGURES.moved(-12.1), FIGURES.moved(0),
  share(12.34), share(0), share(0.01),
  ...words(LAUNCH), LAUNCH.on("16 Jun 2026"), LAUNCH.wallets(0), LAUNCH.wallets(1), LAUNCH.wallets(14), LAUNCH.ofSupply(35.02), LAUNCH.together(1), LAUNCH.together(11),
  LAUNCH.wholeCurve(0), LAUNCH.wholeCurve(1), LAUNCH.wholeCurve(9),
  ...words(KOL), KOL.newest("3 days ago"), KOL.read("9 days ago"),
  ...words(TREND), TREND.of("price"), TREND.of("holders"), TREND.days(0.3), TREND.days(60), TREND.high("$0.0312"), TREND.low("$0.0192"), TREND.spoken({ from: "24 Oct 2026", to: "23 Dec 2026", first: "$0.0192", last: "$0.0227" }),
  TREND.waiting(0, null), TREND.waiting(1, "23 Dec 2026"), TREND.waiting(3, "23 Dec 2026"),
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
