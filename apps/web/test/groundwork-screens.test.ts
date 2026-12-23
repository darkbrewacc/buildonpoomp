// The builder index's screens, as far as source text and pure functions can show: which of the two lists has home for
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
import { WIRING } from "../lib/copy/groundwork-screens-wiring";
import { listPath, parsePage } from "../lib/scan";
import type { IndexTile, Verdict } from "../lib/groundwork/types";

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
const INDEX = { NEXT_PUBLIC_GROUNDWORK_ENABLED: "true" };
const MINT = "So11111111111111111111111111111111111111112";

// ---- where the coin scanner's list lives ------------------------------------------------------------------------------
test("the coin scanner's list: home with its switch alone, /scan with the builder index on too, and one answer everywhere", () => {
  const alone = addressesWith(SCANNER);
  assert.deepEqual(alone, {
    href: null, path: "/", board: { href: "#top", label: "coin scanner" }, home: "/",
    first: "/", curve: "/?show=curve", older: `/?show=curve&after=900.${MINT}`, newest: "/?show=curve",
    pin: `/?show=curve&from=900.${MINT}`, coin: `/scan/${MINT}`,
  }, "the scanner's switch alone: every address as it was");
  assert.deepEqual(addressesWith({ ...SCANNER, ...INDEX }), {
    href: "/scan", path: "/scan", board: { href: "/scan", label: "coin scanner" }, home: "/scan",
    first: "/scan", curve: "/scan?show=curve", older: `/scan?show=curve&after=900.${MINT}`, newest: "/scan?show=curve",
    pin: `/scan?show=curve&from=900.${MINT}`, coin: `/scan/${MINT}`,
  }, "both switches: every page of the list is an address of /scan, and a coin's view stays where it was");
  const index = addressesWith(INDEX);
  assert.deepEqual([index.href, index.board, index.path], [null, null, "/"], "the index alone: there is no scanner to link to");
  // a refused mainnet switches both off, so there is no list to link to either
  const refused = addressesWith({ ...SCANNER, ...INDEX, NEXT_PUBLIC_CLUSTER: "mainnet-beta" });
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
  Pulse: (p: { weeks: number[] | null; className?: string }) => ReactElement | null;
  TokenPic: (p: { tile: Pick<IndexTile, "mint" | "letters" | "tone" | "icon">; size: "row" | "report" }) => ReactElement;
  ScoreBadge: (p: { verdict: Verdict; score: number | null }) => ReactElement | null;
};
/** The pieces, drawn without a bundler: a stylesheet's class names stand in as their own names. */
const parts = (): Parts => {
  const require = createRequire(path.resolve("test/groundwork-screens.test.ts"));
  require.extensions[".css"] = (module) => { module.exports = new Proxy({}, { get: (_, name) => (name === "__esModule" ? false : String(name)) }); };
  return require("../components/groundwork/parts.tsx") as Parts;
};
/** The height of each bar, out of the strip's one path. */
const bars = (markup: string): number[] => [...(/ d="([^"]+)"/.exec(markup)?.[1] ?? "").matchAll(/v-([\d.]+)/g)].map((m) => Number(m[1]));

test("the pulse strip: 26 bars of two weeks each, one scale for every row, a tick for an empty fortnight, nothing without a history", () => {
  const { Pulse } = parts();
  const draw = (weeks: number[] | null) => renderToStaticMarkup(createElement(Pulse, { weeks }));
  const year = (n: number) => Array.from({ length: 52 }, () => n);
  assert.equal(draw(null), "", "no public code was read: no strip at all");
  const markup = draw(year(1));
  assert.match(markup, /^<svg [^>]*aria-hidden="true"/);
  assert.equal((markup.match(/<path/g) ?? []).length, 1, "one path");
  const tick = bars(draw(year(0)));
  assert.equal(tick.length, 26);
  assert.ok(tick.every((h) => h >= 1 && h <= 2), "an empty fortnight is a tick on the line");
  // never a row's own maximum: a quiet year stays low, a busy one stops at the full height of 60 in two weeks
  const [quiet, half, full, more] = [1, 7.5, 30, 500].map((n) => bars(draw(year(n)))[0]);
  assert.ok(tick[0] < quiet && quiet < half && half < full, "one commit a week stands under more");
  assert.equal(full, more, "clamped");
  assert.equal(half, full / 2, "the square root: a quarter of the commits is half the height");
  // two weeks to a bar, newest last
  const last = bars(draw([...year(0).slice(0, 50), 30, 30]));
  assert.deepEqual([last[24], last[25]], [tick[0], full]);
  // a short history is empty at its start, and never fewer bars
  const short = bars(draw([30, 30]));
  assert.deepEqual([short.length, short[0], short[25]], [26, tick[0], full]);
});

test("the score badge: a number with its spoken form, no number while a token is not read; the picture has its letters under it", () => {
  const { ScoreBadge, TokenPic } = parts();
  const badge = (verdict: Verdict, score: number | null) => renderToStaticMarkup(createElement(ScoreBadge, { verdict, score }));
  for (const verdict of ["active", "some", "thin", "nocode"] as const) {
    assert.match(badge(verdict, 72), new RegExp(`data-verdict="${verdict}"`));
    assert.match(badge(verdict, 72), /aria-hidden="true"[^>]*>72<.*Score 72 of 100/);
  }
  assert.equal(badge("scanning", null), "");
  assert.ok(!/\d/.test(badge("scanning", 72)), "no number for a token that is not read, whatever is stored");
  const css = read("components/groundwork/index-list.module.css");
  assert.match(css, /\.badge\[data-verdict="active"\] \{ background: var\(--pill-positive-bg\); color: var\(--pill-positive-ink\); \}/);
  assert.match(css, /\.badge\[data-verdict="thin"\] \{ background: var\(--pill-warning-bg\); color: var\(--pill-warning-ink\); \}/);
  assert.match(css, /\.badge\[data-verdict="nocode"\] \{ background: transparent;/);
  const tile = { mint: MINT, letters: "SO", tone: "mint" as const };
  const bare = renderToStaticMarkup(createElement(TokenPic, { tile: { ...tile, icon: false }, size: "row" }));
  assert.ok(/>SO</.test(bare) && !/<img/.test(bare));
});

// ---- the switch, and the rules every index screen keeps ------------------------------------------------------------------
test("the index's screens exist only behind their switch, and a report never names a stranger's token in its metadata", () => {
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
