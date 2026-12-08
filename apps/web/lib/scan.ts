// The coin scanner's two views (docs/SCANNER.md), as plain functions: what each row and each section prints for what
// the scanner stored, what is said when nothing was stored, the check a stranger's coin name must pass before it is
// printed, and the keys the list is paged by. No database, no chain, no React: lib/scan-read.ts reads the rows,
// components/scan (server components) prints what this file makes of them, and test/scan.test.ts holds it.
// The facts that compare wallets with each other (places in the creation block, one fee payer, one first funder,
// share sold, held by a set, holders with no buy, facts tying a buyer to a labelled wallet) and the whale rule are
// the SDK's pure functions (packages/sdk/src/signals.ts, labels.ts): this file calls them and words what they return.
// The SDK is ESM only and this package's tests load this file as CommonJS, so the functions are handed in (`Signals`):
// lib/scan-signals.ts imports them for the server, and the tests load the same package with import().
//
// Rules of the file (docs/SCANNER.md section 2):
//  - a figure is printed only when the scanner stored it. Everything else is "Not measured yet."
//  - the owner's headings ("Bundled buys", "Snipers", "KOLs and whales") leave this file only as a SectionHead: the
//    heading, its measuring rule and the wallets line together. Nothing here ranks, scores or judges a coin or a wallet.
//  - a fact about two wallets is that fact and its evidence. Nothing here says who is behind a wallet, what anyone
//    meant, or that two wallets have one owner.
//  - the scanner may read another network than the one this site launches on (docs/SCANNER.md section 8). What these
//    views say of the network, and where their links lead, follows the scanner's own record (scanStatus, scanLinks).
import type { FunderGroup, FunderRow, LabelLinkWallet, WhaleReading } from "@bop/sdk";
import { isAddress } from "./base58";
import { FILTERS, SCAN, SECTIONS, WALLETS_LINE } from "./copy/scan";
import { share } from "./holders";
import { META, textProblem } from "./metadata-rules";
import { NOT_AFFILIATED, explorerNameOf, explorerQueryOf, previewLabel, statusSentence, type Network } from "./network";
import { SCAN_PATH } from "./scan-link";

/** The SDK's functions the sections below call. One implementation, the SDK's: nothing here is a copy of it. */
export type Signals = Pick<typeof import("@bop/sdk"), "blockRuns" | "funderGroups" | "heldByGroup" | "labelLinks" | "sharedFeePayers" | "soldShareBps" | "unexplainedHolders" | "whaleReading">;

/** pump.fun coins have 6 decimals. */
const COIN_UNIT = BigInt(1_000_000);
const ZERO = BigInt(0);

/**
 * The slots after creation the "Snipers" list covers. The SDK counts the same way (packages/sdk/src/constants.ts:
 * offsets below LAUNCH_SLOT_SPAN are the creation slot, offsets below SNIPER_DISPLAY_SLOTS end this list), and
 * test/scan.test.ts reads that file so the two cannot drift apart.
 */
export const SNIPER_FIRST_OFFSET = 1;
export const SNIPER_LAST_OFFSET = 9;

/** How many rows each list of a coin's view shows at most (docs/SCANNER.md section 4: the 100 largest). */
export const LIST_CAP = 100;
/** Most entries of a snapshot's labelled holders (packages/db migration 0007: scan_holders.labelled holds no more). */
export const LABELLED_CAP = 500;
/** Most entries of a snapshot's early wallets (packages/db migration 0008: scan_holders.early holds no more). */
export const EARLY_CAP = 500;
/** The public pages of the two provider lookups whose stored answers this view prints (the keeper asks; the site never does). */
export const FUNDERS_SOURCE_URL = "https://www.helius.dev/docs/wallet-api/funded-by";
export const VALUES_SOURCE_URL = "https://www.helius.dev/docs/wallet-api/balances";
/** How many groups of first buys in one transaction are listed at most. */
export const GROUP_CAP = 20;
/** How many rows show before "show all", as the vault activity table does it. */
export const FIRST_ROWS = 5;
/**
 * Coins on one page of the list. The page is cut on the server (keyset paging), so unlike the coin grid it cannot be
 * measured in the browser. Six is what the dialog holds without scrolling inside it at 1280x720 and up, at 768x1024
 * and on a 390x844 phone (measured in a browser; the figures are in .taste-skill/card.md). A shorter phone scrolls
 * the dialog's body, which is the one place the site lets scroll.
 */
export const PAGE_SIZE = 6;

// ---- other people's words -------------------------------------------------------------------------------------------
/**
 * The house word list, read from poomp's policy file (apps/poomp/src/policy.ts), the one place the list is kept.
 * test/copy-rules.test.ts reads the same file the same way. This file holds no word of the list.
 */
export type HouseWords = { stems: string[]; wordOnly: Set<string>; tardOk: Set<string>; patterns: RegExp[] };

/** The lists and the two patterns out of the policy file's source text, or null when the file no longer reads that way. */
export function parseHouseWords(policySource: string): HouseWords | null {
  const listOf = (name: string): string[] | null => {
    const found = new RegExp(`const ${name}(?::[^=]+)? = (?:new Set\\()?\\[([^\\]]*)\\]`).exec(policySource);
    return found ? [...found[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : null;
  };
  const patternOf = (id: string): RegExp | null => {
    const found = new RegExp(`id: "${id}"[^\\n]*?re: /(.+)/ \\},?\\s*$`, "m").exec(policySource);
    if (!found) return null;
    try { return new RegExp(found[1]); } catch { return null; }
  };
  const stems = listOf("SLUR_STEMS");
  const wordOnly = listOf("WORD_ONLY_SLURS");
  const tardOk = listOf("TARD_OK");
  const disability = patternOf("disability");
  const profanity = patternOf("profanity");
  if (!stems || stems.length === 0 || !wordOnly || !tardOk || !disability || !profanity) return null;
  return { stems, wordOnly: new Set(wordOnly), tardOk: new Set(tardOk), patterns: [disability, profanity] };
}

const LEET: Record<string, string> = { "0": "o", "1": "i", "!": "i", "3": "e", "4": "a", "@": "a", "5": "s", $: "s", "7": "t", "+": "t", "8": "b", "9": "g", "|": "i" };
/** Leetspeak undone, everything but letters removed, repeated letters collapsed: the squashing poomp's policy file does. */
const squash = (text: string) => [...text].map((ch) => LEET[ch] ?? ch).join("").replace(/[^a-z]/g, "").replace(/(.)\1+/g, "$1");

// Look-alike letters. A word of the house list with one letter swapped for its twin from another alphabet, or with an
// accent put on it, reads as the word itself, so the check reads it that way too. Each row: a plain letter, then the
// letters that draw like it (Cyrillic, Greek, and Latin letters no accent-stripping reaches). Where a letter has two
// plausible readings the second table holds the other one, and both readings are checked.
const TWIN_ROWS: Record<string, string> = {
  a: "аαɑᴀә", b: "вьβбƅ", c: "сϲᴄ", d: "ԁđɗᴅδ", e: "еєҽεɛᴇэ", f: "ƒϝ", g: "ɡɢԍց", h: "нһħʜ", i: "іıɪιӏ", j: "јϳȷ", k: "кκҝқᴋ", l: "łɫʟ", m: "мᴍ",
  n: "ոηпɴ", o: "оοøөσᴏ", p: "рρᴘ", q: "ԛ", r: "гяʀɾґ", s: "ѕςꜱ", t: "тτŧᴛ", u: "иυμᴜ", v: "νᴠѵ", w: "ԝωѡᴡш", x: "хχҳ", y: "уүγʏ", z: "ᴢζ",
};
const TWIN_ROWS_OTHER: Record<string, string> = { u: "уцџ", n: "инλ", r: "γ", v: "вυ", m: "μ", h: "ηь", y: "ч", l: "ιӏ", i: "ł" };
const twinMap = (rows: Record<string, string>) => new Map(Object.entries(rows).flatMap(([plain, twins]) => Array.from(twins, (twin) => [twin, plain] as const)));
const TWINS = twinMap(TWIN_ROWS);
const TWINS_OTHER = new Map([...TWINS, ...twinMap(TWIN_ROWS_OTHER)]);
/** Accents taken off (the letter under them stays) and every other form of a letter brought to its plain one. */
const bare = (text: string) => text.normalize("NFKD").replace(/\p{M}+/gu, "");
/** A lower-case text with its accents taken off and its look-alike letters read as the plain letters they draw like. */
export const foldLookalikes = (text: string, twins: Map<string, string> = TWINS) => Array.from(bare(text), (ch) => twins.get(ch) ?? ch).join("");

function holdsHouseWord(lower: string, words: HouseWords): boolean {
  const squashed = squash(lower);
  const parts = lower.split(/[^a-z0-9@$!+|]+/).filter(Boolean).map((w) => squash(w));
  for (const stem of words.stems) {
    const s = squash(stem);
    if (words.wordOnly.has(stem) ? parts.some((w) => w === s || w === `${s}s`) : squashed.includes(s)) return true;
  }
  for (const w of parts) {
    if (/tard(s|ed|ation)?$/.test(w) && !words.tardOk.has(w) && !words.tardOk.has(w.replace(/s$/, ""))) return true;
    if (w.startsWith("tard") && !words.tardOk.has(w)) return true;
  }
  return words.patterns.some((re) => re.test(lower));
}
/**
 * True when a text holds a word of the house list: the check of poomp's policy file and of the copy test, on a
 * stranger's text, read with its accents off and its look-alike letters as plain ones (both readings of a letter that has two).
 */
export function hasHouseWord(text: string, words: HouseWords): boolean {
  const lower = text.normalize("NFKC").toLowerCase();
  const views = new Set([lower, foldLookalikes(lower).toLowerCase(), foldLookalikes(lower, TWINS_OTHER).toLowerCase()]);
  for (const view of views) if (holdsHouseWord(view, words)) return true;
  return false;
}

const OTHER_ALPHABET = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\p{L}/u;
/**
 * True when a text is written the way a disguise is: Latin letters mixed with letters of another alphabet (Han, kana
 * and Hangul beside Latin are ordinary and pass), or a Latin letter that is not one of the 26 once its accents are
 * off (a stroke through it, a small capital, a phonetic letter). The fold above cannot list every twin there is,
 * so a text built like this is not printed at all.
 */
export function looksDisguised(text: string): boolean {
  const plain = bare(text);
  if (/[^\x00-\x7f]/.test(plain.replace(/[^\p{Script=Latin}]/gu, ""))) return true;
  return /\p{Script=Latin}/u.test(plain) && OTHER_ALPHABET.test(plain);
}
/** True when a text holds a link or what reads as a site's address ("example.com"): a stranger's name is not a place to send anyone. */
export const holdsLink = (text: string) => /https?:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,24}(?![a-z])/i.test(text.normalize("NFKC"));

const letters = (text: string) => Array.from(text);
/** Every long dash (figure dash to horizontal bar, the minus sign, the two and three em dashes, the small and vertical ones). */
const LONG_DASH = /[\u2012-\u2015\u2212\u2e3a\u2e3b\ufe31\ufe32\ufe58]/g;

/**
 * A stranger's coin name or ticker as this site will print it, or null when it will not be printed at all.
 * Printed only when: the house list was read (`words` is null when it was not, and then nothing passes), the text has
 * no invisible or control character and no tower of accents (the launch form's own rule), something visible is left,
 * it holds no word of the house list however its letters are disguised, it is not written like a disguise, and it
 * holds no link or site address. Longer than `cap` letters, it is cut there. It is only ever text, and the site
 * prints it only under a label that says its creator wrote it (lib/copy/scan.ts).
 */
export function shownText(raw: unknown, cap: number, words: HouseWords | null): string | null {
  if (typeof raw !== "string" || !words) return null;
  // judged whole, before the cut: a word must not slip through by being cut in half
  return hasHouseWord(raw, words) || looksDisguised(raw) || holdsLink(raw) ? null : plainText(raw, cap);
}
/**
 * A text with no invisible or control character and no tower of accents, on one line, cut at `cap` letters. A long
 * dash in it is printed as a hyphen: the site prints no em or en dash, in its own words or anyone's. Null when
 * nothing printable is left.
 */
export function plainText(raw: unknown, cap: number): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/\s+/g, " ").replace(LONG_DASH, "-");
  if (!text || textProblem(text) !== null) return null;
  return letters(text).slice(0, cap).join("").trim() || null;
}
export const shownName = (raw: unknown, words: HouseWords | null) => shownText(raw, META.name, words);
export const shownSymbol = (raw: unknown, words: HouseWords | null) => shownText(raw, META.symbol, words);

/** "Ab12…Yz89": how every address and signature is shortened here, as on the rest of the site. */
export const shortKey = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;
/** What a coin is called on these pages: its name when it may be printed, else its shortened mint. */
export const coinLabel = (coin: { mint: string; name: string | null }) => coin.name ?? shortKey(coin.mint);
/** A coin's view is headed, and its page titled, by the site's own words and its shortened mint: never by a stranger's text. */
export const coinHeading = (mint: string) => SCAN.coinHeading(shortKey(mint));
export const coinPageTitle = (mint: string) => SCAN.coinTitle(shortKey(mint));

// ---- figures --------------------------------------------------------------------------------------------------------
const digits = (text: unknown): bigint | null => (typeof text === "string" && /^\d{1,30}$/.test(text) ? BigInt(text) : null);
const group = (v: bigint | number) => v.toLocaleString("en-US");

/** A slot number with thousands separators, or null when it is not one. */
export const slotText = (slot: unknown): string | null => { const v = digits(slot); return v === null ? null : group(v); };
/** "2027-01-05 14:02" in UTC, or null when the time does not read. */
export function stampText(iso: unknown): string | null {
  const d = new Date(typeof iso === "string" ? iso : Number.NaN);
  return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
}
/** Coin base units as whole coins, rounded down: "1,250,000". More than nothing and less than one coin says so. Null when it is not an amount. */
export function wholeCoins(baseUnits: unknown): string | null {
  const v = digits(baseUnits);
  if (v === null) return null;
  if (v > ZERO && v < COIN_UNIT) return SCAN.under1;
  return group(v / COIN_UNIT);
}

/**
 * The slot and UTC time the trades were read up to. Null when either does not read: then nothing is said to be
 * measured. `unread`: a span of slots below that point which no source read (standOf), said in the same line.
 */
export type ReadAt = { slot: string; at: string; unread?: { from: string; to: string } | null };
export const readAtLine = (read: ReadAt | null): string => {
  const slot = read ? slotText(read.slot) : null;
  const at = read ? stampText(read.at) : null;
  if (!read || !slot || !at) return SCAN.notRead;
  if (!read.unread) return SCAN.tradesReadAt(slot, at);
  const from = slotText(read.unread.from);
  const to = slotText(read.unread.to);
  // a span that does not read is not left out: the read point is then not said at all
  return from && to ? `${SCAN.tradesReadAt(slot, at)} ${SCAN.unread(from, to)}` : SCAN.notRead;
};

/** One source's row of scan_cursors: it has read every slot above `startSlot` up to `slot`. */
export type ScanCursorRow = { slot: string; startSlot: string; at: string };
/**
 * Where the scanner's reading stands, out of every source's cursor: the furthest slot read, and the span of slots
 * below it that no source covered. With one source there is no such span. With two, the furthest slot alone would
 * hide a hole between them (one stopped at 1,000, the next started at 9,000), and every "since creation" figure of a
 * coin alive in the hole misses trades, so the hole is part of the answer. Null: no cursor, or one that does not read.
 */
export function standOf(cursors: ScanCursorRow[]): ReadAt | null {
  const rows: { slot: bigint; start: bigint; at: string }[] = [];
  for (const c of cursors) {
    const slot = digits(c.slot);
    const start = digits(c.startSlot);
    if (slot === null || start === null || start > slot || stampText(c.at) === null) return null;
    rows.push({ slot, start, at: c.at });
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  let end = rows[0];
  let from: bigint | null = null;
  let to: bigint | null = null;
  for (const row of rows.slice(1)) {
    if (row.start > end.slot) {
      from ??= end.slot + BigInt(1);
      to = row.start;
    }
    if (row.slot > end.slot) end = row;
  }
  return { slot: String(end.slot), at: end.at, unread: from !== null && to !== null ? { from: String(from), to: String(to) } : null };
}

// ---- the scanner's own network ----------------------------------------------------------------------------------------
/** The networks a source writes on its cursor row (scan_cursors.cluster, from the genesis hash it checked). */
export const SCAN_CLUSTERS = ["mainnet-beta", "devnet", "testnet", "localnet"] as const;
export type ScanCluster = (typeof SCAN_CLUSTERS)[number];
/** The network the scanner's records were read from. "unrecorded": no cursor row, one without a network, or rows that disagree. */
export type ScanNetwork = ScanCluster | "unrecorded";
/** One network out of every cursor row's `cluster`. Anything but one known name on every row is "unrecorded": never a guess. */
export function scanNetworkOf(clusters: readonly unknown[]): ScanNetwork {
  const names = new Set(clusters);
  if (names.size !== 1) return "unrecorded";
  const [only] = names;
  return (SCAN_CLUSTERS as readonly unknown[]).includes(only) ? (only as ScanCluster) : "unrecorded";
}
/** A network inside a sentence: "mainnet", "devnet", "testnet", "localnet". */
export const scanNetworkWords = (network: ScanCluster): string => (network === "mainnet-beta" ? "mainnet" : network);

/**
 * The status line of a scanner view: the network its figures were read from, this site's own status, and that the
 * site is not pump.fun's. `site` is the network this build launches on (lib/network.ts); `scan` the scanner's, or
 * null when nothing was read (the records are off, down, or hold no such coin).
 *  - nothing read, or the scanner reads the very network this build previews: the site's own line, as it always was.
 *  - anything else: the scanner's network in plain words, then that launching here is still the preview it is
 *    (said only while this build is one), then the notice. So a devnet preview that lists mainnet coins says both.
 */
export function scanStatus(site: Network, scan: ScanNetwork | null, view: "list" | "coin"): string {
  if (scan === null || (scan === site && previewLabel(site) !== null)) return statusSentence(site);
  const reads = scan === "unrecorded" ? SCAN.networkUnrecorded : view === "list" ? SCAN.readsList(scanNetworkWords(scan)) : SCAN.readsCoin(scanNetworkWords(scan));
  const preview = previewLabel(site);
  return [reads, preview ? SCAN.launchingStill(preview) : null, NOT_AFFILIATED].filter(Boolean).join(" ");
}

/**
 * Where a scanner view's links lead: the explorer of the network the scanner read, never of the one this site
 * launches on. `query` null: no address or transaction is linked at all. That is so when the network is not
 * recorded (a link without a network would open mainnet's explorer, which is a guess), and when the scanner read a
 * local validator while this site runs on another network: an explorer page of a local validator needs the node's
 * address, and this site does not know the scanner's (the usual local port may be another process's chain).
 * `pump`: pump.fun's own site lists mainnet coins only. `words`: the network inside a sentence, or null when it
 * is not recorded.
 */
export type ScanLinks = { query: string | null; explorer: string; pump: boolean; words: string | null };
export function scanLinks(scan: ScanNetwork | null, site: Network, siteRpcUrl: string | null | undefined): ScanLinks {
  if (scan === null || scan === "unrecorded") return { query: null, explorer: explorerNameOf("none"), pump: false, words: null };
  // a local validator's explorer page needs its RPC address, which this site knows only when it is on a local validator too
  const query = scan === "testnet" ? "?cluster=testnet" : scan === "localnet" && site !== "localnet" ? null : explorerQueryOf(scan, siteRpcUrl);
  return { query, explorer: explorerNameOf(scan === "testnet" ? "none" : scan), pump: scan === "mainnet-beta", words: scanNetworkWords(scan) };
}
const EXPLORER = "https://explorer.solana.com";
export const scanAddressUrl = (links: ScanLinks, address: string): string | null => (links.query === null ? null : `${EXPLORER}/address/${address}${links.query}`);
export const scanTxUrl = (links: ScanLinks, signature: string): string | null => (links.query === null ? null : `${EXPLORER}/tx/${signature}${links.query}`);
/** What stands under a coin's facts in place of a pump.fun link, or null on mainnet, where the link is offered. */
export const noPumpLine = (links: ScanLinks): string | null => (links.pump ? null : links.words === null ? SCAN.noLinks : links.query === null ? SCAN.noLocalLinks(links.words) : SCAN.noPumpPage(links.words));

// ---- the list -------------------------------------------------------------------------------------------------------
export type ScanFilter = keyof typeof FILTERS;
export const SCAN_FILTERS: readonly ScanFilter[] = ["all", "curve", "completed"];
export const parseFilter = (value: unknown): ScanFilter => (value === "curve" || value === "completed" ? value : "all");

/** The largest slot the database's bigint column holds. */
const MAX_SLOT = BigInt("9223372036854775807");
/** The key the list is paged by: a coin's creation slot, then its mint. */
export type ScanCursor = { slot: string; mint: string };
export const cursorText = (c: ScanCursor) => `${c.slot}.${c.mint}`;
export function parseCursor(value: unknown): ScanCursor | null {
  if (typeof value !== "string") return null;
  const found = /^(0|[1-9]\d{0,18})\.([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(value);
  // 19 digits reach past the database's bigint: such a key would fail the read and print "could not be read", which is untrue
  return found && BigInt(found[1]) <= MAX_SLOT && isAddress(found[2]) ? { slot: found[1], mint: found[2] } : null;
}

/**
 * Which page of the list an address asks for. `after`: coins older than the key. `before`: coins newer than it.
 * `from`: the coin of the key and the coins older than it, which is the newest page as it stood when it was opened
 * (pinOf): a list somebody is reading stays on its rows, and coins created since are one link away.
 */
export type ScanPage = { filter: ScanFilter; dir: "first" } | { filter: ScanFilter; dir: "after" | "before" | "from"; cursor: ScanCursor };
type Query = Record<string, string | string[] | undefined>;
/** A key that does not read is ignored: the address then shows the newest coins. `after` wins, then `before`, then `from`. */
export function parsePage(query: Query): ScanPage {
  const filter = parseFilter(query.show);
  const after = parseCursor(query.after);
  if (after) return { filter, dir: "after", cursor: after };
  const before = parseCursor(query.before);
  if (before) return { filter, dir: "before", cursor: before };
  const from = parseCursor(query.from);
  return from ? { filter, dir: "from", cursor: from } : { filter, dir: "first" };
}
export { SCAN_PATH };
export const scanCoinPath = (mint: string) => `${SCAN_PATH}/${mint}`;
export function listPath(page: ScanPage): string {
  const q = new URLSearchParams();
  if (page.filter !== "all") q.set("show", page.filter);
  if (page.dir !== "first") q.set(page.dir, cursorText(page.cursor));
  const text = q.toString();
  return text ? `${SCAN_PATH}?${text}` : SCAN_PATH;
}
/**
 * One page out of the rows a keyset query returned. The query asks for one row more than a page holds, in the
 * direction it reads (`first`, `after` and `from`: newest first; `before`: oldest first), and that extra row says
 * whether there is more that way. `newer` and `older` are the keys of the links: null where there is nothing to turn
 * to. A `from` page reads only downwards, so whether anything is newer than its first row is asked apart (`hasNewer`).
 */
export function pageOf<R extends { createdSlot: string; mint: string }>(fetched: R[], dir: ScanPage["dir"], size = PAGE_SIZE, hasNewer = false): { rows: R[]; newer: ScanCursor | null; older: ScanCursor | null } {
  const more = fetched.length > size;
  const kept = fetched.slice(0, size);
  const rows = dir === "before" ? kept.reverse() : kept;
  if (rows.length === 0) return { rows, newer: null, older: null };
  const key = (r: R): ScanCursor => ({ slot: r.createdSlot, mint: r.mint });
  const first = key(rows[0]);
  const last = key(rows[rows.length - 1]);
  if (dir === "before") return { rows, newer: more ? first : null, older: last };
  return { rows, newer: dir === "after" || (dir === "from" && hasNewer) ? first : null, older: more ? last : null };
}

/** One coin of the list, as the scanner stored it. `name` and `symbol` have already been through shownName / shownSymbol. */
export type ScanListCoin = {
  mint: string; name: string | null; symbol: string | null; createdSlot: string; createdAt: string;
  completeSlot: string | null; pool: string | null;
  /** Null: no holders snapshot yet. */
  holders: number | null;
  /** The slot of that snapshot. The figure is printed only with it. */
  holdersSlot: string | null;
  /** Wallets with at least one buy since creation. */
  buyers: number;
};
/** `network`: the scanner's own, out of its cursor rows. Null when the records were not read (off, down). */
export type ScanList = { state: "ok" | "off" | "down"; rows: ScanListCoin[]; newer: ScanCursor | null; older: ScanCursor | null; readAt: ReadAt | null; network: ScanNetwork | null };

export const stateWord = (coin: { completeSlot: string | null; pool: string | null }) => (coin.pool ? SCAN.statePool : coin.completeSlot ? SCAN.stateCompleted : SCAN.stateCurve);

export type ListRowView = { mint: string; href: string; label: string; symbol: string | null; created: string; createdIso: string | null; holders: string; holdersAt: string | null; buyers: string; state: string };
export function listRowView(coin: ScanListCoin): ListRowView {
  const created = stampText(coin.createdAt);
  // A holders figure is a snapshot's, and is printed only with the slot of that snapshot (docs/SCANNER.md sections 2 and 6).
  const snapshot = coin.holdersSlot === null ? null : slotText(coin.holdersSlot);
  const held = coin.holders !== null && Number.isSafeInteger(coin.holders) && coin.holders >= 0 && snapshot !== null;
  return {
    mint: coin.mint, href: scanCoinPath(coin.mint), label: coinLabel(coin), symbol: coin.symbol,
    created: created ?? SCAN.notMeasured, createdIso: created ? new Date(coin.createdAt).toISOString() : null,
    holders: held ? group(coin.holders as number) : SCAN.notMeasured, holdersAt: held ? SCAN.holdersAt(snapshot as string) : null,
    buyers: Number.isSafeInteger(coin.buyers) && coin.buyers >= 0 ? group(coin.buyers) : SCAN.notMeasured,
    state: stateWord(coin),
  };
}
/** The one line the list says instead of rows, or null when it has rows. */
export function listMessage(list: ScanList, page: ScanPage): string | null {
  if (list.state === "off") return SCAN.off;
  if (list.state === "down") return SCAN.down;
  if (list.rows.length > 0) return null;
  if (page.dir !== "first") return SCAN.pastEnd;
  return page.filter === "all" ? SCAN.empty : SCAN.emptyFilter;
}
/**
 * True when a page key points past either end of the list (a hand-made address: the page's own links never do).
 * The view then shows the newest page instead, as it does for a key that does not read.
 */
export const pastEnd = (list: ScanList, page: ScanPage): boolean => list.state === "ok" && list.rows.length === 0 && page.dir !== "first";
/**
 * The address an open list is pinned to, or null when it needs none. A page that starts at the newest coin grows at
 * its top whenever a coin is created, and a refresh would then move every row down under the visitor's pointer and
 * drop the last ones (with the keyboard's focus on them). Pinned, the page is "this coin and older": its rows stay,
 * and coins created since are offered by the "newer coins" link. Pages reached by `after` and `from` cannot grow.
 */
export function pinOf(list: ScanList, page: ScanPage): ScanPage | null {
  if (list.state !== "ok" || list.rows.length === 0 || list.newer) return null;
  if (page.dir !== "first" && page.dir !== "before") return null;
  return { filter: page.filter, dir: "from", cursor: { slot: list.rows[0].createdSlot, mint: list.rows[0].mint } };
}
/**
 * A page turned back towards the newest coins can come back short: one coin created since, above a full page, is a
 * page of one row. Pinned as it is, the open list would show that one row and then, a moment later, the five under
 * it. So a short page at the newest end is shown as its pinned page from the start (the same rows from its first coin
 * down, a full page of them), and this is that page. Null: the page is full, or is not at the newest end.
 */
export function shortTop(list: ScanList, page: ScanPage, size = PAGE_SIZE): ScanPage | null {
  return page.dir === "before" && list.rows.length < size ? pinOf(list, page) : null;
}
/** What a page turn says to a screen reader: the creation times of the first and last coin now listed. Null with no rows. */
export function pageStatus(list: ScanList): string | null {
  if (list.state !== "ok" || list.rows.length === 0) return null;
  const newest = stampText(list.rows[0].createdAt);
  const oldest = stampText(list.rows[list.rows.length - 1].createdAt);
  return newest && oldest ? SCAN.pageStatus(newest, oldest) : null;
}

// ---- one coin -------------------------------------------------------------------------------------------------------
/** One coin and wallet's running totals (`scan_wallets`). Amounts are base units as decimal strings. */
export type ScanWallet = {
  wallet: string; bought: string; sold: string; buys: number; sells: number; firstBuyOffset: string | null; firstBuySignature: string | null;
  /**
   * Migration 0008. Each one null (or absent): not measured, never zero. The first buy's place in its block (from 0),
   * who paid its network fee, its coins, the lamports it moved to a tip account, and the slots of the first and newest sale.
   */
  firstBuyTxIndex?: number | null; firstBuyFeePayer?: string | null; firstBuyAmount?: string | null; firstBuyTip?: string | null; firstSellSlot?: string | null; lastSellSlot?: string | null;
};
/**
 * `top`: the 100 largest holders. `labelled`: every labelled wallet that held more than zero in the same read, at any
 * rank. `early` (0008): the same for the wallets whose first buy was in the coin's first 10 slots, its creator and the
 * wallet that sent its creation; null or absent: not looked for. `earlyCapped`: that list was cut. All as stored.
 */
export type ScanHolders = { slot: string; takenAt: string; supply: string; holders: number; top: unknown; labelled: unknown; early?: unknown; earlyCapped?: boolean };
/**
 * A stored answer of the provider's funding lookup (scan_funders). `found` false: the provider has no funding record,
 * which is not "never funded". `named`: the provider gave the funder a name or a kind; `funderName` and `funderType`
 * are those words after the house check (lib/scan-read.ts), null when there is none or it may not be printed.
 */
export type ScanFunder = { address: string; checkedAt: string; found: boolean; funder: string | null; named: boolean; funderName: string | null; funderType: string | null; fundedSignature: string | null };
/** A stored answer of the provider's balances lookup (scan_wallet_values). `complete` false: `totalUsd` is a floor. */
export type ScanValue = { address: string; checkedAt: string; found: boolean; totalUsd: string | null; complete: boolean | null };
export type ScanGroup = { signature: string; size: number; wallets: string[] };
/**
 * A live label of kind kol. `name`: the operator's text for `self` and `list`. A provider's name is a stranger's
 * text: lib/scan-read.ts puts it through shownLabel first, and null here means it may not be printed.
 */
export type ScanLabel = { wallet: string; name: string | null; sourceUrl: string; sourceKind: "self" | "list" | "provider" };
export type ScanCoin = {
  mint: string; name: string | null; symbol: string | null; creator: string; createdSlot: string; createdAt: string; createdSignature: string;
  completeSlot: string | null; pool: string | null; lastTradeSlot: string | null;
  /** 0008. The wallet that sent the creation, and the creation transaction's place in its block (from 0). Null or absent: not stored. */
  creatorSender?: string | null; createdTxIndex?: number | null;
};
export type ScanCoinFacts = {
  coin: ScanCoin;
  /** Null: no snapshot yet. */
  holders: ScanHolders | null;
  buyers: { total: number; top: ScanWallet[] };
  /** First buys in the creation slot, and the groups of them sharing one transaction. */
  launch: { total: number; wallets: ScanWallet[]; groupsTotal: number; groups: ScanGroup[] };
  snipers: { total: number; wallets: ScanWallet[] };
  /**
   * `onFile`: live labels of kind kol in all. `newestAt`: when the newest of them was added or brought back (null: none, or not read).
   * `rows`: those whose wallet bought this coin. `held`: those of the wallets in the holders snapshot.
   */
  labels: { onFile: number; newestAt?: string | null; rows: ScanLabel[]; held: ScanLabel[]; after?: { wallet: string; beforeSale: number | null; duringSales: number | null }[] };
  /** 0008, each absent when it was not read (then what it feeds is "Not measured yet."). */
  /** Other coins the scanner read that name the same creator address. */
  others?: { total: number; completed: number };
  /** This coin's row of each wallet the view names beyond its lists: the snapshot's wallets, the creator, the sender, the labelled wallets. */
  known?: ScanWallet[];
  funders?: ScanFunder[];
  /** Wallets on file with each funder named in `funders`, over every coin. */
  funderCounts?: { funder: string; wallets: number }[];
  values?: ScanValue[];
  readAt: ReadAt | null;
  /** The network the scanner's records were read from. Null: no source has stored a cursor at all. */
  network: ScanNetwork | null;
};
export type ScanCoinRead = { state: "ok"; facts: ScanCoinFacts } | { state: "missing" } | { state: "down" };

/** A heading with the rule it is measured by and the wallets line. The only way a section's heading leaves this file. */
export type SectionHead = { title: string; rule: string; wallets: string };
export const sectionHead = (key: keyof typeof SECTIONS): SectionHead => ({ title: SECTIONS[key].title, rule: SECTIONS[key].rule, wallets: WALLETS_LINE });

export type FactRow = { key: "mint" | "name" | "symbol" | "creator" | "sender" | "creatorTrades" | "creatorHeld" | "senderTrades" | "senderHeld" | "creatorOthers" | "created" | "state" | "pool" | "lastTrade"; label: string; value: string; address?: string; tx?: string };
/**
 * The coin's facts. With `f` (the whole read), the creator's rows too: the wallet that sent the creation when it is
 * another address, what each of the two bought, sold and held at the holders snapshot, and the other coins the
 * scanner read that name the same creator address.
 */
export function coinFactRows(coin: ScanCoin, f?: ScanCoinFacts): FactRow[] {
  const slot = slotText(coin.createdSlot);
  const at = stampText(coin.createdAt);
  const done = coin.completeSlot === null ? null : slotText(coin.completeSlot);
  const last = coin.lastTradeSlot === null ? null : slotText(coin.lastTradeSlot);
  const state = coin.pool ? (done ? SCAN.statePoolLong(done) : SCAN.statePoolOnly) : coin.completeSlot !== null ? (done ? SCAN.stateCompletedLong(done) : SCAN.notMeasured) : SCAN.stateCurveLong;
  const rows: FactRow[] = [{ key: "mint", label: SCAN.mint, value: coin.mint, address: coin.mint }];
  // The stranger's two texts, each under a label that says whose words they are. One that may not be printed has no row.
  if (coin.name) rows.push({ key: "name", label: SCAN.nameGiven, value: coin.name });
  if (coin.symbol) rows.push({ key: "symbol", label: SCAN.symbolGiven, value: coin.symbol });
  rows.push(
    { key: "creator", label: SCAN.creator, value: coin.creator, address: coin.creator },
    ...(f ? creatorRows(f) : []),
    { key: "created", label: SCAN.created, value: slot && at ? SCAN.createdValue(slot, at) : SCAN.notMeasured, tx: slot && at ? coin.createdSignature : undefined },
    { key: "state", label: SCAN.state, value: state },
  );
  if (coin.pool) rows.push({ key: "pool", label: SCAN.pool, value: coin.pool, address: coin.pool });
  rows.push({ key: "lastTrade", label: SCAN.lastTrade, value: coin.lastTradeSlot === null ? SCAN.lastTradeNone : last ? SCAN.lastTradeValue(last) : SCAN.notMeasured });
  return rows;
}

export type HolderLine = { place: number; wallet: string; held: string; share: string };
export type HoldersSection = { head: SectionHead } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; count: string; rows: HolderLine[]; none: string | null });
/**
 * The holders section. Measured only when the snapshot reads whole: its slot, its time, a supply above zero, a count,
 * and a list of at most 100 entries that are each an address and an amount. Anything else is "Not measured yet."
 */
export function holdersSection(h: ScanHolders | null): HoldersSection {
  const head = sectionHead("holders");
  const unmeasured: HoldersSection = { head, state: "unmeasured", line: SCAN.notMeasured };
  if (!h) return unmeasured;
  const slot = slotText(h.slot);
  const at = stampText(h.takenAt);
  const supply = digits(h.supply);
  if (!slot || !at || supply === null || supply === ZERO || !Number.isSafeInteger(h.holders) || h.holders < 0 || !Array.isArray(h.top) || h.top.length > LIST_CAP) return unmeasured;
  const rows: HolderLine[] = [];
  for (const entry of h.top as unknown[]) {
    const e = entry as { wallet?: unknown; amount?: unknown } | null;
    const held = e && typeof e.wallet === "string" && isAddress(e.wallet) ? wholeCoins(e.amount) : null;
    if (!e || held === null) return unmeasured;
    rows.push({ place: rows.length + 1, wallet: e.wallet as string, held, share: share(e.amount as string, h.supply) });
  }
  return { head, state: "measured", line: SCAN.holdersSnapshot(slot, at), count: SCAN.holdersCount(h.holders), rows, none: rows.length === 0 ? SCAN.holdersNone : null };
}

export type WalletLine = { wallet: string; bought: string; sold: string; buys: string; sells: string; offset: string; tx: string | null };
function walletLine(w: ScanWallet): WalletLine | null {
  const bought = wholeCoins(w.bought);
  const sold = wholeCoins(w.sold);
  if (!isAddress(w.wallet) || bought === null || sold === null || !Number.isSafeInteger(w.buys) || !Number.isSafeInteger(w.sells) || w.buys < 0 || w.sells < 0) return null;
  const offset = w.firstBuyOffset === null ? null : slotText(w.firstBuyOffset);
  return { wallet: w.wallet, bought, sold, buys: group(w.buys), sells: group(w.sells), offset: offset ?? SCAN.notMeasured, tx: w.firstBuySignature };
}
/** The rows of a list of wallets, or null when one of them does not read: the list is then not printed at all. */
function walletLines(list: ScanWallet[]): WalletLine[] | null {
  const out: WalletLine[] = [];
  for (const w of list.slice(0, LIST_CAP)) {
    const line = walletLine(w);
    if (!line) return null;
    out.push(line);
  }
  return out;
}
const countOk = (v: number) => Number.isSafeInteger(v) && v >= 0;
/**
 * True when a list is what its count says it must be: every row when there are no more than `cap`, else exactly
 * `cap`. A count and a list that disagree were not read in one snapshot, and the section then prints neither.
 */
const whole = (shown: number, total: number, cap: number) => countOk(total) && shown === Math.min(total, cap);
/** "The first 100 of 140 are listed.", only when the list is cut at its cap. */
const cutNote = (shown: number, total: number) => (total > shown ? SCAN.listed(shown, total) : null);

// ---- what a holders snapshot says of one wallet, and of a set -------------------------------------------------------
type Entry = { wallet: string; amount: bigint; raw: string };
/** A snapshot whose lists read. `early` null: not looked for. `whole`: every holder is in `top`, so a wallet not in it held nothing. */
type Snap = { h: ScanHolders; slot: string; at: string; supply: bigint; top: Entry[]; labelled: Entry[]; early: Entry[] | null; earlyCapped: boolean; whole: boolean; by: Map<string, Entry> };
function snapOf(h: ScanHolders | null): Snap | null {
  if (!h) return null;
  const slot = slotText(h.slot);
  const at = stampText(h.takenAt);
  const supply = digits(h.supply);
  const top = snapshotEntries(h.top, LIST_CAP);
  const labelled = snapshotEntries(h.labelled, LABELLED_CAP);
  const early = h.early === null || h.early === undefined ? null : snapshotEntries(h.early, EARLY_CAP);
  if (!slot || !at || supply === null || supply === ZERO || !top || !labelled || !countOk(h.holders)) return null;
  // an early list that is there and does not read is not a list of nobody: the snapshot is not used at all
  if (h.early !== null && h.early !== undefined && !early) return null;
  const by = new Map<string, Entry>();
  for (const e of [...(early ?? []), ...labelled, ...top]) by.set(e.wallet, e);
  return { h, slot, at, supply, top, labelled, early, earlyCapped: h.earlyCapped === true, whole: h.holders === top.length, by };
}
/**
 * The coins a wallet held in the snapshot, as printed. A wallet in none of the snapshot's lists held nothing only
 * when that is sure: every holder is listed, or the wallet is one the early list looked for (`early`) and that list
 * was not cut. Anything else is "Not measured yet."
 */
function heldText(s: Snap | null, wallet: string, early: boolean): string {
  if (!s) return SCAN.notMeasured;
  const e = s.by.get(wallet);
  if (e) return wholeCoins(e.raw) ?? SCAN.notMeasured;
  return s.whole || (early && s.early !== null && !s.earlyCapped) ? "0" : SCAN.notMeasured;
}
const HUNDRED = 100;
/** Basis points as a percentage: "25%", "33.3%". */
const percent = (bps: number) => (bps % HUNDRED === 0 ? `${group(bps / HUNDRED)}%` : `${(bps / HUNDRED).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);
/** The share of the coins a wallet bought that it sold (the SDK's soldShareBps). It can pass the whole: a wallet can sell coins sent to it. */
function soldShareText(w: ScanWallet, x: Signals): string {
  const bought = digits(w.bought);
  const sold = digits(w.sold);
  const bps = bought === null || sold === null ? null : x.soldShareBps(bought, sold);
  return bps === null || !Number.isFinite(bps) ? SCAN.notMeasured : percent(bps);
}
/** A sale's slot as slots after the coin's creation, or what stands in its place. */
function saleOffsetText(w: ScanWallet, coin: ScanCoin, slot: string | null | undefined): string {
  if (w.sells === 0) return SCAN.noSale;
  const at = digits(slot);
  const created = digits(coin.createdSlot);
  return at === null || created === null || at < created ? SCAN.notMeasured : group(at - created);
}
/** Slots from a wallet's first buy to its first sale. A first sale that was not stored (a sale from before 0008) is not measured. */
function toSaleText(w: ScanWallet, coin: ScanCoin): string {
  if (w.sells === 0) return SCAN.noSale;
  const sale = digits(w.firstSellSlot);
  const created = digits(coin.createdSlot);
  const offset = digits(w.firstBuyOffset);
  if (sale === null || created === null || offset === null) return SCAN.notMeasured;
  return sale < created + offset ? SCAN.soldBefore : group(sale - (created + offset));
}
const placeOf = (index: number | null | undefined): string | null => (typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? group(index + 1) : null);

/** A wallet of "Bundled buys" or "Snipers": its row, and what 0008 stored of its first buy and its sales. */
export type EarlyLine = WalletLine & { place: string; firstBuy: string; soldShare: string; toSale: string; held: string };
const earlyLine = (w: ScanWallet, line: WalletLine, coin: ScanCoin, s: Snap | null, x: Signals): EarlyLine => ({
  ...line, place: placeOf(w.firstBuyTxIndex) ?? SCAN.notMeasured, firstBuy: (typeof w.firstBuyAmount === "string" ? wholeCoins(w.firstBuyAmount) : null) ?? SCAN.notMeasured,
  soldShare: soldShareText(w, x), toSale: toSaleText(w, coin), held: heldText(s, w.wallet, true),
});
const heldNoteOf = (s: Snap | null): string | null => (s ? SCAN.heldNote(s.slot, s.at) : null);

export type WalletsSection = { head: SectionHead; read: string } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; rows: WalletLine[]; note: string | null });
function walletsSection(key: "buyers" | "snipers", total: number, list: ScanWallet[], readAt: ReadAt | null, say: { count: (v: number) => string; none: string }): WalletsSection {
  const head = sectionHead(key);
  const read = readAtLine(readAt);
  const rows = walletLines(list);
  if (!rows || !whole(rows.length, total, LIST_CAP)) return { head, read, state: "unmeasured", line: SCAN.notMeasured };
  return { head, read, state: "measured", line: total === 0 ? say.none : say.count(total), rows, note: cutNote(rows.length, total) };
}
export const buyersSection = (f: ScanCoinFacts) => walletsSection("buyers", f.buyers.total, f.buyers.top, f.readAt, { count: SCAN.buyersCount, none: SCAN.buyersNone });
export type SnipersSection = { head: SectionHead; read: string } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; rows: EarlyLine[]; note: string | null; heldNote: string | null });
/** Only wallets whose first buy really was 1 to 9 slots after creation are printed, whatever the read handed over. */
export const snipersSection = (f: ScanCoinFacts, x: Signals): SnipersSection => {
  const inRange = f.snipers.wallets.every((w) => { const o = digits(w.firstBuyOffset); return o !== null && o >= BigInt(SNIPER_FIRST_OFFSET) && o <= BigInt(SNIPER_LAST_OFFSET); });
  const view = walletsSection("snipers", inRange ? f.snipers.total : Number.NaN, f.snipers.wallets, f.readAt, { count: SCAN.snipersCount, none: SCAN.snipersNone });
  if (view.state !== "measured") return view;
  const s = snapOf(f.holders);
  return { ...view, rows: view.rows.map((line, i) => earlyLine(f.snipers.wallets[i], line, f.coin, s, x)), heldNote: heldNoteOf(s) };
};

export type GroupLine = { tx: string; line: string; wallets: string[]; note: string | null };
type Unmeasured = { state: "unmeasured"; line: string };
/** First-buy transactions side by side behind the creation transaction (the SDK's blockRuns). `tip`: lamports, "None", or not measured. */
export type RunsView = { title: string; rule: string } & (Unmeasured | { state: "measured"; line: string; positions: { place: string; tx: string; wallets: string[]; tip: string }[]; note: string });
/** One address paying the network fee of several wallets' first buys (the SDK's sharedFeePayers). */
export type PayersView = { title: string; rule: string } & (Unmeasured | { state: "measured"; line: string | null; groups: { payer: string; line: string; wallets: string[] }[]; partial: string | null; note: string });
export type FunderLine = { funder: string; line: string; onFile: string | null; words: { label: string; value: string }[]; held: string | null; wallets: string[] };
/** Wallets with one first funder (the SDK's funderGroups), a funder the provider names apart from one it does not. */
export type FundersView = { title: string; rule: string; sourceUrl: string; sourceHost: string } & (Unmeasured | { state: "measured"; line: string; unnamed: FunderLine[]; unnamedNone: string | null; named: FunderLine[]; namedNone: string | null });
export type BundledSignals = { cut: string | null; runs: RunsView; payers: PayersView; funders: FundersView };

const hostOf = (url: string) => new URL(url).hostname;
/** The funder rows the SDK reads, from the found answers among `wallets`. A funder the provider named keeps that fact even when its words may not be printed. */
function funderRows(f: ScanCoinFacts, wallets: Set<string>): { rows: FunderRow[]; asked: number; none: number; byFunder: Map<string, ScanFunder> } {
  const rows: FunderRow[] = [];
  const byFunder = new Map<string, ScanFunder>();
  let asked = 0;
  let none = 0;
  const seen = new Set<string>();
  for (const r of f.funders ?? []) {
    if (!wallets.has(r.address) || seen.has(r.address)) continue;
    seen.add(r.address);
    asked += 1;
    if (!r.found || !r.funder || !isAddress(r.funder)) { none += 1; continue; }
    rows.push({ address: r.address, funder: r.funder, funderName: r.named ? r.funderName ?? "" : null, funderType: r.named ? r.funderType : null, fundedSignature: r.fundedSignature });
    const kept = byFunder.get(r.funder);
    if (!kept || (!kept.funderName && r.funderName) || (!kept.funderType && r.funderType)) byFunder.set(r.funder, { ...r, funderName: r.funderName ?? kept?.funderName ?? null, funderType: r.funderType ?? kept?.funderType ?? null, named: r.named || kept?.named === true });
  }
  return { rows, asked, none, byFunder };
}
function funderLine(g: FunderGroup, f: ScanCoinFacts, byFunder: Map<string, ScanFunder>): FunderLine {
  const on = (f.funderCounts ?? []).find((c) => c.funder === g.funder)?.wallets;
  const said = byFunder.get(g.funder);
  const words: { label: string; value: string }[] = [];
  if (said?.funderName) words.push({ label: SCAN.funderName, value: said.funderName });
  if (said?.funderType) words.push({ label: SCAN.funderKind, value: said.funderType });
  return {
    funder: g.funder, line: SCAN.funderGroup(g.wallets.length), onFile: typeof on === "number" && countOk(on) && on >= g.wallets.length ? SCAN.funderOnFile(on) : null,
    words, held: said?.named && words.length === 0 ? SCAN.funderWordsHeld : null, wallets: g.wallets,
  };
}
/** The three facts that compare the creation-slot buyers listed with each other. Each says "Not measured yet." when nothing it needs was stored. */
function bundledSignals(f: ScanCoinFacts, x: Signals): BundledSignals {
  const wallets = f.launch.wallets.slice(0, LIST_CAP);
  const unmeasured: Unmeasured = { state: "unmeasured", line: SCAN.notMeasured };
  // ---- side by side behind the creation transaction ----
  const runsHead = { title: SCAN.runsTitle, rule: SCAN.runsRule };
  const created = f.coin.createdTxIndex;
  const createdPlace = placeOf(created);
  let runs: RunsView = { ...runsHead, ...unmeasured };
  if (createdPlace !== null && typeof created === "number" && wallets.some((w) => placeOf(w.firstBuyTxIndex) !== null)) {
    const [run] = x.blockRuns(wallets.map((w) => ({ wallet: w.wallet, firstBuySlotOffset: 0, firstBuySignature: w.firstBuySignature, firstBuyTxIndex: placeOf(w.firstBuyTxIndex) === null ? null : (w.firstBuyTxIndex as number), firstBuyTip: digits(w.firstBuyTip) })), created);
    runs = !run
      ? { ...runsHead, state: "measured", line: SCAN.runNone(createdPlace), positions: [], note: SCAN.runNote }
      : {
        ...runsHead, state: "measured", note: SCAN.runNote,
        line: SCAN.run(run.positions.length, group(run.positions[0].txIndex + 1), group(run.positions[run.positions.length - 1].txIndex + 1), createdPlace),
        positions: run.positions.map((p) => ({ place: SCAN.runPlace(group(p.txIndex + 1)), tx: p.signature, wallets: p.wallets, tip: p.tip === null ? SCAN.notMeasured : p.tip > ZERO ? group(p.tip) : SCAN.none })),
      };
  }
  // ---- one address paying the network fee ----
  const payersHead = { title: SCAN.payersTitle, rule: SCAN.payersRule };
  const withPayer = wallets.filter((w) => typeof w.firstBuyFeePayer === "string" && isAddress(w.firstBuyFeePayer));
  let payers: PayersView = { ...payersHead, ...unmeasured };
  if (withPayer.length > 0) {
    const groups = x.sharedFeePayers(withPayer.map((w) => ({ wallet: w.wallet, firstBuySignature: w.firstBuySignature, firstBuyFeePayer: w.firstBuyFeePayer as string })));
    payers = {
      ...payersHead, state: "measured", line: groups.length === 0 ? SCAN.payersNone : null, note: SCAN.payersNote,
      groups: groups.slice(0, GROUP_CAP).map((g) => ({ payer: g.feePayer, line: SCAN.payer(g.wallets.length), wallets: g.wallets.map((w) => w.wallet) })),
      partial: withPayer.length < wallets.length ? SCAN.measuredFor(withPayer.length, wallets.length) : null,
    };
  }
  // ---- one first funder ----
  const fundersHead = { title: SCAN.fundersTitle, rule: SCAN.fundersRule, sourceUrl: FUNDERS_SOURCE_URL, sourceHost: hostOf(FUNDERS_SOURCE_URL) };
  const { rows, asked, none, byFunder } = funderRows(f, new Set(wallets.map((w) => w.wallet)));
  let funders: FundersView = { ...fundersHead, ...unmeasured };
  if (asked > 0) {
    const groups = x.funderGroups(rows);
    funders = {
      ...fundersHead, state: "measured", line: SCAN.fundersAsked(asked, wallets.length, none),
      unnamed: groups.unnamed.slice(0, GROUP_CAP).map((g) => funderLine(g, f, byFunder)), unnamedNone: groups.unnamed.length === 0 ? SCAN.unnamedNone : null,
      named: groups.named.slice(0, GROUP_CAP).map((g) => funderLine(g, f, byFunder)), namedNone: groups.named.length === 0 ? SCAN.namedNone : null,
    };
  }
  return { cut: f.launch.total > wallets.length ? SCAN.listedOnly(wallets.length) : null, runs, payers, funders };
}

export type BundledSection = { head: SectionHead; read: string } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; rows: EarlyLine[]; note: string | null; heldNote: string | null; groupsTitle: string; groupsNone: string | null; groups: GroupLine[]; groupsNote: string | null; signals: BundledSignals | null });
/** First buys in the creation slot, each group of two or more of them in one transaction, and the facts that compare them (bundledSignals). */
export function bundledSection(f: ScanCoinFacts, x: Signals): BundledSection {
  const head = sectionHead("bundled");
  const read = readAtLine(f.readAt);
  const unmeasured: BundledSection = { head, read, state: "unmeasured", line: SCAN.notMeasured };
  const { total, wallets, groups, groupsTotal } = f.launch;
  const rows = walletLines(wallets);
  if (!rows || !whole(rows.length, total, LIST_CAP) || !whole(groups.length, groupsTotal, GROUP_CAP)) return unmeasured;
  if (wallets.some((w) => w.firstBuyOffset !== "0")) return unmeasured;
  const lines: GroupLine[] = [];
  for (const g of groups) {
    if (g.size < 2 || !g.signature || !whole(g.wallets.length, g.size, LIST_CAP) || !g.wallets.every(isAddress)) return unmeasured;
    lines.push({ tx: g.signature, line: SCAN.group(g.size), wallets: g.wallets, note: cutNote(g.wallets.length, g.size) });
  }
  const s = snapOf(f.holders);
  return {
    head, read, state: "measured", line: total === 0 ? SCAN.bundledNone : SCAN.bundledCount(total), rows: rows.map((line, i) => earlyLine(wallets[i], line, f.coin, s, x)), note: cutNote(rows.length, total), heldNote: heldNoteOf(s),
    groupsTitle: SCAN.groupsTitle, groupsNone: total > 0 && groupsTotal === 0 ? SCAN.groupsNone : null, groups: lines, groupsNote: cutNote(lines.length, groupsTotal),
    signals: rows.length > 0 ? bundledSignals(f, x) : null,
  };
}

// ---- the creator, and who held the snapshot ---------------------------------------------------------------------------
const knownMap = (f: ScanCoinFacts): Map<string, ScanWallet> | null => (f.known ? new Map(f.known.map((w) => [w.wallet, w])) : null);
/** The creator's rows of the coin's facts (coinFactRows): see there. A figure that was not read is "Not measured yet." */
function creatorRows(f: ScanCoinFacts): FactRow[] {
  const { coin } = f;
  const known = knownMap(f);
  const s = snapOf(f.holders);
  const trades = (address: string): string => {
    if (!known) return SCAN.notMeasured;
    const w = known.get(address);
    if (!w) return SCAN.tradesNone;
    const bought = wholeCoins(w.bought);
    const sold = wholeCoins(w.sold);
    return bought === null || sold === null ? SCAN.notMeasured : SCAN.tradesOf(bought, sold);
  };
  const rows: FactRow[] = [];
  const sender = typeof coin.creatorSender === "string" && isAddress(coin.creatorSender) && coin.creatorSender !== coin.creator ? coin.creatorSender : null;
  if (sender) rows.push({ key: "sender", label: SCAN.sender, value: sender, address: sender });
  rows.push({ key: "creatorTrades", label: SCAN.creatorTrades, value: trades(coin.creator) }, { key: "creatorHeld", label: SCAN.creatorHeld, value: heldText(s, coin.creator, true) });
  if (sender) rows.push({ key: "senderTrades", label: SCAN.senderTrades, value: trades(sender) }, { key: "senderHeld", label: SCAN.senderHeld, value: heldText(s, sender, true) });
  const o = f.others;
  rows.push({ key: "creatorOthers", label: SCAN.creatorOthers, value: !o || !countOk(o.total) || !countOk(o.completed) || o.completed > o.total ? SCAN.notMeasured : o.total === 0 ? SCAN.othersNone : SCAN.others(o.total, o.completed) });
  return rows;
}

/** Who held the snapshot: three shares of its supply, and its largest holders with no buy on record. */
export type HolderShares = { title: string; rule: string; rows: { key: "launch" | "early" | "topTen" | "noBuy"; label: string; value: string }[]; noBuy: { line: string; rows: HolderLine[]; note: string } | null };
/**
 * Null when the holders section itself is not measured: it then says "Not measured yet." once, and this adds nothing.
 * When the holders table reads and the rest of the snapshot does not (its labelled or early list, or an amount of
 * zero in a list), the block is printed with every figure "Not measured yet.": the four figures never just vanish.
 */
export function holderShares(f: ScanCoinFacts, x: Signals): HolderShares | null {
  const s = snapOf(f.holders);
  if (!s) {
    if (holdersSection(f.holders).state !== "measured") return null;
    const unread = (key: HolderShares["rows"][number]["key"], label: string) => ({ key, label, value: SCAN.notMeasured });
    return { title: SCAN.sharesTitle, rule: SCAN.sharesRule, rows: [unread("launch", SCAN.heldByLaunch), unread("early", SCAN.heldByEarly), unread("topTen", SCAN.heldByTopTen), unread("noBuy", SCAN.noBuyLabel)], noBuy: null };
  }
  const known = knownMap(f);
  const supply = s.h.supply;
  const setShare = (from: number, to: number): string => {
    if (!known || s.early === null) return SCAN.notMeasured;
    const set = new Set<string>();
    for (const w of known.values()) { const o = digits(w.firstBuyOffset); if (o !== null && o >= BigInt(from) && o <= BigInt(to)) set.add(w.wallet); }
    const held = x.heldByGroup(s.early.map((e) => ({ wallet: e.wallet, amount: e.amount })), set, s.supply);
    if (!held) return SCAN.notMeasured;
    // a cut list that holds none of the group is a floor of nothing: it says nothing about the group
    if (held.holders === 0 && s.earlyCapped) return SCAN.notMeasured;
    return held.holders === 0 ? SCAN.heldShareNone : SCAN.heldShare(share(String(held.held), supply), held.holders, s.earlyCapped);
  };
  const ten = s.top.slice(0, 10).reduce((sum, e) => sum + e.amount, ZERO);
  const rows: HolderShares["rows"] = [
    { key: "launch", label: SCAN.heldByLaunch, value: setShare(0, 0) },
    { key: "early", label: SCAN.heldByEarly, value: setShare(SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET) },
    { key: "topTen", label: SCAN.heldByTopTen, value: s.top.length === 0 ? SCAN.holdersNone : SCAN.topShare(share(String(ten), supply)) },
  ];
  let noBuy: HolderShares["noBuy"] = null;
  if (known && s.top.length > 0) {
    const without = x.unexplainedHolders(s.top, new Map([...known].map(([wallet, w]) => [wallet, digits(w.bought) ?? ZERO])));
    const lines: HolderLine[] = without.map((e) => ({ place: s.top.indexOf(e) + 1, wallet: e.wallet, held: wholeCoins(e.raw) ?? SCAN.notMeasured, share: share(e.raw, supply) }));
    noBuy = { line: without.length === 0 ? SCAN.noBuyNone : SCAN.noBuy(without.length, s.top.length), rows: lines, note: SCAN.noBuyNote };
  } else rows.push({ key: "noBuy", label: SCAN.noBuyLabel, value: s.top.length === 0 ? SCAN.holdersNone : SCAN.notMeasured });
  return { title: SCAN.sharesTitle, rule: SCAN.sharesRule, rows, noBuy };
}

/** `mark`: set when the name may not be printed and the shortened address stands in its place. */
export type LabelLine = { wallet: string; name: string; mark: string | null; source: string; sourceUrl: string; sourceHost: string };
/** A label's name is the operator's own text (wallet_labels.display_name), cut at this many letters. */
export const LABEL_CAP = 40;
/**
 * A provider's name for a wallet as this site will print it, or null: the same refusal a stranger's coin name gets
 * (the house list, a disguise, a link), cut at LABEL_CAP. lib/scan-read.ts calls it, where the house list is read.
 */
export const shownLabel = (raw: unknown, words: HouseWords | null) => shownText(raw, LABEL_CAP, words);
const SOURCE_WORDS = { self: SCAN.sourceSelf, list: SCAN.sourceList, provider: SCAN.sourceProvider } as const;
/**
 * One label as it is printed, or null when it does not read: a label is printed only with a public https source.
 * A provider's name that may not be printed is the shortened address with the mark "label"; an operator's name
 * that does not read is not replaced by anything.
 */
function labelLine(l: ScanLabel): LabelLine | null {
  let url: URL | null = null;
  try { url = /^https:\/\/[^\s]+$/.test(l.sourceUrl) ? new URL(l.sourceUrl) : null; } catch { url = null; }
  if (!isAddress(l.wallet) || !url || url.protocol !== "https:" || url.username || url.password || !(l.sourceKind in SOURCE_WORDS)) return null;
  const name = plainText(l.name, LABEL_CAP);
  if (!name && l.sourceKind !== "provider") return null;
  return { wallet: l.wallet, name: name ?? shortKey(l.wallet), mark: name ? null : SCAN.markLabel, source: SOURCE_WORDS[l.sourceKind], sourceUrl: url.href, sourceHost: url.hostname };
}
function labelLines(list: ScanLabel[]): LabelLine[] | null {
  const out: LabelLine[] = [];
  for (const l of list) {
    const line = labelLine(l);
    if (!line) return null;
    out.push(line);
  }
  return out;
}

/** The entries of a snapshot's list (`top`, `labelled`): each an address and an amount above zero, at most `cap`. Null when it does not read. */
function snapshotEntries(list: unknown, cap: number): { wallet: string; amount: bigint; raw: string }[] | null {
  if (!Array.isArray(list) || list.length > cap) return null;
  const out: { wallet: string; amount: bigint; raw: string }[] = [];
  for (const entry of list as unknown[]) {
    const e = entry as { wallet?: unknown; amount?: unknown } | null;
    const amount = e ? digits(e.amount) : null;
    if (!e || typeof e.wallet !== "string" || !isAddress(e.wallet) || amount === null || amount === ZERO) return null;
    out.push({ wallet: e.wallet, amount, raw: e.amount as string });
  }
  return out;
}

/** One wallet of the "KOLs and whales" list. `label` null: a whale with no label on file. `valued`: what the whale rule says of its reading, with the reading's time. */
export type HeldLine = { wallet: string; mark: string; label: LabelLine | null; held: string; share: string; valued: string };
/** What one holders snapshot says of labelled wallets and whales. `noBuy`: labelled holders with no buy on record here. */
export type KolHeld =
  | { state: "unmeasured"; line: string }
  | { state: "measured"; line: string; labelled: string | null; whales: string; rest: string | null; rows: HeldLine[]; noBuy: { line: string; wallets: string[] } | null; notes: string[]; sourceUrl: string; sourceHost: string };
/** One labelled wallet that bought: its first buy, its sales, what it held, and first buys by other wallets around its sales. */
export type KolTradeLine = { wallet: string; name: string; mark: string | null; firstBuy: string; bought: string; soldShare: string; firstSale: string; lastSale: string; held: string; before: string; during: string };
export type KolTrades = { title: string; rule: string; heldNote: string | null } & ({ state: "unmeasured"; line: string } | { state: "measured"; rows: KolTradeLine[] });
/** The labelled wallets that bought, a second fact under the same heading. "slot": no label is on file, and the section's slot line says so. */
export type KolBought = { title: string; rule: string } & ({ state: "slot" } | { state: "none"; line: string; read: string } | { state: "listed"; rows: LabelLine[]; read: string; trades: KolTrades });
export type KolSection = { head: SectionHead } & (
  | { state: "unmeasured"; line: string }
  | { state: "read"; slot: string | null; note: string; held: KolHeld; bought: KolBought }
);

/**
 * True when a label may have been added after the holders snapshot was taken: the snapshot then looked for it among
 * its 100 largest only. A time that does not read counts as later: the limit is said when it cannot be ruled out.
 */
function labelsLate(f: ScanCoinFacts): boolean {
  const onFile = countOk(f.labels.onFile) && f.labels.onFile > 0;
  const newest = f.labels.newestAt ? Date.parse(f.labels.newestAt) : Number.NaN;
  const taken = f.holders ? Date.parse(f.holders.takenAt) : Number.NaN;
  return onFile && !(Number.isFinite(newest) && Number.isFinite(taken) && newest <= taken);
}
/** What the whale rule says of each stored reading (the SDK's whaleReading), with the reading's time. A reading that does not read is not one. */
function readingsOf(f: ScanCoinFacts, x: Signals): Map<string, { whale: boolean; at: string }> {
  const out = new Map<string, { whale: boolean; at: string }>();
  for (const v of f.values ?? []) {
    const at = stampText(v.checkedAt);
    if (!at || out.has(v.address)) continue;
    let reading: WhaleReading = "not-measured";
    try { reading = x.whaleReading({ found: v.found, totalUsd: v.totalUsd, complete: v.complete }); } catch { reading = "not-measured"; }
    if (reading !== "not-measured") out.set(v.address, { whale: reading === "whale", at });
  }
  return out;
}

/**
 * From one holders snapshot: every wallet with a live label that held more than zero (at any rank for a label that
 * was on file when the snapshot was taken, from its `labelled` list; among its 100 largest for a label added since,
 * and then the limit is a note under the table), and every wallet of the snapshot's lists whose stored reading
 * passes the whale rule (a data provider's valuation of the whole wallet, with the reading's time). A wallet that is
 * both has both marks. Largest first, ties by address. A whale needs no label on file. A wallet with no reading is
 * counted as not measured, never as "not a whale". "Not measured yet." with no snapshot, or one whose lists do not
 * read whole or disagree with each other.
 */
function kolHeld(f: ScanCoinFacts, labels: LabelLine[], x: Signals): KolHeld {
  const unmeasured: KolHeld = { state: "unmeasured", line: SCAN.notMeasured };
  const h = f.holders;
  if (!h) return unmeasured;
  const slot = slotText(h.slot);
  const at = stampText(h.takenAt);
  const supply = digits(h.supply);
  const top = snapshotEntries(h.top, LIST_CAP);
  const labelled = snapshotEntries(h.labelled, LABELLED_CAP);
  if (!slot || !at || supply === null || supply === ZERO || !top || !labelled) return unmeasured;
  const byWallet = new Map(labels.map((l) => [l.wallet, l]));
  const found = new Map<string, { amount: bigint; raw: string }>();
  for (const e of labelled) {
    if (found.has(e.wallet)) return unmeasured;
    found.set(e.wallet, { amount: e.amount, raw: e.raw });
  }
  const inTop = new Set<string>();
  for (const e of top) {
    const seen = found.get(e.wallet);
    // one wallet, two amounts: the two lists were not one read
    if (inTop.has(e.wallet) || (seen && seen.amount !== e.amount)) return unmeasured;
    inTop.add(e.wallet);
    found.set(e.wallet, { amount: e.amount, raw: e.raw });
  }
  const readings = readingsOf(f, x);
  const kept = [...found].filter(([wallet]) => readings.get(wallet)?.whale === true || byWallet.has(wallet));
  kept.sort((a, b) => (a[1].amount === b[1].amount ? (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) : a[1].amount > b[1].amount ? -1 : 1));
  const known = knownMap(f);
  const rows: HeldLine[] = [];
  const noBuy: string[] = [];
  let withLabel = 0;
  for (const [wallet, v] of kept) {
    const label = byWallet.get(wallet) ?? null;
    const held = wholeCoins(v.raw);
    if (held === null) return unmeasured;
    const reading = readings.get(wallet);
    if (label) withLabel += 1;
    if (label && known && (digits(known.get(wallet)?.bought) ?? ZERO) === ZERO) noBuy.push(wallet);
    rows.push({
      wallet, mark: label && reading?.whale ? SCAN.markBoth : label ? SCAN.markLabel : SCAN.markWhale, label, held, share: share(v.raw, h.supply),
      valued: !reading ? SCAN.notMeasured : reading.whale ? SCAN.valuedAbove(reading.at) : SCAN.valuedNotAbove(reading.at),
    });
  }
  let read = 0;
  let whales = 0;
  for (const wallet of found.keys()) { const r = readings.get(wallet); if (r) { read += 1; if (r.whale) whales += 1; } }
  const onFile = countOk(f.labels.onFile) && f.labels.onFile > 0;
  // A snapshot lists the wallets whose label was on file when it was taken. A label added since is looked for among
  // the 100 largest only, so with one on file the page says that, and never "none" of wallets nobody looked for.
  const late = labelsLate(f);
  const notes: string[] = [];
  if (late) notes.push(SCAN.labelsAfter);
  if (labelled.length >= LABELLED_CAP) notes.push(SCAN.labelledCut(LABELLED_CAP));
  notes.push(SCAN.valueNote);
  return {
    state: "measured", line: SCAN.holdersSnapshot(slot, at),
    labelled: withLabel > 0 ? SCAN.heldLabelled(withLabel) : !onFile ? null : late ? SCAN.heldLabelledNoneFound : SCAN.heldLabelledNone,
    // no reading at all: nothing is said of whales but that they were not measured
    whales: read === 0 ? SCAN.notMeasured : whales > 0 ? SCAN.heldWhales(whales) : SCAN.heldWhalesNone(read),
    rest: read > 0 && read < found.size ? SCAN.valuesRest(found.size - read, found.size) : null,
    rows, noBuy: noBuy.length > 0 ? { line: SCAN.heldNoBuy(noBuy.length), wallets: noBuy } : null, notes, sourceUrl: VALUES_SOURCE_URL, sourceHost: hostOf(VALUES_SOURCE_URL),
  };
}

/** What each labelled wallet that bought did with the coin, from its own row and the counts read beside it. */
function kolTrades(f: ScanCoinFacts, bought: LabelLine[], x: Signals): KolTrades {
  const s = snapOf(f.holders);
  const head = { title: SCAN.kolTradesTitle, rule: SCAN.kolTradesRule, heldNote: heldNoteOf(s) };
  const unmeasured: KolTrades = { ...head, state: "unmeasured", line: SCAN.notMeasured };
  const known = knownMap(f);
  if (!known || !f.labels.after) return unmeasured;
  const after = new Map(f.labels.after.map((a) => [a.wallet, a]));
  const late = labelsLate(f);
  const rows: KolTradeLine[] = [];
  for (const l of bought) {
    const w = known.get(l.wallet);
    const line = w ? walletLine(w) : null;
    if (!w || !line) return unmeasured;
    const counts = after.get(l.wallet);
    const count = (v: number | null | undefined) => (typeof v === "number" && countOk(v) ? group(v) : w.sells === 0 ? SCAN.noSale : SCAN.notMeasured);
    // Held nothing is said only when it is sure: every holder is listed, or the wallet is an early one and the early
    // list is whole, or its label was on file at the snapshot and the labelled list is whole.
    const early = (digits(w.firstBuyOffset) ?? BigInt(SNIPER_LAST_OFFSET + 1)) <= BigInt(SNIPER_LAST_OFFSET);
    const listed = s !== null && !s.by.has(l.wallet) && !late && s.labelled.length < LABELLED_CAP;
    rows.push({
      wallet: l.wallet, name: l.name, mark: l.mark, firstBuy: line.offset, bought: line.bought, soldShare: soldShareText(w, x),
      firstSale: saleOffsetText(w, f.coin, w.firstSellSlot), lastSale: saleOffsetText(w, f.coin, w.lastSellSlot),
      held: listed ? "0" : heldText(s, l.wallet, early),
      before: count(counts?.beforeSale), during: count(counts?.duringSales),
    });
  }
  return { ...head, state: "measured", rows };
}

/**
 * The "KOLs and whales" section. With no live label on file it carries the marked slot line, never a made-up name;
 * the whales of the snapshot are listed all the same. A label row that does not read is never replaced by a guess,
 * and never by "none": the whole section then says "Not measured yet."
 */
export function kolSection(f: ScanCoinFacts, x: Signals): KolSection {
  const head = sectionHead("kols");
  const bought = labelLines(f.labels.rows);
  const held = labelLines(f.labels.held);
  if (!bought || !held) return { head, state: "unmeasured", line: SCAN.notMeasured };
  const onFile = countOk(f.labels.onFile) && f.labels.onFile > 0;
  const any = onFile || bought.length > 0 || held.length > 0;
  // which wallets bought is read from the trades, so both answers carry the point the trades were read up to
  const read = readAtLine(f.readAt);
  const title = { title: SCAN.kolBoughtTitle, rule: SCAN.kolBoughtRule };
  const listed = bought.slice(0, LIST_CAP);
  return {
    head, state: "read", slot: any ? null : SCAN.kolSlot, note: SCAN.labelNote, held: kolHeld(f, held, x),
    bought: bought.length > 0 ? { ...title, state: "listed", rows: listed, read, trades: kolTrades(f, listed, x) } : any ? { ...title, state: "none", line: SCAN.kolNoneBought, read } : { ...title, state: "slot" },
  };
}

// ---- facts that tie a buyer to a labelled wallet ----------------------------------------------------------------------
/** One fact about a buyer and a labelled wallet of this coin, with where to check it: a transaction, an address, or both. */
export type LinkLine = { wallet: string; labelled: string; name: string; mark: string | null; source: string; sourceUrl: string; sourceHost: string; fact: string; tx: string | null; address: string | null };
/** `caveats`: printed under the table whenever it has a row: what a row does not say, and whose statement a label is. */
export type LinksSection = { head: SectionHead; read: string } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; rows: LinkLine[]; note: string | null; limits: string; caveats: string[] });
/**
 * "Links to labelled wallets": the SDK's labelLinks over the buyers this view lists (the wallets that bought the
 * most, the creation-slot buyers, the buyers of slots 1 to 9) and the wallets with a live label that bought or hold
 * this coin. Each row is one stored fact and its evidence. With none, the section says how many wallets were looked
 * at, never that the coin has none. "Not measured yet." when a label or a wallet row does not read.
 */
export function linksSection(f: ScanCoinFacts, x: Signals): LinksSection {
  const head = sectionHead("links");
  const read = readAtLine(f.readAt);
  const unmeasured: LinksSection = { head, read, state: "unmeasured", line: SCAN.notMeasured };
  const bought = labelLines(f.labels.rows);
  const held = labelLines(f.labels.held);
  if (!bought || !held) return unmeasured;
  const names = new Map([...held, ...bought].map((l) => [l.wallet, l]));
  const known = knownMap(f);
  const buyers = new Map<string, ScanWallet>();
  for (const w of [...f.buyers.top, ...f.launch.wallets, ...f.snipers.wallets]) {
    if (!isAddress(w.wallet)) return unmeasured;
    if (!buyers.has(w.wallet)) buyers.set(w.wallet, w);
  }
  const limits = SCAN.linksLimits;
  if (names.size === 0) return { head, read, state: "measured", line: SCAN.linksNoLabelled, rows: [], note: null, limits, caveats: [] };
  const part = (wallet: string, w: ScanWallet | undefined): LabelLinkWallet => ({ wallet, firstBuySignature: w?.firstBuySignature ?? null, firstBuyFeePayer: typeof w?.firstBuyFeePayer === "string" && isAddress(w.firstBuyFeePayer) ? w.firstBuyFeePayer : null });
  const all = new Set([...buyers.keys(), ...names.keys()]);
  const links = x.labelLinks([...buyers].map(([wallet, w]) => part(wallet, w)), [...names.keys()].map((wallet) => part(wallet, known?.get(wallet) ?? buyers.get(wallet))), funderRows(f, all).rows);
  const rows: LinkLine[] = links.slice(0, LIST_CAP).map((l) => {
    const label = names.get(l.labelled) as LabelLine;
    // a label's name never stands without where it comes from (docs/SCANNER.md section 2), in this table as in the others
    return { wallet: l.wallet, labelled: l.labelled, name: label.name, mark: label.mark, source: label.source, sourceUrl: label.sourceUrl, sourceHost: label.sourceHost, fact: SCAN.linkFacts[l.kind], tx: l.signature, address: l.address };
  });
  return {
    head, read, state: "measured", line: links.length === 0 ? SCAN.linksNone(buyers.size) : SCAN.linksCount(links.length, buyers.size), rows, note: cutNote(rows.length, links.length), limits,
    caveats: rows.length > 0 ? [SCAN.linksNote, SCAN.labelNote] : [],
  };
}

/** "Not measured here": what this view cannot say, each with its one plain reason. */
export const notMeasuredHere = (): { what: string; why: string }[] => SCAN.notMeasuredList.map((item) => ({ ...item }));
