// The builder index's background reader: its rules, as small pure functions. When a job is due, the order tokens are
// read in, which repository link is tried, when a repository counts as confirmed, how long a failure waits and how
// often it may be logged. No database, no network, no clock of its own (every function takes `now`), and no imports
// but types, so test/groundwork-reader.test.ts holds each rule without a server. The loop that applies them is
// lib/groundwork/reader-loop.ts.
import type { Dev, Links, Market, Site } from "./types";

// ---- the paces ------------------------------------------------------------------------------------------------------

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** The loop wakes this often. Most ticks find nothing due and ask the database one or two short questions. */
export const TICK_MS = 2_500;
/** One process reads at a time. The lease is renewed every tick, so a process that stops gives it up within a minute. */
export const LEASE_MS = 60_000;
/** Jupiter's verified list is read whole this often. */
export const MARKET_EVERY_MS = 30 * MIN;
/** A failed read of the list is tried again after this long, not on the next tick. */
export const MARKET_RETRY_MS = 2 * MIN;
/** CoinGecko's public limit is a few calls a minute: one call, then this long before the next. */
export const CG_GAP_MS = 13_000;
/** After CoinGecko or GitHub says "too many", nothing is asked of it for this long. */
export const LIMITED_WAIT_MS = 2 * MIN;
export const LINKS_STALE_MS = 7 * DAY;
export const SITE_STALE_MS = DAY;
export const DEV_STALE_MS = DAY;
export const ICON_STALE_MS = 30 * DAY;
/** GitHub is asked for a token's code only while this many calls are left in the hour's budget. */
export const GITHUB_CALLS_PER_TOKEN = 5;
/** At most this many repository links of one token are tried. */
export const REPO_TRIES = 2;
/** A queue that had nothing due is not asked again for this long, unless something was just saved. */
export const QUIET_MS = 10_000;
/** A rescore of every stored row goes this many rows at a time, and stops for the tick after this long. */
export const SWEEP_BATCH = 200;
export const SWEEP_BUDGET_MS = 1_500;
/** After a turn of CoinGecko or GitHub went to a visitor's lookup, this many go to listed tokens before the next one may, while listed tokens wait. */
export const LISTED_TURNS_PER_LOOKUP = 2;
/** A lookup nobody asked for again in this long is deleted. The reader looks for such rows this often. */
export const LOOKUP_KEEP_MS = 30 * DAY;
export const EXPIRE_EVERY_MS = 60 * MIN;
/** How many waiting lookups are looked at each tick, so one that keeps failing does not hold up the rest. */
export const LOOKUP_PEEK = 5;
/** A repeating failure is logged at most this often. */
export const LOG_EVERY_MS = MIN;
/** The same number as store.ts LOOKUP_PRIORITY: a listed token's priority always stays below a visitor's lookup. */
export const LISTED_PRIORITY_MAX = 999_999;

// ---- when a job is due ----------------------------------------------------------------------------------------------

/**
 * A time the reader left in gw_meta, in milliseconds. It writes ISO strings; a bare number of milliseconds reads too.
 * Anything else, a time before 2001 or no row at all: null, which every rule below takes as "never".
 */
export function metaTime(value: string | null | undefined): number | null {
  const text = value?.trim();
  if (!text) return null;
  const ms = /^\d{1,16}$/.test(text) ? Number(text) : Date.parse(text);
  return Number.isFinite(ms) && ms > 978_307_200_000 ? ms : null;
}

/** True when the verified list was never read, was read 30 minutes ago or longer, or is stamped in the future. */
export function marketDue(lastAt: number | null, now: number): boolean {
  if (lastAt === null) return true;
  return now - lastAt >= MARKET_EVERY_MS || lastAt > now + MIN;
}

/** A fact read before this moment is stale. The store's queues take it as a Date. */
export function staleBefore(now: number, staleMs: number): Date {
  return new Date(now - staleMs);
}

/** How long a token waits after a failed read. `pending`: GitHub is still counting commits and says to ask again. */
export type Failure = "pending" | "limited" | "other";
export function retryDelay(failure: Failure): number {
  return failure === "pending" ? 45_000 : failure === "limited" ? LIMITED_WAIT_MS : 10 * MIN;
}

/** Drops the waits that are over and gives the mints still waiting, which the queue is told to pass over. */
export function stillWaiting(retry: Map<string, number>, now: number): string[] {
  for (const [mint, until] of retry) if (until <= now) retry.delete(mint);
  return [...retry.keys()];
}

// ---- the reading order ----------------------------------------------------------------------------------------------

/**
 * The verified list ranked into `priority`: the largest `size` gets the highest number, the smallest gets 1, so the
 * reader works from the largest token down. `size` only orders the queue; it is never stored or printed. A mint named
 * twice keeps its larger row (one statement cannot write a row twice), a size that is not a number counts as 0, and
 * equal sizes fall in the order of the address so two reads of the same list rank it the same way. No priority passes
 * `max`: in a list longer than that, the tail shares priority 1.
 */
export function rankPriorities<T extends { mint: string; size: number }>(rows: readonly T[], max: number = LISTED_PRIORITY_MAX): (T & { priority: number })[] {
  const sizeOf = (row: T) => (Number.isFinite(row.size) && row.size > 0 ? row.size : 0);
  const byMint = new Map<string, T>();
  for (const row of rows) {
    const seen = byMint.get(row.mint);
    if (!seen || sizeOf(row) > sizeOf(seen)) byMint.set(row.mint, row);
  }
  const ranked = [...byMint.values()].sort((a, b) => sizeOf(b) - sizeOf(a) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
  const top = Math.min(ranked.length, max);
  return ranked.map((row, i) => ({ ...row, priority: Math.max(1, top - i) }));
}

// ---- which address is read ------------------------------------------------------------------------------------------

/** The project's website: the one Jupiter's list names, else the one CoinGecko names, else none. */
export function siteUrlOf(market: Pick<Market, "website"> | null, links: Pick<Links, "cgHomepage"> | null): string | null {
  return market?.website || links?.cgHomepage || null;
}

/** The picture's address as the list gives it, or none. */
export function iconUrlOf(market: Pick<Market, "icon"> | null): string | null {
  return market?.icon || null;
}

export type RepoCandidate = { url: string; source: Dev["source"] };

/**
 * The repository links to try, in order: CoinGecko's first, then the ones found on the project's own site, each link
 * once (the same link from both keeps CoinGecko's place), and no more than REPO_TRIES of them.
 */
export function repoCandidates(links: Pick<Links, "cgRepos"> | null, site: Pick<Site, "githubLinks"> | null): RepoCandidate[] {
  const all: RepoCandidate[] = [
    ...(links?.cgRepos ?? []).map((url) => ({ url, source: "coingecko" as const })),
    ...(site?.githubLinks ?? []).map((url) => ({ url, source: "website" as const })),
  ];
  const seen = new Set<string>();
  const out: RepoCandidate[] = [];
  for (const candidate of all) {
    const key = candidate.url.trim().toLowerCase().replace(/\/+$/, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
    if (out.length === REPO_TRIES) break;
  }
  return out;
}

/**
 * Hosts where anybody can have a page, and names under which anybody can have a host. Two pages that share one of
 * these share a landlord, not an owner: such a host never confirms anything by itself, and neither does being a
 * subdomain of one. (acme.github.io and acme.github.io are still the same host.)
 */
const SHARED_HOSTS: ReadonlySet<string> = new Set([
  // code and documents
  "github.com", "github.io", "githubusercontent.com", "gitlab.com", "gitlab.io", "bitbucket.org", "bitbucket.io", "codeberg.org", "codeberg.page", "sourceforge.net", "sourceforge.io", "npmjs.com",
  "gitbook.io", "gitbook.com", "readthedocs.io", "readthedocs.org", "mintlify.app", "mintlify.dev", "notion.site", "notion.so", "google.com", "docs.google.com", "drive.google.com", "sites.google.com",
  // sites and apps
  "vercel.app", "now.sh", "netlify.app", "netlify.com", "pages.dev", "workers.dev", "r2.dev", "trycloudflare.com", "web.app", "firebaseapp.com", "appspot.com", "run.app", "a.run.app", "herokuapp.com", "onrender.com", "render.com",
  "fly.dev", "railway.app", "up.railway.app", "deno.dev", "surge.sh", "glitch.me", "replit.app", "replit.dev", "repl.co", "lovable.app", "lovable.dev", "bolt.host", "stackblitz.io", "webcontainer.io", "codesandbox.io", "csb.app",
  "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok-free.dev", "amplifyapp.com", "amazonaws.com", "s3.amazonaws.com", "cloudfront.net", "elasticbeanstalk.com", "azurewebsites.net", "azurestaticapps.net", "windows.net", "digitaloceanspaces.com", "ondigitalocean.app",
  "wixsite.com", "wixstudio.io", "wixstudio.com", "editorx.io", "webflow.io", "framer.website", "framer.app", "framer.ai", "framer.media", "framer.photos", "super.site", "carrd.co", "softr.app", "typedream.app", "bubbleapps.io", "squarespace.com", "weebly.com", "weeblysite.com",
  "godaddysites.com", "mystrikingly.com", "strikingly.com", "myshopify.com", "webnode.page", "jimdosite.com", "jimdofree.com", "square.site", "durable.co", "dorik.io", "tilda.ws", "site123.me", "blogspot.com", "wordpress.com", "ghost.io", "tumblr.com", "neocities.org", "hashnode.dev",
  "ipfs.io", "dweb.link", "eth.limo", "eth.link", "sol.site", "on-fleek.app", "fleek.co", "4everland.app", "arweave.net", "mypinata.cloud",
  // pages under one host
  "medium.com", "substack.com", "mirror.xyz", "paragraph.xyz", "paragraph.com", "linktr.ee", "beacons.ai", "bio.link", "lnk.bio", "x.com", "twitter.com", "t.me", "telegram.me", "telegram.org", "discord.gg", "discord.com", "facebook.com", "instagram.com", "tiktok.com", "youtube.com", "youtu.be", "reddit.com", "linkedin.com", "farcaster.xyz", "warpcast.com",
  "gist.github.com", "app.gitbook.com", "mobile.twitter.com", "m.facebook.com", "whatsapp.com", "chat.whatsapp.com", "wa.me", "knowyourmeme.com",
  // a token's page on a launchpad, a market page or an explorer: many tokens name one as their website
  "pump.fun", "bags.fm", "anoncoin.it", "letsbonk.fun", "bonk.fun", "believe.app", "zora.co", "dexscreener.com", "dextools.io", "birdeye.so", "geckoterminal.com", "coingecko.com", "coinmarketcap.com", "solscan.io",
  // name registries whose second level is open to anybody
  "eu.org", "us.com", "uk.com", "eu.com", "de.com", "co.com", "gb.net", "in.net", "js.org", "is-a.dev", "me.uk",
]);
/** co.uk, com.au, org.br and the like: a country's own second level, under which anybody registers a name. */
const isCountrySuffix = (host: string) => /^(ac|co|com|edu|gen|go|gob|gov|gouv|govt|gv|id|in|ind|info|ltd|me|mil|ne|net|nom|or|org|plc|sch|web)\.[a-z]{2}$/.test(host);

/** A web address's whole host in lower case, without a leading "www." and a closing dot. Null: not one, or a name with no dot in it. */
export function wholeHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\.(?=[^.]+\.)/, "");
    return host.includes(".") ? host : null;
  } catch {
    return null;
  }
}

/**
 * True when two addresses are on one owner's site: the same whole host, or one a subdomain of the other
 * (docs.acme.xyz and acme.xyz). Never when what they share is a host or a suffix open to anybody.
 */
export function sameSite(a: string | null | undefined, b: string | null | undefined): boolean {
  const one = wholeHost(a);
  const two = wholeHost(b);
  if (!one || !two) return false;
  if (one === two) return !SHARED_HOSTS.has(one);
  const shared = one.endsWith(`.${two}`) ? two : two.endsWith(`.${one}`) ? one : null;
  return shared !== null && !SHARED_HOSTS.has(shared) && !isCountrySuffix(shared);
}

/**
 * True when the side that did not give the link vouches for it. A link found on the project's site (`source`
 * "website") is only that site's word, and any site can link to any repository, so it counts as confirmed ONLY when the
 * repository's own homepage names the site. A link from CoinGecko (or with no source given) is confirmed when either
 * the site links to that repository's owner on GitHub, or the repository's homepage names the site.
 * `siteKey` and `githubOwner` are the ones in sources.ts, passed in so this rule stays free of that module; `siteKey`
 * says only whether the homepage reads as an address, since its last two labels are too little to compare.
 */
export function confirmedBy(
  read: Pick<Dev, "repo" | "homepage"> & Partial<Pick<Dev, "source">>,
  token: { market: Pick<Market, "website"> | null; links: Pick<Links, "cgHomepage"> | null; site: Pick<Site, "url" | "githubLinks"> | null },
  siteKey: (url: string | null | undefined) => string | null,
  githubOwner: (url: string) => string | null,
): boolean {
  const repoNamesSite = siteKey(read.homepage) !== null && sameSite(read.homepage, token.site?.url || siteUrlOf(token.market, token.links));
  if (read.source === "website") return repoNamesSite;
  const owner = read.repo.split("/")[0]?.toLowerCase() ?? "";
  const siteLinksOwner = owner !== "" && (token.site?.githubLinks ?? []).some((url) => githubOwner(url)?.toLowerCase() === owner);
  return siteLinksOwner || repoNamesSite;
}

// ---- the log --------------------------------------------------------------------------------------------------------

/** True at most once every LOG_EVERY_MS for one key, and remembers that it said so. */
export function shouldLog(last: Map<string, number>, key: string, now: number): boolean {
  const at = last.get(key);
  if (at !== undefined && now - at < LOG_EVERY_MS && now >= at) return false;
  last.set(key, now);
  return true;
}

/**
 * What a log line may say of a failure: the error's class and its short code, nothing else. Never its message, which
 * can carry an address with a key in it or a piece of a stranger's answer.
 */
export function describeError(error: unknown): string {
  const word = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9_]{1,40}$/.test(value) ? value : null);
  if (typeof error !== "object" || error === null) return "unknown";
  const e = error as { name?: unknown; code?: unknown };
  const name = word(e.name) ?? "Error";
  const code = word(e.code);
  return code ? `${name} ${code}` : name;
}

// ---- the database's share -------------------------------------------------------------------------------------------

/**
 * At most `max` of the wrapped calls run at once; the rest wait their turn in order. The reader shares the site's
 * small connection pool, and this keeps a busy tick from holding the connections a page view is waiting for.
 */
export function limiter(max: number): <T>(work: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    // A call that has to wait is handed the place of the one that finishes, so a newcomer can never slip in between.
    if (running >= max) await new Promise<void>((go) => waiting.push(go));
    else running += 1;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
