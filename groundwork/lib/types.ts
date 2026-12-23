export type Market = {
  symbol: string;
  name: string;
  icon: string | null;
  website: string | null;
  twitter: string | null;
  verified: boolean;
  holders: number | null;
  liquidity: number | null;
  mcap: number | null;
  firstPoolAt: string | null;
  mintDisabled: boolean | null;
  freezeDisabled: boolean | null;
  topHoldersPct: number | null;
};

export type Links = {
  cgId: string | null;
  cgRepos: string[];
  cgHomepage: string | null;
};

export type Site = {
  url: string;
  ok: boolean;
  status: number | null;
  title: string | null;
  textLen: number;
  githubLinks: string[];
  docsLink: string | null;
  mentionsMint: boolean;
  error: string | null;
};

export type Dev = {
  repo: string;
  url: string;
  source: "coingecko" | "website";
  fork: boolean;
  license: string | null;
  createdAt: string;
  pushedAt: string;
  stars: number;
  /** [unix seconds of week start, commits that week], oldest first, 52 entries */
  weeks: [number, number][];
  contributors: number | null;
  releases12m: number | null;
  /** Every repository read. More than one when the link was to an organisation. */
  repos: string[];
  /** The website the repository itself names, if any. */
  homepage: string | null;
  /** True when the project's site and the repository point at each other. */
  confirmed: boolean;
};

export type Verdict = "active" | "some" | "thin" | "nocode" | "scanning";

export type Check = {
  label: string;
  value: string;
  /** good, bad, or neutral (grey) */
  tone: "good" | "bad" | "neutral";
  href?: string;
};

export type Criterion = {
  key: "dev" | "upkeep" | "tech" | "site" | "safety";
  name: string;
  weight: number;
  /** 0-100, or null while the data behind it has not been scanned yet */
  score: number | null;
  grade: string;
  checks: Check[];
};

export type Grades = {
  criteria: Criterion[];
  score: number | null;
  verdict: Verdict;
  finding: string;
  commits90: number | null;
};

export type TokenRow = {
  mint: string;
  symbol: string;
  name: string;
  mcap: number | null;
  priority: number;
  score: number | null;
  verdict: Verdict;
  complete: number;
  market: Market | null;
  links: Links | null;
  site: Site | null;
  dev: Dev | null;
  grades: Grades | null;
  market_at: number | null;
  links_at: number | null;
  site_at: number | null;
  dev_at: number | null;
  scored_at: number | null;
};
