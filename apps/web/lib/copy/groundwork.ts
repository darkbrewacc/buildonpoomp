// Copy for the pulse index (code name: groundwork): the list of pump.fun coins on home and a coin's report. The index
// reads public signals (Jupiter's verified list, each coin's own site, GitHub when that site links to code) and says how
// many signs there are that a coin still has people behind it. Never that a coin is good, or that it will do anything.
// One file per package under lib/copy/. It exports its strings and `ALL` (every template called on sample values).
// test/copy-rules.test.ts walks every file here and holds each line to the house rules, and
// test/groundwork-score.test.ts holds this deck to its own: every check the scoring rules can make has a label and a
// sentence here, and the numbers the rule lines print are the constants of lib/groundwork/score.ts.
//
// What these lines may say. Each is a statement of what was observed in a public source, with the source named where
// it helps. None is a judgement of anyone's intent and none is advice. The price and the market's figures stand beside
// the score (the owner's decision of 2026-12-23) as plain figures: no line says what a price will do or what to do about
// it, and none of them is in the score. A missing figure reads "not read" or "not given", in words. "Eligible holders"
// stays the word of this site's own fee split; here a holder is any wallet that holds the coin.
// A token's name and ticker are a stranger's words, and so is a repository's name: no sentence here is built around
// one. A repository's name is printed only as the value of the row "Public repository", and only when the read lets
// it through (lib/groundwork/read.ts); without it the row counts the repositories.
import { int, percent, plural, span } from "../groundwork/format";
import { COMMUNITY_POINTS, CREATOR_POINTS, SETTINGS_POINTS, SITE_POINTS, STAYING_POINTS, TURNED_AWAY_SCORE, VERDICT_RULE, WEIGHTS } from "../groundwork/score";
import type { Check, CheckId, CriterionKey, IndexFilter, IndexTile, SiteError, Verdict } from "../groundwork/types";

/** What stands where a figure was not read. Words, never a dash. */
export const NOT_READ = "not read";

// ---- the verdict ------------------------------------------------------------------------------------------------------
/** The four verdicts, as a row's pill and the filter's links say them. */
export const VERDICT_LABELS: Record<Verdict, string> = {
  active: "strong signs",
  some: "some signs",
  thin: "few signs",
  scanning: "not read yet",
};

/** The spoken form of each: the label with the rule that gave it, so a colour never carries the meaning. */
export const VERDICT_SPOKEN: Record<Verdict, string> = {
  active: `Strong signs that it still has people behind it: a score of ${VERDICT_RULE.activeScore} or more`,
  some: `Some signs that it still has people behind it: a score of ${VERDICT_RULE.someScore} or more, under ${VERDICT_RULE.activeScore}`,
  thin: `Few signs that it still has people behind it: a score under ${VERDICT_RULE.someScore}`,
  scanning: "Not read yet: not every source has been read",
};

/** The list's filters, as its links say them. */
export const FILTER_LABELS: Record<IndexFilter, string> = { all: "all", ...VERDICT_LABELS };

// ---- the five parts ---------------------------------------------------------------------------------------------------
/** Each part's name, and one plain sentence saying what it counts. */
export const CRITERIA_COPY: Record<CriterionKey, { name: string; counts: string }> = {
  community: { name: "community", counts: "An X profile or community, a Telegram or Discord, and how many wallets hold it." },
  staying: { name: "staying power", counts: "How long ago it graduated, and how many wallets traded it in the 24 hours before it was read." },
  site: { name: "own website", counts: "A site of its own that answers, has written text, names this coin's address, and links to public code with recent commits." },
  creator: { name: "creator's wallet", counts: "How many coins the wallet that created it has created, and how much of the supply that wallet holds." },
  settings: { name: "token settings", counts: "Whether anybody can still mint more or freeze accounts, and how much of the supply the ten largest wallets hold." },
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

const X_KINDS: Record<string, string> = {
  profile: "An X profile",
  community: "An X community",
  post: "A single post, not a profile",
  search: "A search, not a profile",
};
const LAUNCHED: Record<string, string> = { pump: "Yes, by Jupiter's list", other: "No, Jupiter's list gives another launchpad" };
const QUEUED: Record<string, string> = {
  code: "The public code is queued to be read",
  site: "The website is queued to be read",
  token: "Jupiter's list is queued to be read for this coin",
};

/**
 * Every check the index can print: its label, and its value from the check's own figures. `now` (milliseconds) is
 * what the check that prints a length of time counts to; the others do not use it.
 */
export const CHECKS: Record<CheckId, { label: string; value: (check: Check, now: number) => string }> = {
  // community
  xLink: {
    label: "Its X link",
    value: (c) => X_KINDS[text(c.args.kind) ?? ""] ?? (c.args.other === true ? "A link is listed, but not one this index counts as a profile or a community" : "None listed for this coin"),
  },
  chat: {
    label: "Telegram or Discord",
    value: (c) => (c.args.telegram === true ? (c.args.discord === true ? "Telegram and Discord" : "Telegram") : c.args.discord === true ? "Discord" : c.args.other === true ? "A link is listed, but not one this index counts as a group or a server" : "None listed for this coin"),
  },
  holders: { label: "Wallets that hold it", value: (c) => count(c.args.n) },
  // staying power
  age: {
    label: "Age",
    value: (c, now) => {
      const age = span(text(c.args.at), now);
      return age === null ? NOT_READ : `${age}, counted from ${c.args.from === "graduated" ? "the day it graduated" : "its first pool"}`;
    },
  },
  traders: {
    label: "Wallets that traded it, 24 hours",
    value: (c) => {
      const n = num(c.args.n);
      return n === null ? "Not given" : n === 0 ? int(n) : `${int(n)}, ${n === 1 ? "which may be a bot" : "some of which may be bots"}`;
    },
  },
  // own website
  siteReachable: {
    label: "Reachable",
    value: (c) => `${text(c.args.host) ?? "The site"}${flag(c.args.https) === null ? "" : c.args.https ? ", over HTTPS" : ", without HTTPS"}${c.args.named === false ? ". Its page source does not name this coin" : ""}`,
  },
  siteText: {
    label: "Written content",
    value: (c) => (c.args.level === "full" ? "A full page of text" : c.args.level === "little" ? "A little text" : "Almost none in the page source"),
  },
  siteCode: {
    label: "Public code",
    value: (c) => (c.args.linked !== true ? "No link found on its site" : c.args.found !== true ? "Linked from its site, but none could be read"
      : c.args.tied === false ? "Linked from its site, but nothing read here ties it to this coin, so it is not counted" : "Linked from its site"),
  },
  commits90: { label: "Commits, last 90 days", value: (c) => count(c.args.n) },
  linkConfirmed: { label: "Code names this site", value: (c) => yesNo(c.args.confirmed, "Yes, the repository gives this site as its homepage", "No, the site links to it, but the repository does not name this site") },
  siteNamesMint: { label: "Names this coin's address", value: (c) => yesNo(c.args.named, "Yes", "Not in the page source") },
  siteNone: { label: "Website", value: () => "None listed for this coin" },
  siteNotOwn: { label: "Website", value: (c) => `Not its own: the link leads to ${text(c.args.host) ?? "another site"}` },
  siteParked: { label: "Website", value: (c) => `${text(c.args.host) ?? "The site"} shows a parking page for its domain, not a site of this coin` },
  siteLeadsOn: { label: "Website", value: (c) => `The link leads on to ${text(c.args.host) ?? "another site"}, and the page there does not name this coin` },
  siteTurnedAway: {
    label: "Website",
    value: (c) => `${text(c.args.host) ?? "The site"} answers, but turns away automated readers, so its content was not checked`,
  },
  siteDown: { label: "Website", value: (c) => siteError(text(c.args.host), isSiteError(c.args.error) ? c.args.error : null, num(c.args.status)) },
  // the creator's wallet
  creatorCoins: {
    label: "Coins its creator's wallet created",
    value: (c) => {
      const n = num(c.args.n);
      return n === null ? "Not given" : n > 1 ? `${int(n)}. A launch service's wallet can count many coins that others made` : int(n);
    },
  },
  creatorShare: { label: "Supply in its creator's wallet", value: (c) => { const pct = num(c.args.pct); return pct === null ? "Not given" : percent(pct); } },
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
  verified: { label: "Jupiter's verified list", value: (c) => yesNo(c.args.listed, "On it", "Not on it") },
  launchedOn: { label: "Launched on pump.fun", value: (c) => LAUNCHED[text(c.args.on) ?? ""] ?? "Not given" },
  // a source not read yet
  queued: { label: "Not read yet", value: (c) => QUEUED[text(c.args.what) ?? ""] ?? "Queued to be read" },
};

/** A check's label and value, ready to print. */
export const checkLine = (check: Check, now: number): { label: string; value: string } => ({ label: CHECKS[check.id].label, value: CHECKS[check.id].value(check, now) });

// ---- the finding ------------------------------------------------------------------------------------------------------
export const FINDING = {
  scanning: "Still reading. A score appears once every source has been read.",
  wallets: (n: number) => `${plural(n, "wallet")} ${n === 1 ? "holds" : "hold"} it`,
  traded: (n: number) => `${n === 0 ? "no wallet" : plural(n, "wallet")} traded it in the 24 hours before it was read`,
  /** `days` in words: "14 months". `born` says what the age is counted from. */
  age: (days: string, born: IndexTile["born"]) => (born === "graduated" ? `it graduated ${days} ago` : `its first pool opened ${days} ago`),
  none: "The list gave no figures for this coin.",
};

/**
 * One sentence of what was found, built from the facts alone: the wallets that hold it, the wallets that traded it, and
 * its age. A figure the list did not give is left out. It says what was observed, never what to do. The score is not
 * needed for it, so a coin still being read has one too, after the line that says so.
 */
export function finding(tile: Pick<IndexTile, "verdict" | "holders" | "traders24h" | "bornAt" | "born">, now: number): string {
  const age = span(tile.bornAt, now);
  const said = [
    tile.holders === null ? null : FINDING.wallets(tile.holders),
    tile.traders24h === null ? null : FINDING.traded(tile.traders24h),
    age === null ? null : FINDING.age(age, tile.born),
  ].filter((part) => part !== null);
  const facts = said.length === 0 ? null : `${said.length === 1 ? said[0] : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`}.`;
  const line = facts === null ? null : facts.charAt(0).toUpperCase() + facts.slice(1);
  if (tile.verdict === "scanning") return line === null ? FINDING.scanning : `${FINDING.scanning} ${line}`;
  return line ?? FINDING.none;
}

// ---- the score --------------------------------------------------------------------------------------------------------
export const SCORE = {
  label: "score",
  line: "Score: signs in public sources that a coin still has people behind it, from 0 to 100. It is not advice.",
  sources: "Read from Jupiter, each coin's own site, and GitHub when that site links to code.",
  /** The spoken form of a score: the number alone is in the row. */
  spoken: (score: number) => `Score ${int(score)} of 100`,
  notScored: "Not scored yet",
};

type Steps = readonly (readonly [number, number])[];
// A ladder in words, points first: "50 for 10,000 or more, 38 for 3,000 or more, none for fewer".
const upTo = (steps: Steps, unit = "") => `${steps.map(([most, points]) => `${points} for ${int(most)}${unit}${unit ? " or less" : most === 1 ? "" : " or fewer"}`).join(", ")}, none for more`;
const from = (steps: Steps, unit = "") => `${steps.map(([least, points]) => `${points} for ${int(least)}${unit} or more`).join(", ")}, none for fewer`;
const capital = (line: string) => line.charAt(0).toUpperCase() + line.slice(1);

/** The rule of the score in plain words, for the fold "about these scores". Every number is a constant of lib/groundwork/score.ts. */
export const ABOUT = {
  title: "About these scores",
  rules: [
    `The score is the weighted mean of five parts, each from 0 to 100: ${(Object.keys(WEIGHTS) as CriterionKey[]).map((key) => `${CRITERIA_COPY[key].name} counts ${WEIGHTS[key]}`).join(", ")}.`,
    `Community: ${COMMUNITY_POINTS.x} points for an X profile or an X community, none for a single post or a search. ${COMMUNITY_POINTS.chat} for a Telegram or a Discord. Wallets that hold it: ${from(COMMUNITY_POINTS.holders)}.`,
    `Staying power: days since it graduated, or since its first pool when that is not given: ${from(STAYING_POINTS.ageDays)}. Wallets that traded it in the 24 hours before it was read: ${from(STAYING_POINTS.traders)}. Some of those wallets may be bots.`,
    `Own website: ${SITE_POINTS.https} points when it answers over HTTPS, ${SITE_POINTS.http} without. ${SITE_POINTS.textFull} for a full page of text, ${SITE_POINTS.textLittle} for a little. ${SITE_POINTS.namesMint} when it names the coin's address. ${SITE_POINTS.code} when it links to public code that could be read and is tied to the coin, and ${SITE_POINTS.commits} more when that code had a commit in the last 90 days. Code is tied to the coin when the repository gives the site as its homepage, or when its owner or name matches the site's name or the coin's X name.`,
    "A social page, a page of links, a page on a launchpad, a market or an explorer, or an article is not a coin's own website, and scores 0. So does a parked or expired domain, and a link that leads on to another site whose page does not name the coin.",
    `A site that answers but turns away automated readers scores ${TURNED_AWAY_SCORE} for its part, because its content was not checked.`,
    `Creator's wallet: coins it has created: ${upTo(CREATOR_POINTS.coins)}, ${CREATOR_POINTS.coinsUnknown} when not given. Share of the supply it holds: ${upTo(CREATOR_POINTS.share, "%")}, ${CREATOR_POINTS.shareUnknown} when the list names no creator. A launch service's wallet can count many coins that others made.`,
    `Token settings: ${SETTINGS_POINTS.mintOff} points when nobody can mint more, ${SETTINGS_POINTS.freezeOff} when nobody can freeze accounts. Share of the supply in the ten largest wallets: ${upTo(SETTINGS_POINTS.top10, "%")}.`,
    `${capital(VERDICT_LABELS.active)}: a score of ${VERDICT_RULE.activeScore} or more. ${capital(VERDICT_LABELS.some)}: ${VERDICT_RULE.someScore} or more. ${capital(VERDICT_LABELS.thin)}: under ${VERDICT_RULE.someScore}. ${capital(VERDICT_LABELS.scanning)}: not every part has a score.`,
    "Beside the score and never in it: the price and the other market figures, what the chain says of the launch, and what wallets on a KOL list bought.",
    "The list holds the coins that launched on pump.fun, as Jupiter's token list has it, and are on Jupiter's verified list. Tokens that stand for another asset are left out.",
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

/** For a token whose tile says listed: false. What the list says of where it launched, or that it does not say, comes first. */
export const NOT_LISTED = "This token is not on Jupiter's verified list, so it is not in this index's list or its counts.";
export const NOT_PUMP_FUN = "Jupiter's token list gives another launchpad for this token, not pump.fun, so it is not in this index's list or its counts.";
export const LAUNCH_UNKNOWN = "Jupiter's token list does not say where this token launched, so it is not in this index's list or its counts.";
/** The sentence for a tile, or null for one that is listed or that Jupiter was not asked about yet. */
export const notListed = (tile: Pick<IndexTile, "listed" | "launchedOn">): string | null =>
  tile.listed !== false ? null : tile.launchedOn === "other" ? NOT_PUMP_FUN : tile.launchedOn === "unknown" ? LAUNCH_UNKNOWN : NOT_LISTED;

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
  ...["profile", "community", "post", "search", null].map((kind) => sample("xLink", { kind })), sample("xLink", { kind: null, other: true }), sample("chat", { telegram: false, discord: false, other: true }),
  sample("chat", { telegram: true, discord: true }), sample("chat", { telegram: true, discord: false }), sample("chat", { telegram: false, discord: true }), sample("chat", { telegram: false, discord: false }),
  sample("holders", { n: 48211 }), sample("holders", { n: null }),
  sample("age", { at: "2024-06-01T00:00:00Z", from: "graduated" }), sample("age", { at: "2026-10-01T00:00:00Z", from: "pool" }), sample("age", { at: "2026-11-30T23:59:50Z", from: "graduated" }), sample("age", { at: null, from: null }),
  sample("traders", { n: 843 }), sample("traders", { n: 1 }), sample("traders", { n: 0 }), sample("traders", { n: null }),
  sample("commits90", { n: 1204 }), sample("commits90", { n: null }),
  sample("linkConfirmed", { confirmed: true }), sample("linkConfirmed", { confirmed: false }),
  sample("siteReachable", { host: "sample.example", https: true }), sample("siteReachable", { host: "sample.example", https: false }), sample("siteReachable", { host: "sample.example", https: true, named: false }),
  sample("siteText", { len: 4000, level: "full" }), sample("siteText", { len: 600, level: "little" }), sample("siteText", { len: 20, level: "none" }),
  sample("siteCode", { linked: true, found: true }), sample("siteCode", { linked: true, found: true, tied: false }), sample("siteCode", { linked: true, found: false }), sample("siteCode", { linked: false, found: false }),
  sample("siteNamesMint", { named: true }), sample("siteNamesMint", { named: false }),
  sample("siteNone", {}), sample("siteNotOwn", { host: "sample.example" }), sample("siteNotOwn", { host: null }),
  sample("siteParked", { host: "sample.example" }), sample("siteParked", { host: null }), sample("siteLeadsOn", { host: "sample.example" }), sample("siteLeadsOn", { host: null }),
  sample("siteTurnedAway", { host: "sample.example", status: 403 }),
  ...SITE_ERROR_CODES.map((error) => sample("siteDown", { host: "sample.example", error, status: error === "http" ? 500 : null })),
  sample("siteDown", { host: "sample.example", error: null, status: null }),
  sample("mintOff", { off: true }), sample("mintOff", { off: false }), sample("mintOff", { off: null }),
  sample("freezeOff", { off: true }), sample("freezeOff", { off: false }), sample("freezeOff", { off: null }),
  sample("top10", { pct: 18.42 }), sample("top10", { pct: null }),
  sample("verified", { listed: true }), sample("verified", { listed: false }),
  ...["pump", "other", "unknown"].map((on) => sample("launchedOn", { on })),
  sample("creatorCoins", { n: 1 }), sample("creatorCoins", { n: 4120 }), sample("creatorCoins", { n: null }), sample("creatorShare", { pct: 2.31 }), sample("creatorShare", { pct: null }),
  sample("queued", { what: "code" }), sample("queued", { what: "site" }), sample("queued", { what: "token" }), sample("queued", {}),
];
const SAMPLE_TILE = { verdict: "active", holders: 8712, traders24h: 219, bornAt: "2025-10-01T00:00:00Z", born: "graduated" } as const;

export const ALL: string[] = [
  NOT_READ,
  ...Object.values(VERDICT_LABELS), ...Object.values(VERDICT_SPOKEN), ...Object.values(FILTER_LABELS),
  ...Object.values(CRITERIA_COPY).flatMap((c) => [c.name, c.counts]),
  ...Object.values(SITE_ERRORS), siteError(null, "timeout", null), siteError("sample.example", "http", 500), siteError("sample.example", "http", null), siteError("sample.example", null, null),
  ...Object.values(CHECKS).map((c) => c.label), ...SAMPLE_VALUES,
  checkLine({ id: "commits90", tone: "good", args: { n: 40 } }, AT).label, checkLine({ id: "commits90", tone: "good", args: { n: 40 } }, AT).value,
  FINDING.scanning, FINDING.none, FINDING.wallets(1), FINDING.wallets(8712), FINDING.traded(0), FINDING.traded(1), FINDING.traded(219), FINDING.age("14 months", "graduated"), FINDING.age("14 months", "pool"),
  finding(SAMPLE_TILE, AT), finding({ ...SAMPLE_TILE, verdict: "scanning" }, AT), finding({ ...SAMPLE_TILE, traders24h: null, born: "pool" }, AT), finding({ ...SAMPLE_TILE, holders: null, bornAt: null }, AT),
  finding({ verdict: "scanning", holders: null, traders24h: null, bornAt: null, born: null }, AT), finding({ verdict: "thin", holders: null, traders24h: null, bornAt: null, born: null }, AT),
  SCORE.label, SCORE.line, SCORE.sources, SCORE.spoken(72), SCORE.notScored,
  ABOUT.title, ...ABOUT.rules,
  LIST.off, LIST.down, LIST.empty, LIST.readerNever, LIST.noMatch, LIST.unknownMint, LIST.range(1, 33, 212), LIST.range(212, 212, 212), rangeText(1201, 1233, 4018),
  ...Object.values(LOOKUP), ...Object.values(LOOKUP_LIMITED), NOT_LISTED, NOT_PUMP_FUN, LAUNCH_UNKNOWN,
];
