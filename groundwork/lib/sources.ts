import type { Dev, Links, Market, Site } from "./types";

const UA = "groundwork-index/0.1";

async function getJson(url: string, headers: Record<string, string> = {}, timeoutMs = 20000) {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": UA, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  return res;
}

/* ---------- Jupiter: discovery, market data and token safety ---------- */

type JupToken = {
  id: string;
  name?: string;
  symbol?: string;
  icon?: string;
  website?: string;
  twitter?: string;
  holderCount?: number;
  liquidity?: number;
  mcap?: number;
  isVerified?: boolean;
  tags?: string[];
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  firstPool?: { createdAt?: string };
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number };
};

function toMarket(t: JupToken): Market {
  return {
    symbol: (t.symbol || "").trim().slice(0, 24),
    name: (t.name || "").trim().slice(0, 80),
    icon: t.icon || null,
    website: cleanUrl(t.website),
    twitter: cleanUrl(t.twitter),
    verified: !!t.isVerified,
    holders: num(t.holderCount),
    liquidity: num(t.liquidity),
    mcap: num(t.mcap),
    firstPoolAt: t.firstPool?.createdAt || null,
    // Jupiter omits the flag when an authority is still set, and then names the authority instead.
    mintDisabled: t.audit?.mintAuthorityDisabled ?? (t.mintAuthority ? false : null),
    freezeDisabled: t.audit?.freezeAuthorityDisabled ?? (t.freezeAuthority ? false : null),
    topHoldersPct: num(t.audit?.topHoldersPercentage),
  };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Tokenised stocks and commodities, stablecoins and staking tokens wrap another
 * asset. They are not projects in the sense this index grades, so the bulk
 * list leaves them out. Any of them can still be looked up by address.
 */
const NOT_PROJECTS = new Set(["stocks", "xstocks", "equities", "prestocks", "pre-ipo", "commodities", "ondo", "rwa", "stable", "lst"]);

export async function jupiterVerified(): Promise<{ mint: string; market: Market }[]> {
  const res = await getJson("https://lite-api.jup.ag/tokens/v2/tag?query=verified", {}, 60000);
  if (!res.ok) throw new Error(`Jupiter verified list: HTTP ${res.status}`);
  const list = (await res.json()) as JupToken[];
  return list
    .filter((t) => t.id && t.symbol && !(t.tags || []).some((g) => NOT_PROJECTS.has(g)))
    .map((t) => ({ mint: t.id, market: toMarket(t) }));
}

export async function jupiterOne(mint: string): Promise<Market | null> {
  const res = await getJson(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`);
  if (!res.ok) throw new Error(`Jupiter search: HTTP ${res.status}`);
  const list = (await res.json()) as JupToken[];
  const t = list.find((x) => x.id === mint);
  return t ? toMarket(t) : null;
}

/* ---------- CoinGecko: curated links to a token's code ---------- */

export class RateLimited extends Error {}

export async function coingeckoLinks(mint: string): Promise<Links> {
  const res = await getJson(
    `https://api.coingecko.com/api/v3/coins/solana/contract/${mint}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false`,
  );
  if (res.status === 429) throw new RateLimited("CoinGecko rate limit");
  if (res.status === 404) return { cgId: null, cgRepos: [], cgHomepage: null };
  if (!res.ok) throw new Error(`CoinGecko: HTTP ${res.status}`);
  const j = (await res.json()) as {
    id?: string;
    links?: { homepage?: string[]; repos_url?: { github?: string[] } };
  };
  return {
    cgId: j.id || null,
    cgRepos: (j.links?.repos_url?.github || []).filter(Boolean).slice(0, 5),
    cgHomepage: cleanUrl((j.links?.homepage || []).find(Boolean)),
  };
}

/* ---------- The project's website ---------- */

export function cleanUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Refuse to fetch addresses that point at this machine or a private network. */
function isPublicHost(host: string) {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return false;
    if (a === 169 && b === 254) return false;
  }
  if (h.includes(":")) return false;
  return true;
}

export async function readSite(rawUrl: string, mint: string): Promise<Site> {
  const base: Site = {
    url: rawUrl,
    ok: false,
    status: null,
    title: null,
    textLen: 0,
    githubLinks: [],
    docsLink: null,
    mentionsMint: false,
    error: null,
  };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ...base, error: "The listed address is not a valid link" };
  }
  if (!isPublicHost(url.hostname)) return { ...base, error: "The listed address is not a public website" };
  try {
    const res = await fetch(url, {
      headers: { "user-agent": `Mozilla/5.0 (compatible; ${UA})`, accept: "text/html,*/*" },
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
      cache: "no-store",
    });
    base.status = res.status;
    if (!res.ok) return { ...base, error: `The site answered with error ${res.status}` };
    const html = (await res.text()).slice(0, 1_500_000);
    const title = /<title[^>]*>([^<]{1,200})/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim() || null;
    const text = html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    const hrefs = [...html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((m) => m[1]);
    const github = new Set<string>();
    for (const h of hrefs) {
      const m = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)(?:\/([A-Za-z0-9_.-]+))?/.exec(h);
      if (!m) continue;
      if (["sponsors", "features", "about", "login", "topics", "orgs"].includes(m[1])) continue;
      github.add(m[2] ? `https://github.com/${m[1]}/${m[2].replace(/\.git$/, "")}` : `https://github.com/${m[1]}`);
    }
    let docs: string | null = null;
    for (const h of hrefs) {
      if (/(^|\/\/)docs\.|\/docs(\/|$)|gitbook\.io|\/documentation|whitepaper/i.test(h)) {
        try {
          docs = new URL(h, res.url).toString();
          break;
        } catch {}
      }
    }
    return {
      ...base,
      ok: true,
      url: res.url || rawUrl,
      title,
      textLen: text.length,
      githubLinks: [...github].slice(0, 5),
      docsLink: docs,
      mentionsMint: html.includes(mint),
    };
  } catch (e) {
    const msg = e instanceof Error && e.name === "TimeoutError" ? "The site did not answer within 10 seconds" : "The site could not be reached";
    return { ...base, error: msg };
  }
}

/* ---------- GitHub: development activity ---------- */

export const githubBudget = { remaining: 60, resetAt: 0 };

export class Pending extends Error {}

async function gh(path: string) {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await getJson(`https://api.github.com${path}`, headers);
  const rem = res.headers.get("x-ratelimit-remaining");
  const reset = res.headers.get("x-ratelimit-reset");
  if (rem !== null) githubBudget.remaining = Number(rem);
  if (reset !== null) githubBudget.resetAt = Number(reset) * 1000;
  if ((res.status === 403 || res.status === 429) && githubBudget.remaining === 0) throw new RateLimited("GitHub rate limit");
  return res;
}

export function githubReady(calls: number) {
  return githubBudget.remaining >= calls || Date.now() > githubBudget.resetAt;
}

function parseGithub(u: string): { owner: string; repo: string | null } | null {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)(?:\/([A-Za-z0-9_.-]+))?/.exec(u);
  return m ? { owner: m[1], repo: m[2] ? m[2].replace(/\.git$/, "") : null } : null;
}

type GhRepo = {
  full_name: string;
  html_url: string;
  fork: boolean;
  archived: boolean;
  homepage: string | null;
  license: { spdx_id?: string } | null;
  created_at: string;
  pushed_at: string;
  stargazers_count: number;
};

async function repoHistory(full: string) {
  const act = await gh(`/repos/${full}/stats/commit_activity`);
  if (act.status === 202) throw new Pending("GitHub is computing statistics");
  let weeks: [number, number][] = [];
  if (act.ok) {
    const a = (await act.json()) as { week: number; total: number }[];
    if (Array.isArray(a)) weeks = a.slice(-52).map((w) => [w.week, w.total]);
  }
  let contributors: number | null = null;
  const c = await gh(`/repos/${full}/contributors?per_page=1&anon=true`);
  if (c.ok) {
    const link = c.headers.get("link");
    const last = link && /[?&]page=(\d+)>; rel="last"/.exec(link);
    contributors = last ? Number(last[1]) : ((await c.json()) as unknown[]).length;
  }
  let releases12m: number | null = null;
  const rel = await gh(`/repos/${full}/releases?per_page=100`);
  if (rel.ok) {
    const cutoff = Date.now() - 365 * 864e5;
    releases12m = ((await rel.json()) as { published_at: string | null; draft: boolean }[]).filter(
      (x) => !x.draft && x.published_at && Date.parse(x.published_at) > cutoff,
    ).length;
  }
  return { weeks, contributors, releases12m };
}

/**
 * Reads a project's public code. A link to one repository reads that
 * repository. A link to an organisation reads its most-starred repositories
 * among those pushed to most recently (three with a GitHub token, one without,
 * to stay inside GitHub's hourly limit) and adds their histories together.
 *
 * Returns null when the address leads to no public repository. Throws Pending
 * when GitHub is still computing weekly statistics (it answers 202 the first
 * time a repository is asked for).
 */
export async function readRepo(candidate: string, source: Dev["source"]): Promise<Omit<Dev, "confirmed"> | null> {
  const p = parseGithub(candidate);
  if (!p) return null;
  let picked: GhRepo[] = [];
  if (p.repo) {
    const r = await gh(`/repos/${p.owner}/${p.repo}`);
    if (r.ok) picked = [(await r.json()) as GhRepo];
  }
  if (!picked.length) {
    const r = await gh(`/users/${p.owner}/repos?sort=pushed&per_page=20&type=owner`);
    if (!r.ok) return null;
    const list = ((await r.json()) as GhRepo[]).filter((x) => !x.fork && !x.archived && !/deprecated/i.test(x.full_name));
    if (!list.length) return null;
    picked = list.sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, process.env.GITHUB_TOKEN ? 3 : 1);
  }

  const main = picked[0];
  const byWeek = new Map<number, number>();
  let contributors: number | null = null;
  let releases12m: number | null = null;
  for (const repo of picked) {
    const h = await repoHistory(repo.full_name);
    for (const [ts, n] of h.weeks) byWeek.set(ts, (byWeek.get(ts) || 0) + n);
    if (h.contributors !== null) contributors = Math.max(contributors ?? 0, h.contributors);
    if (h.releases12m !== null) releases12m = (releases12m ?? 0) + h.releases12m;
  }
  const weeks = [...byWeek.entries()].sort((a, b) => a[0] - b[0]).slice(-52) as [number, number][];

  return {
    repo: main.full_name,
    url: main.html_url,
    source,
    fork: main.fork,
    license: main.license?.spdx_id && main.license.spdx_id !== "NOASSERTION" ? main.license.spdx_id : null,
    createdAt: picked.map((x) => x.created_at).sort()[0],
    pushedAt: picked.map((x) => x.pushed_at).sort().at(-1)!,
    stars: Math.max(...picked.map((x) => x.stargazers_count)),
    weeks,
    contributors,
    releases12m,
    repos: picked.map((x) => x.full_name),
    homepage: cleanUrl(picked.map((x) => x.homepage).find(Boolean)),
  };
}

/** The last two labels of a host name: docs.jup.ag and jup.ag both give jup.ag. */
export function siteKey(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    return new URL(u).hostname.toLowerCase().split(".").slice(-2).join(".");
  } catch {
    return null;
  }
}

export function githubOwner(u: string): string | null {
  return parseGithub(u)?.owner.toLowerCase() ?? null;
}
