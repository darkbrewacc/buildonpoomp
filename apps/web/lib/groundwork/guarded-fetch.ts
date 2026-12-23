// The one fetch the builder index uses for an address a stranger chose (a project's website, a token's picture). A
// stranger's address can point anywhere, so every hop is checked before it is asked: http or https only, no user name
// or password in the address, port 80 or 443 only, and the host's name resolved here with EVERY address it resolves to
// refused when it is on this machine or a private network (loopback, private, link-local, carrier-grade NAT,
// multicast, unspecified, reserved, an IPv6 form that wraps any of those, unique-local or link-local IPv6).
//
// How the checked address is the one that is used: the request is made with node:http or node:https straight to the
// IP address that passed the check, with the `Host` header and the TLS `servername` set to the name, so the name is
// never looked up a second time between the check and the connection (the certificate is still checked against the
// name). Node 24's global fetch has no such option and its bundled undici cannot be imported, which is why this file
// does not use fetch. Redirects are followed by hand, at most 3, and each hop goes through the same check.
//
// One time limit covers the whole read (8 s by default: the lookups, every hop and the body). The body is counted
// while it is read and dropped as soon as it passes the limit, whether or not it was compressed. A page must say it
// is HTML. The answer is a result or a SiteError code: nothing here throws for a network reason, and no error ever
// carries a word of what the other side sent.
//
// What each code means here (the sentence for each is in lib/copy/groundwork.ts):
//   blocked      the address, or one it redirected to, is not one this reader may ask (see the rules above)
//   timeout      the whole read did not finish in time
//   refused      the server refused the connection
//   tls          the secure connection could not be made (a bad or expired certificate, a failed handshake)
//   unreachable  the name did not resolve, the connection failed or broke off, or the redirects did not end
//   too-large    the body passed the byte limit
//   not-html     a page was asked for and the answer did not say it was HTML
//   http         the server answered with a status that is not a success (`status` holds it)
//
// No "server-only" import, so test/groundwork-sources.test.ts can run it. The test seam is makeGuardedFetch(): a test
// may hand in its own resolver and may allow ONE address on ONE port (its own server on 127.0.0.1). The site only
// ever uses `guardedFetch`, which is made with no seam.
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import type { Readable } from "node:stream";
import type { SiteError } from "./types";

/** How the index names itself to every outside service: a generic client, never this site's name or address. */
export const USER_AGENT = "token-index-reader/0.1";
export const GUARD_LIMITS = { timeoutMs: 8_000, pageBytes: 1_500_000, pictureBytes: 2_000_000, redirects: 3 } as const;

export type GuardedResult =
  | { ok: true; /** The address that answered, after any redirect. */ url: string; status: number; contentType: string; body: Buffer }
  | { ok: false; error: SiteError; /** The status the server gave, when it gave one. */ status: number | null };
export type GuardedOptions = { want: "page" | "picture"; maxBytes?: number; timeoutMs?: number };
/** Every address a name has. One that takes time hands over, through `onCancel`, how to give it up when the time limit is reached. */
export type Resolver = (host: string, onCancel?: (cancel: () => void) => void) => Promise<string[]>;
/** For tests only: one address on one port that is let through although the rules refuse it. */
export type TestAllowance = { address: string; port: number };
export type GuardSeam = { resolve?: Resolver; allow?: TestAllowance };

// ---- the address rules, as pure functions --------------------------------------------------------------------------

/** The four numbers of a dotted IPv4 address, or null. Only the plain decimal form (the URL parser has already made every other spelling into it). */
export function parseIpv4(text: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** The eight 16-bit groups of an IPv6 address, or null. A zone id (`%eth0`) is not accepted. */
export function parseIpv6(text: string): number[] | null {
  if (!net.isIPv6(text) || text.includes("%")) return null;
  let s = text.toLowerCase();
  if (s.includes(".")) {
    const cut = s.lastIndexOf(":");
    const v4 = parseIpv4(s.slice(cut + 1));
    if (!v4) return null;
    s = `${s.slice(0, cut + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const head = groupsOf(halves[0]);
  const tail = halves.length === 2 ? groupsOf(halves[1]) : [];
  const gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? gap : 0).fill("0"), ...tail];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

function v4Refused([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // "this network" and unspecified, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 169 && b === 254) return true; // link-local, where cloud metadata services live
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // protocol assignments, documentation
  if (a === 192 && b === 88 && c === 99) return true; // the old 6to4 relay
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // documentation
  if (a === 203 && b === 0 && c === 113) return true; // documentation
  return a >= 224; // multicast, reserved and broadcast
}

function v6Refused(g: number[]): boolean {
  const v4At = (i: number) => [g[i] >> 8, g[i] & 0xff, g[i + 1] >> 8, g[i + 1] & 0xff];
  const zero = (from: number, to: number) => g.slice(from, to).every((n) => n === 0);
  if (zero(0, 5) && g[5] === 0xffff) return v4Refused(v4At(6)); // an IPv4 address written as IPv6
  if (g[0] === 0x64 && g[1] === 0xff9b) return zero(2, 6) ? v4Refused(v4At(6)) : true; // NAT64 wraps an IPv4 address
  if ((g[0] & 0xe000) !== 0x2000) return true; // everything but global unicast: ::, ::1, fc00::/7, fe80::/10, ff00::/8 and the rest
  if (g[0] === 0x2002) return v4Refused(v4At(1)); // 6to4 wraps an IPv4 address
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true; // Teredo, documentation
  return false;
}

/** True when an IP address may NOT be connected to. Anything that is not an IP address is refused too. */
export function addressRefused(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return v4Refused(v4);
  const v6 = parseIpv6(address);
  return v6 ? v6Refused(v6) : true;
}

/** The host of a URL without the brackets an IPv6 address is written in, and without a closing dot. */
export function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}
export function portOf(url: URL): number {
  return url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
}
const allowedHere = (address: string, port: number, allow?: TestAllowance) => allow !== undefined && allow.address === address && allow.port === port;

/** True when the address itself may not be asked, before any lookup: its scheme, its credentials, its port, its kind of name. */
export function urlRefused(url: URL, allow?: TestAllowance): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return true;
  if (url.username !== "" || url.password !== "") return true;
  const host = bareHost(url);
  if (host === "") return true;
  const port = portOf(url);
  if (net.isIP(host) !== 0) return !allowedHere(host, port, allow) && (port !== 80 && port !== 443 ? true : addressRefused(host));
  if (port !== 80 && port !== 443 && !(allow !== undefined && allow.port === port)) return true;
  // Names that only mean something inside a network. The address check below is the real guard; this saves a lookup.
  return !host.includes(".") || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host);
}

/**
 * The address to connect to out of everything a name resolved to, or null when the hop is refused: no address at
 * all, or ANY address that may not be asked (a name that answers with one public and one private address is refused
 * whole). IPv4 is taken first, since not every host has an IPv6 route.
 */
export function pickAddress(addresses: readonly string[], port: number, allow?: TestAllowance): string | null {
  if (addresses.length === 0) return null;
  for (const address of addresses) if (!allowedHere(address, port, allow) && addressRefused(address)) return null;
  return addresses.find((a) => net.isIPv4(a)) ?? addresses[0];
}

// ---- the fetch ----------------------------------------------------------------------------------------------------

/** Why a read stopped, as a code. Thrown and caught inside this file only. */
class Stop extends Error {
  constructor(readonly why: SiteError, readonly status: number | null = null) { super(why); }
}
/** The answers of a name server that mean "this name has no address of that kind", not "the lookup failed". */
const NO_ADDRESSES = ["ENODATA", "ENOTFOUND"];
/**
 * The site's own lookup: A and AAAA together, straight to the machine's name servers, each asked twice at most with 2
 * seconds to start with. dns.lookup is not used because it cannot be given up: it holds one of Node's few worker
 * threads until the system answers, long after the guard's time ran out. A name with addresses of one kind only is
 * normal; a lookup that fails for any other reason fails the hop, so an address that could not be checked is never
 * taken for one that is not there. `servers` is for tests.
 */
export function systemResolver(servers?: string[]): Resolver {
  return async (host, onCancel) => {
    const resolver = new dns.promises.Resolver({ timeout: 2_000, tries: 2 });
    if (servers) resolver.setServers(servers);
    onCancel?.(() => resolver.cancel());
    const none = (error: unknown): string[] => {
      if (NO_ADDRESSES.includes((error as { code?: string } | null)?.code ?? "")) return [];
      throw error;
    };
    const [a, aaaa] = await Promise.all([resolver.resolve4(host).catch(none), resolver.resolve6(host).catch(none)]);
    return [...a, ...aaaa];
  };
}
const systemResolve = systemResolver();

function codeOf(error: unknown): SiteError {
  if (error instanceof Stop) return error.why;
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  if (code === "ECONNREFUSED") return "refused";
  if (code === "EPROTO" || /^(CERT_|ERR_TLS|ERR_SSL|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED)/.test(code) || code.includes("CERT")) return "tls";
  return "unreachable";
}

type Answer = { status: number; location: string | null; contentType: string; body: Buffer | null };
type Running = { late: boolean; cancel: (() => void) | null };

/** One request to one checked address. The body is read only for a success, and only up to `maxBytes`. */
function once(url: URL, address: string, want: GuardedOptions["want"], maxBytes: number, running: Running): Promise<Answer> {
  return new Promise<Answer>((resolve, reject) => {
    const secure = url.protocol === "https:";
    const name = bareHost(url);
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const options: https.RequestOptions = {
      host: address, port: portOf(url), method: "GET", path: `${url.pathname}${url.search}`, agent: false,
      headers: {
        host: url.host, "user-agent": USER_AGENT, connection: "close", "accept-encoding": "identity",
        accept: want === "page" ? "text/html" : "image/png, image/jpeg, image/gif, image/webp",
      },
      // The certificate is checked against the name, not the address the request is pinned to.
      ...(secure && net.isIP(name) === 0 ? { servername: name } : {}),
    };
    const req = (secure ? https : http).request(options, (res) => {
      const fail = (error: unknown) => done(() => {
        req.destroy();
        reject(error);
      });
      const status = res.statusCode ?? 0;
      const header = (key: string) => {
        const v = res.headers[key];
        return typeof v === "string" ? v : "";
      };
      const answer = (a: Answer) => done(() => {
        if (a.body === null) req.destroy();
        resolve(a);
      });
      const location = header("location");
      if ([301, 302, 303, 307, 308].includes(status) && location !== "") return answer({ status, location, contentType: "", body: null });
      if (status < 200 || status > 299) return answer({ status, location: null, contentType: "", body: null });
      const contentType = header("content-type").split(";")[0].trim().toLowerCase();
      if (want === "page" && contentType !== "text/html" && contentType !== "application/xhtml+xml") return fail(new Stop("not-html", status));
      if (Number(header("content-length") || 0) > maxBytes) return fail(new Stop("too-large", status));
      // `identity` was asked for, but a server may compress anyway. The limit counts what comes out, so a small
      // compressed answer cannot grow past it.
      const encoding = header("content-encoding").trim().toLowerCase();
      let body: Readable = res;
      if (encoding === "gzip" || encoding === "x-gzip") body = res.pipe(zlib.createGunzip());
      else if (encoding === "deflate") body = res.pipe(zlib.createInflate());
      else if (encoding === "br") body = res.pipe(zlib.createBrotliDecompress());
      else if (encoding !== "" && encoding !== "identity") return fail(new Stop("unreachable", status));
      const chunks: Buffer[] = [];
      let size = 0;
      body.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) return fail(new Stop("too-large", status));
        chunks.push(chunk);
      });
      body.on("end", () => answer({ status, location: null, contentType, body: Buffer.concat(chunks) }));
      body.on("error", () => fail(new Stop("unreachable", status)));
      res.on("error", () => fail(new Stop("unreachable", status)));
      res.on("close", () => {
        if (!res.complete) fail(new Stop("unreachable", status));
      });
    });
    running.cancel = () => req.destroy();
    req.on("error", (error) => done(() => reject(error)));
    req.end();
  });
}

/**
 * A guarded fetch with a test seam. Tests only: `resolve` stands in for the system's lookup, and `allow` lets one
 * address on one port through (the test's own server on 127.0.0.1). Every other rule still holds for every hop.
 */
export function makeGuardedFetch(seam: GuardSeam = {}) {
  const resolve = seam.resolve ?? systemResolve;
  const allow = seam.allow;

  async function read(first: URL, want: GuardedOptions["want"], maxBytes: number, running: Running): Promise<GuardedResult> {
    let url = first;
    for (let redirects = 0; ; redirects++) {
      if (urlRefused(url, allow)) throw new Stop("blocked");
      const host = bareHost(url);
      let addresses: string[];
      if (net.isIP(host) !== 0) addresses = [host];
      else {
        try {
          addresses = await resolve(host, (cancel) => { running.cancel = cancel; });
        } catch {
          throw new Stop("unreachable");
        } finally {
          running.cancel = null;
        }
      }
      const address = pickAddress(addresses, portOf(url), allow);
      if (address === null) throw new Stop(addresses.length === 0 ? "unreachable" : "blocked");
      if (running.late) throw new Stop("timeout");
      const a = await once(url, address, want, maxBytes, running);
      if (a.location !== null) {
        if (redirects >= GUARD_LIMITS.redirects) throw new Stop("unreachable");
        try {
          url = new URL(a.location, url);
        } catch {
          throw new Stop("unreachable");
        }
        continue;
      }
      if (a.body === null) return { ok: false, error: "http", status: a.status };
      return { ok: true, url: url.toString(), status: a.status, contentType: a.contentType, body: a.body };
    }
  }

  return async function guardedFetch(rawUrl: string, opts: GuardedOptions): Promise<GuardedResult> {
    let first: URL;
    try {
      first = new URL(rawUrl);
    } catch {
      return { ok: false, error: "blocked", status: null };
    }
    const maxBytes = opts.maxBytes ?? (opts.want === "page" ? GUARD_LIMITS.pageBytes : GUARD_LIMITS.pictureBytes);
    const running: Running = { late: false, cancel: null };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        running.late = true;
        running.cancel?.();
        reject(new Stop("timeout"));
      }, opts.timeoutMs ?? GUARD_LIMITS.timeoutMs);
    });
    const work = read(first, opts.want, maxBytes, running);
    // When the time limit wins the race, the read still ends a moment later with an error nobody is waiting for.
    work.catch(() => {});
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      return { ok: false, error: running.late ? "timeout" : codeOf(error), status: error instanceof Stop ? error.status : null };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The guarded fetch the site uses: the system's lookup, and no address let through. */
export const guardedFetch = makeGuardedFetch();
