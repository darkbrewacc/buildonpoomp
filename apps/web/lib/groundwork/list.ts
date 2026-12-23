// The builder index's list, as pure logic: which page an address asks for, the address of a page, a token's own
// addresses on this site, the two letters and the tone a token without a picture is drawn with, and which rows of a
// read show. No database, no clock and no words: the sentences are in lib/copy/groundwork.ts (the range line
// "1 to 33 of 212" too), and the reads are in lib/groundwork/read.ts.
import { INDEX_FILTERS, type IndexFilter, type IndexPage, type PicTone } from "./types";

type Query = Record<string, string | string[] | undefined>;

/** The longest search a visitor may send, in characters. Longer words are cut here. */
export const QUERY_MAX = 64;
/** The home address: the list is home's own panel, so its pages are addresses of home. */
export const INDEX_PATH = "/";
/** The list's own id, so a page without scripts can lead to it where the server left it. */
export const INDEX_LIST_ID = "index-list";

const FILTERS: ReadonlySet<string> = new Set(INDEX_FILTERS);
/** A parameter given twice reads as its first value. */
const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);
/** Line breaks, tabs and control characters read as spaces, runs of spaces as one, and the ends are trimmed. */
const tidy = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();

/**
 * Which page of the list an address asks for. Anything that does not read falls back to its default, never to an
 * error: an unknown filter is `all`, and a `from` that is not a whole number of 0 or more is 0. The search words are
 * trimmed and cut to 64 characters. They are only ever text: the read gives them to the database as a parameter.
 */
export function parseIndexPage(query: Query): IndexPage {
  const show = one(query.show);
  const q = one(query.q);
  const from = one(query.from);
  return {
    show: typeof show === "string" && FILTERS.has(show) ? (show as IndexFilter) : "all",
    q: typeof q === "string" ? tidy(Array.from(tidy(q)).slice(0, QUERY_MAX).join("")) : "",
    // Nine digits at most: every such number is a whole number the database's integer holds.
    from: typeof from === "string" && /^\d{1,9}$/.test(from) ? Number(from) : 0,
  };
}

/** The address of a page of the list, with only the parts that differ from the default: "/", "/?show=active&from=33". */
export function indexPath(page: IndexPage): string {
  const q = new URLSearchParams();
  if (page.show !== "all") q.set("show", page.show);
  if (page.q !== "") q.set("q", page.q);
  if (Number.isSafeInteger(page.from) && page.from > 0) q.set("from", String(page.from));
  const text = q.toString();
  return text ? `${INDEX_PATH}?${text}` : INDEX_PATH;
}

/** A token's report on this site. */
export const reportPath = (mint: string): string => `/check/${mint}`;
/** A token's picture: the small copy the reader stored, served from this site's own origin. */
export const iconPath = (mint: string): string => `/api/groundwork/icon/${mint}`;

/**
 * The two letters drawn for a token that has no picture: the first two letters or digits of its ticker, or of its
 * name when it has no ticker (or one with no letter in it). Both are given as they may be printed (the house word
 * rule has already read them), so a refused name arrives here as a short address and its letters come from that.
 */
export function lettersOf(name: string, ticker: string | null): string {
  const pick = (text: string | null) => Array.from(text ?? "").filter((ch) => /[\p{L}\p{N}]/u.test(ch)).slice(0, 2).join("");
  return (pick(ticker) || pick(name) || "?").toUpperCase();
}

/** The site's five soft fills, in the order the coin board has them (lib/scan.ts, TONES). */
export const PIC_TONES: readonly PicTone[] = ["green", "butter", "peach", "blush", "mint"];
/** The same token always gets the same tone: the board's own rule (lib/scan.ts, toneOf), so a token reads alike on both lists. */
export function toneOf(mint: string): PicTone {
  let sum = 0;
  for (let i = 0; i < mint.length; i++) sum = (sum + mint.charCodeAt(i) * (i + 1)) % 9973;
  return PIC_TONES[sum % PIC_TONES.length];
}

/**
 * The rows that show out of one read, and where the pager's two links go. `count`: how many of the read's rows show,
 * from its first. `first` and `last`: their places in the whole list, counted from 1 (both 0 when nothing shows).
 * `prev` and `next`: the `from` of the page before and the page after, or null at an end.
 */
export type IndexWindow = { count: number; first: number; last: number; prev: number | null; next: number | null };

const whole = (v: number) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

/**
 * Which rows show when `fit` fit. The server sends up to `batch` rows starting at `from` (counted from 0) out of
 * `total`, and the browser shows the ones that fit in whole rows. At least one shows whenever there is one; a `fit`
 * that does not read (no measure yet, no scripts) shows every row sent. A page turns by the number of rows shown, so
 * no row is skipped and none is shown twice, and the page before the first never starts under 0.
 */
export function windowOf(from: number, total: number, fit: number, batch: number): IndexWindow {
  const all = whole(total);
  const start = Math.min(whole(from), all);
  const sent = Math.min(whole(batch), all - start);
  const count = Number.isFinite(fit) ? Math.min(sent, Math.max(sent > 0 ? 1 : 0, Math.floor(fit))) : sent;
  // The step a page turns by: the rows that fit, even on a last page that holds fewer than that.
  const step = Math.max(1, Number.isFinite(fit) ? Math.min(Math.max(1, Math.floor(fit)), Math.max(1, whole(batch))) : Math.max(1, whole(batch)));
  return {
    count,
    first: count > 0 ? start + 1 : 0,
    last: count > 0 ? start + count : 0,
    prev: start > 0 ? Math.max(0, start - step) : null,
    next: count > 0 && start + count < all ? start + count : null,
  };
}
