// The pulse index (code name: groundwork): the shapes its parts share. It reads public signals about the coins that
// launched on pump.fun and are on Jupiter's verified list (that list, each coin's own website, and GitHub when that
// website links to code) and says, per coin, how many public signs there are that people are still behind it. Beside that,
// and never in the score, it keeps the coin's price and market figures (the owner's decision of 2026-12-23), a few points
// a day of both for a line, what the chain says of the coin's launch, and what a list of known wallets bought. It signs
// nothing.
//
// This file is types and constants only, and its one import is a type, so the reader, the store, the scoring rules and the views
// can all take from it. Every sentence a visitor reads is in lib/copy/groundwork.ts, never here.
import type { LaunchFacts } from "./launch-rules";

/**
 * What the index found, in one word: strong signs, some, few, or not every source read yet. The table also allows
 * "nocode", a verdict of the first rules: a stored one reads as `scanning` until the row is scored again (rows.ts).
 */
export type Verdict = "active" | "some" | "thin" | "scanning";
export const VERDICTS: readonly Verdict[] = ["active", "some", "thin", "scanning"];

/** The five parts of a coin's score. Their weights are in lib/groundwork/score.ts and sum to 100. */
export type CriterionKey = "community" | "staying" | "site" | "creator" | "settings";
export const CRITERIA: readonly CriterionKey[] = ["community", "staying", "site", "creator", "settings"];

// ---- what each source said, as the reader stores it ------------------------------------------------------------------

/** The launchpad whose coins the index lists, exactly as Jupiter's list names it. */
export const PUMP_FUN = "pump.fun";

/**
 * The figures of the market, as Jupiter's list gives them. None is read by the score (score.ts). Null: the list gave no
 * such figure, or one that cannot be right. A row stored before 2026-12-23 has none of them until the list is read again.
 */
export type MarketFigures = {
  /** Price of one coin in US dollars. Always above 0. */
  priceUsd: number | null;
  /**
   * When that price was made, as an ISO time: an estimate from the block it carries (sources.ts, pricedAt). A coin nobody
   * trades keeps its last price for days, so this and not `marketAt` is the price's age. Null with no price, or no block.
   */
  priceAt: string | null;
  /** Price times the coins in circulation, in US dollars. */
  marketCapUsd: number | null;
  /** Change of the price in percent: 2.5 is up 2.5%. */
  change1h: number | null;
  change24h: number | null;
  /** Change of the number of wallets that hold it, in percent, over 24 hours. */
  holderChange24h: number | null;
  /** How many buys and how many sells in 24 hours: trades, not wallets and not dollars. */
  buys24h: number | null;
  sells24h: number | null;
  /** What Jupiter counts as lying in the coin's pools, in US dollars. */
  liquidityUsd: number | null;
};
/** A market fact with no figure in it. */
export const NO_FIGURES: MarketFigures = { priceUsd: null, priceAt: null, marketCapUsd: null, change1h: null, change24h: null, holderChange24h: null, buys24h: null, sells24h: null, liquidityUsd: null };
/** A price made longer ago than this is an old one, and is marked as old wherever it is printed. */
export const PRICE_OLD_MS = 24 * 60 * 60 * 1000;

/**
 * From Jupiter's token list. Only what the index uses. A row stored before the index was about pump.fun lacks every field
 * from `launchpad` on; such a row is not listed and not held (store.ts).
 */
export type Market = MarketFigures & {
  symbol: string;
  name: string;
  /** The picture's address as the list gives it. Never sent to a browser: the reader stores its own small copy. */
  icon: string | null;
  website: string | null;
  twitter: string | null;
  verified: boolean;
  holders: number | null;
  firstPoolAt: string | null;
  /** True: nobody can mint more. False: somebody still can. Null: the list did not say. */
  mintDisabled: boolean | null;
  /** True: nobody can freeze an account. False: somebody still can. Null: the list did not say. */
  freezeDisabled: boolean | null;
  /** Percent of supply in the ten largest wallets, 0 to 100. */
  topHoldersPct: number | null;
  /** Where the coin launched, as the list names it. Null: it names none. An address ending in "pump" proves nothing. */
  launchpad: string | null;
  /** When it left its bonding curve for an open pool. */
  graduatedAt: string | null;
  telegram: string | null;
  discord: string | null;
  /** Wallets that traded it in the 24 hours before the list was read. Some may be bots. Null: the list gave no count. */
  traders24h: number | null;
  /** How many coins the wallet that created it has created. A launch service's wallet counts the coins others made through it. */
  creatorCoins: number | null;
  /**
   * Percent of supply in the creator's wallet, 0 to 100. Jupiter leaves the figure out when that wallet holds none, so with
   * a creator named and no figure this is 0. Null: the list names no creator.
   */
  creatorPct: number | null;
};

/** Why a website could not be read. A code, never a stranger's text: the sentence for it is in the copy deck. */
export type SiteError = "timeout" | "unreachable" | "refused" | "tls" | "blocked" | "too-large" | "not-html" | "http";

/** From the coin's own website, read once without scripts. */
export type Site = {
  url: string;
  ok: boolean;
  status: number | null;
  /** Characters of visible text in the page source. */
  textLen: number;
  githubLinks: string[];
  docsLink: string | null;
  mentionsMint: boolean;
  /** True: the page is a parked, expired or for-sale domain's, not a site. A row an older reader wrote lacks this and the next. */
  parked?: boolean;
  /** True when the page's words or its host hold the coin's name or ticker. */
  namesCoin?: boolean;
  error: SiteError | null;
};

/** From GitHub: the repository (or an organisation's most active ones, added together). */
export type Dev = {
  /** owner/name of the first repository read. */
  repo: string;
  url: string;
  /** The link was found on the coin's own website, the only place one is taken from. */
  source: "website";
  fork: boolean;
  license: string | null;
  createdAt: string;
  pushedAt: string;
  stars: number;
  /** [unix seconds of the week's start, commits that week], oldest first, 52 entries. */
  weeks: [number, number][];
  /** Every repository read. More than one when the link was to an organisation. */
  repos: string[];
  /** The website the repository itself names, if any. */
  homepage: string | null;
  /** True when the repository names that website as its homepage: a site alone can link to anybody's code (reader-rules.ts, confirmedBy). */
  confirmed: boolean;
};

/** One row of gw_tokens (packages/db/migrations/0010_groundwork.sql). Times are ISO strings; null: not read yet. */
export type TokenRow = {
  mint: string;
  symbol: string;
  name: string;
  /** Reading order: larger is read first. A visitor's lookup jumps the queue. Never printed. */
  priority: number;
  score: number | null;
  verdict: Verdict;
  commits90: number | null;
  pushedAt: string | null;
  confirmed: boolean | null;
  /** Commits per week, oldest first, 52 entries. Null: no public code was read. */
  weeks: number[] | null;
  market: Market | null;
  site: Site | null;
  dev: Dev | null;
  marketAt: string | null;
  siteAt: string | null;
  devAt: string | null;
  scoredAt: string | null;
  hasIcon: boolean;
};

// ---- beside the score: the known wallets, and the line ---------------------------------------------------------------

/**
 * What Solana Tracker's list of known wallets ("KOLs") did with the coin, out of the newest trades it returned. Counts
 * only: no name and no address is kept.
 */
export type Kols = {
  /** How many wallets on that list bought it, in the trades returned. 0: none of them did. */
  buyers: number;
  /** When the newest trade returned was made, a buy or a sell. Null: it returned none. */
  newestAt: string | null;
  /** True: there were more trades than the answer held, so an older buy may be missing. */
  truncated: boolean;
  readAt: string;
};

/** One point of a coin's line, as it was read at that moment: hourly for the last 8 days, then one a day. */
export type HistoryPoint = { at: string; priceUsd: number | null; holders: number | null };
/** A line is drawn from at least this many points. */
export const HISTORY_MIN_POINTS = 6;

// ---- the grades, as facts (lib/groundwork/score.ts makes them; lib/copy/groundwork.ts words them) ------------------

export type Tone = "good" | "bad" | "neutral";

/** Where Jupiter's list says a token launched: on pump.fun, on another launchpad, or `unknown`, when the list names none. */
export type LaunchedOn = "pump" | "other" | "unknown";

/** Every check the index can print. The label and the sentence of each are in the copy deck, keyed by this id. */
export type CheckId =
  // community
  | "xLink" | "chat" | "holders"
  // staying power
  | "age" | "traders"
  // own website
  | "siteReachable" | "siteText" | "siteNamesMint" | "siteCode" | "commits90" | "linkConfirmed"
  | "siteNone" | "siteNotOwn" | "siteParked" | "siteLeadsOn" | "siteTurnedAway" | "siteDown"
  // the creator's wallet
  | "creatorCoins" | "creatorShare"
  // token settings
  | "mintOff" | "freezeOff" | "top10" | "verified" | "launchedOn"
  // a source not read yet
  | "queued";

/** One check: which one, how it reads, and the figures its sentence is built from (never a sentence itself). */
export type Check = {
  id: CheckId;
  tone: Tone;
  args: Record<string, string | number | boolean | null>;
  /** Where a visitor can see the same thing for themselves. Always an https address. */
  href?: string;
};

export type Criterion = {
  key: CriterionKey;
  weight: number;
  /** 0 to 100, or null while the source behind it has not been read. */
  score: number | null;
  checks: Check[];
};

export type Grades = {
  criteria: Criterion[];
  /** The weighted mean of the five, 0 to 100. Null until all five have a score. */
  score: number | null;
  verdict: Verdict;
  commits90: number | null;
};

// ---- what the views are given -----------------------------------------------------------------------------------------

/** The list's filter: everything, or one verdict. */
export type IndexFilter = "all" | Verdict;
export const INDEX_FILTERS: readonly IndexFilter[] = ["all", "active", "some", "thin", "scanning"];

/** One page of the list as its address names it: the filter, the search words, and the first row's place (from 0). */
export type IndexPage = { show: IndexFilter; q: string; from: number };

/** The tone a token's two letters sit on when it has no picture: the site's own five soft fills. */
export type PicTone = "green" | "butter" | "peach" | "blush" | "mint";

/** One token in the list: only what a row may show. */
export type IndexTile = {
  mint: string;
  /** The token's report on this site. */
  href: string;
  /** The name as it may be printed (a name the house word list refuses reads as a short address). */
  name: string;
  ticker: string | null;
  /**
   * True: a pump.fun coin on Jupiter's verified list. False: not both (a visitor asked for the token, or it left the
   * list); such a token is in no list and no count, and is found by its whole address only. Null: Jupiter was not asked
   * about it yet.
   */
  listed: boolean | null;
  /** Where Jupiter's list says it launched. Null: Jupiter was not asked yet. */
  launchedOn: LaunchedOn | null;
  letters: string;
  tone: PicTone;
  /** True when the reader stored a picture for it. */
  icon: boolean;
  verdict: Verdict;
  score: number | null;
  /** Wallets that hold it. Null: not read, or the list gave no count (as for the two below). */
  holders: number | null;
  /** Wallets that traded it in the 24 hours before the list was read. */
  traders24h: number | null;
  /** The earliest moment the list gives for it, its first pool as a rule: the age a row prints is counted from here. */
  openedAt: string | null;
  /** The price in US dollars, and when it was made (an estimate, MarketFigures.priceAt). Null: not read, or not given. */
  priceUsd: number | null;
  priceAt: string | null;
  /** True: the price was made more than 24 hours before this read. Null: there is no price, or its age is not known. */
  priceOld: boolean | null;
  /** Change of the price over 24 hours, in percent. Null: no figure given, no price, or an old price (nothing was priced since). */
  change24h: number | null;
  /** When the age that is scored is counted from, and what that moment is: when it graduated, else when its first pool opened. */
  bornAt: string | null;
  born: "graduated" | "pool" | null;
  /** The four figures of its code. All null unless its own website links to code that was read and is tied to the coin. */
  commits90: number | null;
  pushedAt: string | null;
  weeks: number[] | null;
  confirmed: boolean | null;
  /** The five criteria's scores, in CRITERIA order. */
  criteria: { key: CriterionKey; score: number | null }[];
};

export type IndexCounts = Record<IndexFilter, number>;

/**
 * One read of the list. `off`: no database is configured. `down`: the read failed. `empty`: the index holds no token
 * yet. `ok`: `tiles` holds up to INDEX_BATCH rows from `page.from`, and `total` counts every row the filter and the
 * search words match.
 */
export type IndexList = {
  state: "ok" | "empty" | "down" | "off";
  page: IndexPage;
  tiles: IndexTile[];
  total: number;
  counts: IndexCounts | null;
  /** When this read was made. */
  readAt: string;
  /** When the background reader last worked here. Null: it has not run against this database. */
  readerSeenAt: string | null;
  /** The search words were a token address the index does not hold. */
  unknownMint: string | null;
};

/**
 * Where a report's facts can be checked: each an https address or null. The X, Telegram and Discord links are rebuilt
 * from their parsed parts (reader-rules.ts); `pumpfun` is the coin's page there, for a coin that launched there only.
 */
export type IndexSources = {
  website: string | null; repository: string | null; x: string | null; telegram: string | null; discord: string | null; pumpfun: string | null;
};

/**
 * The block of figures of a report. Each is null when the list was not read yet or gave no such figure: "not given",
 * never 0. Holders are wallets. The price and its changes follow the same rule as the tile's.
 */
export type IndexFigures = MarketFigures & {
  priceOld: boolean | null;
  holders: number | null;
  /** Percent of supply in the wallet of its creator (0 is a figure: it holds none), and in the ten largest wallets. */
  creatorPct: number | null;
  topHoldersPct: number | null;
};

/**
 * What is stored for a coin's line, oldest first. `since`: the oldest point, or null when there is none yet. Fewer than
 * HISTORY_MIN_POINTS points with a figure make no line (format.ts, lineOf).
 */
export type IndexHistory = { points: HistoryPoint[]; since: string | null };

/** One token's report. `missing`: the index does not hold it (it may be asked to read it). */
export type IndexReport =
  | { state: "off" | "down" }
  | { state: "missing"; mint: string }
  | {
      state: "ok";
      tile: IndexTile;
      grades: Grades;
      figures: IndexFigures;
      /** What the chain says of its launch (launch-rules.ts). Null: not measured yet, and so is a stored read that failed. */
      launch: Exclude<LaunchFacts, { state: "failed" }> | null;
      /** Null: not measured yet, whether for want of a key or of a turn. */
      kols: Kols | null;
      history: IndexHistory;
      /** Where the facts came from, for the visitor to check. */
      sources: IndexSources;
      /** The coin's own site when it has no https address to link to: its host, or null where the host may not be printed. */
      plainSite: { host: string | null } | null;
      /** The repositories read, as they may be printed. */
      repos: string[];
      times: { market: string | null; site: string | null; dev: string | null; scored: string | null };
      readAt: string;
    };

/** How many rows the server sends for one page of the list; the browser shows the ones that fit in whole rows. */
export const INDEX_BATCH = 140;
