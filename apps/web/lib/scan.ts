// The coin scanner's two views (docs/SCANNER.md), as plain functions: what each row and each section prints for what
// the scanner stored, what is said when nothing was stored, the check a stranger's coin name must pass before it is
// printed, and the keys the list is paged by. No database, no chain, no React, safe to import in the browser:
// lib/scan-read.ts reads the rows, components/scan prints what this file makes of them, and test/scan.test.ts holds it.
//
// Rules of the file (docs/SCANNER.md section 2):
//  - a figure is printed only when the scanner stored it. Everything else is "Not measured yet."
//  - the owner's headings ("Bundled buys", "Snipers", "KOLs") leave this file only as a SectionHead: the heading,
//    its measuring rule and the wallets line together. Nothing here ranks, scores or judges a coin or a wallet.
import { isAddress } from "./base58";
import { FILTERS, SCAN, SECTIONS, WALLETS_LINE } from "./copy/scan";
import { share } from "./holders";
import { META, textProblem } from "./metadata-rules";
import { SCAN_PATH } from "./scan-link";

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
export type ScanList = { state: "ok" | "off" | "down"; rows: ScanListCoin[]; newer: ScanCursor | null; older: ScanCursor | null; readAt: ReadAt | null };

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
export type ScanWallet = { wallet: string; bought: string; sold: string; buys: number; sells: number; firstBuyOffset: string | null; firstBuySignature: string | null };
export type ScanHolders = { slot: string; takenAt: string; supply: string; holders: number; top: unknown };
export type ScanGroup = { signature: string; size: number; wallets: string[] };
export type ScanLabel = { wallet: string; name: string; sourceUrl: string; sourceKind: "self" | "list" };
export type ScanCoin = {
  mint: string; name: string | null; symbol: string | null; creator: string; createdSlot: string; createdAt: string; createdSignature: string;
  completeSlot: string | null; pool: string | null; lastTradeSlot: string | null;
};
export type ScanCoinFacts = {
  coin: ScanCoin;
  /** Null: no snapshot yet. */
  holders: ScanHolders | null;
  buyers: { total: number; top: ScanWallet[] };
  /** First buys in the creation slot, and the groups of them sharing one transaction. */
  launch: { total: number; wallets: ScanWallet[]; groupsTotal: number; groups: ScanGroup[] };
  snipers: { total: number; wallets: ScanWallet[] };
  /** `onFile`: live labels of kind kol in all. `rows`: those whose wallet bought this coin. */
  labels: { onFile: number; rows: ScanLabel[] };
  readAt: ReadAt | null;
};
export type ScanCoinRead = { state: "ok"; facts: ScanCoinFacts } | { state: "missing" } | { state: "down" };

/** A heading with the rule it is measured by and the wallets line. The only way a section's heading leaves this file. */
export type SectionHead = { title: string; rule: string; wallets: string };
export const sectionHead = (key: keyof typeof SECTIONS): SectionHead => ({ title: SECTIONS[key].title, rule: SECTIONS[key].rule, wallets: WALLETS_LINE });

export type FactRow = { key: "mint" | "name" | "symbol" | "creator" | "created" | "state" | "pool" | "lastTrade"; label: string; value: string; address?: string; tx?: string };
export function coinFactRows(coin: ScanCoin): FactRow[] {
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

export type WalletsSection = { head: SectionHead; read: string } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; rows: WalletLine[]; note: string | null });
function walletsSection(key: "buyers" | "snipers", total: number, list: ScanWallet[], readAt: ReadAt | null, say: { count: (v: number) => string; none: string }): WalletsSection {
  const head = sectionHead(key);
  const read = readAtLine(readAt);
  const rows = walletLines(list);
  if (!rows || !whole(rows.length, total, LIST_CAP)) return { head, read, state: "unmeasured", line: SCAN.notMeasured };
  return { head, read, state: "measured", line: total === 0 ? say.none : say.count(total), rows, note: cutNote(rows.length, total) };
}
export const buyersSection = (f: ScanCoinFacts) => walletsSection("buyers", f.buyers.total, f.buyers.top, f.readAt, { count: SCAN.buyersCount, none: SCAN.buyersNone });
/** Only wallets whose first buy really was 1 to 9 slots after creation are printed, whatever the read handed over. */
export const snipersSection = (f: ScanCoinFacts) => {
  const inRange = f.snipers.wallets.every((w) => { const o = digits(w.firstBuyOffset); return o !== null && o >= BigInt(SNIPER_FIRST_OFFSET) && o <= BigInt(SNIPER_LAST_OFFSET); });
  return walletsSection("snipers", inRange ? f.snipers.total : Number.NaN, f.snipers.wallets, f.readAt, { count: SCAN.snipersCount, none: SCAN.snipersNone });
};

export type GroupLine = { tx: string; line: string; wallets: string[]; note: string | null };
export type BundledSection = { head: SectionHead; read: string } & ({ state: "unmeasured"; line: string } | { state: "measured"; line: string; rows: WalletLine[]; note: string | null; groupsTitle: string; groupsNone: string | null; groups: GroupLine[]; groupsNote: string | null });
/** First buys in the creation slot, and each group of two or more of them in one transaction. */
export function bundledSection(f: ScanCoinFacts): BundledSection {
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
  return {
    head, read, state: "measured", line: total === 0 ? SCAN.bundledNone : SCAN.bundledCount(total), rows, note: cutNote(rows.length, total),
    groupsTitle: SCAN.groupsTitle, groupsNone: total > 0 && groupsTotal === 0 ? SCAN.groupsNone : null, groups: lines, groupsNote: cutNote(lines.length, groupsTotal),
  };
}

export type LabelLine = { wallet: string; name: string; source: string; sourceUrl: string; sourceHost: string };
export type KolSection = { head: SectionHead } & ({ state: "slot" | "unmeasured"; line: string } | { state: "none"; line: string; read: string } | { state: "listed"; rows: LabelLine[]; read: string });
/** A label's name is the operator's own text (wallet_labels.display_name), cut at this many letters. */
export const LABEL_CAP = 40;
/**
 * The labelled buyers. A label is printed only with a public https source. With no live label on file the section is
 * the marked slot; with labels on file and none among this coin's buyers it says so. A label row that does not read
 * is never replaced by a guess, and never by "none": the section then says "Not measured yet."
 */
export function kolSection(f: ScanCoinFacts): KolSection {
  const head = sectionHead("kols");
  const rows: LabelLine[] = [];
  for (const l of f.labels.rows) {
    const name = plainText(l.name, LABEL_CAP);
    let url: URL | null = null;
    try { url = /^https:\/\/[^\s]+$/.test(l.sourceUrl) ? new URL(l.sourceUrl) : null; } catch { url = null; }
    if (!name || !isAddress(l.wallet) || !url || url.protocol !== "https:" || url.username || url.password) return { head, state: "unmeasured", line: SCAN.notMeasured };
    rows.push({ wallet: l.wallet, name, source: l.sourceKind === "self" ? SCAN.sourceSelf : SCAN.sourceList, sourceUrl: url.href, sourceHost: url.hostname });
  }
  // which wallets bought is read from the trades, so both answers carry the point the trades were read up to
  const read = readAtLine(f.readAt);
  if (rows.length > 0) return { head, state: "listed", rows: rows.slice(0, LIST_CAP), read };
  return countOk(f.labels.onFile) && f.labels.onFile > 0 ? { head, state: "none", line: SCAN.kolNoneBought, read } : { head, state: "slot", line: SCAN.kolSlot };
}
