// The pulse index's figures as text: what the copy deck (lib/copy/groundwork.ts) and the views share. Pure: every
// function that needs the time takes `now` (milliseconds) as an argument and none reads the clock, so a server render
// and a test print the same words. A value that does not read comes back as null and the deck says so in words
// ("not read"): nothing here prints a dash for a missing figure.
import { HISTORY_MIN_POINTS, type HistoryPoint } from "./types";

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

// ---- money ----------------------------------------------------------------------------------------------------------
/** A number in plain digits to `digits` significant ones, with no exponent and no zeros at the end: 0.0000016538. */
function plain(v: number, digits: number): string {
  const places = Math.max(0, Math.min(20, digits - 1 - Math.floor(Math.log10(v))));
  const text = v.toFixed(places);
  return places > 0 ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}
/**
 * A price in US dollars, the same form everywhere: plain digits, three that count under a dollar and cents above:
 * "$0.0227", "$0.00000165", "$1.23", "$1,234.50". Null: not a price (nothing is ever printed as $0).
 */
export function usd(v: number | null | undefined): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  // 0.9996 rounds to 1, which is a dollar and reads as one
  return Number(v.toPrecision(3)) >= 1 ? `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `$${plain(Number(v.toPrecision(3)), 3)}`;
}
/** The same price in full, for the spoken form: up to ten digits that count. */
export function usdFull(v: number | null | undefined): string | null {
  return typeof v !== "number" || !Number.isFinite(v) || v <= 0 ? null : `$${plain(v, 10)}`;
}
/** An amount of dollars in its short form, three digits at most: "$560", "$8.7K", "$26.7M", "$145M", "$1.2B". Null: not an amount. */
export function usdShort(v: number | null | undefined): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  if (v < 999.5) return `$${Math.round(v)}`;
  // a figure that would round to 1,000 of a unit is one of the next
  const [of, unit] = v < 999_500 ? [v / 1e3, "K"] : v < 999_500_000 ? [v / 1e6, "M"] : [v / 1e9, "B"];
  return `$${of < 99.95 ? String(Math.round(of * 10) / 10) : int(of)}${unit}`;
}
/** A change in percent with its sign: "+2.3%", "-12.1%", "0.0%", "+1,204%". Null: no figure. */
export function change(v: number | null | undefined): string | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const size = Math.abs(v) < 999.95 ? Math.abs(v).toFixed(1) : int(Math.abs(v));
  return `${way(v) === "flat" ? "" : v > 0 ? "+" : "-"}${size}%`;
}
/** Which way a change goes, by the figure as it is printed: 0.04 prints as 0.0% and is flat. */
export const way = (v: number): "up" | "down" | "flat" => (Math.abs(v) < 0.05 ? "flat" : v > 0 ? "up" : "down");

/** The points of a coin's line for one figure, or null when there are too few to draw one. A point without the figure is left out, never filled in. */
export function lineOf(points: readonly HistoryPoint[], key: "priceUsd" | "holders"): { at: number; value: number }[] | null {
  const line = points.flatMap((p) => { const value = p[key]; return value === null ? [] : [{ at: Date.parse(p.at), value }]; });
  return line.length < HISTORY_MIN_POINTS ? null : line;
}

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

/** The day a time falls on, by the clock in Greenwich: "16 Jun 2026". Null: not a time. */
export function day(iso: string | null | undefined): string | null {
  const at = Date.parse(iso ?? "");
  return Number.isFinite(at) ? new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : null;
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
