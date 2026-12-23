// The builder index (code name: groundwork): the shapes its parts share. It reads public signals about Solana tokens
// (Jupiter's verified list, CoinGecko's links, each project's own website, GitHub) and says, per token, how much
// public evidence there is that a project is still being built. It reads no chain, signs nothing and keeps no price:
// no market figure is stored or printed (the site's copy rules allow no price talk).
//
// This file is types and constants only, with no imports, so the reader, the store, the scoring rules and the views
// can all take from it. Every sentence a visitor reads is in lib/copy/groundwork.ts, never here.

/** What the index found, in one word. `scanning`: not every source has been read yet. */
export type Verdict = "active" | "some" | "thin" | "nocode" | "scanning";
export const VERDICTS: readonly Verdict[] = ["active", "some", "thin", "nocode", "scanning"];

/** The five things a token is graded on. Their weights are in lib/groundwork/score.ts and sum to 100. */
export type CriterionKey = "dev" | "upkeep" | "tech" | "site" | "safety";
export const CRITERIA: readonly CriterionKey[] = ["dev", "upkeep", "tech", "site", "safety"];

// ---- what each source said, as the reader stores it ------------------------------------------------------------------

/** From Jupiter's verified token list. Only what the index uses: no price, market cap or liquidity is kept. */
export type Market = {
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
};

/** From CoinGecko's page for the token's address: where it says the code and the site are. */
export type Links = {
  cgId: string | null;
  cgRepos: string[];
  cgHomepage: string | null;
};

/** Why a website could not be read. A code, never a stranger's text: the sentence for it is in the copy deck. */
export type SiteError = "timeout" | "unreachable" | "refused" | "tls" | "blocked" | "too-large" | "not-html" | "http";

/** From the project's own website, read once without scripts. */
export type Site = {
  url: string;
  ok: boolean;
  status: number | null;
  /** Characters of visible text in the page source. */
  textLen: number;
  githubLinks: string[];
  docsLink: string | null;
  mentionsMint: boolean;
  error: SiteError | null;
};

/** From GitHub: the repository (or an organisation's most active ones, added together). */
export type Dev = {
  /** owner/name of the first repository read. */
  repo: string;
  url: string;
  source: "coingecko" | "website";
  fork: boolean;
  license: string | null;
  createdAt: string;
  pushedAt: string;
  stars: number;
  /** [unix seconds of the week's start, commits that week], oldest first, 52 entries. */
  weeks: [number, number][];
  contributors: number | null;
  releases12m: number | null;
  /** Every repository read. More than one when the link was to an organisation. */
  repos: string[];
  /** The website the repository itself names, if any. */
  homepage: string | null;
  /**
   * True when the side that did not give the link vouches for it. A link found on the project's site: the repository
   * names that site as its homepage. A link from CoinGecko: the site links to the repository's owner, or the
   * repository names the site (lib/groundwork/reader-rules.ts, confirmedBy).
   */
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
  links: Links | null;
  site: Site | null;
  dev: Dev | null;
  marketAt: string | null;
  linksAt: string | null;
  siteAt: string | null;
  devAt: string | null;
  scoredAt: string | null;
  hasIcon: boolean;
};

// ---- the grades, as facts (lib/groundwork/score.ts makes them; lib/copy/groundwork.ts words them) ------------------

export type Tone = "good" | "bad" | "neutral";

/** Every check the index can print. The label and the sentence of each are in the copy deck, keyed by this id. */
export type CheckId =
  // active development
  | "commits90" | "contributors" | "lastPush" | "original"
  // continually improved
  | "activeWeeks" | "releases" | "reposRead" | "trend"
  // real tech
  | "repository" | "linkConfirmed" | "licence" | "repoAge" | "stars"
  // real website
  | "siteReachable" | "siteText" | "siteDocs" | "siteCode" | "siteNamesMint" | "siteNone" | "siteTurnedAway" | "siteDown"
  // token settings
  | "mintOff" | "freezeOff" | "top10" | "holders" | "verified"
  // no source to grade
  | "noCode" | "queued";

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
export const INDEX_FILTERS: readonly IndexFilter[] = ["all", "active", "some", "thin", "nocode", "scanning"];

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
   * True: on Jupiter's verified list. False: not on it (a visitor asked for the token, or it left the list); such a
   * token is in no list and no count, and is found by its whole address only. Null: Jupiter was not asked about it yet.
   */
  listed: boolean | null;
  letters: string;
  tone: PicTone;
  /** True when the reader stored a picture for it. */
  icon: boolean;
  verdict: Verdict;
  score: number | null;
  commits90: number | null;
  contributors: number | null;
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

/** One token's report. `missing`: the index does not hold it (it may be asked to read it). */
export type IndexReport =
  | { state: "off" | "down" }
  | { state: "missing"; mint: string }
  | {
      state: "ok";
      tile: IndexTile;
      grades: Grades;
      /** Where the facts came from, for the visitor to check: each an https address or null. */
      sources: { website: string | null; repository: string | null; coingecko: string | null };
      /** The repositories read, as they may be printed. */
      repos: string[];
      times: { market: string | null; links: string | null; site: string | null; dev: string | null; scored: string | null };
      readAt: string;
    };

/** How many rows the server sends for one page of the list; the browser shows the ones that fit in whole rows. */
export const INDEX_BATCH = 140;
