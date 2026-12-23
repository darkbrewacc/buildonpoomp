// Copy for the builder index (code name: groundwork): the list of tokens on home and a token's report. The index reads
// public signals (Jupiter's verified list, CoinGecko's links, each project's own site, GitHub) and says how much public
// evidence there is that a project is still being built behind a token.
// One file per package under lib/copy/. It exports its strings and `ALL` (every template called on sample values).
// test/copy-rules.test.ts walks every file here and holds each line to the house rules, and
// test/groundwork-score.test.ts holds this deck to its own: every check the scoring rules can make has a label and a
// sentence here, and the numbers the rule lines print are the constants of lib/groundwork/score.ts.
//
// What these lines may say. Each is a statement of what was observed in a public source, with the source named where
// it helps. None is a judgement of anyone's intent, none is advice, and none speaks of a price: the index keeps no
// market figure. A missing figure reads "not read", in words. This site keeps one word for its own fee split
// ("eligible holders"), so the index says "wallets that hold it" and "the ten largest wallets" instead.
// A token's name and ticker are a stranger's words, and so is a repository's name: no sentence here is built around
// one. A repository's name is printed only as the value of the row "Public repository", and only when the read lets
// it through (lib/groundwork/read.ts); without it the row counts the repositories.
import { ago, int, percent, plural, span } from "../groundwork/format";
import { FORK_FACTOR, SAFETY_POINTS, TURNED_AWAY_SCORE, UNCONFIRMED_FACTOR, VERDICT_RULE, WEIGHTS } from "../groundwork/score";
import type { Check, CheckId, CriterionKey, Dev, Grades, IndexFilter, SiteError, Verdict } from "../groundwork/types";

/** What stands where a figure was not read. Words, never a dash. */
export const NOT_READ = "not read";

// ---- the verdict ------------------------------------------------------------------------------------------------------
/** The five verdicts, as a row's pill and the filter's links say them. */
export const VERDICT_LABELS: Record<Verdict, string> = {
  active: "actively built",
  some: "some activity",
  thin: "little activity",
  nocode: "no public code found",
  scanning: "not read yet",
};

/** The spoken form of each: the label with the rule that gave it, so a colour never carries the meaning. */
export const VERDICT_SPOKEN: Record<Verdict, string> = {
  active: `Actively built: a score of ${VERDICT_RULE.activeScore} or more, and ${VERDICT_RULE.activeCommits} or more commits in the last 90 days`,
  some: `Some activity: commits in the last 90 days, and a score of ${VERDICT_RULE.someScore} or more`,
  thin: `Little activity: no commits in the last 90 days, or a score under ${VERDICT_RULE.someScore}`,
  nocode: "No public code found on CoinGecko or on the project's own site",
  scanning: "Not read yet: not every source has been read",
};

/** The list's filters, as its links say them. */
export const FILTER_LABELS: Record<IndexFilter, string> = { all: "all", ...VERDICT_LABELS };

// ---- the five criteria ------------------------------------------------------------------------------------------------
/** Each criterion's name, and one plain sentence saying what it counts. */
export const CRITERIA_COPY: Record<CriterionKey, { name: string; counts: string }> = {
  dev: { name: "active development", counts: "Commits in the last 90 days, how many people have contributed, and how lately code was pushed." },
  upkeep: { name: "continually improved", counts: "Weeks with commits out of the last 52, releases in the last 12 months, and how the last 90 days compare with the 90 before." },
  tech: { name: "real tech", counts: "A public repository that is original work, with a licence, some age and some stars." },
  site: { name: "real website", counts: "A site that answers over HTTPS, has written content, links to its documentation and its code, and names this token's address." },
  safety: { name: "token settings", counts: "Whether anybody can still mint more or freeze accounts, and how much of the supply the ten largest wallets hold." },
};

// ---- a website that could not be read ---------------------------------------------------------------------------------
/** What happened, for each code the reader can store. Each finishes a sentence that starts with the site's host. */
export const SITE_ERRORS: Record<SiteError, string> = {
  timeout: "did not answer in time",
  unreachable: "could not be reached",
  refused: "refused the connection",
  tls: "could not set up a secure connection",
  blocked: "has an address this reader does not visit",
  "too-large": "sent a page too large to read",
  "not-html": "did not answer with a web page",
  http: "answered with an error",
};
const SITE_ERROR_CODES = Object.keys(SITE_ERRORS) as SiteError[];
const isSiteError = (v: unknown): v is SiteError => typeof v === "string" && (SITE_ERROR_CODES as string[]).includes(v);

/** "example.com did not answer in time". The status is named only for an answer that was an error. Never the error's own text. */
export function siteError(site: string | null, error: SiteError | null, status: number | null): string {
  const said = error === null ? SITE_ERRORS.unreachable : SITE_ERRORS[error];
  const withStatus = error === "http" && status !== null ? `${said} (status ${status})` : said;
  return `${site ?? "The site"} ${withStatus}`;
}

// ---- the checks -------------------------------------------------------------------------------------------------------
// A check's figures arrive as plain values (lib/groundwork/types.ts, Check.args). Each is read by its kind here, so a
// row stored by an older rule, or cut short, prints "not read" and never a value that did not print.
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const count = (v: unknown): string => {
  const n = num(v);
  return n === null ? NOT_READ : int(n);
};
const yesNo = (v: unknown, yes: string, no: string): string => {
  const on = flag(v);
  return on === null ? NOT_READ : on ? yes : no;
};

const QUEUED: Record<string, string> = {
  code: "The public code is queued to be read",
  site: "The website is queued to be read",
  token: "The token's settings are queued to be read",
};

/**
 * Every check the index can print: its label, and its value from the check's own figures. `now` (milliseconds) is
 * what the two checks that print a length of time count to; the others do not use it.
 */
export const CHECKS: Record<CheckId, { label: string; value: (check: Check, now: number) => string }> = {
  // active development
  commits90: { label: "Commits, last 90 days", value: (c) => count(c.args.n) },
  contributors: { label: "Contributors, all time", value: (c) => count(c.args.n) },
  lastPush: { label: "Last push", value: (c, now) => ago(text(c.args.at), now) ?? NOT_READ },
  original: { label: "Original work", value: (c) => yesNo(c.args.fork, "No, a copy (fork) of another repository", "Yes, not a fork") },
  // continually improved
  activeWeeks: {
    label: "Weeks with commits, last 52",
    value: (c) => (num(c.args.n) === null ? NOT_READ : `${count(c.args.n)} of ${count(c.args.of ?? 52)}`),
  },
  releases: { label: "Releases, last 12 months", value: (c) => count(c.args.n) },
  reposRead: {
    label: "Repositories read",
    value: (c) => {
      const n = num(c.args.n);
      return n === null ? NOT_READ : n > 1 ? `${int(n)}, added together` : int(n);
    },
  },
  trend: {
    label: "Commit trend",
    value: (c) => {
      const now = num(c.args.now);
      const before = num(c.args.before);
      if (now === null || before === null) return NOT_READ;
      return now === 0 && before === 0 ? "No commits in either period" : `${int(now)} now, ${int(before)} in the 90 days before`;
    },
  },
  // real tech
  repository: {
    label: "Public repository",
    value: (c) => {
      const repo = text(c.args.repo);
      const more = num(c.args.more) ?? 0;
      // A name the read did not let through is not printed: the row then counts the repositories.
      if (repo === null) return plural(more + 1, "repository", "repositories");
      return more > 0 ? `${repo} and ${int(more)} more` : repo;
    },
  },
  linkConfirmed: {
    label: "Link to this token",
    value: (c) => {
      // What confirms a link depends on who gave it (lib/groundwork/reader-rules.ts, confirmedBy): the project's site
      // cannot confirm its own link, only the repository can; either of the two can confirm CoinGecko's.
      return c.args.via === "coingecko"
        ? yesNo(c.args.confirmed, "From CoinGecko, confirmed by its website or by the repository", "From CoinGecko, not confirmed by its website or by the repository")
        : yesNo(c.args.confirmed, "From its website, confirmed by the repository", "From its website, not confirmed by the repository");
    },
  },
  licence: { label: "Licence", value: (c) => text(c.args.name) ?? "None stated" },
  repoAge: { label: "Repository age", value: (c, now) => span(text(c.args.at), now) ?? NOT_READ },
  stars: { label: "Stars", value: (c) => count(c.args.n) },
  // real website
  siteReachable: {
    label: "Reachable",
    value: (c) => `${text(c.args.host) ?? "The site"}${flag(c.args.https) === null ? "" : c.args.https ? ", over HTTPS" : ", without HTTPS"}`,
  },
  siteText: {
    label: "Written content",
    value: (c) => (c.args.level === "full" ? "A full page of text" : c.args.level === "little" ? "A little text" : "Almost none in the page source"),
  },
  siteDocs: { label: "Documentation", value: (c) => yesNo(c.args.linked, "Linked", "No link found") },
  siteCode: { label: "Links to its code", value: (c) => yesNo(c.args.linked, "Yes", "No link found") },
  siteNamesMint: { label: "Names this token's address", value: (c) => yesNo(c.args.named, "Yes", "Not in the page source") },
  siteNone: { label: "Website", value: () => "None listed for this token" },
  siteTurnedAway: {
    label: "Website",
    value: (c) => `${text(c.args.host) ?? "The site"} answers, but turns away automated readers, so its content was not checked`,
  },
  siteDown: { label: "Website", value: (c) => siteError(text(c.args.host), isSiteError(c.args.error) ? c.args.error : null, num(c.args.status)) },
  // token settings
  mintOff: { label: "More can be minted", value: (c) => yesNo(c.args.off, "No, minting is switched off", "Yes, somebody can still mint more") },
  freezeOff: { label: "Accounts can be frozen", value: (c) => yesNo(c.args.off, "No, freezing is switched off", "Yes, somebody can still freeze accounts") },
  top10: {
    label: "Held by the ten largest wallets",
    value: (c) => {
      const pct = num(c.args.pct);
      return pct === null ? NOT_READ : percent(pct);
    },
  },
  holders: { label: "Wallets that hold it", value: (c) => count(c.args.n) },
  verified: { label: "Jupiter's verified list", value: (c) => yesNo(c.args.listed, "On it", "Not on it") },
  // no source to grade
  noCode: { label: "Public code", value: () => "None found on CoinGecko or the project's site" },
  queued: { label: "Not read yet", value: (c) => QUEUED[text(c.args.what) ?? ""] ?? "Queued to be read" },
};

/** A check's label and value, ready to print. */
export const checkLine = (check: Check, now: number): { label: string; value: string } => ({ label: CHECKS[check.id].label, value: CHECKS[check.id].value(check, now) });

// ---- the finding ------------------------------------------------------------------------------------------------------
export const FINDING = {
  scanning: "Still reading. A score appears once every source has been read.",
  nocode: "No public code was found for this token on CoinGecko or on its own site.",
  /** What the public code showed: commits, contributors when they were counted, and the last push. */
  commits: (commits: number, contributors: number | null, pushed: string | null) =>
    `${plural(commits, "commit")} in the last 90 days${contributors ? `; ${plural(contributors, "contributor")} over all time` : ""}; last push ${pushed ?? NOT_READ}.`,
  quiet: (pushed: string | null) => `Public code exists, but nothing was committed in the last 90 days; last push ${pushed ?? NOT_READ}.`,
  /** True of both kinds of link: the row "Link to this token" says which side did not confirm it. */
  unconfirmed: "The link between this token and this code is not confirmed.",
};

/**
 * One or two sentences of what was found, built from the facts: the grades, the repository as it was read, and the
 * time to count to. Each says what was observed. None says what anyone meant, and none says what to do.
 */
export function finding(grades: Pick<Grades, "verdict" | "commits90">, dev: Pick<Dev, "pushedAt" | "contributors" | "confirmed"> | null, now: number): string {
  if (grades.verdict === "nocode") return FINDING.nocode;
  if (grades.verdict === "scanning" || !dev) return FINDING.scanning;
  const pushed = ago(dev.pushedAt, now);
  const commits = grades.commits90 ?? 0;
  const said = commits === 0 ? FINDING.quiet(pushed) : FINDING.commits(commits, dev.contributors, pushed);
  return dev.confirmed ? said : `${said} ${FINDING.unconfirmed}`;
}

// ---- the score --------------------------------------------------------------------------------------------------------
export const SCORE = {
  label: "score",
  line: "Score: what a token's public code, website and token settings show, from 0 to 100. It is not advice.",
  sources: "Read from Jupiter, CoinGecko, GitHub and each project's own site.",
  /** The spoken form of a score: the number alone is in the row. */
  spoken: (score: number) => `Score ${int(score)} of 100`,
  notScored: "Not scored yet",
};

const top10Steps = SAFETY_POINTS.top10.map(([atMost, points]) => `${atMost}% or less, ${points}`).join("; ");

/** The rule of the score in plain words, for the fold "about these scores". Every number is a constant of lib/groundwork/score.ts. */
export const ABOUT = {
  title: "About these scores",
  rules: [
    `The score is the weighted mean of five parts, each from 0 to 100: ${CRITERIA_COPY.dev.name} counts ${WEIGHTS.dev}, ${CRITERIA_COPY.upkeep.name} ${WEIGHTS.upkeep}, ${CRITERIA_COPY.tech.name} ${WEIGHTS.tech}, ${CRITERIA_COPY.site.name} ${WEIGHTS.site} and ${CRITERIA_COPY.safety.name} ${WEIGHTS.safety}.`,
    `Code whose link to the token is not confirmed counts for ${UNCONFIRMED_FACTOR} of its points.`,
    "A link found on the project's website is confirmed only when the repository names that website as its homepage. A link from CoinGecko is confirmed when the website links to the repository's owner, or when the repository names the website.",
    "Two websites that share only a host open to anybody, such as github.io, do not confirm each other.",
    `The activity of a copy (fork) of another repository counts for ${FORK_FACTOR} of its points.`,
    `A site that answers but turns away automated readers scores ${TURNED_AWAY_SCORE} for ${CRITERIA_COPY.site.name}, because its content was not checked.`,
    `Token settings: nobody can mint more, ${SAFETY_POINTS.mintOff} points; nobody can freeze accounts, ${SAFETY_POINTS.freezeOff} points; the share of supply in the ten largest wallets: ${top10Steps}, and a larger share none.`,
    `${VERDICT_LABELS.scanning}: not every part has a score.`,
    `${VERDICT_LABELS.nocode}: no repository was found on CoinGecko or on the project's site.`,
    `${VERDICT_LABELS.active}: a score of ${VERDICT_RULE.activeScore} or more, and ${VERDICT_RULE.activeCommits} or more commits in the last 90 days.`,
    `${VERDICT_LABELS.some}: commits in the last 90 days, and a score of ${VERDICT_RULE.someScore} or more.`,
    `${VERDICT_LABELS.thin}: no commits in the last 90 days, or a score under ${VERDICT_RULE.someScore}.`,
  ],
};

// ---- the list ---------------------------------------------------------------------------------------------------------
export const LIST = {
  /** No database is configured here. */
  off: "The index is not connected to a database here.",
  down: "The index could not be read just now.",
  empty: "Nothing has been read yet.",
  readerNever: "The reader has not run here yet.",
  noMatch: "Nothing matches these words.",
  unknownMint: "This address is not in the index yet.",
  /** Which rows show: "1 to 33 of 212". */
  range: (first: number, last: number, total: number) => (first === last ? `${int(first)} of ${int(total)}` : `${int(first)} to ${int(last)} of ${int(total)}`),
};

/** "1 to 33 of 212": the rows shown, counted from 1, out of every row the filter and the search words match. */
export const rangeText = LIST.range;

/** For a token whose tile says listed: false. */
export const NOT_LISTED = "This token is not on Jupiter's verified list, so it is not in this index's list or its counts.";

/** What a visitor is told after asking the index to read a token it does not hold. */
export const LOOKUP: Record<"queued" | "known" | "busy" | "full", string> = {
  queued: "Queued. This token will be read soon.",
  known: "This token is already in the index.",
  busy: "Many tokens are waiting to be read. Try again in a little while.",
  full: "The index is not taking new tokens right now.",
};
/** What a visitor is told when the lookup limit (lib/groundwork/lookup-limit.ts) stops the ask before it reaches the index. */
export const LOOKUP_LIMITED: Record<"visitor" | "all", string> = {
  visitor: "You have asked for as many tokens as one visitor can in an hour. Try again later.",
  all: "The index has taken as many asks as it can in an hour. Try again later.",
};

// ---- every line, for the rules test -----------------------------------------------------------------------------------
// Sample checks: one for each branch of each value above, with made-up figures. The time they count to is fixed.
const AT = Date.parse("2026-12-01T00:00:00Z");
const sample = (id: CheckId, args: Check["args"]): string => CHECKS[id].value({ id, tone: "neutral", args }, AT);
const SAMPLE_VALUES: string[] = [
  sample("commits90", { n: 1204 }), sample("commits90", { n: null }),
  sample("contributors", { n: 12 }), sample("contributors", { n: null }),
  sample("lastPush", { at: "2026-11-29T00:00:00Z" }), sample("lastPush", { at: "2026-11-30T23:59:50Z" }), sample("lastPush", { at: "2024-06-01T00:00:00Z" }), sample("lastPush", { at: null }),
  sample("original", { fork: true }), sample("original", { fork: false }),
  sample("activeWeeks", { n: 31, of: 52 }), sample("activeWeeks", { n: null }),
  sample("releases", { n: 4 }), sample("releases", { n: null }),
  sample("reposRead", { n: 1 }), sample("reposRead", { n: 3 }),
  sample("trend", { now: 40, before: 55 }), sample("trend", { now: 12, before: 0 }), sample("trend", { now: 0, before: 0 }),
  sample("repository", { repo: "sample-org/sample-repo", more: 0 }), sample("repository", { repo: "sample-org/sample-repo", more: 2 }),
  sample("repository", { repo: null, more: 0 }), sample("repository", { repo: null, more: 2 }),
  sample("linkConfirmed", { via: "coingecko", confirmed: true }), sample("linkConfirmed", { via: "coingecko", confirmed: false }),
  sample("linkConfirmed", { via: "website", confirmed: true }), sample("linkConfirmed", { via: "website", confirmed: false }),
  sample("licence", { name: "MIT" }), sample("licence", { name: null }),
  sample("repoAge", { at: "2024-06-01T00:00:00Z" }), sample("repoAge", { at: "2026-10-01T00:00:00Z" }), sample("repoAge", { at: "2026-11-30T23:59:50Z" }), sample("repoAge", { at: null }),
  sample("stars", { n: 2310 }),
  sample("siteReachable", { host: "sample.example", https: true }), sample("siteReachable", { host: "sample.example", https: false }),
  sample("siteText", { len: 4000, level: "full" }), sample("siteText", { len: 600, level: "little" }), sample("siteText", { len: 20, level: "none" }),
  sample("siteDocs", { linked: true }), sample("siteDocs", { linked: false }),
  sample("siteCode", { linked: true }), sample("siteCode", { linked: false }),
  sample("siteNamesMint", { named: true }), sample("siteNamesMint", { named: false }),
  sample("siteNone", {}),
  sample("siteTurnedAway", { host: "sample.example", status: 403 }),
  ...SITE_ERROR_CODES.map((error) => sample("siteDown", { host: "sample.example", error, status: error === "http" ? 500 : null })),
  sample("siteDown", { host: "sample.example", error: null, status: null }),
  sample("mintOff", { off: true }), sample("mintOff", { off: false }), sample("mintOff", { off: null }),
  sample("freezeOff", { off: true }), sample("freezeOff", { off: false }), sample("freezeOff", { off: null }),
  sample("top10", { pct: 18.42 }), sample("top10", { pct: null }),
  sample("holders", { n: 48211 }), sample("holders", { n: null }),
  sample("verified", { listed: true }), sample("verified", { listed: false }),
  sample("noCode", {}),
  sample("queued", { what: "code" }), sample("queued", { what: "site" }), sample("queued", { what: "token" }), sample("queued", {}),
];
const SAMPLE_DEV = { pushedAt: "2026-11-29T00:00:00Z", contributors: 12, confirmed: true };

export const ALL: string[] = [
  NOT_READ,
  ...Object.values(VERDICT_LABELS), ...Object.values(VERDICT_SPOKEN), ...Object.values(FILTER_LABELS),
  ...Object.values(CRITERIA_COPY).flatMap((c) => [c.name, c.counts]),
  ...Object.values(SITE_ERRORS), siteError(null, "timeout", null), siteError("sample.example", "http", 500), siteError("sample.example", "http", null), siteError("sample.example", null, null),
  ...Object.values(CHECKS).map((c) => c.label), ...SAMPLE_VALUES,
  checkLine({ id: "commits90", tone: "good", args: { n: 40 } }, AT).label, checkLine({ id: "commits90", tone: "good", args: { n: 40 } }, AT).value,
  FINDING.scanning, FINDING.nocode, FINDING.unconfirmed,
  FINDING.commits(1, 1, "2 days ago"), FINDING.commits(40, 12, "2 days ago"), FINDING.commits(40, null, null), FINDING.quiet("5 months ago"), FINDING.quiet(null),
  finding({ verdict: "scanning", commits90: null }, null, AT), finding({ verdict: "nocode", commits90: null }, null, AT),
  finding({ verdict: "active", commits90: 40 }, SAMPLE_DEV, AT), finding({ verdict: "some", commits90: 6 }, { ...SAMPLE_DEV, confirmed: false }, AT),
  finding({ verdict: "thin", commits90: 0 }, { ...SAMPLE_DEV, pushedAt: "2026-05-01T00:00:00Z", contributors: null }, AT),
  finding({ verdict: "thin", commits90: 2 }, { ...SAMPLE_DEV, pushedAt: "", contributors: 1, confirmed: false }, AT),
  SCORE.label, SCORE.line, SCORE.sources, SCORE.spoken(72), SCORE.notScored,
  ABOUT.title, ...ABOUT.rules,
  LIST.off, LIST.down, LIST.empty, LIST.readerNever, LIST.noMatch, LIST.unknownMint, LIST.range(1, 33, 212), LIST.range(212, 212, 212), rangeText(1201, 1233, 4018),
  ...Object.values(LOOKUP), ...Object.values(LOOKUP_LIMITED), NOT_LISTED,
];
