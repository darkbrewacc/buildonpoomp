// The pulse index's background reader: its rules, as small pure functions. When a job is due, the order tokens are
// read in, which repository link is tried, when a repository counts as confirmed, how long a failure waits and how
// often it may be logged. No database, no network, no clock of its own (every function takes `now`), and no imports
// but types, so test/groundwork-reader.test.ts holds each rule without a server. The loop that applies them is
// lib/groundwork/reader-loop.ts.
import type { Dev, Market, Site } from "./types";

// ---- the paces ------------------------------------------------------------------------------------------------------

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
export const DAY_MS = DAY;

/** The loop wakes this often. Most ticks find nothing due and ask the database one or two short questions. */
export const TICK_MS = 2_500;
/** One process reads at a time. The lease is renewed every tick, so a process that stops gives it up within a minute. */
export const LEASE_MS = 60_000;
/** Jupiter's verified list is read whole this often: it carries the prices. */
export const MARKET_EVERY_MS = 10 * MIN;
/** A failed read of the list is tried again after this long, not on the next tick. */
export const MARKET_RETRY_MS = 2 * MIN;
/** After GitHub says "too many", the token it was asked for waits this long. */
export const LIMITED_WAIT_MS = 2 * MIN;
export const SITE_STALE_MS = DAY;
export const DEV_STALE_MS = DAY;
export const ICON_STALE_MS = 30 * DAY;
/** What Jupiter says of a token outside the list (a lookup, one that left the list) is asked for again after this long. */
export const LOOKUP_STALE_MS = DAY;
/** GitHub is asked for a token's code only while this many calls are left in the hour's budget: one repository costs two. */
export const GITHUB_CALLS_PER_TOKEN = 3;
/** Coins with no website of their own cost no request, so up to this many are settled in one tick before one that has. */
export const NO_SITE_PER_TICK = 25;
/** At most this many repository links of one token are tried. */
export const REPO_TRIES = 2;
/** A queue that had nothing due is not asked again for this long, unless something was just saved. */
export const QUIET_MS = 10_000;
/** A rescore of every stored row goes this many rows at a time, and stops for the tick after this long. */
export const SWEEP_BATCH = 200;
export const SWEEP_BUDGET_MS = 1_500;
/** After a turn of GitHub's went to a visitor's lookup, this many go to listed tokens before the next one may, while listed tokens wait. */
export const LISTED_TURNS_PER_LOOKUP = 2;
/** A lookup nobody asked for again in this long is deleted. The reader looks for such rows this often. */
export const LOOKUP_KEEP_MS = 30 * DAY;
export const EXPIRE_EVERY_MS = 60 * MIN;
/** A coin's code is given up for the day after this many answers of "still counting" in a row, or this many other failures. */
export const DEV_TRIES = { pending: 5, other: 3 } as const;
/** A coin's launch is read from the chain at this pace at most, and not at all for this long after the node says "too many". */
export const LAUNCH_EVERY_MS = MIN;
export const LAUNCH_LIMITED_MS = 60 * MIN;
/** A launch that could not be made out is tried again after this long; one the node did not answer for, after the second. */
export const LAUNCH_STALE_MS = 3 * DAY;
export const LAUNCH_RETRY_MS = 60 * MIN;
/** The known wallets' trades are asked for at this pace: about 1,660 coins in 30 days, inside a free plan of 2,500. */
export const KOLS_EVERY_MS = 26 * MIN;
/** After Solana Tracker refuses (no such key, nothing left, too many) it is not asked for this long. */
export const KOLS_REFUSED_MS = DAY;
/** The points of a coin's line: hourly for this long, then the first of each day for this long. They are thinned this often. */
export const POINTS_HOURLY_MS = 8 * DAY;
export const POINTS_KEEP_MS = 400 * DAY;
export const POINTS_THIN_EVERY_MS = 60 * MIN;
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

/** True when the verified list was never read, was read 10 minutes ago or longer, or is stamped in the future. */
export function marketDue(lastAt: number | null, now: number): boolean {
  if (lastAt === null) return true;
  return now - lastAt >= MARKET_EVERY_MS || lastAt > now + MIN;
}

/** A fact read before this moment is stale. The store's queues take it as a Date. */
export function staleBefore(now: number, staleMs: number): Date {
  return new Date(now - staleMs);
}

/**
 * How long a token waits after a failed read. `pending`: GitHub is still counting commits and says to ask again; each
 * such answer in a row (`times`, from 1) doubles the wait.
 */
export type Failure = "pending" | "limited" | "other";
export function retryDelay(failure: Failure, times = 1): number {
  return failure === "pending" ? 45_000 * 2 ** (times - 1) : failure === "limited" ? LIMITED_WAIT_MS : 10 * MIN;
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

/** The coin's own website, when the address the list names is one. Null: it names none, or a page on somebody else's site. */
export function siteUrlOf(market: Pick<Market, "website"> | null): string | null {
  return market?.website && ownSite(market.website) ? market.website : null;
}

/** The picture's address as the list gives it, or none. */
export function iconUrlOf(market: Pick<Market, "icon"> | null): string | null {
  return market?.icon || null;
}

/**
 * The repository links to try: the ones found on the coin's own site, each once, and no more than REPO_TRIES of them. A
 * site often links to somebody else's code too, so the links whose name is the site's or the coin's (codeTied) come first.
 */
export function repoCandidates(site: Pick<Site, "githubLinks"> & Partial<Pick<Site, "url">> | null, market: CodeMarket | null = null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of site?.githubLinks ?? []) {
    const key = url.trim().toLowerCase().replace(/\/+$/, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  const names = coinNames(site?.url, market);
  const tied = (url: string) => tiedName(url.replace(/^https?:\/\/(www\.)?github\.com\//i, ""), names);
  return [...out.filter(tied), ...out.filter((url) => !tied(url))].slice(0, REPO_TRIES);
}

type CodeMarket = Pick<Market, "website" | "twitter" | "telegram" | "discord">;
const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** The name a host was registered under: "acme" for docs.acme.xyz, acme.co.uk and acme.vercel.app. */
function hostName(url: string | null | undefined): string {
  const labels = wholeHost(url)?.split(".") ?? [];
  const at = labels.findIndex((_, i) => { const rest = labels.slice(i).join("."); return SHARED_HOSTS.has(rest) || isCountrySuffix(rest); });
  return labels[(at < 0 ? labels.length - 1 : at) - 1] ?? "";
}
/** The names a coin goes by where its code could be: its site's, and its X profile's. One under three letters says too little. */
function coinNames(siteUrl: string | null | undefined, market: CodeMarket | null): string[] {
  const x = socialsOf(market).x;
  return [hostName(siteUrl), wholeHost(siteUrl) ?? "", hostName(market?.website), x?.kind === "profile" ? (x.href?.split("/").at(-1) ?? "") : ""].map(letters).filter((name) => name.length >= 3);
}
/** `full` is owner/name, or an owner alone: one of the two is the name itself, or starts with it (acme-labs, acme-site). */
function tiedName(full: string, names: string[]): boolean {
  const [owner = "", repo = ""] = full.split("/").map(letters);
  return names.some((name) => owner === name || repo === name || (name.length >= 4 && (owner.startsWith(name) || repo.startsWith(name))));
}
/**
 * True when something ties the code a site links to to the coin: the repository gives the site as its homepage, or its
 * owner or name is the site's name or the coin's X name. Any site can link to anybody's code (a launchpad's documents, an
 * auditor's papers), so code with no tie is shown as a link and counts for nothing.
 */
export function codeTied(dev: Pick<Dev, "repo" | "confirmed">, site: Pick<Site, "url"> | null, market: CodeMarket | null): boolean {
  return dev.confirmed || tiedName(dev.repo, coinNames(site?.url, market));
}

/**
 * Sites that belong to somebody else whatever page of them is named: a social page, a page of links, a page on a
 * launchpad, a market or an explorer, an article, a repository, a petition, a shop. A coin that names one of these (or
 * a subdomain of one) as its website has no website of its own. The last group is what pump.fun coins really name.
 */
const NOT_OWN_HOSTS: ReadonlySet<string> = new Set([
  // social pages, chats, posts and pages of links
  "x.com", "twitter.com", "t.co", "t.me", "telegram.me", "telegram.org", "discord.gg", "discord.com", "facebook.com", "fb.com", "instagram.com", "threads.net", "threads.com", "tiktok.com", "youtube.com", "youtu.be", "twitch.tv", "kick.com",
  "reddit.com", "linkedin.com", "pinterest.com", "snapchat.com", "bsky.app", "farcaster.xyz", "warpcast.com", "whatsapp.com", "wa.me", "vk.com", "weibo.com", "douyin.com", "bilibili.com", "rumble.com", "spotify.com", "soundcloud.com",
  "linktr.ee", "beacons.ai", "bio.link", "lnk.bio", "medium.com", "substack.com", "mirror.xyz", "paragraph.xyz", "paragraph.com",
  // a token's page on a launchpad, a market page or an explorer: many tokens name one as their website
  "pump.fun", "pump.science", "bags.fm", "anoncoin.it", "letsbonk.fun", "bonk.fun", "believe.app", "moonshot.money", "moonshot.com", "moonit.com", "zora.co", "dexscreener.com", "dextools.io", "birdeye.so",
  "geckoterminal.com", "coingecko.com", "coinmarketcap.com", "solscan.io", "solana.fm", "explorer.solana.com", "gmgn.ai", "axiom.trade", "photon-sol.tinyastro.io", "bullx.io", "kolscan.io", "opensea.io", "magiceden.io", "tensor.trade",
  // code, files and forms
  "github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org", "codeberg.org", "npmjs.com", "google.com", "airtable.com", "imgur.com", "giphy.com", "tenor.com",
  // articles, archives, petitions, publishers, institutions and shops
  "wikipedia.org", "wikimedia.org", "fandom.com", "knowyourmeme.com", "investopedia.com", "archive.org", "archive.is", "archive.ph", "change.org", "gofundme.com", "unesco.org", "washingtontimes.com", "wired.com", "bitcoinmagazine.com",
  "mangadex.org", "sci-hub.se", "gao-aqua.jp", "popmart.com", "amazon.com", "ebay.com", "etsy.com",
]);
/** The one exception to a subdomain of the above: a site somebody built there. */
const BUILT_ON: ReadonlySet<string> = new Set(["sites.google.com"]);
/** True when an address may be a coin's own website: http or https, and not a page on one of the sites above. */
export function ownSite(url: string | null | undefined): boolean {
  const host = wholeHost(url);
  if (!host || !/^https?:/i.test((url as string).trim())) return false;
  if (BUILT_ON.has(host)) return true;
  const labels = host.split(".");
  return !labels.some((_, i) => NOT_OWN_HOSTS.has(labels.slice(i).join(".")));
}

/**
 * Hosts where anybody can have a page, and names under which anybody can have a host. Two pages that share one of
 * these share a landlord, not an owner: such a host never confirms anything by itself, and neither does being a
 * subdomain of one. (acme.github.io and acme.github.io are still the same host.)
 */
const SHARED_HOSTS: ReadonlySet<string> = new Set([
  ...NOT_OWN_HOSTS,
  // code and documents
  "github.io", "gitlab.io", "bitbucket.io", "codeberg.page", "sourceforge.net", "sourceforge.io",
  "gitbook.io", "gitbook.com", "readthedocs.io", "readthedocs.org", "mintlify.app", "mintlify.dev", "notion.site", "notion.so", "docs.google.com", "drive.google.com", "sites.google.com",
  // sites and apps
  "vercel.app", "now.sh", "netlify.app", "netlify.com", "pages.dev", "workers.dev", "r2.dev", "trycloudflare.com", "web.app", "firebaseapp.com", "appspot.com", "run.app", "a.run.app", "herokuapp.com", "onrender.com", "render.com",
  "fly.dev", "railway.app", "up.railway.app", "deno.dev", "surge.sh", "glitch.me", "replit.app", "replit.dev", "repl.co", "lovable.app", "lovable.dev", "bolt.host", "stackblitz.io", "webcontainer.io", "codesandbox.io", "csb.app",
  "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok-free.dev", "amplifyapp.com", "amazonaws.com", "s3.amazonaws.com", "cloudfront.net", "elasticbeanstalk.com", "azurewebsites.net", "azurestaticapps.net", "windows.net", "digitaloceanspaces.com", "ondigitalocean.app",
  "wixsite.com", "wixstudio.io", "wixstudio.com", "editorx.io", "webflow.io", "framer.website", "framer.app", "framer.ai", "framer.media", "framer.photos", "super.site", "carrd.co", "softr.app", "typedream.app", "bubbleapps.io", "squarespace.com", "weebly.com", "weeblysite.com",
  "godaddysites.com", "mystrikingly.com", "strikingly.com", "myshopify.com", "webnode.page", "jimdosite.com", "jimdofree.com", "square.site", "durable.co", "dorik.io", "tilda.ws", "site123.me", "blogspot.com", "wordpress.com", "ghost.io", "tumblr.com", "neocities.org", "hashnode.dev",
  "ipfs.io", "dweb.link", "eth.limo", "eth.link", "sol.site", "on-fleek.app", "fleek.co", "4everland.app", "arweave.net", "mypinata.cloud",
  // pages under one host
  "gist.github.com", "app.gitbook.com", "mobile.twitter.com", "m.facebook.com", "chat.whatsapp.com",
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
 * True when the repository vouches for the link: its own homepage names the site the link was found on. A site can link
 * to anybody's code, so its word alone confirms nothing. `siteKey` is the one in sources.ts, passed in so this rule
 * stays free of that module; it says only whether the homepage reads as an address, since its last two labels are too
 * little to compare.
 */
export function confirmedBy(read: Pick<Dev, "homepage">, token: { market: Pick<Market, "website"> | null; site: Pick<Site, "url"> | null }, siteKey: (url: string | null | undefined) => string | null): boolean {
  return siteKey(read.homepage) !== null && sameSite(read.homepage, token.site?.url || token.market?.website);
}

// ---- a coin's community links ----------------------------------------------------------------------------------------

export type XKind = "profile" | "community" | "post" | "search";
/** The first path parts of x.com that are pages of X's own, not somebody's name. */
const X_PAGES: ReadonlySet<string> = new Set(["i", "home", "explore", "search", "hashtag", "intent", "share", "settings", "login", "signup", "messages", "notifications", "compose", "tos", "privacy", "about", "jobs", "download"]);
/** An https address's host and its path's parts, decoded and trimmed. Null: not https, with a name or a port in it, or not readable. */
function partsOf(raw: string | null | undefined): { host: string; parts: string[] } | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    return { host: url.hostname.toLowerCase().replace(/^(www|mobile)\./, ""), parts: decodeURIComponent(url.pathname).split("/").map((p) => p.trim()).filter(Boolean) };
  } catch {
    return null;
  }
}
/** What an address on X leads to, and the same address rebuilt from its checked parts (a search has none). Null: not a page of X this index reads. */
export function xLinkOf(raw: string | null | undefined): { kind: XKind; href: string | null } | null {
  const at = partsOf(raw);
  if (!at || (at.host !== "x.com" && at.host !== "twitter.com")) return null;
  const [one = "", two = "", three = ""] = at.parts;
  if (one.toLowerCase() === "i" && two === "communities" && /^\d{1,25}$/.test(three)) return { kind: "community", href: `https://x.com/i/communities/${three}` };
  if (one.toLowerCase() === "search" || one.toLowerCase() === "hashtag") return { kind: "search", href: null };
  if (!/^[A-Za-z0-9_]{1,15}$/.test(one) || X_PAGES.has(one.toLowerCase())) return null;
  if (two === "status") return /^\d{1,25}$/.test(three) ? { kind: "post", href: `https://x.com/${one}/status/${three}` } : null;
  return { kind: "profile", href: `https://x.com/${one}` };
}
/** A Telegram group or channel, or a Discord server, rebuilt from its checked parts. Null: neither. A bot and a call are not a group. */
export function chatLinkOf(raw: string | null | undefined): { on: "telegram" | "discord"; href: string } | null {
  const at = partsOf(raw);
  if (!at) return null;
  const [one = "", two = ""] = at.parts;
  if (at.host === "t.me") {
    if (/^\+[A-Za-z0-9_-]{8,40}$/.test(one)) return { on: "telegram", href: `https://t.me/${one}` };
    if (one === "joinchat") return /^[A-Za-z0-9_-]{8,40}$/.test(two) ? { on: "telegram", href: `https://t.me/joinchat/${two}` } : null;
    const name = one === "s" ? two : one;
    return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name) && !/bot$/i.test(name) && !["call", "share", "addstickers", "proxy", "login"].includes(name.toLowerCase()) ? { on: "telegram", href: `https://t.me/${name}` } : null;
  }
  const code = at.host === "discord.gg" ? one : at.host === "discord.com" && one === "invite" ? two : "";
  return /^[A-Za-z0-9-]{2,64}$/.test(code) ? { on: "discord", href: `https://discord.gg/${code}` } : null;
}
/**
 * A coin's community links, out of every field that may hold one: many coins name their X page or their chat as their
 * website, or put one in the other's field. A profile or a community comes before a single post, a post before a search.
 */
export function socialsOf(m: Pick<Market, "twitter" | "website" | "telegram" | "discord"> | null): { x: { kind: XKind; href: string | null } | null; telegram: string | null; discord: string | null } {
  const xs = [m?.twitter, m?.website].map(xLinkOf).filter((x) => x !== null);
  const place = { profile: 0, community: 0, post: 1, search: 2 } as const;
  const chats = [m?.telegram, m?.discord, m?.website].map(chatLinkOf);
  const chat = (on: "telegram" | "discord") => chats.find((c) => c?.on === on)?.href ?? null;
  return { x: xs.sort((a, b) => place[a.kind] - place[b.kind])[0] ?? null, telegram: chat("telegram"), discord: chat("discord") };
}
/** True when the list names an address for an X page, or for a chat, that is not one this index counts (xLinkOf, chatLinkOf). */
export function uncounted(m: Pick<Market, "twitter" | "website" | "telegram" | "discord">): { x: boolean; chat: boolean } {
  const on = (hosts: string[]) => hosts.includes(wholeHost(m.website) ?? "");
  const { x, telegram, discord } = socialsOf(m);
  return {
    x: x === null && (Boolean(m.twitter) || on(["x.com", "twitter.com"])),
    chat: telegram === null && discord === null && (Boolean(m.telegram || m.discord) || on(["t.me", "telegram.me", "discord.gg", "discord.com"])),
  };
}
/** The earliest moment the list gives for a coin: its first pool as a rule, which can be long before it graduated. */
export function openedOf(m: Pick<Market, "graduatedAt" | "firstPoolAt"> | null): string | null {
  const times = [m?.firstPoolAt, m?.graduatedAt].filter((at): at is string => typeof at === "string" && Number.isFinite(Date.parse(at)));
  return times.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}
/** When the age that is scored is counted from: when it graduated, else when its first pool opened. */
export function bornOf(m: Pick<Market, "graduatedAt" | "firstPoolAt"> | null): { at: string; from: "graduated" | "pool" } | null {
  if (m?.graduatedAt) return { at: m.graduatedAt, from: "graduated" };
  return m?.firstPoolAt ? { at: m.firstPoolAt, from: "pool" } : null;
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
