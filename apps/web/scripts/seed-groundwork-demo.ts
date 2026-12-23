// FOR LOCAL CHECKS ONLY. Fills the builder index's tables (packages/db/migrations/0010_groundwork.sql) with plainly
// synthetic rows, so the index's list and a token's report can be looked at in a browser on this machine.
//
//   DATABASE_URL=postgres://bop@127.0.0.1:54329/postgres npx tsx scripts/seed-groundwork-demo.ts
//
// It refuses to run unless DATABASE_URL points at this machine (127.0.0.1, localhost or [::1]). It reads no chain and
// asks no outside service anything, and nothing in it is real: the tokens are called "sample token 1" and so on, their
// tickers are SMP and a number, and every address is made here from a counter (a hash, written in base58), so none of
// them is anybody's token or wallet. The websites are on the reserved name "example" and the repositories under
// made-up owners; no figure in a row came from Jupiter, CoinGecko, GitHub or any site.
// It also refuses a database whose index tables hold anything this script did not write: a token whose address is
// not one of its own, or values in gw_meta without its own mark (a reader has run there). It empties both tables
// before writing, so it only ever empties its own rows. Running it again writes the same tokens afresh, aged from the
// moment it runs. It touches no other table.
//
// What it writes, about 240 listed tokens and a few lookups:
//   about 30   actively built: a confirmed, original repository with steady, growing or bursty weeks of commits
//   about 50   some activity: a repository with fewer commits, or one its site does not confirm
//   about 60   little activity: a history that faded or stopped, a copy (fork), or no commit in 90 days
//   about 70   no public code found: with a full site, a thin one, one that turns readers away, one that is down
//              (each kind of failure once or more), or no site at all
//   about 30   not read yet: only the list read, or the links too, or the site too
//   3 lookups  a visitor asked for and Jupiter was not asked about yet (no name: found only by the whole address),
//              and 2 lookups already read, one on Jupiter's verified list and one not. No lookup is in the list or its
//              counts: each is found by its whole address, and the script prints the addresses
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
import { RULES_VERSION, grade } from "../lib/groundwork/score";
import type { Dev, Links, Market, Site, SiteError, Verdict } from "../lib/groundwork/types";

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
const pick = <T>(roll: () => number, list: readonly T[]): T => list[Math.floor(roll() * list.length)];

const WEEK_S = 604_800;
const DAY_MS = 86_400_000;
/** The shapes a year of commits takes here. Each gives the count of week `i` of 52 (0 is the oldest) at a size from 1 up. */
const SHAPES = {
  steady: (i: number, size: number, roll: () => number) => Math.max(0, Math.round(size * (0.7 + roll() * 0.6))),
  growing: (i: number, size: number, roll: () => number) => Math.round(size * (0.15 + (i / 51) * 1.4) * (0.8 + roll() * 0.4)),
  bursty: (i: number, size: number, roll: () => number) => (roll() < 0.3 ? Math.round(size * (1.5 + roll() * 3)) : roll() < 0.5 ? 1 : 0),
  sawtooth: (i: number, size: number, roll: () => number) => Math.round(size * ((i % 6) / 5) * (0.8 + roll() * 0.4)),
  fading: (i: number, size: number, roll: () => number) => Math.max(0, Math.round(size * (1.6 - (i / 51) * 1.7) * (0.7 + roll() * 0.6))),
  stopped: (i: number, size: number, roll: () => number) => (i < 30 ? Math.round(size * (0.6 + roll() * 0.8)) : 0),
  sparse: (i: number, size: number, roll: () => number) => (roll() < 0.18 ? between(roll, 1, Math.max(1, size)) : 0),
  late: (i: number, size: number, roll: () => number) => (i < 40 ? 0 : Math.round(size * (0.6 + roll() * 0.8))),
} as const;
type Shape = keyof typeof SHAPES;

// ---- the facts of one token -----------------------------------------------------------------------------------------
type Kind = "active" | "some" | "thin" | "nocode" | "scanning";
type Made = {
  mint: string; source: "list" | "lookup"; priority: number; market: Market | null; links: Links | null; site: Site | null; dev: Dev | null;
  marketAt: Date | null; linksAt: Date | null; siteAt: Date | null; devAt: Date | null; picture: "made" | "none" | "untried";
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
  const settings = (good: boolean): Pick<Market, "mintDisabled" | "freezeDisabled" | "topHoldersPct"> => good
    ? { mintDisabled: true, freezeDisabled: roll() < 0.9, topHoldersPct: Math.round((6 + roll() * 30) * 10) / 10 }
    : { mintDisabled: pick(roll, [true, true, false, null]), freezeDisabled: pick(roll, [true, false, null]), topHoldersPct: pick(roll, [null, Math.round((15 + roll() * 70) * 10) / 10]) };
  const market: Market = {
    symbol, name, icon: `https://pictures.example/sample-${n}.png`, website: roll() < 0.9 ? `https://${domain}` : null, twitter: roll() < 0.6 ? `https://x.com/sample_${n}_not_real` : null,
    verified: true, holders: between(roll, 40, 90_000), firstPoolAt: ago(between(roll, 20, 900) * DAY_MS).toISOString(), ...settings(kind === "active" || roll() < 0.6),
  };
  const fullSite = (code: boolean): Site => ({ url: `https://${domain}`, ok: true, status: 200, textLen: between(roll, 1_600, 9_000), githubLinks: code ? [repoUrl] : [], docsLink: roll() < 0.8 ? `https://docs.${domain}` : null, mentionsMint: roll() < 0.8, error: null });
  const thinSite = (code: boolean): Site => ({ url: roll() < 0.85 ? `https://${domain}` : `http://${domain}`, ok: true, status: 200, textLen: between(roll, 0, 1_200), githubLinks: code ? [repoUrl] : [], docsLink: null, mentionsMint: roll() < 0.3, error: null });
  const awaySite = (): Site => ({ url: `https://${domain}`, ok: false, status: pick(roll, [401, 403, 429, 503]), textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false, error: "http" });
  const downSite = (): Site => {
    const error = SITE_ERRORS[n % SITE_ERRORS.length];
    return { url: `https://${domain}`, ok: false, status: error === "http" ? pick(roll, [404, 500]) : null, textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false, error };
  };
  const repo = (shape: Shape, size: number, o: { confirmed: boolean; fork?: boolean; source?: Dev["source"]; team: [number, number]; stars: [number, number]; ageDays: [number, number]; releases: [number, number]; licence: boolean; repos?: number }): Dev => {
    const weeks = Array.from({ length: 52 }, (_, i): [number, number] => [weekStart - (51 - i) * WEEK_S, SHAPES[shape](i, size, roll)]);
    // the newest push is in the newest week that has a commit, or long ago when the year has none
    const newest = weeks.findLast((w) => w[1] > 0);
    const pushed = newest ? Math.min(now - between(roll, 1, 140) * 3_600_000, (newest[0] + WEEK_S) * 1000 - between(roll, 1, 100) * 3_600_000) : now - between(roll, 380, 900) * DAY_MS;
    const count = o.repos ?? 1;
    return {
      repo: `${owner}/sample-repo`, url: repoUrl, source: o.source ?? "coingecko", fork: o.fork === true, license: o.licence ? pick(roll, LICENCES) : null,
      createdAt: ago(between(roll, o.ageDays[0], o.ageDays[1]) * DAY_MS).toISOString(), pushedAt: new Date(pushed).toISOString(), stars: between(roll, o.stars[0], o.stars[1]), weeks,
      contributors: roll() < 0.95 ? between(roll, o.team[0], o.team[1]) : null, releases12m: roll() < 0.95 ? between(roll, o.releases[0], o.releases[1]) : null,
      repos: Array.from({ length: count }, (_, i) => (i === 0 ? `${owner}/sample-repo` : `${owner}/sample-repo-${i + 1}`)), homepage: o.confirmed ? `https://${domain}` : null, confirmed: o.confirmed,
    };
  };
  const links = (code: boolean): Links => ({ cgId: roll() < 0.85 ? `sample-token-${n}` : null, cgRepos: code ? [repoUrl] : [], cgHomepage: roll() < 0.7 ? `https://${domain}` : null });

  const made: Made = { mint, source: "list", priority: 0, market, links: null, site: null, dev: null, marketAt: ago(between(roll, 1, 25) * 60_000), linksAt: null, siteAt: null, devAt: null, picture: "untried" };
  const read = (l: Links, s: Site | null, d: Dev | null) => {
    made.links = l; made.site = s; made.dev = d;
    made.linksAt = ago(between(roll, 1, 150) * 3_600_000); made.siteAt = ago(between(roll, 1, 22) * 3_600_000); made.devAt = ago(between(roll, 1, 22) * 3_600_000);
  };
  if (kind === "active") {
    const shape = pick(roll, ["steady", "steady", "growing", "bursty", "sawtooth"] as const);
    read(links(true), fullSite(true), repo(shape, between(roll, 4, 16), { confirmed: true, team: [6, 40], stars: [40, 2_400], ageDays: [400, 1_500], releases: [3, 12], licence: true, repos: roll() < 0.25 ? between(roll, 2, 3) : 1 }));
  } else if (kind === "some") {
    const variant = n % 3;
    if (variant === 0) read(links(true), thinSite(false), repo(pick(roll, ["steady", "growing", "sawtooth"] as const), between(roll, 2, 6), { confirmed: false, team: [3, 14], stars: [10, 400], ageDays: [200, 1_200], releases: [1, 6], licence: true }));
    else if (variant === 1) read(links(false), fullSite(true), repo(pick(roll, ["steady", "sparse", "late"] as const), 1, { confirmed: true, source: "website", team: [2, 8], stars: [5, 120], ageDays: [120, 900], releases: [0, 4], licence: roll() < 0.7 }));
    else read(links(true), fullSite(false), repo(pick(roll, ["fading", "bursty", "late"] as const), between(roll, 2, 6), { confirmed: roll() < 0.3, team: [2, 12], stars: [0, 200], ageDays: [100, 1_000], releases: [0, 5], licence: true }));
  } else if (kind === "thin") {
    const variant = n % 3;
    if (variant === 0) read(links(true), thinSite(false), repo("stopped", between(roll, 2, 9), { confirmed: roll() < 0.5, team: [1, 9], stars: [0, 300], ageDays: [400, 1_600], releases: [0, 3], licence: roll() < 0.6 }));
    else if (variant === 1) read(links(true), pick(roll, [thinSite(false), awaySite(), null]), repo(pick(roll, ["sparse", "fading"] as const), 1, { confirmed: false, fork: true, team: [1, 3], stars: [0, 8], ageDays: [30, 500], releases: [0, 0], licence: roll() < 0.4 }));
    else read(links(true), thinSite(roll() < 0.3), repo("stopped", 1, { confirmed: false, team: [1, 2], stars: [0, 5], ageDays: [300, 1_400], releases: [0, 1], licence: false }));
  } else if (kind === "nocode") {
    const variant = n % 5;
    read(links(false), variant === 0 ? fullSite(false) : variant === 1 ? thinSite(false) : variant === 2 ? awaySite() : variant === 3 ? downSite() : null, null);
    if (variant === 4) { market.website = null; made.links = { ...made.links!, cgHomepage: null }; }
  } else {
    const variant = n % 3;
    if (variant >= 1) { made.links = links(roll() < 0.5); made.linksAt = ago(between(roll, 1, 40) * 60_000); }
    if (variant === 2) { made.site = roll() < 0.7 ? fullSite(false) : null; made.siteAt = ago(between(roll, 1, 30) * 60_000); }
  }
  made.picture = n % 6 === 0 ? "made" : n % 4 === 1 ? "none" : "untried";
  if (made.picture !== "made" && roll() < 0.3) market.icon = null;
  return made;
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
  const plan: [Kind, number][] = [["active", 30], ["some", 50], ["thin", 60], ["nocode", 70], ["scanning", 30]];
  const kinds = plan.flatMap(([kind, count]) => new Array<Kind>(count).fill(kind));
  // the kinds are dealt out in a fixed scattered order, so a token's number says nothing about its verdict
  const order = kinds.map((kind, i) => ({ kind, at: hash(`order ${i}`).readUInt32LE(0) })).sort((a, b) => a.at - b.at).map((k) => k.kind);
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
  // The second of them is not on Jupiter's verified list, which its report says.
  tokens[20].market!.verified = false;
  const waiting = [0, 1, 2].map((i) => address(`lookup ${i}`));

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query("SELECT to_regclass('public.gw_tokens') IS NOT NULL AND to_regclass('public.gw_meta') IS NOT NULL AS ok");
    if (!exists.rows[0].ok) refuse("this database has no gw_tokens and gw_meta tables. Apply packages/db/migrations/0010_groundwork.sql first (node migrate.ts in packages/db).");
    const foreign = await client.query("SELECT count(*)::int AS n FROM gw_tokens WHERE NOT (mint = ANY($1::text[]))", [ownAddresses()]);
    if (foreign.rows[0].n > 0) refuse(`gw_tokens holds ${foreign.rows[0].n} token(s) this script did not write. It only ever empties its own rows.`);
    const meta = await client.query("SELECT count(*)::int AS n, (count(*) FILTER (WHERE key = $1))::int AS marked FROM gw_meta", [META_KEYS.seed]);
    if (meta.rows[0].n > 0 && meta.rows[0].marked === 0) refuse("gw_meta holds values and none is this script's mark: a reader has run against this database. It only ever empties its own rows.");

    const tally: Record<Verdict, number> = { active: 0, some: 0, thin: 0, nocode: 0, scanning: 0 };
    let pictures = 0;
    await client.query("BEGIN");
    await client.query("DELETE FROM gw_tokens");
    await client.query("DELETE FROM gw_meta");
    for (const [i, t] of tokens.entries()) {
      // The real rules, on the row's own facts, as the reader runs them after every saved fact.
      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      const grades = grade({ market: t.market, site: t.site, dev: t.dev, linksAt: iso(t.linksAt), siteAt: iso(t.siteAt), devAt: iso(t.devAt) }, now);
      const c = scoreColumns(grades, t.dev);
      tally[c.verdict] += 1;
      const icon = t.picture === "made" ? await pictureOf(i + 1) : null;
      if (icon) pictures += 1;
      await client.query(
        `INSERT INTO gw_tokens (mint, symbol, name, source, priority, score, verdict, commits90, pushed_at, confirmed, weeks, contributors,
                                market, links, site, dev, market_at, links_at, site_at, dev_at, scored_at, icon, icon_at, added_at, asked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::int[], $12, $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb, $17, $18, $19, $20, $21, $22, $23, $24, $25)`,
        [t.mint, t.market?.symbol ?? "", t.market?.name ?? "", t.source, t.priority, c.score, c.verdict, c.commits90, c.pushedAt, c.confirmed, c.weeks, c.contributors,
          jsonParam(t.market), jsonParam(t.links), jsonParam(t.site), jsonParam(t.dev), t.marketAt, t.linksAt, t.siteAt, t.devAt, new Date(now - 30_000), icon,
          t.picture === "untried" ? null : new Date(now - (i % 20) * DAY_MS), new Date(now - (40 + (i % 9)) * DAY_MS), t.source === "lookup" ? new Date(now - 2 * DAY_MS) : null],
      );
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
    console.log(`  as the rules grade them: ${tally.active} actively built, ${tally.some} some activity, ${tally.thin} little activity, ${tally.nocode} no public code found, ${tally.scanning} not read yet.`);
    console.log(`  read lookups, found by address only: ${tokens[10].mint} (on the verified list) and ${tokens[20].mint} (not on it).`);
    console.log(`  ${pictures} with a picture. Nothing in these rows is real.`);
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
