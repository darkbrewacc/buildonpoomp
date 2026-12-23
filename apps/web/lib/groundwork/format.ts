// The pulse index's figures as text: what the copy deck (lib/copy/groundwork.ts) and the views share. Pure: every
// function that needs the time takes `now` (milliseconds) as an argument and none reads the clock, so a server render
// and a test print the same words. A value that does not read comes back as null and the deck says so in words
// ("not read"): nothing here prints a dash for a missing figure.

/** A whole number with thousands separators: "12,345". */
export const int = (v: number): string => Math.round(v).toLocaleString("en-US");

/** The short form of a count, for a tile: "643", "8.7K", "20K", "1.2M". Under a thousand it is the count itself. */
export function compact(v: number): string {
  const n = Math.round(v);
  if (n < 1_000) return String(n);
  // Rounded to a tenth under ten and to a whole number above, and 999,600 reads as a million, never as "1000K".
  const [of, unit] = n >= 999_500 ? [n / 1_000_000, "M"] : [n / 1_000, "K"];
  return `${of < 9.95 ? String(Math.round(of * 10) / 10) : int(of)}${unit}`;
}

/** A count with its noun: "1 commit", "2 commits", "1,204 commits". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${int(n)} ${Math.round(n) === 1 ? one : many}`;

/** A share to one decimal: "12.3%". */
export const percent = (v: number): string => `${v.toFixed(1)}%`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
type Unit = "minute" | "hour" | "day" | "month" | "year";
const SHORT: Record<Unit, string> = { minute: "m", hour: "h", day: "d", month: "mo", year: "y" };

/**
 * How long ago a time was, in its largest sensible unit: minutes under an hour, hours under two days, days under 60,
 * months under two years, then years. Null: the text is not a time. `count` 0 with `unit` "minute": under a minute.
 * A time ahead of `now` (two clocks that disagree) reads as now.
 */
function elapsed(iso: string | null | undefined, now: number): { count: number; unit: Unit } | null {
  if (typeof iso !== "string" || iso === "") return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null;
  const ms = Math.max(0, now - then);
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return { count: minutes, unit: "minute" };
  const hours = Math.round(ms / HOUR);
  if (hours < 48) return { count: hours, unit: "hour" };
  const days = Math.round(ms / DAY);
  if (days < 60) return { count: days, unit: "day" };
  const months = Math.round(days / 30.4);
  if (months < 24) return { count: months, unit: "month" };
  return { count: Math.round(days / 36.5) / 10, unit: "year" };
}
/** A count of years keeps one decimal when it has one: "2 years", "2.4 years". */
const counted = (e: { count: number; unit: Unit }) => `${e.unit === "year" ? String(e.count) : int(e.count)} ${e.count === 1 ? e.unit : `${e.unit}s`}`;

/** "2 days ago", "3 hours ago", "5 months ago", "2.4 years ago"; "just now" under a minute. Null: not a time. */
export function ago(iso: string | null | undefined, now: number): string | null {
  const e = elapsed(iso, now);
  return e === null ? null : e.count === 0 ? "just now" : `${counted(e)} ago`;
}

/** The same length of time without "ago", for an age: "2 days", "2.4 years"; "under a minute". Null: not a time. */
export function span(iso: string | null | undefined, now: number): string | null {
  const e = elapsed(iso, now);
  return e === null ? null : e.count === 0 ? "under a minute" : counted(e);
}

/** The short form a row of the list has room for: "5m", "3h", "2d", "5mo", "2.4y"; "now" under a minute. Null: not a time. */
export function agoShort(iso: string | null | undefined, now: number): string | null {
  const e = elapsed(iso, now);
  return e === null ? null : e.count === 0 ? "now" : `${e.count}${SHORT[e.unit]}`;
}

/** A site's host without "www.": "example.com". Text that is not an address comes back as it is. */
export function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** "Ab12…Yz89": how every address is shortened on this site (lib/scan.ts, shortKey). */
export const shortMint = (mint: string): string => (mint.length > 12 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint);
