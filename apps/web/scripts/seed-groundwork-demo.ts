// FOR LOCAL CHECKS ONLY. Fills the pulse index's tables (packages/db/migrations/0010_groundwork.sql and 0011) with plainly
// synthetic rows, so the index's list and a token's report can be looked at in a browser on this machine.
//
//   DATABASE_URL=postgres://bop@127.0.0.1:54329/postgres npx tsx scripts/seed-groundwork-demo.ts
//
// It refuses to run unless DATABASE_URL points at this machine (127.0.0.1, localhost or [::1]). It reads no chain and
// asks no outside service anything, and nothing in it is real: the tokens are called "sample token 1" and so on, their
// tickers are SMP and a number, and every address is made here from a counter (a hash, written in base58), so none of
// them is anybody's token or wallet. The websites are on the reserved name "example" and the repositories under
// made-up owners; no figure in a row came from Jupiter, GitHub, the chain or any site.
// It also refuses a database whose index tables hold anything this script did not write: a token whose address is
// not one of its own, or values in gw_meta without its own mark (a reader has run there). It empties the three tables
// before writing, so it only ever empties its own rows. Running it again writes the same tokens afresh, aged from the
// moment it runs. It touches no other table.
//
// What it writes, about 240 listed coins, all launched on pump.fun as far as these rows say, and a few lookups:
//   about 35   strong signs: many wallets, an X profile and a chat, an old coin that still trades, a site of its own that
//              names it (a few of those link to code with a year of commits, which the report draws)
//   about 110  some signs: fewer wallets or a younger coin, with a thin site, one that turns readers away, or none
//   about 65   few signs: a single post for an X link, few wallets, hardly a trade, a site that is down (each kind of
//              failure once or more) or a social page named as the website
//   about 30   not read yet: only the list read, or the site too while its code still waits
//   3 lookups  a visitor asked for and Jupiter was not asked about yet (no name: found only by the whole address),
//              and 2 lookups already read, one the list names no launchpad for and one not on Jupiter's verified list. No lookup is in the list or its
//              counts: each is found by its whole address, and the script prints the addresses
// Every coin has a made-up price and market figures, and by its number n some have less, so each empty case can be seen:
//   n % 17 = 5     no price and no figure at all, as a row the older reader stored
//   n % 13 = 4     a price made 1 to 12 days ago (marked old, no change beside it)
//   n % 11 = 3     a fresh price with no change given; n % 7 = 2 no count of buys or no count of sells
//   launch         n % 10: 0 not read, 1 a read that failed, 2 and 3 the whole curve sold before the count could be made,
//                  the rest measured (some with no bundle and no sniper at all)
//   known wallets  n % 4: 0 none bought, 1 some did, 2 some did and the answer was cut, 3 not asked yet
//   the line       n % 9 = 0: no point, n % 9 = 1: 3 points, else 60 days (one a day, then hourly for the last 8)
// The score, the verdict and the 90 day count of every row are worked out by the real rules, grade() of
// lib/groundwork/score.ts, from the row's own facts, and written through the store's own mapping
// (lib/groundwork/rows.ts, scoreColumns): this file holds no copy of the arithmetic, so the counts above are what the
// rules make of the facts, and the script prints the real ones when it is done.
// A few tokens have long names and tickers (for the narrow screen), one has a name holding a word of the house list
// (read from apps/poomp/src/policy.ts when this runs, and not written in this file; the site must print that token as
// its shortened address), about 40 have a small made-up picture (a 96 px WebP drawn here with sharp), about 60 were
// tried and have none, and the rest were not tried yet.
// gw_meta: the mark of this script, the version of the scoring rules, when the verified list was last read, what was
// left of GitHub's hour (without a token of the reader's own), and a reader's lease that has run out, renewed
// 40 seconds before the script ran, as a reader that just stopped would leave it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import sharp from "sharp";
import { META_KEYS, jsonParam, leaseValue, scoreColumns } from "../lib/groundwork/rows";
import { META } from "../lib/groundwork/reader-loop";
import { LAUNCH_RULES_VERSION, type LaunchFacts } from "../lib/groundwork/launch-rules";
import { RULES_VERSION, grade } from "../lib/groundwork/score";
import { NO_FIGURES, PUMP_FUN, type Dev, type HistoryPoint, type Kols, type Market, type MarketFigures, type Site, type SiteError, type Verdict } from "../lib/groundwork/types";

const refuse = (why: string): never => {
  console.error(`seed-groundwork-demo: refused. ${why}`);
  process.exit(1);
};

const url = (process.env.DATABASE_URL ?? "").trim();
let host = "";
let rerouted = true;
try {
  const parsed = new URL(url);
  host = parsed.hostname;
  // pg lets a query parameter name the server (?host=, ?hostaddr=, or a socket folder), over the address's own host.
  // Any of them is refused, whatever it says: the host that was checked must be the host that is connected to.
  rerouted = [...parsed.searchParams.keys()].some((k) => ["host", "hostaddr", "socket", "service"].includes(k.toLowerCase()));
} catch {
  host = "";
}
if (rerouted || !["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) refuse("DATABASE_URL must point at this machine (127.0.0.1 or localhost). This script is for local checks only.");

// ---- made-up addresses ----------------------------------------------------------------------------------------------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = `1${out}`; }
  return out;
}
const hash = (text: string) => createHash("sha256").update(`bop groundwork demo: ${text}`).digest();
/** A 32 byte address that is nobody's: the hash of a label. */
const address = (label: string) => base58(hash(label));
/** Every address this script can ever have written: the counters it uses, and more, so a smaller or larger run of it still knows its own rows. */
const OWN_MAX = 1_000;
const ownAddresses = () => Array.from({ length: OWN_MAX }, (_, i) => [address(`token ${i}`), address(`lookup ${i}`)]).flat();

// ---- made-up figures, the same on every run -------------------------------------------------------------------------
/** A small generator of numbers from 0 up to 1, started from a label, so a token's facts do not change between runs. */
function dice(label: string): () => number {
  let a = hash(label).readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (roll: () => number, low: number, high: number) => low + Math.floor(roll() * (high - low + 1));
const inRange = (roll: () => number, [low, high]: [number, number]) => between(roll, low, high);
const pick = <T>(roll: () => number, list: readonly T[]): T => list[Math.floor(roll() * list.length)];

const WEEK_S = 604_800;
const DAY_MS = 86_400_000;
/** The shapes a year of commits takes here. Each gives the count of week `i` of 52 (0 is the oldest) at a size from 1 up. */
const SHAPES = {
  steady: (i: number, size: number, roll: () => number) => Math.max(0, Math.round(size * (0.7 + roll() * 0.6))),
  growing: (i: number, size: number, roll: () => number) => Math.round(size * (0.15 + (i / 51) * 1.4) * (0.8 + roll() * 0.4)),
  bursty: (i: number, size: number, roll: () => number) => (roll() < 0.3 ? Math.round(size * (1.5 + roll() * 3)) : roll() < 0.5 ? 1 : 0),
  sawtooth: (i: number, size: number, roll: () => number) => Math.round(size * ((i % 6) / 5) * (0.8 + roll() * 0.4)),
  stopped: (i: number, size: number, roll: () => number) => (i < 30 ? Math.round(size * (0.6 + roll() * 0.8)) : 0),
  sparse: (i: number, size: number, roll: () => number) => (roll() < 0.18 ? between(roll, 1, Math.max(1, size)) : 0),
  late: (i: number, size: number, roll: () => number) => (i < 40 ? 0 : Math.round(size * (0.6 + roll() * 0.8))),
} as const;
type Shape = keyof typeof SHAPES;

// ---- the facts of one token -----------------------------------------------------------------------------------------
type Kind = "active" | "some" | "thin" | "scanning";
type Made = {
  mint: string; source: "list" | "lookup"; priority: number; market: Market | null; site: Site | null; dev: Dev | null;
  marketAt: Date | null; siteAt: Date | null; devAt: Date | null; picture: "made" | "none" | "untried";
};
const LICENCES = ["MIT", "Apache-2.0", "GPL-3.0", "BSD-3-Clause"];
const SITE_ERRORS: SiteError[] = ["timeout", "unreachable", "refused", "tls", "blocked", "too-large", "not-html", "http"];

function makeToken(n: number, kind: Kind, now: number, name: string, symbol: string): Made {
  const roll = dice(`facts ${n}`);
  const mint = address(`token ${n}`);
  const domain = `sample-${n}.example`;
  const owner = `sample-owner-${n}-not-real`;
  const repoUrl = `https://github.com/${owner}/sample-repo`;
  const weekStart = Math.floor(now / 1000 / WEEK_S) * WEEK_S;
  const ago = (ms: number) => new Date(now - ms);
  const born = inRange(roll, kind === "active" ? [200, 700] : kind === "thin" ? [3, 160] : [40, 500]);
  const graduated = ago(born * DAY_MS);
  const handle = `sample_${n}_not`;
  const market: Market = {
    symbol, name, icon: `https://pictures.example/sample-${n}.png`, website: `https://${domain}`, twitter: `https://x.com/${handle}`, verified: true,
    holders: inRange(roll, kind === "active" ? [3_000, 60_000] : kind === "thin" ? [90, 1_400] : [400, 9_000]),
    firstPoolAt: new Date(graduated.getTime() - between(roll, 1, 200) * 3_600_000).toISOString(), graduatedAt: graduated.toISOString(), mintDisabled: true, freezeDisabled: true,
    topHoldersPct: Math.round((kind === "active" ? 9 + roll() * 20 : 14 + roll() * 38) * 10) / 10, launchpad: PUMP_FUN,
    telegram: roll() < (kind === "active" ? 0.85 : 0.35) ? `https://t.me/${handle}` : null, discord: roll() < 0.1 ? `https://discord.gg/${handle.replaceAll("_", "-")}` : null,
    traders24h: roll() < 0.95 ? inRange(roll, kind === "active" ? [50, 900] : kind === "thin" ? [0, 16] : [4, 120]) : null,
    creatorCoins: pick(roll, kind === "active" ? [1, 1, 2, 3, 8] : [1, 2, 6, 41, 980, 12_400, null]), creatorPct: roll() < 0.4 ? Math.round(roll() * (kind === "active" ? 3 : 14) * 100) / 100 : null,
    ...NO_FIGURES,
  };
  Object.assign(market, makeFigures(n, kind, now));
  // Jupiter gives no share for a creator who holds none, which reads as 0; no creator named (every tenth coin) is null.
  if (market.creatorPct === null && n % 10 !== 6) market.creatorPct = 0;
  const fullSite = (code: boolean): Site => ({ url: `https://${domain}`, ok: true, status: 200, textLen: between(roll, 1_600, 9_000), githubLinks: code ? [repoUrl] : [], docsLink: roll() < 0.8 ? `https://docs.${domain}` : null, mentionsMint: roll() < 0.8, error: null });
  const thinSite = (code: boolean): Site => ({ url: roll() < 0.85 ? `https://${domain}` : `http://${domain}`, ok: true, status: 200, textLen: between(roll, 0, 1_200), githubLinks: code ? [repoUrl] : [], docsLink: null, mentionsMint: roll() < 0.3, error: null });
  const awaySite = (): Site => ({ url: `https://${domain}`, ok: false, status: pick(roll, [401, 403, 429]), textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false, error: "http" });
  const downSite = (): Site => {
    const error = SITE_ERRORS[n % SITE_ERRORS.length];
    return { url: `https://${domain}`, ok: false, status: error === "http" ? pick(roll, [404, 500]) : null, textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false, error };
  };
  const repo = (shape: Shape, size: number, confirmed: boolean): Dev => {
    const weeks = Array.from({ length: 52 }, (_, i): [number, number] => [weekStart - (51 - i) * WEEK_S, SHAPES[shape](i, size, roll)]);
    // the newest push is in the newest week that has a commit, or long ago when the year has none
    const newest = weeks.findLast((w) => w[1] > 0);
    const pushed = newest ? Math.min(now - between(roll, 1, 140) * 3_600_000, (newest[0] + WEEK_S) * 1000 - between(roll, 1, 100) * 3_600_000) : now - between(roll, 380, 900) * DAY_MS;
    return {
      repo: `${owner}/sample-repo`, url: repoUrl, source: "website", fork: false, license: pick(roll, LICENCES), createdAt: ago(born * DAY_MS).toISOString(), pushedAt: new Date(pushed).toISOString(),
      stars: between(roll, 0, 90), weeks, repos: [`${owner}/sample-repo`], homepage: confirmed ? `https://${domain}` : null, confirmed,
    };
  };

  const made: Made = { mint, source: "list", priority: 0, market, site: null, dev: null, marketAt: ago(between(roll, 1, 25) * 60_000), siteAt: null, devAt: null, picture: "untried" };
  const read = (s: Site | null, d: Dev | null = null) => {
    made.site = s; made.dev = d;
    made.siteAt = ago(between(roll, 1, 22) * 3_600_000); made.devAt = ago(between(roll, 1, 22) * 3_600_000);
  };
  if (kind === "active") {
    if (n % 3 === 0) read(fullSite(true), repo(pick(roll, ["steady", "growing", "bursty", "sawtooth", "stopped"] as const), between(roll, 1, 9), roll() < 0.6));
    else read(fullSite(false));
  } else if (kind === "some") {
    const variant = n % 5;
    if (variant === 3) market.website = null;
    if (variant === 4) market.twitter = `https://x.com/i/communities/${19_000_000 + n}`;
    if (variant === 0) read(thinSite(true), roll() < 0.5 ? repo(pick(roll, ["sparse", "late"] as const), 2, false) : null);
    else read(variant === 1 ? thinSite(false) : variant === 2 ? awaySite() : variant === 3 ? null : fullSite(false));
  } else if (kind === "thin") {
    const variant = n % 3;
    market.twitter = pick(roll, [null, `https://x.com/${handle}/status/${1_900_000 + n}`, `https://x.com/search?q=${symbol}`]);
    if (variant === 1) market.website = `https://www.tiktok.com/@${handle}`;
    if (variant === 2) market.website = null;
    read(variant === 0 ? downSite() : null);
  } else if (n % 2 === 0) {
    made.site = fullSite(true); made.siteAt = ago(between(roll, 1, 30) * 60_000);
  }
  made.picture = n % 6 === 0 ? "made" : n % 4 === 1 ? "none" : "untried";
  if (made.picture !== "made" && roll() < 0.3) market.icon = null;
  return made;
}

// ---- beside the score: the figures, the launch, the known wallets and the line, none of which the score reads -------------
const HOUR_MS = 3_600_000;
const round = (v: number, places: number) => Number(v.toFixed(places));
/** From a dice of its own, so the facts above, and with them the verdicts, stay what they were. */
function makeFigures(n: number, kind: Kind, now: number): MarketFigures {
  if (n % 17 === 5) return NO_FIGURES;
  const roll = dice(`figures ${n}`);
  // pump.fun coins have a billion pieces, a little less where some were burned
  const cap = Math.exp(Math.log(kind === "active" ? 400_000 : 4_000) + roll() * Math.log(kind === "active" ? 120 : 200));
  const old = n % 13 === 4;
  const moved = (most: number) => round((roll() ** 2) * most * (roll() < 0.5 ? -1 : 1), 4);
  const trades = old ? 0 : inRange(roll, kind === "active" ? [120, 6_000] : [1, 160]);
  const buys = Math.round(trades * (0.35 + roll() * 0.3));
  const quiet = old || n % 11 === 3;
  return {
    priceUsd: Number((cap / (1e9 - Math.floor(roll() * 6e7))).toPrecision(12)), priceAt: new Date(now - (old ? between(roll, 26, 290) * HOUR_MS : Math.floor(roll() ** 3 * 20 * HOUR_MS))).toISOString(), marketCapUsd: round(cap, 2),
    change1h: quiet || roll() < 0.5 ? null : moved(9), change24h: quiet ? null : n % 19 === 0 ? 0 : n % 23 === 0 ? 640.5 : moved(60), holderChange24h: roll() < 0.15 ? null : moved(3),
    buys24h: old || n % 7 === 2 ? null : buys, sells24h: old || n % 14 === 2 ? null : trades - buys, liquidityUsd: round(cap * (0.03 + roll() * 0.15), 2),
  };
}
function makeLaunch(n: number, bornAt: string | null, now: number): LaunchFacts | null {
  const roll = dice(`launch ${n}`);
  const readAt = new Date(now - between(roll, 1, 40) * HOUR_MS).toISOString();
  const rules = LAUNCH_RULES_VERSION;
  if (n % 10 === 0) return null;
  if (n % 10 === 1) return { state: "failed", rules, reason: pick(roll, ["no-creation", "incomplete", "too-busy"] as const), readAt };
  const head = { rules, createdAt: bornAt ?? readAt, slot: 400_000_000 + n * 1_000, creatorBuyPct: roll() < 0.2 ? 0 : round(roll() * 12, 2) };
  if (n % 10 < 4) return { state: "wholeCurve", ...head, soldOutAfter: between(roll, 0, 9), readAt };
  const bundled = roll() < 0.4 ? 0 : between(roll, 1, 14);
  const snipers = roll() < 0.3 ? 0 : between(roll, 1, 22);
  return { state: "measured", ...head, bundled: { wallets: bundled, pct: round(bundled * roll() * 2.4, 2), together: bundled === 0 ? 0 : between(roll, 0, Math.min(3, bundled)) }, snipers: { wallets: snipers, pct: round(snipers * roll() * 1.3, 2) }, readAt };
}
function makeKols(n: number, now: number): Kols | null {
  if (n % 4 === 3) return null;
  const roll = dice(`kols ${n}`);
  const readAt = new Date(now - between(roll, 1, 200) * HOUR_MS);
  const buyers = n % 4 === 0 ? 0 : between(roll, 1, n % 4 === 2 ? 60 : 9);
  return { buyers, newestAt: buyers === 0 ? null : new Date(readAt.getTime() - between(roll, 1, 900) * HOUR_MS).toISOString(), truncated: n % 4 === 2, readAt: readAt.toISOString() };
}
/** The points as the reader leaves them: the first of each older day, then every hour, a few hours missing, walked back from the price and the holders of now. */
function makePoints(n: number, market: Market, now: number): HistoryPoint[] {
  if (n % 9 === 0) return [];
  const roll = dice(`points ${n}`);
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const firstWhole = Math.floor((now - 8 * DAY_MS) / DAY_MS) * DAY_MS;
  const times = n % 9 === 1 ? [0, 1, 2].map((h) => hour - h * HOUR_MS) : [
    ...Array.from({ length: Math.floor((hour - firstWhole) / HOUR_MS) + 1 }, (_, h) => hour - h * HOUR_MS).filter((_, h) => h === 0 || h % 31 !== 7),
    ...Array.from({ length: 52 }, (_, d) => firstWhole - (d + 1) * DAY_MS),
  ];
  let [price, holders] = [market.priceUsd, market.holders];
  // as the reader has it: no price in a reading made more than a day after the price
  const stale = market.priceAt === null ? Infinity : Date.parse(market.priceAt) + DAY_MS;
  return times.map((t) => {
    const point = { at: new Date(t).toISOString(), priceUsd: price === null || t > stale ? null : Number(price.toPrecision(7)), holders: holders === null ? null : Math.round(holders) };
    const step = t > firstWhole ? 0.02 : 0.11;
    if (price !== null) price *= Math.exp((roll() - 0.49) * 2 * step);
    if (holders !== null) holders *= 1 - (roll() - 0.3) * step * 0.05;
    return point;
  }).reverse();
}

/** A small made-up picture: a plain square with a circle on it, as a 96 px still WebP, like the reader's own copies. */
async function pictureOf(n: number): Promise<Buffer> {
  const roll = dice(`picture ${n}`);
  const hue = () => `hsl(${between(roll, 0, 359)} ${between(roll, 45, 80)}% ${between(roll, 40, 70)}%)`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="${hue()}"/><circle cx="${between(roll, 30, 66)}" cy="${between(roll, 30, 66)}" r="${between(roll, 14, 30)}" fill="${hue()}"/></svg>`;
  return sharp(Buffer.from(svg)).resize(96, 96).webp({ quality: 80 }).toBuffer();
}

async function main() {
  // ---- one word of the house list, read at run time -----------------------------------------------------------------
  const policy = readFileSync(path.join(__dirname, "..", "..", "poomp", "src", "policy.ts"), "utf8");
  const stems = /const SLUR_STEMS = \[([^\]]*)\]/.exec(policy);
  const houseWord = stems ? /"([^"]+)"/.exec(stems[1])?.[1] : null;
  if (!houseWord) refuse("apps/poomp/src/policy.ts no longer lists SLUR_STEMS, so the token whose name must not be printed cannot be made.");

  const now = Date.now();
  const plan: [Kind, number][] = [["active", 35], ["some", 110], ["thin", 65], ["scanning", 30]];
  const kinds = plan.flatMap(([kind, count]) => new Array<Kind>(count).fill(kind));
  // the kinds are dealt out in a fixed scattered order, so a token's number says nothing about its verdict
  const order = kinds.map((kind, i) => ({ kind, at: hash(`order ${i}`).readUInt32LE(0) })).sort((a, b) => a.at - b.at).map((k) => k.kind);
  // two of them become the read lookups further down, so those two are read through
  for (const i of [10, 20]) if (order[i] === "scanning") { const j = order.findIndex((kind, k) => kind !== "scanning" && k !== 10 && k !== 20); [order[i], order[j]] = [order[j], order[i]]; }
  const tokens = order.map((kind, i) => {
    const n = i + 1;
    const name = n === 7 ? `sample ${houseWord} token` : n % 41 === 0 ? `sample token with a long name that keeps going ${n}` : n % 29 === 0 ? `Sample Token Number ${n} Of The Demo` : `sample token ${n}`;
    const symbol = n % 41 === 0 ? `SMPLONGTICK${n}` : `SMP${n}`;
    return makeToken(n, kind, now, name, symbol);
  });
  // The reader ranks the listed tokens into `priority`, larger first. Here the rank is a made-up scattered order.
  const ranked = tokens.map((t, i) => ({ t, at: hash(`rank ${i}`).readUInt32LE(0) })).sort((a, b) => a.at - b.at);
  ranked.forEach(({ t }, i) => { t.priority = ranked.length - i; });
  // Two lookups a visitor asked for that were read since (their priority went back to 0), and three that still wait.
  tokens[10].source = "lookup"; tokens[10].priority = 0;
  tokens[20].source = "lookup"; tokens[20].priority = 0;
  // The list names no launchpad for the first, and the second is not on Jupiter's verified list, which their reports say.
  tokens[10].market!.launchpad = null;
  tokens[20].market!.verified = false;
  const waiting = [0, 1, 2].map((i) => address(`lookup ${i}`));

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query("SELECT to_regclass('public.gw_tokens') IS NOT NULL AND to_regclass('public.gw_meta') IS NOT NULL AND to_regclass('public.gw_points') IS NOT NULL AS ok");
    if (!exists.rows[0].ok) refuse("this database has no gw_tokens, gw_meta and gw_points tables. Apply packages/db/migrations/0010_groundwork.sql and 0011_groundwork_market.sql first (node migrate.ts in packages/db).");
    const foreign = await client.query("SELECT count(*)::int AS n FROM gw_tokens WHERE NOT (mint = ANY($1::text[]))", [ownAddresses()]);
    if (foreign.rows[0].n > 0) refuse(`gw_tokens holds ${foreign.rows[0].n} token(s) this script did not write. It only ever empties its own rows.`);
    const meta = await client.query("SELECT count(*)::int AS n, (count(*) FILTER (WHERE key = $1))::int AS marked FROM gw_meta", [META_KEYS.seed]);
    const strays = await client.query("SELECT count(*)::int AS n FROM gw_points WHERE NOT (mint = ANY($1::text[]))", [ownAddresses()]);
    if (strays.rows[0].n > 0) refuse(`gw_points holds ${strays.rows[0].n} point(s) this script did not write. It only ever empties its own rows.`);
    if (meta.rows[0].n > 0 && meta.rows[0].marked === 0) refuse("gw_meta holds values and none is this script's mark: a reader has run against this database. It only ever empties its own rows.");

    const tally: Record<Verdict, number> = { active: 0, some: 0, thin: 0, scanning: 0 };
    let pictures = 0;
    let points = 0;
    await client.query("BEGIN");
    await client.query("DELETE FROM gw_tokens");
    await client.query("DELETE FROM gw_meta");
    await client.query("DELETE FROM gw_points");
    for (const [i, t] of tokens.entries()) {
      // The real rules, on the row's own facts, as the reader runs them after every saved fact.
      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      const grades = grade({ market: t.market, site: t.site, dev: t.dev, siteAt: iso(t.siteAt), devAt: iso(t.devAt) }, now);
      const c = scoreColumns(grades, t.dev);
      tally[c.verdict] += 1;
      const icon = t.picture === "made" ? await pictureOf(i + 1) : null;
      if (icon) pictures += 1;
      const launch = makeLaunch(i + 1, t.market?.firstPoolAt ?? null, now);
      const kols = makeKols(i + 1, now);
      await client.query(
        `INSERT INTO gw_tokens (mint, symbol, name, source, priority, score, verdict, commits90, pushed_at, confirmed, weeks,
                                market, site, dev, market_at, site_at, dev_at, scored_at, icon, icon_at, added_at, asked_at, launch, launch_at, kols, kols_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::int[], $12::jsonb, $13::jsonb, $14::jsonb, $15, $16, $17, $18, $19, $20, $21, $22, $23::jsonb, $24, $25::jsonb, $26)`,
        [t.mint, t.market?.symbol ?? "", t.market?.name ?? "", t.source, t.priority, c.score, c.verdict, c.commits90, c.pushedAt, c.confirmed, c.weeks,
          jsonParam(t.market), jsonParam(t.site), jsonParam(t.dev), t.marketAt, t.siteAt, t.devAt, new Date(now - 30_000), icon,
          t.picture === "untried" ? null : new Date(now - (i % 20) * DAY_MS), new Date(now - (40 + (i % 9)) * DAY_MS), t.source === "lookup" ? new Date(now - 2 * DAY_MS) : null,
          jsonParam(launch), launch?.readAt ?? null, jsonParam(kols), kols?.readAt ?? null],
      );
      // The reader makes points for listed coins alone.
      const line = t.market && t.source === "list" ? makePoints(i + 1, t.market, now) : [];
      points += line.length;
      if (line.length > 0) await client.query("INSERT INTO gw_points (at, price_usd, holders, mint) SELECT u.at, u.price, u.holders, $4 FROM unnest($1::timestamptz[], $2::real[], $3::int[]) AS u(at, price, holders)", [line.map((p) => p.at), line.map((p) => p.priceUsd), line.map((p) => p.holders), t.mint]);
    }
    for (const [i, mint] of waiting.entries()) {
      // 1,000,000 is the store's LOOKUP_PRIORITY (lib/groundwork/store.ts, which is server-only and cannot be loaded here).
      await client.query("INSERT INTO gw_tokens (mint, source, priority, added_at, asked_at) VALUES ($1, 'lookup', 1000000, $2, $2)", [mint, new Date(now - (3 - i) * 60_000)]);
    }
    const seen = new Date(now - 40_000);
    for (const [key, value, at] of [
      [META_KEYS.seed, `seed-groundwork-demo ${tokens.length}`, new Date(now)],
      [META_KEYS.rules, String(RULES_VERSION), seen],
      [META.market, new Date(now - 6 * 60_000).toISOString(), seen],
      [META.github, JSON.stringify({ remaining: 41, resetAt: now + 25 * 60_000, token: false }), seen],
      [META_KEYS.lease, leaseValue("seed-demo", now - 1), seen],
    ] as const) await client.query("INSERT INTO gw_meta (key, value, updated_at) VALUES ($1, $2, $3)", [key, value, at]);
    await client.query("COMMIT");
    console.log(`seed-groundwork-demo: wrote ${tokens.length} sample tokens and ${waiting.length} waiting lookups to the database on ${host}.`);
    console.log(`  as the rules grade them: ${tally.active} strong signs, ${tally.some} some signs, ${tally.thin} few signs, ${tally.scanning} not read yet.`);
    console.log(`  read lookups, found by address only: ${tokens[10].mint} (the list names no launchpad) and ${tokens[20].mint} (not on the verified list).`);
    console.log(`  ${pictures} with a picture, and ${points} points for the lines. Nothing in these rows is real.`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("seed-groundwork-demo: failed.", error instanceof Error ? error.message : error);
  process.exit(1);
});
