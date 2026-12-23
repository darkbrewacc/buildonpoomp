// The pulse index's screens, as far as source text and pure functions can show: which of the two lists has home for
// each pair of switches, where the coin scanner's list goes when it is not home, and that every way in and out of it
// follows the one helper (lib/scan-link.ts). What a browser draws is not checked here.
//   npm test   (with no NEXT_PUBLIC_* in the environment)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ALL as DECK_LINES } from "../lib/copy/groundwork";
import { ALL as HOME_LINES, INDEX, STRIP, holdersShort, oldPrice, rowFacts } from "../lib/copy/groundwork-screens-home";
import { ALL as REPORT_LINES, FIGURES, KOL, LAUNCH, TREND } from "../lib/copy/groundwork-screens-report";
import { WIRING } from "../lib/copy/groundwork-screens-wiring";
import { listPath, parsePage } from "../lib/scan";
import { grade } from "../lib/groundwork/score";
import { NO_FIGURES, type IndexReport, type IndexTile, type Market, type Site, type Verdict } from "../lib/groundwork/types";

type FullReport = Extract<IndexReport, { state: "ok" }>;

const read = (file: string) => readFileSync(file, "utf8");
/** A file without its comment lines, so a rule about code is not met or broken by a sentence about it. */
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");

/** The addresses a build with these switches gives, read in a process of its own: lib/config.ts reads the environment once. */
function addressesWith(env: Record<string, string>): Record<string, unknown> {
  const script = `(async () => {
    const link = await import("./lib/scan-link.ts");
    const scan = await import("./lib/scan.ts");
    const { CONFIG } = await import("./lib/config.ts");
    const mint = "So11111111111111111111111111111111111111112";
    const page = { filter: "curve", dir: "first" };
    const tile = { createdSlot: "900", mint };
    const list = { state: "ok", tiles: [tile], page, newerExists: false, olderExists: true, readAt: null, network: "localnet", priceAt: null, listedAt: null };
    const links = scan.homeLinks(list, { start: 0, end: 1 });
    console.log(JSON.stringify({
      href: link.scannerListHref(), path: link.scanListPath(), board: link.scanHomeLink(CONFIG.scanner), home: scan.HOME_LIST_PATH,
      first: scan.listPath({ filter: "all", dir: "first" }), curve: scan.listPath(page), older: links.older.href, newest: links.newest.href,
      pin: scan.listPath(scan.homePin(list, { start: 0, end: 1 })), coin: scan.scanCoinPath(mint),
    }));
  })();`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("NEXT_PUBLIC_")));
  const run = spawnSync(process.execPath, ["--import", "tsx", "--eval", script], { env: { ...clean, ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split("\n").at(-1) as string);
}
const SCANNER = { NEXT_PUBLIC_SCANNER_ENABLED: "true" };
const INDEX_ON = { NEXT_PUBLIC_GROUNDWORK_ENABLED: "true" };
const MINT = "So11111111111111111111111111111111111111112";

// ---- where the coin scanner's list lives ------------------------------------------------------------------------------
test("the coin scanner's list: home with its switch alone, /scan with the pulse index on too, and one answer everywhere", () => {
  const alone = addressesWith(SCANNER);
  assert.deepEqual(alone, {
    href: null, path: "/", board: { href: "#top", label: "coin scanner" }, home: "/",
    first: "/", curve: "/?show=curve", older: `/?show=curve&after=900.${MINT}`, newest: "/?show=curve",
    pin: `/?show=curve&from=900.${MINT}`, coin: `/scan/${MINT}`,
  }, "the scanner's switch alone: every address as it was");
  assert.deepEqual(addressesWith({ ...SCANNER, ...INDEX_ON }), {
    href: "/scan", path: "/scan", board: { href: "/scan", label: "coin scanner" }, home: "/scan",
    first: "/scan", curve: "/scan?show=curve", older: `/scan?show=curve&after=900.${MINT}`, newest: "/scan?show=curve",
    pin: `/scan?show=curve&from=900.${MINT}`, coin: `/scan/${MINT}`,
  }, "both switches: every page of the list is an address of /scan, and a coin's view stays where it was");
  const index = addressesWith(INDEX_ON);
  assert.deepEqual([index.href, index.board, index.path], [null, null, "/"], "the index alone: there is no scanner to link to");
  // a refused mainnet switches both off, so there is no list to link to either
  const refused = addressesWith({ ...SCANNER, ...INDEX_ON, NEXT_PUBLIC_CLUSTER: "mainnet-beta" });
  assert.deepEqual([refused.href, refused.board], [null, null]);
});

test("an address of /scan reads back to the page it names, as home's do", () => {
  for (const query of [{}, { show: "curve" }, { show: "completed", after: `900.${MINT}` }, { before: `900.${MINT}` }, { from: `900.${MINT}` }]) {
    const address = listPath(parsePage(query));
    assert.deepEqual(parsePage(Object.fromEntries(new URL(address, "http://localhost").searchParams)), parsePage(query));
  }
});

test("/scan with both switches on: the slot draws the live list, the page adds nothing and never sends it round in a circle", () => {
  const slot = code("app/(site)/@list/scan/page.tsx");
  assert.match(slot, /if \(scannerListHref\(\) === null\) return <ListDefault \/>;\n  return <Suspense fallback=\{<HomeListWaiting \/>\}><HomeListBody query=\{searchParams\} live \/><\/Suspense>;/);
  assert.match(slot, /import ListDefault from "\.\.\/default";/, "in every other case it is the slot's own default, whatever that shows");
  assert.ok(!/notFound|metadata/i.test(slot), "a slot is never a not-found page and names no metadata");
  const page = code("app/(site)/scan/page.tsx");
  const [off, both, away] = ["if (!CONFIG.scanner) notFound();", "if (scannerListHref() !== null) return null;", "<ToHome query={searchParams} />"].map((line) => page.indexOf(line));
  assert.ok(off > 0 && both > off && away > both, "refused when off, nothing when both are on, and only then the way to home");
});

test("nothing of the scanner's list asks for home's address by hand: the pin, the refresh, the short page and the close follow the helper", () => {
  for (const file of readdirSync("components/scan").filter((f) => /\.tsx?$/.test(f)).map((f) => path.join("components/scan", f))) {
    assert.ok(!/pathname\s*[!=]==?\s*["'`]/.test(code(file)), `${file}: a path compared with a written address`);
    assert.ok(!/closeHref="/.test(code(file)), `${file}: a view that closes to a written address`);
  }
  assert.match(code("components/scan/ScanPulse.tsx"), /window\.location\.pathname === scanListPath\(\)/);
  assert.match(code("components/scan/HomeListView.tsx"), /window\.location\.pathname !== HOME_LIST_PATH/);
  assert.match(code("lib/scan.ts"), /export const HOME_LIST_PATH: string = scanListPath\(\);/);
  // the coin a visitor opened gets focus back at whichever address the list shows: the note is the coin's own address
  assert.match(code("components/scan/ScanLinks.tsx"), /if \(!href \|\| window\.location\.pathname === href\) return;/);
});

// ---- the 404 ------------------------------------------------------------------------------------------------------------
test("the 404 speaks of the index only while the index has home", () => {
  assert.match(read("app/not-found.tsx"), /\{CONFIG\.groundwork \? <p className="lead">\{WIRING\.lost\}<\/p> : <p className="lead">404\. there is no page at this address\. your rules are waiting back at the start\.<\/p>\}/);
  assert.equal(WIRING.lost, WIRING.lost.toLowerCase());
});

// ---- the pieces a row and a report share (components/groundwork/parts.tsx) ---------------------------------------------
type Parts = {
  Move: (p: { value: number; words?: string }) => ReactElement;
  TokenPic: (p: { tile: Pick<IndexTile, "mint" | "letters" | "tone" | "icon">; size: "row" | "report" }) => ReactElement;
  ScoreBadge: (p: { verdict: Verdict; score: number | null }) => ReactElement | null;
};
/** The pieces, drawn without a bundler: a stylesheet's class names stand in as their own names. */
const parts = (): Parts => {
  const require = createRequire(path.resolve("test/groundwork-screens.test.ts"));
  require.extensions[".css"] = (module) => { module.exports = new Proxy({}, { get: (_, name) => (name === "__esModule" ? false : String(name)) }); };
  return require("../components/groundwork/parts.tsx") as Parts;
};
/** What an element says to everyone, and what it says to a screen reader alone, without the markup. */
const textOf = (html: string) => html.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

test("a change carries its sign and an arrow, never its colour alone; a flat one has no arrow", () => {
  const { Move } = parts();
  const draw = (value: number, words?: string) => renderToStaticMarkup(createElement(Move, { value, words }));
  assert.match(draw(2.25), /data-way="up".*<svg[^>]*aria-hidden="true".*\+2\.3%/);
  assert.match(draw(-12.14), /data-way="down".*<svg.*-12\.1%/);
  assert.ok(!/<svg/.test(draw(0.01)) && /data-way="flat".*0\.0%/.test(draw(0.01)));
  assert.match(draw(-12.14, "down 12.1%"), /aria-hidden="true">-12\.1%<\/span><span class="sr-only">down 12\.1%/);
});

test("a tile in words: the verdict, the score, the holders, the price in full and its change; what was not given is said, never 0", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const base = { verdict: "active", score: 78, holders: 53_211, priceUsd: 0.02267392422928215, priceAt: "2026-11-30T21:00:00Z", priceOld: false, change24h: 2.25 } as const;
  assert.equal(rowFacts(base, now), "Strong signs. Score 78 of 100. 53,211 holders. Price $0.02267392423, up 2.3% in 24 hours.");
  assert.match(rowFacts({ ...base, change24h: -12.14 }, now), /, down 12\.1% in 24 hours\.$/);
  assert.match(rowFacts({ ...base, change24h: 0 }, now), /, not moved in 24 hours\.$/);
  assert.match(rowFacts({ ...base, change24h: null }, now), /, no 24h figure\.$/);
  assert.match(rowFacts({ ...base, priceUsd: 0.00000165, priceAt: "2026-11-28T00:00:00Z", priceOld: true, change24h: null }, now), /Price \$0\.00000165, priced 3 days ago\.$/);
  assert.equal(rowFacts({ verdict: "scanning", score: 40, holders: null, priceUsd: null, priceAt: null, priceOld: null, change24h: null }, now), "Not read yet. No price given.");
  assert.deepEqual([holdersShort(1), holdersShort(53_211), oldPrice.wide("3d"), oldPrice.narrow("3d")], ["1 holder", "53K holders", "priced 3d ago", "old, 3d"]);
  const row = code("components/groundwork/Row.tsx");
  assert.ok(!/weeks|pushedAt|confirmed|criteria/.test(row), "a tile says nothing of code or of the score's parts: the report does");
});

test("the index speaks of pump.fun in plain words and never as its own, and calls itself by one name", () => {
  assert.equal(STRIP.title, "see which pump.fun coins still have a pulse");
  assert.equal(INDEX.title, "pulse index");
  for (const line of [...HOME_LINES, ...REPORT_LINES, ...DECK_LINES, WIRING.lost, WIRING.toIndex]) {
    assert.doesNotMatch(line, /builder|still being built|coingecko/i, line);
    assert.doesNotMatch(line, /\b(safe|legit|scam|rug|buy|sell)\b/i, line);
    assert.doesNotMatch(line, /smart money|bullish|bearish|\bgems?\b|\bhype|\bwill (rise|fall|go|grow|drop)\b|about 4 seconds|about four seconds/i, line);
  }
});

test("a report links a coin's own pages only from the rebuilt addresses, and shows code only where some was read", () => {
  const view = code("components/groundwork/ReportView.tsx");
  assert.match(view, /\{tile\.weeks === null \? null : <YearChart /);
  assert.ok(!/market\b|twitter/.test(view.replace(/times\.market/g, "")), "no address straight from the list");
});

const DRAWN_AT = "2026-12-01T00:00:00.000Z";
/** A report of a coin nothing was given for but that the list was read. */
const emptyReport = (): FullReport => {
  const grades = grade({ market: null, site: null, dev: null, siteAt: null, devAt: null }, Date.parse(DRAWN_AT));
  const tile: IndexTile = { mint: MINT, href: "/", name: "sample", ticker: "SMP", listed: true, launchedOn: "pump", letters: "SM", tone: "mint", icon: false, verdict: grades.verdict, score: grades.score, holders: null, traders24h: null, openedAt: null, bornAt: null, born: null, priceUsd: null, priceAt: null, priceOld: null, change24h: null, commits90: null, pushedAt: null, weeks: null, confirmed: null, criteria: [] };
  const sources = { website: null, repository: null, x: null, telegram: null, discord: null, pumpfun: null };
  return { state: "ok", tile, grades, figures: { ...NO_FIGURES, priceOld: null, holders: null, creatorPct: null, topHoldersPct: null }, launch: null, kols: null, history: { points: [], since: null }, sources, plainSite: null, repos: [], times: { market: DRAWN_AT, site: null, dev: null, scored: null }, readAt: DRAWN_AT };
};

test("the report's figures: a missing one is said in words and never 0, an old price says its age, and each group has its rules", () => {
  parts();
  const require = createRequire(path.resolve("test/groundwork-screens.test.ts"));
  const { ReportView } = require("../components/groundwork/ReportView.tsx") as { ReportView: (p: { report: FullReport; names: { website: null; repository: null } }) => ReactElement };
  const { pathOf } = require("../components/groundwork/Trend.tsx") as { pathOf: (line: { at: number; value: number }[]) => string };
  const draw = (more: Partial<FullReport>) => renderToStaticMarkup(createElement(ReportView, { report: { ...emptyReport(), ...more }, names: { website: null, repository: null } }));
  const part = (html: string, id: string) => textOf(new RegExp(`aria-labelledby="${id}">(.*?)</section>`).exec(html)?.[1] ?? "");
  /** The figures of a group, by name, without the rules behind its "?". */
  const cells = (html: string, id: string) => Object.fromEntries([...(new RegExp(`aria-labelledby="${id}">(.*?)</section>`).exec(html)?.[1] ?? "").matchAll(/<dt>(.*?)<\/dt>(.*?)<\/div>/g)].map((m) => [m[1], textOf(m[2])]));

  const bare = draw({});
  for (const [name, value] of Object.entries(cells(bare, "report-market"))) assert.equal(value, name === FIGURES.change24h ? FIGURES.no24h : FIGURES.notGiven, name);
  assert.equal(Object.keys(cells(bare, "report-market")).length, 8);
  assert.ok(part(bare, "report-launch").endsWith(LAUNCH.notMeasured) && part(bare, "report-kols").endsWith(LAUNCH.notMeasured));
  assert.match(textOf(bare), /No reading is stored yet\. The line starts at 6 readings\./);
  assert.ok(Object.values(cells(draw({ times: { market: null, site: null, dev: null, scored: null } }), "report-market")).filter((v) => v === "not read").length === 8);

  const figures = { ...emptyReport().figures, priceUsd: 0.00000165, priceAt: "2026-11-28T00:00:00.000Z", priceOld: true, marketCapUsd: 26_700_000, holders: 53_211, holderChange24h: -1.2, buys24h: 1_204, sells24h: null, creatorPct: 0, topHoldersPct: 18.4 };
  const launch = { state: "measured", rules: 1, createdAt: "2026-06-16T12:03:54.000Z", slot: 1, creatorBuyPct: 5.11, bundled: { wallets: 6, pct: 13.65, together: 2 }, snipers: { wallets: 0, pct: 0 }, readAt: DRAWN_AT } as const;
  const kols = { buyers: 3, newestAt: "2026-11-29T00:00:00.000Z", truncated: true, readAt: "2026-11-22T00:00:00.000Z" };
  const full = draw({ figures, launch, kols });
  const market = cells(full, "report-market");
  assert.equal(market[FIGURES.price], "$0.00000165 $0.00000165 priced 3 days ago");
  assert.match(full, /data-old="">priced 3 days ago/);
  assert.equal(market[FIGURES.trades], "1,204 / not given");
  assert.equal(market[FIGURES.holders], "53,211 -1.2% down 1.2% in 24h");
  assert.equal(market[FIGURES.creator], "none", "0 is a figure: it holds none");
  const first = cells(full, "report-launch");
  assert.deepEqual([first[LAUNCH.bundled], first[LAUNCH.snipers], first[LAUNCH.creator]], ["6 wallets 13.7% of the supply 2 shared a transaction or a payer", "none", "5.1% of the supply"]);
  assert.match(part(full, "report-launch"), /on 16 Jun 2026/);
  assert.equal(cells(full, "report-kols")[KOL.bought], `3 wallets ${KOL.source}; ${KOL.older} newest trade 2 days ago`);
  // a count can be days old: its age stands in its head, for a count of 0 too, and not where nothing was read
  assert.match(part(full, "report-kols"), /read 9 days ago/);
  assert.match(part(draw({ kols: { ...kols, buyers: 0, newestAt: null, truncated: false } }), "report-kols"), /read 9 days ago.*none/);
  assert.doesNotMatch(part(bare, "report-kols"), /read \d/);
  const tiny = cells(draw({ launch: { ...launch, creatorBuyPct: 0.01, bundled: { wallets: 1, pct: 0.01, together: 0 } } }), "report-launch");
  assert.deepEqual([tiny[LAUNCH.bundled], tiny[LAUNCH.creator]], ["1 wallet under 0.1% of the supply", "under 0.1% of the supply"]);
  for (const [group, deck] of [["report-market", FIGURES], ["report-launch", LAUNCH], ["report-kols", KOL]] as const) for (const [, rule] of deck.rules) assert.ok(full.includes(rule.replaceAll("'", "&#x27;")), `${group}: ${rule}`);

  // a curve that was bought whole: that alone is said, with no count and no share
  const whole = draw({ launch: { state: "wholeCurve", rules: 1, createdAt: launch.createdAt, slot: 1, creatorBuyPct: 79.31, soldOutAfter: 0, readAt: DRAWN_AT } });
  assert.match(part(whole, "report-launch"), /The whole curve was bought at creation, so bundled wallets and snipers are not counted\.$/);
  assert.ok(!/79\.3/.test(whole) && Object.keys(cells(whole, "report-launch")).length === 0);

  // a line only from six readings on, joined only where readings were made
  const hour = (h: number) => Date.parse(DRAWN_AT) - (240 - h) * 3_600_000;
  const points = (n: number) => Array.from({ length: n }, (_, i) => ({ at: new Date(hour(i)).toISOString(), priceUsd: 1 + i, holders: 10 }));
  const history = (n: number) => ({ points: points(n), since: points(n)[0].at });
  assert.match(textOf(draw({ history: history(5) })), /The line starts at 6 readings\. There are 5 so far, the first on 21 Nov 2026\./);
  assert.ok(!/data-part="trend"/.test(draw({ history: history(5) })) && /data-part="trend"/.test(draw({ history: history(6) })));
  // the closed row names the line it draws
  const row = (html: string) => textOf(/data-part="trend"><summary[^>]*>(.*?)<\/summary>/.exec(html)?.[1] ?? "");
  assert.ok(row(draw({ history: history(6) })).startsWith(TREND.of("price")));
  const unpriced = { points: points(6).map((p, i) => (i < 3 ? p : { ...p, priceUsd: null })), since: points(6)[0].at };
  assert.ok(row(draw({ history: unpriced })).startsWith(TREND.of("holders")));
  assert.equal(pathOf([{ at: hour(0), value: 1 }, { at: hour(1), value: 3 }, { at: hour(100), value: 2 }]), "M0 100h0L1 0M100 50h0");
});

test("Jupiter is named and linked wherever its figures stand: under the list and in a report's sources", () => {
  assert.match(code("components/groundwork/parts.tsx"), /JUPITER_URL = "https:\/\/jup\.ag"/);
  assert.match(code("components/groundwork/IndexList.tsx"), /href=\{JUPITER_URL\}[^>]*>\{SOURCES\.jupiter\}/);
  assert.match(code("components/groundwork/ReportView.tsx"), /JUPITER_URL\} name=\{SOURCES\.jupiter\}/);
});

test("the report's sources say only what was read: not read, none, a plain host, and a repository only where a site links to one", () => {
  parts(); // the stylesheets stand in by name from here on
  const require = createRequire(path.resolve("test/groundwork-screens.test.ts"));
  const { ReportView } = require("../components/groundwork/ReportView.tsx") as { ReportView: (p: { report: FullReport; names: { website: string | null; repository: string | null } }) => ReactElement };
  const market: Market = { symbol: "SMP", name: "sample", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 10, firstPoolAt: null, mintDisabled: true, freezeDisabled: true, topHoldersPct: 12,
    launchpad: "pump.fun", graduatedAt: null, telegram: null, discord: null, traders24h: 4, creatorCoins: 1, creatorPct: null, ...NO_FIGURES };
  const site: Site = { url: "https://sample.example/", ok: true, status: 200, textLen: 4_000, githubLinks: [], docsLink: null, mentionsMint: false, parked: false, namesCoin: true, error: null };
  /** The words of each source, by its label. */
  const AT = DRAWN_AT;
  const draw = (row: { market: Market | null; site: Site | null; marketAt?: string | null; siteAt?: string | null; devAt?: string | null }, more: Partial<FullReport> = {}) => {
    const full = { marketAt: AT, siteAt: AT, devAt: AT, dev: null, ...row };
    const grades = grade(full, Date.parse(AT));
    const report: FullReport = { ...emptyReport(), tile: { ...emptyReport().tile, verdict: grades.verdict, score: grades.score }, grades, times: { market: full.marketAt, site: full.siteAt, dev: full.devAt, scored: null }, ...more };
    const html = renderToStaticMarkup(createElement(ReportView, { report, names: { website: null, repository: null } }));
    const list = html.slice(html.lastIndexOf("<dl"));
    return Object.fromEntries([...list.matchAll(/<dt>(.*?)<\/dt>(.*?)(?=<div|<\/dl>)/g)].map((m) => [m[1], [...m[2].matchAll(/<dd[^>]*>(.*?)<\/dd>/g)].map((d) => d[1].replace(/<[^>]*>/g, ""))]));
  };
  const queued = draw({ market: null, site: null, marketAt: null, siteAt: null, devAt: null });
  assert.deepEqual(queued["its other pages"], ["not read yet"], "nothing is said of pages before the list was read");
  assert.deepEqual([queued.website, queued.repository], [["not read yet"], undefined], "no empty line, and no repository nobody named");
  assert.deepEqual(draw({ market, site: null })["its other pages"], ["none listed"]);
  const social = draw({ market: { ...market, website: "https://www.tiktok.com/@sample" }, site: null });
  assert.deepEqual(social.website, ["none of its own"], "no time for a page nobody opened");
  assert.deepEqual(draw({ market: { ...market, website: "http://plain.example" }, site: { ...site, url: "http://plain.example/" } }, { plainSite: { host: "plain.example" } }).website, ["plain.example", "read just now"]);
  assert.equal(draw({ market, site: null, siteAt: null, devAt: null }).repository, undefined);
  const code = "https://github.com/sample/core";
  assert.deepEqual(draw({ market, site: { ...site, githubLinks: [code] }, devAt: null }).repository, ["linked from its site", "not read yet"]);
  assert.equal(draw({ market, site: { ...site, githubLinks: [code] } }).repository, undefined, "given up: the website part says none could be read");
});

test("the score badge: a number with its spoken form, no number while a token is not read; the picture has its letters under it", () => {
  const { ScoreBadge, TokenPic } = parts();
  const badge = (verdict: Verdict, score: number | null) => renderToStaticMarkup(createElement(ScoreBadge, { verdict, score }));
  for (const verdict of ["active", "some", "thin"] as const) {
    assert.match(badge(verdict, 72), new RegExp(`data-verdict="${verdict}"`));
    assert.match(badge(verdict, 72), /aria-hidden="true"[^>]*>72<.*Score 72 of 100/);
  }
  assert.equal(badge("scanning", null), "");
  assert.ok(!/\d/.test(badge("scanning", 72)), "no number for a token that is not read, whatever is stored");
  const css = read("components/groundwork/index-list.module.css");
  assert.match(css, /\.badge\[data-verdict="active"\] \{ background: var\(--pill-positive-bg\); color: var\(--pill-positive-ink\); \}/);
  assert.match(css, /\.badge\[data-verdict="thin"\] \{ background: var\(--pill-warning-bg\); color: var\(--pill-warning-ink\); \}/);
  const tile = { mint: MINT, letters: "SO", tone: "mint" as const };
  const bare = renderToStaticMarkup(createElement(TokenPic, { tile: { ...tile, icon: false }, size: "row" }));
  assert.ok(/>SO</.test(bare) && !/<img/.test(bare));
});

// ---- the switch, and the rules every index screen keeps ------------------------------------------------------------------
test("the index's screens exist only behind their switch, and a report never names a stranger's coin in its metadata", () => {
  const page = code("app/(site)/check/[mint]/page.tsx");
  assert.match(page, /export default function \w+\([^)]*\) \{\n  if \(!CONFIG\.groundwork\) notFound\(\);/);
  assert.match(page, /generateMetadata\([^)]*\)[^{]*\{\n  if \(!CONFIG\.groundwork\) return \{\};/);
  assert.match(page, /robots = \{ index: false, follow: false \}/);
  assert.ok(!/openGraph|twitter:|tile\.name|\.ticker|\.symbol/.test(page));
  assert.match(code("components/groundwork/actions.ts"), /export async function \w+\([^)]*\)[^{]*\{\n  if \(!CONFIG\.groundwork\) return /, "the lookup refuses first");
  // nothing outside the index's own files draws one of its screens or names a report's address
  const allowed = new Set(["app/(site)/@list/page.tsx", "app/(site)/@list/default.tsx", "app/(site)/check/[mint]/page.tsx", "components/panels/home/HomePanel.tsx"]);
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const offenders = ["app", "components", "lib"].flatMap(walk)
    .filter((f) => !allowed.has(f) && !/^(components|lib)\/groundwork\//.test(f))
    .filter((f) => /components\/groundwork\/|["'`]\/check\b|reportPath/.test(code(f)));
  assert.deepEqual(offenders, []);
  assert.ok(!/check|scan/.test(code("app/sitemap.ts")), "the sitemap names home only");
});

test("the index keeps the owner's lines: not advice beside every score, links out that vouch for nothing, one link to the scanner's list", () => {
  assert.match(code("components/groundwork/IndexList.tsx"), /\{SCORE\.line\}/);
  assert.match(code("components/groundwork/Report.tsx"), /footer=\{<p [^>]*>\{SCORE\.line\}<\/p>\}/);
  assert.match(code("components/groundwork/ReportView.tsx"), /target: "_blank", rel: "noopener noreferrer nofollow ugc"/);
  const list = code("components/groundwork/IndexList.tsx");
  assert.match(list, /const scanner = scannerListHref\(\);/);
  // with that third link the button is "About", so all three keep to one line; its name stays whole
  assert.match(list, /aria-label=\{scanner \? INDEX\.about : undefined\}>\{scanner \? INDEX\.aboutShort : INDEX\.about\}/);
  assert.match(read("components/groundwork/index-list.module.css"), /\.footLinks \{[^}]*flex-wrap: wrap;/);
  assert.match(list, /\{scanner \? <Link href=\{scanner\} [^>]*>\{INDEX\.scanner\}<\/Link> : null\}/);
  // the open list refreshes only at home's own address and while home shows
  assert.match(code("components/groundwork/IndexView.tsx"), /const FRESH_MS = 5 \* 60_000;/);
  assert.match(code("components/groundwork/IndexView.tsx"), /window\.location\.pathname !== INDEX_PATH/);
  assert.match(code("components/groundwork/IndexView.tsx"), /const on = live && current === "top";/);
});
