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
import { ALL as DECK_LINES, CRITERIA_COPY } from "../lib/copy/groundwork";
import { ALL as HOME_LINES, INDEX, STRIP, oldShort, rowFacts, walletsShort } from "../lib/copy/groundwork-screens-home";
import { ALL as REPORT_LINES } from "../lib/copy/groundwork-screens-report";
import { WIRING } from "../lib/copy/groundwork-screens-wiring";
import { listPath, parsePage } from "../lib/scan";
import { grade } from "../lib/groundwork/score";
import { CRITERIA, type IndexReport, type IndexTile, type Market, type Site, type Verdict } from "../lib/groundwork/types";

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
  PartBars: (p: { criteria: IndexTile["criteria"]; className?: string }) => ReactElement | null;
  TokenPic: (p: { tile: Pick<IndexTile, "mint" | "letters" | "tone" | "icon">; size: "row" | "report" }) => ReactElement;
  ScoreBadge: (p: { verdict: Verdict; score: number | null }) => ReactElement | null;
};
/** The pieces, drawn without a bundler: a stylesheet's class names stand in as their own names. */
const parts = (): Parts => {
  const require = createRequire(path.resolve("test/groundwork-screens.test.ts"));
  require.extensions[".css"] = (module) => { module.exports = new Proxy({}, { get: (_, name) => (name === "__esModule" ? false : String(name)) }); };
  return require("../components/groundwork/parts.tsx") as Parts;
};
/** The height of each bar, out of the drawing's one path. */
const bars = (markup: string): number[] => [...(/ d="([^"]+)"/.exec(markup)?.[1] ?? "").matchAll(/v-([\d.]+)/g)].map((m) => Number(m[1]));
const scored = (...scores: (number | null)[]): IndexTile["criteria"] => CRITERIA.map((key, i) => ({ key, score: scores[i] ?? null }));

test("the five bars: one for each part in the report's order, 0 to 100 on one scale, a tick for nothing, none until every part has a score", () => {
  const { PartBars } = parts();
  const draw = (criteria: IndexTile["criteria"]) => renderToStaticMarkup(createElement(PartBars, { criteria }));
  const markup = draw(scored(100, 50, 0, 1, 100));
  assert.match(markup, /^<svg [^>]*aria-hidden="true"/, "the row says the five figures in words");
  assert.equal((markup.match(/<path/g) ?? []).length, 1, "one path");
  const [full, half, none, least, last] = bars(markup);
  assert.equal(bars(markup).length, 5);
  assert.deepEqual([full, half, none, last], [14, 7, 1, 14]);
  assert.ok(least > none && least < half, "a part that scored a little never reads as a part with nothing");
  assert.equal(draw(scored(90, 80, null, 60, 50)), "", "a coin still being read has no bars");
  assert.equal(draw([]), "");
});

test("a row in words: the verdict, the score, the wallets, the age and the five figures the bars draw; nothing that was not read", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const words = rowFacts({ verdict: "active", score: 78, holders: 8712, openedAt: "2025-10-01T00:00:00Z", bornAt: "2025-10-01T00:00:00Z", born: "graduated", criteria: scored(88, 76, 65, 85, 82) }, now);
  assert.equal(words, "Strong signs. Score 78 of 100. 8,712 wallets hold it. It graduated 14 months ago. Parts of the score: community 88, staying power 76, own website 65, creator's wallet 85, token settings 82.");
  assert.equal(rowFacts({ verdict: "scanning", score: 40, holders: null, openedAt: null, bornAt: null, born: null, criteria: scored(88) }, now), "Not read yet.");
  // the tile prints the age from the first pool, so the words say it too when the coin graduated much later
  assert.match(rowFacts({ verdict: "active", score: 78, holders: null, openedAt: "2024-10-25T00:00:00Z", bornAt: "2026-04-08T00:00:00Z", born: "graduated", criteria: [] }, now), /Its first pool opened 2\.1 years ago\. It graduated 8 months ago\./);
  assert.match(code("components/groundwork/Row.tsx"), /agoShort\(tile\.openedAt, now\)/);
  assert.deepEqual([walletsShort(1), walletsShort(8712), oldShort("14mo"), oldShort("now")], ["1 wallet", "8.7K wallets", "14mo old", "new"]);
  for (const key of CRITERIA) assert.ok(INDEX.barsNamed.includes(CRITERIA_COPY[key].name), `About these scores names the bar of ${key}`);
  const row = code("components/groundwork/Row.tsx");
  assert.ok(!/weeks|pushedAt|confirmed/.test(row), "a row says nothing of code: most of these coins have none");
});

test("the index speaks of pump.fun in plain words and never as its own, and calls itself by one name", () => {
  assert.equal(STRIP.title, "see which pump.fun coins still have a pulse");
  assert.equal(INDEX.title, "pulse index");
  for (const line of [...HOME_LINES, ...REPORT_LINES, ...DECK_LINES, WIRING.lost, WIRING.toIndex]) {
    assert.doesNotMatch(line, /builder|still being built|coingecko/i, line);
    assert.doesNotMatch(line, /\b(safe|legit|scam|rug|buy|sell)\b/i, line);
  }
});

test("a report links a coin's own pages only from the rebuilt addresses, and shows code only where some was read", () => {
  const view = code("components/groundwork/ReportView.tsx");
  assert.match(view, /\{tile\.weeks === null \? null : <YearChart /);
  assert.ok(!/market\b|twitter/.test(view.replace(/times\.market/g, "")), "no address straight from the list");
});

test("the report's sources say only what was read: not read, none, a plain host, and a repository only where a site links to one", () => {
  parts(); // the stylesheets stand in by name from here on
  const require = createRequire(path.resolve("test/groundwork-screens.test.ts"));
  const { ReportView } = require("../components/groundwork/ReportView.tsx") as { ReportView: (p: { report: FullReport; names: { website: string | null; repository: string | null } }) => ReactElement };
  const AT = "2026-12-01T00:00:00.000Z";
  const market: Market = { symbol: "SMP", name: "sample", icon: null, website: "https://sample.example", twitter: null, verified: true, holders: 10, firstPoolAt: null, mintDisabled: true, freezeDisabled: true, topHoldersPct: 12,
    launchpad: "pump.fun", graduatedAt: null, telegram: null, discord: null, traders24h: 4, creatorCoins: 1, creatorPct: null };
  const site: Site = { url: "https://sample.example/", ok: true, status: 200, textLen: 4_000, githubLinks: [], docsLink: null, mentionsMint: false, parked: false, namesCoin: true, error: null };
  /** The words of each source, by its label. */
  const draw = (row: { market: Market | null; site: Site | null; marketAt?: string | null; siteAt?: string | null; devAt?: string | null }, more: Partial<FullReport> = {}) => {
    const full = { marketAt: AT, siteAt: AT, devAt: AT, dev: null, ...row };
    const grades = grade(full, Date.parse(AT));
    const tile: IndexTile = { mint: MINT, href: "/", name: "sample", ticker: "SMP", listed: true, launchedOn: "pump", letters: "SM", tone: "mint", icon: false, verdict: grades.verdict, score: grades.score, holders: null, traders24h: null, openedAt: null, bornAt: null, born: null, commits90: null, pushedAt: null, weeks: null, confirmed: null, criteria: [] };
    const sources = { website: null, repository: null, x: null, telegram: null, discord: null, pumpfun: null };
    const report: FullReport = { state: "ok", tile, grades, sources, plainSite: null, repos: [], times: { market: full.marketAt, site: full.siteAt, dev: full.devAt, scored: null }, readAt: AT, ...more };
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
  assert.match(list, /\{scanner \? <Link href=\{scanner\} [^>]*>\{INDEX\.scanner\}<\/Link> : null\}/);
  // the open list refreshes only at home's own address and while home shows
  assert.match(code("components/groundwork/IndexView.tsx"), /const FRESH_MS = 5 \* 60_000;/);
  assert.match(code("components/groundwork/IndexView.tsx"), /window\.location\.pathname !== INDEX_PATH/);
  assert.match(code("components/groundwork/IndexView.tsx"), /const on = live && current === "top";/);
});
