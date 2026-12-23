// Everything the builder index asks of the outside: Jupiter's verified token list, CoinGecko's links for a token,
// each project's own website, GitHub, and a token's picture. The background reader (lib/groundwork/reader.ts) calls
// these; no page ever does.
//
// Two kinds of address are asked, and they are kept apart. The three API hosts are fixed in this file
// (lite-api.jup.ag, api.coingecko.com, api.github.com) and are asked directly, each with a time limit and a size
// cap, and an answer that came from any other host is not read. Every address a stranger chose (a website, a
// picture) goes through lib/groundwork/guarded-fetch.ts and nothing else.
//
// Outside services are asked as a generic client: the User-Agent is `token-index-reader/0.1`, and no header, address
// or body carries this site's name, its address, a person's name or an email address. The optional GITHUB_TOKEN is
// sent to api.github.com only, as `Authorization: Bearer`, and is never logged: no error made here holds a header or
// a word of an answer's body, only the service's name and the status it gave.
//
// No price is kept: Jupiter's market figures are read for one thing, the `size` beside each row of the list, which
// orders the reading queue and is never stored or printed.
import "server-only";
import { isAddress } from "../base58";
import { cleanImage } from "../server/image";
import { USER_AGENT, guardedFetch } from "./guarded-fetch";
import type { Dev, Links, Market, Site } from "./types";

const MB = 1024 * 1024;
const WEEK = 7 * 24 * 60 * 60;
/** The longest address the index keeps. Longer ones are dropped, not cut, since a cut address is another address. */
const MAX_URL = 2048;
/** The store refuses a picture over 64 KB (migration 0010); a 96 px WebP is far smaller. */
const MAX_ICON_BYTES = 65_536;

export class RateLimited extends Error {}
export class Pending extends Error {}

// ---- the fixed API hosts ------------------------------------------------------------------------------------------

type ApiAnswer = { status: number; ok: boolean; headers: Headers; /** The parsed body of a 2xx answer; null for any other status or an empty body. */ json: unknown };

/** One GET to a fixed API host. The body is read off the stream under `maxBytes` and only for a success. */
async function api(what: string, url: string, headers: Record<string, string>, timeoutMs: number, maxBytes: number): Promise<ApiAnswer> {
  const host = new URL(url).host;
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json", "user-agent": USER_AGENT, ...headers }, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch {
    // The cause is dropped on purpose: a fetch error can quote the request.
    throw new Error(`${what}: no answer`);
  }
  if (res.url && new URL(res.url).host !== host) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${what}: answered from another host`);
  }
  if (!res.ok || res.status === 202 || res.status === 204 || !res.body) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, ok: res.ok, headers: res.headers, json: null };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RangeError("too large");
      }
      chunks.push(value);
    }
  } catch (error) {
    throw new Error(error instanceof RangeError ? `${what}: the answer is over the size limit` : `${what}: the answer broke off`);
  }
  try {
    return { status: res.status, ok: true, headers: res.headers, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch {
    throw new Error(`${what}: the answer is not JSON`);
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** A date a service gave, as an ISO string, or null when it is not a date. */
const isoOf = (v: unknown): string | null => {
  const at = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
/**
 * A stranger's word as it may be stored: control characters made into spaces and half of a surrogate pair dropped
 * (PostgreSQL refuses a NUL and a lone surrogate), trimmed, and cut to `max` whole characters.
 */
function word(v: unknown, max: number): string {
  const out: string[] = [];
  for (const ch of (str(v) ?? "").trim()) {
    const code = ch.codePointAt(0) as number;
    if (code >= 0xd800 && code <= 0xdfff) continue;
    out.push(code < 32 || code === 127 ? " " : ch);
    if (out.length >= max) break;
  }
  return out.join("").trim();
}

// ---- Jupiter: which tokens exist, and what the list says of each ---------------------------------------------------

/**
 * Tokenised stocks and commodities, stablecoins and staking tokens wrap another asset. They are not projects in the
 * sense this index reads, so the list leaves them out. Any of them can still be looked up by address.
 */
const NOT_PROJECTS = new Set(["stocks", "xstocks", "equities", "prestocks", "pre-ipo", "commodities", "ondo", "rwa", "stable", "lst"]);

function toMarket(t: Record<string, unknown>): Market {
  const audit = record(t.audit);
  const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
  const holders = num(t.holderCount);
  const top = num(audit.topHoldersPercentage);
  const icon = word(t.icon, MAX_URL + 1);
  return {
    symbol: word(t.symbol, 24),
    name: word(t.name, 80),
    icon: icon !== "" && icon.length <= MAX_URL ? icon : null,
    website: cleanUrl(str(t.website)),
    twitter: cleanUrl(str(t.twitter)),
    verified: t.isVerified === true,
    holders: holders !== null && holders >= 0 ? Math.floor(holders) : null,
    firstPoolAt: isoOf(record(t.firstPool).createdAt),
    // Jupiter omits the flag when an authority is still set, and then names the authority instead.
    mintDisabled: flag(audit.mintAuthorityDisabled) ?? (t.mintAuthority ? false : null),
    freezeDisabled: flag(audit.freezeAuthorityDisabled) ?? (t.freezeAuthority ? false : null),
    topHoldersPct: top !== null ? Math.min(100, Math.max(0, top)) : null,
  };
}

/**
 * Jupiter's verified list, without the tokens that wrap another asset. `size` is how large Jupiter says the token
 * is, used only to put larger tokens earlier in the reading queue: it is never stored and never printed.
 */
export async function jupiterVerified(): Promise<{ mint: string; market: Market; size: number }[]> {
  const res = await api("Jupiter verified list", "https://lite-api.jup.ag/tokens/v2/tag?query=verified", {}, 60_000, 16 * MB);
  if (!res.ok || !Array.isArray(res.json)) throw new Error(`Jupiter verified list: HTTP ${res.status}`);
  const rows: { mint: string; market: Market; size: number }[] = [];
  const seen = new Set<string>();
  for (const item of res.json) {
    const t = record(item);
    const mint = str(t.id) ?? "";
    if (!isAddress(mint) || seen.has(mint)) continue;
    if (list(t.tags).some((tag) => typeof tag === "string" && NOT_PROJECTS.has(tag))) continue;
    const market = toMarket(t);
    if (market.symbol === "") continue;
    seen.add(mint);
    rows.push({ mint, market, size: Math.max(0, num(t.mcap) ?? num(t.liquidity) ?? 0) });
  }
  return rows;
}

/** One token by its address, as Jupiter's search knows it. Null: Jupiter does not know the address. */
export async function jupiterOne(mint: string): Promise<Market | null> {
  if (!isAddress(mint)) return null;
  const res = await api("Jupiter search", `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`, {}, 20_000, 4 * MB);
  if (!res.ok) throw new Error(`Jupiter search: HTTP ${res.status}`);
  const found = list(res.json).map(record).find((t) => t.id === mint);
  return found ? toMarket(found) : null;
}

// ---- CoinGecko: where it says a token's code and site are -----------------------------------------------------------

export async function coingeckoLinks(mint: string): Promise<Links> {
  const none: Links = { cgId: null, cgRepos: [], cgHomepage: null };
  if (!isAddress(mint)) return none;
  const res = await api(
    "CoinGecko",
    `https://api.coingecko.com/api/v3/coins/solana/contract/${encodeURIComponent(mint)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false`,
    {}, 20_000, 4 * MB,
  );
  if (res.status === 429) throw new RateLimited("CoinGecko rate limit");
  if (res.status === 404) return none;
  if (!res.ok) throw new Error(`CoinGecko: HTTP ${res.status}`);
  const j = record(res.json);
  const links = record(j.links);
  const repos = list(record(links.repos_url).github).map((u) => cleanUrl(str(u))).filter((u): u is string => u !== null);
  return {
    cgId: word(j.id, 100) || null,
    cgRepos: repos.slice(0, 5),
    cgHomepage: cleanUrl(list(links.homepage).map(str).find(Boolean)),
  };
}

// ---- addresses ------------------------------------------------------------------------------------------------------

/** A link as it may be kept: http or https, no user name or password in it, not absurdly long. Else null. */
export function cleanUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username !== "" || url.password !== "") return null;
    const out = url.toString();
    return out.length <= MAX_URL ? out : null;
  } catch {
    return null;
  }
}

/** The last two labels of a host name: docs.jup.ag and jup.ag both give jup.ag. */
export function siteKey(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    return new URL(u).hostname.toLowerCase().split(".").slice(-2).join(".") || null;
  } catch {
    return null;
  }
}

/** GitHub's pages that are not an owner. */
const NOT_OWNERS = new Set(["sponsors", "features", "about", "login", "topics", "orgs"]);
/** One part of a GitHub path. `.` and `..` would walk the API's own paths, so they are never a name. */
const isGithubName = (s: string) => /^[A-Za-z0-9_.-]{1,100}$/.test(s) && s !== "." && s !== "..";

function parseGithub(u: string): { owner: string; repo: string | null } | null {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)(?:\/([A-Za-z0-9_.-]+))?/.exec(u);
  if (!m || !isGithubName(m[1])) return null;
  const repo = m[2] ? m[2].replace(/\.git$/, "") : null;
  return { owner: m[1], repo: repo !== null && isGithubName(repo) ? repo : null };
}

export function githubOwner(u: string): string | null {
  return parseGithub(u)?.owner.toLowerCase() ?? null;
}

// ---- the project's website ------------------------------------------------------------------------------------------

/** The most links read out of one page, and the longest one kept. */
const MAX_HREFS = 5000;

/** Characters of text outside tags and outside script, style, noscript and svg blocks, with runs of space counted once. One pass, so a hostile page cannot make it slow. */
function visibleLength(html: string): number {
  const parts: string[] = [];
  const hidden = /<(script|style|noscript|svg)(?=[\s/>])/iy;
  let i = 0;
  for (;;) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, lt));
    hidden.lastIndex = lt;
    const block = hidden.exec(html);
    if (block) {
      // An opening tag with no closing tag hides the rest of the page, as it does in a browser.
      const close = new RegExp(`</${block[1]}`, "gi");
      close.lastIndex = lt;
      if (!close.exec(html)) break;
      i = close.lastIndex;
    } else i = lt + 1;
    const gt = html.indexOf(">", i);
    if (gt < 0) break;
    i = gt + 1;
  }
  return parts.join(" ").replace(/\s+/g, " ").length;
}

/**
 * What the index takes from a page's source, read once without running anything: how much text it holds, the GitHub
 * owners and repositories it links to, a link to its documents, and whether it names the token's address. Exported
 * for test/groundwork-sources.test.ts; the reader uses readSite().
 */
export function parsePage(html: string, pageUrl: string, mint: string): Pick<Site, "textLen" | "githubLinks" | "docsLink" | "mentionsMint"> {
  const hrefs: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']([^"'#]{1,2048})["']/gi)) {
    hrefs.push(m[1]);
    if (hrefs.length >= MAX_HREFS) break;
  }
  const github = new Set<string>();
  for (const h of hrefs) {
    const p = parseGithub(h);
    if (!p || NOT_OWNERS.has(p.owner)) continue;
    github.add(p.repo ? `https://github.com/${p.owner}/${p.repo}` : `https://github.com/${p.owner}`);
  }
  let docsLink: string | null = null;
  for (const h of hrefs) {
    if (!/(^|\/\/)docs\.|\/docs(\/|$)|gitbook\.io|\/documentation|whitepaper/i.test(h)) continue;
    try {
      docsLink = cleanUrl(new URL(h, pageUrl).toString());
    } catch {
      docsLink = null;
    }
    if (docsLink) break;
  }
  return { textLen: visibleLength(html), githubLinks: [...github].slice(0, 5), docsLink, mentionsMint: mint !== "" && html.includes(mint) };
}

/** A project's own website, read once through the guarded fetch. A failure is a code, never the other side's words. */
export async function readSite(rawUrl: string, mint: string): Promise<Site> {
  const base: Site = { url: rawUrl, ok: false, status: null, textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false, error: null };
  const res = await guardedFetch(rawUrl, { want: "page" });
  if (!res.ok) return { ...base, status: res.status, error: res.error };
  return { ...base, ok: true, url: cleanUrl(res.url) ?? rawUrl, status: res.status, ...parsePage(res.body.toString("utf8"), res.url, mint) };
}

// ---- a token's picture ----------------------------------------------------------------------------------------------

/**
 * A token's picture from the address the list gives: fetched through the guarded fetch (http or https only, 2 MB),
 * the type read from its bytes, decoded and written out again by sharp. A 96 px still WebP, or null when there is no
 * usable picture (not a web address, no answer, not a PNG, JPEG, GIF or WebP, or it could not be decoded).
 */
export async function readIcon(rawUrl: string): Promise<Buffer | null> {
  const url = cleanUrl(rawUrl);
  if (!url) return null;
  const res = await guardedFetch(url, { want: "picture" });
  if (!res.ok) return null;
  try {
    const { thumb } = await cleanImage(res.body);
    return thumb.length <= MAX_ICON_BYTES ? thumb : null;
  } catch {
    return null;
  }
}

// ---- GitHub: the public code ----------------------------------------------------------------------------------------

/** What GitHub last said is left of the hour's requests (60 without a token, 5,000 with one), and when it starts over. */
export const githubBudget: { remaining: number; resetAt: number } = { remaining: 60, resetAt: 0 };

/** True when `calls` more requests fit in what is left, or the hour has started over since GitHub last said. */
export function githubReady(calls: number): boolean {
  return githubBudget.remaining >= calls || Date.now() > githubBudget.resetAt;
}

/** The token as a header value, only when it looks like one: a stray space or line break never reaches a header. */
function githubToken(): string | null {
  const token = process.env.GITHUB_TOKEN ?? "";
  return /^[A-Za-z0-9_.-]{8,255}$/.test(token) ? token : null;
}

async function gh(path: string): Promise<ApiAnswer> {
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  const token = githubToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await api("GitHub", `https://api.github.com${path}`, headers, 20_000, 8 * MB);
  const remaining = Number(res.headers.get("x-ratelimit-remaining") ?? Number.NaN);
  const reset = Number(res.headers.get("x-ratelimit-reset") ?? Number.NaN);
  if (Number.isFinite(remaining) && remaining >= 0) githubBudget.remaining = remaining;
  if (Number.isFinite(reset) && reset >= 0) githubBudget.resetAt = reset * 1000;
  if ((res.status === 403 || res.status === 429) && githubBudget.remaining === 0) throw new RateLimited("GitHub rate limit");
  return res;
}

type GhRepo = { full_name: string; fork: boolean; archived: boolean; homepage: string | null; license: string | null; created_at: string; pushed_at: string; stargazers_count: number };

/** One repository out of GitHub's answer, or null when it is not shaped like one. */
function toRepo(v: unknown): GhRepo | null {
  const r = record(v);
  const full = str(r.full_name) ?? "";
  const [owner, name, more] = full.split("/");
  const created = isoOf(r.created_at);
  const pushed = isoOf(r.pushed_at) ?? created;
  if (more !== undefined || !owner || !name || !isGithubName(owner) || !isGithubName(name) || !created || !pushed) return null;
  const spdx = str(record(r.license).spdx_id);
  return {
    full_name: full, fork: r.fork === true, archived: r.archived === true, homepage: str(r.homepage),
    license: spdx && spdx !== "NOASSERTION" && /^[A-Za-z0-9.+-]{1,40}$/.test(spdx) ? spdx : null,
    created_at: created, pushed_at: pushed, stargazers_count: Math.max(0, Math.floor(num(r.stargazers_count) ?? 0)),
  };
}

/**
 * The statuses with which GitHub says there is nothing public at an address: not found, gone, taken down. Any other
 * failure (a server error, a secondary rate limit) is not "no public code": the read is given up and tried again.
 */
const isGone = (status: number) => status === 404 || status === 410 || status === 451;

async function repoHistory(full: string) {
  const act = await gh(`/repos/${full}/stats/commit_activity`);
  if (act.status === 202) throw new Pending("GitHub is computing statistics");
  // Anything else that is not an answer is not "no commits": the read is given up, and tried again another time.
  if (!act.ok) throw new Error(`GitHub commit activity: HTTP ${act.status}`);
  const weeks: [number, number][] = [];
  for (const w of list(act.json).slice(-52)) {
    const week = num(record(w).week);
    const total = num(record(w).total);
    if (week !== null && total !== null) weeks.push([Math.floor(week), Math.max(0, Math.floor(total))]);
  }
  let contributors: number | null = null;
  const c = await gh(`/repos/${full}/contributors?per_page=1&anon=true`);
  if (c.ok) {
    const last = /[?&]page=(\d{1,7})>; rel="last"/.exec(c.headers.get("link") ?? "");
    contributors = last ? Number(last[1]) : list(c.json).length;
  }
  let releases12m: number | null = null;
  const rel = await gh(`/repos/${full}/releases?per_page=100`);
  if (rel.ok) {
    const cutoff = Date.now() - 365 * 864e5;
    releases12m = list(rel.json).map(record).filter((x) => x.draft !== true && typeof x.published_at === "string" && Date.parse(x.published_at) > cutoff).length;
  }
  return { weeks, contributors, releases12m };
}

/** Exactly 52 weeks, oldest first: the weeks GitHub gave, with weeks of no commits before them where it gave fewer (a repository with no commits gives none). */
function fiftyTwo(byWeek: Map<number, number>, nowSeconds: number): [number, number][] {
  const weeks = [...byWeek.entries()].sort((a, b) => a[0] - b[0]).slice(-52);
  // GitHub's weeks start on Sunday, 00:00 UTC. The epoch began on a Thursday, so its first Sunday is three days in.
  let first = weeks.length ? weeks[0][0] : Math.floor((nowSeconds - 3 * 86_400) / WEEK) * WEEK + 3 * 86_400 + WEEK;
  while (weeks.length < 52) weeks.unshift([(first -= WEEK), 0]);
  return weeks;
}

/**
 * Reads a project's public code. A link to one repository reads that repository. A link to an organisation reads its
 * most-starred repositories among those pushed to most recently (three with a GitHub token, one without, to stay
 * inside GitHub's hourly limit) and adds their histories together.
 *
 * Returns null when the address leads to no public repository (GitHub says not found, gone or taken down). Throws
 * Pending when GitHub is still computing weekly statistics (it answers 202 the first time a repository is asked
 * for), RateLimited when the hour is spent, and a plain Error when GitHub fails in any other way, so a failure of
 * GitHub's is never stored as "no public code".
 */
export async function readRepo(candidate: string, source: Dev["source"]): Promise<Omit<Dev, "confirmed"> | null> {
  const p = parseGithub(candidate);
  if (!p) return null;
  let picked: GhRepo[] = [];
  if (p.repo) {
    const r = await gh(`/repos/${p.owner}/${p.repo}`);
    if (!r.ok && !isGone(r.status)) throw new Error(`GitHub repository: HTTP ${r.status}`);
    const one = r.ok ? toRepo(r.json) : null;
    if (one) picked = [one];
  }
  if (!picked.length) {
    const r = await gh(`/users/${p.owner}/repos?sort=pushed&per_page=20&type=owner`);
    if (!r.ok && !isGone(r.status)) throw new Error(`GitHub repositories: HTTP ${r.status}`);
    if (!r.ok) return null;
    const repos = list(r.json).map(toRepo).filter((x): x is GhRepo => x !== null && !x.fork && !x.archived && !/deprecated/i.test(x.full_name));
    if (!repos.length) return null;
    picked = repos.sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, githubToken() ? 3 : 1);
  }

  const main = picked[0];
  const byWeek = new Map<number, number>();
  let contributors: number | null = null;
  let releases12m: number | null = null;
  for (const repo of picked) {
    const h = await repoHistory(repo.full_name);
    for (const [ts, n] of h.weeks) byWeek.set(ts, (byWeek.get(ts) ?? 0) + n);
    if (h.contributors !== null) contributors = Math.max(contributors ?? 0, h.contributors);
    if (h.releases12m !== null) releases12m = (releases12m ?? 0) + h.releases12m;
  }

  return {
    repo: main.full_name,
    // Built here from the checked name, so the address is GitHub's whatever the answer said.
    url: `https://github.com/${main.full_name}`,
    source,
    fork: main.fork,
    license: main.license,
    createdAt: picked.map((x) => x.created_at).sort()[0],
    pushedAt: picked.map((x) => x.pushed_at).sort().at(-1) as string,
    stars: Math.max(...picked.map((x) => x.stargazers_count)),
    weeks: fiftyTwo(byWeek, Math.floor(Date.now() / 1000)),
    contributors,
    releases12m,
    repos: picked.map((x) => x.full_name),
    homepage: cleanUrl(picked.map((x) => x.homepage).find(Boolean)),
  };
}
