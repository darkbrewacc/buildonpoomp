// The pulse index's list logic (lib/groundwork/list.ts) and the figures it shares with the deck
// (lib/groundwork/format.ts): which page an address asks for, the address of a page, a token's own addresses, its two
// letters and its tone, which rows of a read show, and how a count, a share and a length of time are printed.
// Pure: no database, no network, and the time is a fixed number.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { INDEX_PATH, PIC_TONES, QUERY_MAX, iconPath, indexPath, lettersOf, parseIndexPage, reportPath, toneOf, windowOf } from "../lib/groundwork/list";
import { ago, agoShort, compact, host, int, percent, plural, shortMint, span } from "../lib/groundwork/format";
import { INDEX_BATCH, INDEX_FILTERS, type IndexPage } from "../lib/groundwork/types";
import { LIST } from "../lib/copy/groundwork";
import { TONES, shortKey, toneOf as boardTone } from "../lib/scan";

/** A made-up address: the hash of a label. Nobody's token. */
const A = (label: string) => new PublicKey(createHash("sha256").update(`groundwork list test: ${label}`).digest()).toBase58();
const MINT = A("mint");

// ---- the page an address asks for -------------------------------------------------------------------------------------
test("parseIndexPage: the filter, the search words and the first row, each falling back to its default", () => {
  assert.deepEqual(parseIndexPage({}), { show: "all", q: "", from: 0 });
  for (const show of INDEX_FILTERS) assert.equal(parseIndexPage({ show }).show, show);
  for (const show of ["", "ACTIVE", "active ", "everything", "__proto__", "constructor"]) assert.equal(parseIndexPage({ show }).show, "all", show);
  assert.deepEqual(parseIndexPage({ show: "thin", q: "  sample  ", from: "33" }), { show: "thin", q: "sample", from: 33 });
  // a parameter given twice reads as its first value
  assert.deepEqual(parseIndexPage({ show: ["thin", "active"], q: ["one", "two"], from: ["66", "0"] }), { show: "thin", q: "one", from: 66 });
  assert.equal(parseIndexPage({ show: "nocode" }).show, "all", "a filter of the first rules, from an old link");
  assert.deepEqual(parseIndexPage({ show: [], q: [], from: [] }), { show: "all", q: "", from: 0 });
});

test("parseIndexPage: the search words are trimmed, on one line, and cut to 64 characters", () => {
  assert.equal(QUERY_MAX, 64);
  assert.equal(parseIndexPage({ q: "   " }).q, "");
  assert.equal(parseIndexPage({ q: "sample\n\ttoken\u0000  name" }).q, "sample token name");
  assert.equal(parseIndexPage({ q: "a".repeat(200) }).q, "a".repeat(64));
  assert.equal(parseIndexPage({ q: `${"a".repeat(63)} b` }).q, "a".repeat(63), "a cut that ends on a space is trimmed again");
  // a character outside the basic plane counts as one and is never cut in half
  const cut = parseIndexPage({ q: "🧱".repeat(70) }).q;
  assert.equal(Array.from(cut).length, 64);
  assert.equal(cut, "🧱".repeat(64));
  // an address fits whole, and words are kept as they were typed
  assert.equal(parseIndexPage({ q: MINT }).q, MINT);
  assert.equal(parseIndexPage({ q: "Sample % _ ' \" ; -- <b>" }).q, "Sample % _ ' \" ; -- <b>");
});

test("parseIndexPage: `from` is a whole number of 0 or more, or 0", () => {
  for (const [given, read] of [["0", 0], ["1", 1], ["80", 80], ["007", 7], ["999999999", 999_999_999]] as const) assert.equal(parseIndexPage({ from: given }).from, read, given);
  for (const given of ["-1", "1.5", "1e3", " 3", "3 ", "", "abc", "0x10", "1234567890", "Infinity", "NaN", "１２"]) assert.equal(parseIndexPage({ from: given }).from, 0, given);
});

// ---- the address of a page --------------------------------------------------------------------------------------------
test("indexPath: the home address with only the parts that are not the default", () => {
  assert.equal(INDEX_PATH, "/");
  assert.equal(indexPath({ show: "all", q: "", from: 0 }), "/");
  assert.equal(indexPath({ show: "active", q: "", from: 33 }), "/?show=active&from=33");
  assert.equal(indexPath({ show: "all", q: "", from: 80 }), "/?from=80");
  assert.equal(indexPath({ show: "scanning", q: "", from: 0 }), "/?show=scanning");
  assert.equal(indexPath({ show: "all", q: "sample token", from: 0 }), "/?q=sample+token");
  assert.equal(indexPath({ show: "thin", q: "a&b=c#d", from: 5 }), "/?show=thin&q=a%26b%3Dc%23d&from=5");
  for (const from of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(indexPath({ show: "all", q: "", from }), "/", String(from));
});

test("indexPath and parseIndexPage are each other's inverse", () => {
  const pages: IndexPage[] = [
    { show: "all", q: "", from: 0 }, { show: "active", q: "", from: 33 }, { show: "thin", q: "sample token", from: 160 },
    { show: "some", q: "a&b=c#d ?/+%", from: 0 }, { show: "all", q: MINT, from: 0 }, { show: "thin", q: "söme 🧱 words", from: 7 },
  ];
  for (const page of pages) {
    const address = new URL(indexPath(page), "https://site.example");
    assert.equal(address.pathname, "/");
    assert.deepEqual(parseIndexPage(Object.fromEntries(address.searchParams)), page, indexPath(page));
  }
});

test("a token's own addresses on this site", () => {
  assert.equal(reportPath(MINT), `/check/${MINT}`);
  assert.equal(iconPath(MINT), `/api/groundwork/icon/${MINT}`);
});

// ---- the two letters and the tone -------------------------------------------------------------------------------------
test("lettersOf: the first two letters or digits of the ticker, else of the name", () => {
  assert.equal(lettersOf("sample token", "SMP"), "SM");
  assert.equal(lettersOf("sample token", "smp"), "SM");
  assert.equal(lettersOf("sample token", "$SMP"), "SM", "a sign in front of a ticker is not a letter");
  assert.equal(lettersOf("sample token", "1INCH"), "1I");
  assert.equal(lettersOf("sample token", "X"), "X");
  assert.equal(lettersOf("sample token", null), "SA");
  assert.equal(lettersOf("sample token", ""), "SA");
  assert.equal(lettersOf("sample token", "$$"), "SA", "a ticker with no letter in it falls back to the name");
  assert.equal(lettersOf(shortKey(MINT), null), MINT.slice(0, 2).toUpperCase(), "a refused name arrives as a short address");
  assert.equal(lettersOf("日本語トークン", null), "日本");
  assert.equal(lettersOf("...", null), "?");
  assert.equal(lettersOf("", null), "?");
});

test("toneOf: stable, one of the five fills, and the coin board's own rule", () => {
  assert.deepEqual([...PIC_TONES], ["green", "butter", "peach", "blush", "mint"]);
  assert.deepEqual([...PIC_TONES], [...TONES]);
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const mint = A(`tone ${i}`);
    const tone = toneOf(mint);
    assert.ok(PIC_TONES.includes(tone));
    assert.equal(tone, toneOf(mint), "the same token always gets the same tone");
    assert.equal(tone, boardTone(mint), "a token reads alike on both lists");
    seen.add(tone);
  }
  assert.equal(seen.size, 5, "every tone is used");
  assert.ok(PIC_TONES.includes(toneOf("")));
});

// ---- the rows that show -----------------------------------------------------------------------------------------------
test("windowOf: the rows that fit, their places, and where the two links go", () => {
  assert.equal(INDEX_BATCH, 140);
  assert.deepEqual(windowOf(0, 212, 33, 80), { count: 33, first: 1, last: 33, prev: null, next: 33 });
  assert.deepEqual(windowOf(33, 212, 33, 80), { count: 33, first: 34, last: 66, prev: 0, next: 66 });
  assert.deepEqual(windowOf(198, 212, 33, 80), { count: 14, first: 199, last: 212, prev: 165, next: null }, "a short last page still turns back by a whole page");
  assert.deepEqual(windowOf(10, 212, 33, 80), { count: 33, first: 11, last: 43, prev: 0, next: 43 }, "the page before the first never starts under 0");
  assert.deepEqual(windowOf(179, 212, 33, 80), { count: 33, first: 180, last: 212, prev: 146, next: null }, "the last row shown is the last row: no next page");
  assert.deepEqual(windowOf(0, 33, 33, 80), { count: 33, first: 1, last: 33, prev: null, next: null });
  assert.deepEqual(windowOf(0, 34, 33, 80), { count: 33, first: 1, last: 33, prev: null, next: 33 });
  assert.deepEqual(LIST.range(windowOf(0, 212, 33, 80).first, windowOf(0, 212, 33, 80).last, 212), "1 to 33 of 212");
});

test("windowOf: never more than the server sent, at least one when there is one, and all of them with no measure", () => {
  assert.deepEqual(windowOf(0, 212, 200, 80), { count: 80, first: 1, last: 80, prev: null, next: 80 }, "no more than a batch");
  assert.deepEqual(windowOf(80, 212, 200, 80), { count: 80, first: 81, last: 160, prev: 0, next: 160 });
  assert.deepEqual(windowOf(0, 212, 0, 80), { count: 1, first: 1, last: 1, prev: null, next: 1 }, "a measure of none still shows one");
  assert.deepEqual(windowOf(5, 212, -3, 80), { count: 1, first: 6, last: 6, prev: 4, next: 6 });
  assert.deepEqual(windowOf(0, 212, 2.9, 80), { count: 2, first: 1, last: 2, prev: null, next: 2 }, "only whole rows");
  for (const fit of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(windowOf(0, 212, fit, 80), { count: 80, first: 1, last: 80, prev: null, next: 80 }, String(fit));
    assert.deepEqual(windowOf(160, 212, fit, 80), { count: 52, first: 161, last: 212, prev: 80, next: null }, String(fit));
  }
});

test("windowOf: an empty list, a place past the end, and figures that do not read", () => {
  assert.deepEqual(windowOf(0, 0, 33, 80), { count: 0, first: 0, last: 0, prev: null, next: null });
  assert.deepEqual(windowOf(0, 0, Number.NaN, 80), { count: 0, first: 0, last: 0, prev: null, next: null });
  assert.deepEqual(windowOf(500, 212, 33, 80), { count: 0, first: 0, last: 0, prev: 179, next: null }, "past the end: nothing shows, and the way back is the last page");
  assert.deepEqual(windowOf(-5, 212, 33, 80), windowOf(0, 212, 33, 80));
  assert.deepEqual(windowOf(1.5, 212, 33, 80), windowOf(0, 212, 33, 80));
  assert.deepEqual(windowOf(0, Number.NaN, 33, 80), { count: 0, first: 0, last: 0, prev: null, next: null });
  assert.deepEqual(windowOf(0, 212, 33, 0), { count: 0, first: 0, last: 0, prev: null, next: null }, "a page that shows nothing never links to itself");
});

test("windowOf: turning page after page shows every row once, forwards and back", () => {
  for (const [total, fit] of [[212, 33], [80, 80], [81, 80], [7, 3], [1, 5], [400, 12]] as const) {
    const seen: number[] = [];
    const starts: number[] = [];
    let from: number | null = 0;
    while (from !== null) {
      const win = windowOf(from, total, fit, INDEX_BATCH);
      starts.push(from);
      for (let place = win.first; place <= win.last; place++) seen.push(place);
      from = win.next;
    }
    assert.deepEqual(seen, Array.from({ length: total }, (_, i) => i + 1), `${total} rows, ${fit} at a time`);
    // and back again, from the last page to the first
    const back: number[] = [];
    let at: number | null = starts[starts.length - 1];
    while (at !== null) {
      back.unshift(at);
      at = windowOf(at, total, fit, INDEX_BATCH).prev;
    }
    assert.equal(back[0], 0);
    assert.ok(back.length <= starts.length + 1, "the way back takes no more pages than the way there, give or take a short last page");
  }
});

// ---- figures as text --------------------------------------------------------------------------------------------------
const NOW = Date.parse("2026-12-01T00:00:00Z");
const before = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

test("int, plural and percent", () => {
  assert.deepEqual([int(0), int(7), int(1204), int(1_234_567), int(12.6)], ["0", "7", "1,204", "1,234,567", "13"]);
  assert.deepEqual([plural(0, "commit"), plural(1, "commit"), plural(2, "commit"), plural(1204, "commit")], ["0 commits", "1 commit", "2 commits", "1,204 commits"]);
  assert.deepEqual([plural(1, "repository", "repositories"), plural(3, "repository", "repositories")], ["1 repository", "3 repositories"]);
  assert.deepEqual([percent(0), percent(12.345), percent(20), percent(100)], ["0.0%", "12.3%", "20.0%", "100.0%"]);
});

test("ago, span and agoShort: words without a dash, from a time and the time to count to", () => {
  const cases: [number, string, string, string][] = [
    [0, "just now", "under a minute", "now"],
    [20_000, "just now", "under a minute", "now"],
    [MIN, "1 minute ago", "1 minute", "1m"],
    [5 * MIN, "5 minutes ago", "5 minutes", "5m"],
    [59 * MIN, "59 minutes ago", "59 minutes", "59m"],
    [HOUR, "1 hour ago", "1 hour", "1h"],
    [3 * HOUR, "3 hours ago", "3 hours", "3h"],
    [47 * HOUR, "47 hours ago", "47 hours", "47h"],
    [2 * DAY, "2 days ago", "2 days", "2d"],
    [59 * DAY, "59 days ago", "59 days", "59d"],
    [60 * DAY, "2 months ago", "2 months", "2mo"],
    [152 * DAY, "5 months ago", "5 months", "5mo"],
    [700 * DAY, "23 months ago", "23 months", "23mo"],
    [730 * DAY, "2 years ago", "2 years", "2y"],
    [876 * DAY, "2.4 years ago", "2.4 years", "2.4y"],
    [3650 * DAY, "10 years ago", "10 years", "10y"],
  ];
  for (const [ms, long, age, short] of cases) {
    assert.equal(ago(before(ms), NOW), long, `${ms} ms`);
    assert.equal(span(before(ms), NOW), age, `${ms} ms`);
    assert.equal(agoShort(before(ms), NOW), short, `${ms} ms`);
    for (const said of [long, age, short]) assert.doesNotMatch(said, /[-‒-―−]|undefined|NaN/, said);
  }
  // the edges between units never print "60 minutes" or "48 hours"
  assert.equal(ago(before(59.6 * MIN), NOW), "1 hour ago");
  assert.equal(ago(before(47.6 * HOUR), NOW), "2 days ago");
  assert.equal(ago(before(59.6 * DAY), NOW), "2 months ago");
  assert.equal(ago(before(729 * DAY), NOW), "2 years ago");
});

test("ago, span and agoShort: a time that does not read is null, and a time ahead of now reads as now", () => {
  for (const f of [ago, span, agoShort]) {
    for (const bad of [null, undefined, "", "not a date", "2026-13-45"]) assert.equal(f(bad, NOW), null, String(bad));
    assert.equal(f(before(HOUR), Number.NaN), null);
  }
  assert.equal(ago(before(-5 * MIN), NOW), "just now");
  assert.equal(agoShort(before(-5 * DAY), NOW), "now");
  // the time to count to is the argument, never the clock
  assert.equal(ago("2020-01-01T00:00:00Z", Date.parse("2020-01-03T00:00:00Z")), "2 days ago");
});

test("host and shortMint", () => {
  assert.equal(host("https://www.sample.example/docs?x=1"), "sample.example");
  assert.equal(host("http://docs.sample.example"), "docs.sample.example");
  assert.equal(host("not an address"), "not an address");
  assert.equal(shortMint(MINT), `${MINT.slice(0, 4)}…${MINT.slice(-4)}`);
  assert.equal(shortMint(MINT), shortKey(MINT), "as every address is shortened on this site");
  assert.equal(shortMint("short"), "short");
});

test("compact: a count for a tile, never 1000K, and a small count as it is", () => {
  for (const [n, said] of [[0, "0"], [643, "643"], [999, "999"], [1_000, "1K"], [8_712, "8.7K"], [9_960, "10K"], [38_371, "38K"], [999_499, "999K"], [999_600, "1M"], [1_240_000, "1.2M"]] as const) assert.equal(compact(n), said, String(n));
});
