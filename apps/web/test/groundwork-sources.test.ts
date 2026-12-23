// The pulse index's outside reads (lib/groundwork/sources.ts and lib/groundwork/guarded-fetch.ts): which addresses
// the guard refuses, as pure functions and against a server on 127.0.0.1 started here (through the guard's one test
// seam), what is kept of a link, the Jupiter row mapping, the page parsing and the GitHub budget from made-up
// answers. Nothing here reaches the network: the API hosts are answered by a stand-in `fetch`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { NO_FIGURES } from "../lib/groundwork/types";
import { GUARD_LIMITS, USER_AGENT, addressRefused, guardedFetch, makeGuardedFetch, parseIpv6, pickAddress, portOf, systemResolver, urlRefused } from "../lib/groundwork/guarded-fetch";

type Sources = typeof import("../lib/groundwork/sources");
let src: Sources;
before(async () => {
  // lib/groundwork/sources.ts is server-only; the marker package is stood in for, as test/scan-pictures.test.ts does.
  const req = createRequire(path.resolve("test/groundwork-sources.test.ts"));
  const so = req.resolve("server-only");
  req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as unknown as NodeJS.Module;
  src = await import("../lib/groundwork/sources");
});

// ---- the guard's address rules ------------------------------------------------------------------------------------------

test("the guard: every address on this machine or a private network is refused, a public one is not", () => {
  const refused = [
    "127.0.0.1", "127.255.255.254", "10.0.0.1", "169.254.169.254", "0.0.0.0", "0.1.2.3", "100.64.0.1", "100.127.255.255", "192.168.1.1", "172.16.0.1", "172.31.255.255",
    "192.0.0.1", "192.0.2.1", "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1", "fd00::1", "fc00::1", "fe80::1", "febf::1", "fec0::1", "ff02::1",
    "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "64:ff9b:1::1", "2002:7f00:1::", "2002:a00:1::1", "2001::1", "2001:db8::1", "100::1", "::ffff:0:127.0.0.1",
    "fe80::1%lo0", "not an address", "", "1.2.3", "256.1.1.1", "01.2.3.4.5", "example.com",
  ];
  for (const a of refused) assert.equal(addressRefused(a), true, a);
  const allowed = ["93.184.216.34", "1.1.1.1", "8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "169.253.1.1", "192.167.1.1", "223.255.255.254",
    "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:93.184.216.34", "64:ff9b::5db8:d822", "2002:5db8:d822::1"];
  for (const a of allowed) assert.equal(addressRefused(a), false, a);
});

test("the guard: IPv6 addresses are read in every spelling", () => {
  assert.deepEqual(parseIpv6("::1"), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(parseIpv6("::ffff:127.0.0.1"), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
  assert.deepEqual(parseIpv6("FE80::A:1"), [0xfe80, 0, 0, 0, 0, 0, 0xa, 1]);
  assert.deepEqual(parseIpv6("1:2:3:4:5:6:7:8"), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const bad of ["1:2:3", "1::2::3", "::1%eth0", "12345::", "127.0.0.1", "g::1"]) assert.equal(parseIpv6(bad), null, bad);
});

test("the guard: an address is refused before any lookup for its scheme, credentials, port or kind of name", () => {
  const refused = [
    "ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "gopher://example.com/",
    "http://user:pw@example.com/", "https://user@example.com/", "http://example.com:8080/", "https://example.com:8443/", "http://example.com:22/",
    "http://localhost/", "http://app.localhost/", "http://printer.local/", "http://db.internal/", "http://router.lan/", "http://intranet/",
    "http://127.0.0.1/", "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://0.0.0.0/",
    "http://100.64.0.1/", "http://192.168.1.1/", "http://172.16.0.1/", "http://[fd00::1]/", "http://[fe80::1]/",
    // spellings of 127.0.0.1 that the URL parser makes into the plain form
    "http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/", "http://93.184.216.34:8080/",
  ];
  for (const u of refused) assert.equal(urlRefused(new URL(u)), true, u);
  for (const u of ["http://example.com/", "https://example.com/a?b=c", "https://example.com:443/", "http://example.com:80/", "http://example.com:443/", "https://docs.example.co.uk/", "http://93.184.216.34/", "https://[2606:4700:4700::1111]/", "https://example.com./"])
    assert.equal(urlRefused(new URL(u)), false, u);
  assert.equal(portOf(new URL("https://example.com/")), 443);
  assert.equal(portOf(new URL("http://example.com/")), 80);
});

test("the guard: a hop is refused when ANY address its name resolves to is refused", () => {
  assert.equal(pickAddress(["93.184.216.34"], 443), "93.184.216.34");
  assert.equal(pickAddress(["2606:4700:4700::1111", "93.184.216.34"], 443), "93.184.216.34", "IPv4 first");
  assert.equal(pickAddress(["2606:4700:4700::1111"], 443), "2606:4700:4700::1111");
  assert.equal(pickAddress([], 443), null);
  for (const bad of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fd00::1"]) {
    assert.equal(pickAddress([bad], 80), null, bad);
    assert.equal(pickAddress(["93.184.216.34", bad], 80), null, `a public address beside ${bad}`);
  }
  // the test seam lets one address through on one port only
  const allow = { address: "127.0.0.1", port: 5555 };
  assert.equal(pickAddress(["127.0.0.1"], 5555, allow), "127.0.0.1");
  assert.equal(pickAddress(["127.0.0.1"], 5556, allow), null);
  assert.equal(pickAddress(["127.0.0.2"], 5555, allow), null);
  assert.equal(pickAddress(["127.0.0.1", "10.0.0.1"], 5555, allow), null);
  assert.equal(urlRefused(new URL("http://127.0.0.1:5555/"), allow), false);
  assert.equal(urlRefused(new URL("http://127.0.0.1:5556/"), allow), true);
  assert.equal(urlRefused(new URL("http://127.0.0.1/"), allow), true);
  assert.equal(urlRefused(new URL("http://user@127.0.0.1:5555/"), allow), true);
});

// ---- the guard against a real server on 127.0.0.1 ---------------------------------------------------------------------

let server: http.Server;
let port = 0;
const seen: { url: string; headers: http.IncomingHttpHeaders }[] = [];
const PAGE = "<html><body><p>hello there</p></body></html>";
before(async () => {
  server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    const to = (location: string) => res.writeHead(302, { location }).end();
    const u = new URL(req.url ?? "/", "http://x");
    switch (u.pathname) {
      case "/page": return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
      case "/gzip": return void res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(zlib.gzipSync(PAGE));
      case "/bomb": return void res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(zlib.gzipSync(Buffer.alloc(400_000, 0x61)));
      case "/json": return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
      case "/notype": return void res.writeHead(200).end(PAGE);
      case "/big": return void res.writeHead(200, { "content-type": "text/html", "content-length": "5000" }).end("a".repeat(5000));
      case "/stream": {
        res.writeHead(200, { "content-type": "text/html" });
        res.write("a".repeat(3000));
        return void res.end("a".repeat(3000));
      }
      case "/403": return void res.writeHead(403, { "content-type": "text/html" }).end("secret words of the server");
      case "/hang": return; // never answers
      case "/slow": {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.write("<html>");
      }
      case "/hops": {
        const n = Number(u.searchParams.get("n"));
        return void to(n > 0 ? `/hops?n=${n - 1}` : "/page");
      }
      case "/to-private": return void to("http://10.0.0.1/");
      case "/to-metadata": return void to("http://169.254.169.254/latest/meta-data/");
      case "/to-loopback6": return void to("http://[::1]/");
      case "/to-mapped": return void to("http://[::ffff:127.0.0.1]/");
      case "/to-other-port": return void to(`http://127.0.0.1:${port + 1}/page`);
      case "/to-default-port": return void to("http://127.0.0.1/page");
      case "/to-name": return void to(`http://inside.test:${port}/page`);
      case "/to-file": return void to("file:///etc/passwd");
      case "/to-creds": return void to(`http://user:pw@127.0.0.1:${port}/page`);
      case "/picture": return void res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([1, 2, 3]));
      default: return void res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** The guard with its test seam: this test's server and nothing else, and names resolved from a table. */
const seamed = (names: Record<string, string[]> = {}) =>
  makeGuardedFetch({
    allow: { address: "127.0.0.1", port },
    resolve: async (host) => {
      if (!(host in names)) throw new Error("ENOTFOUND");
      return names[host];
    },
  });
const at = (p: string) => `http://127.0.0.1:${port}${p}`;

test("the guard, against a server: a page is read, as a generic client", async () => {
  seen.length = 0;
  const res = await seamed()(at("/page?x=1"), { want: "page" });
  assert.deepEqual(res, { ok: true, url: at("/page?x=1"), status: 200, contentType: "text/html", body: Buffer.from(PAGE) });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "/page?x=1");
  assert.equal(seen[0].headers["user-agent"], "token-index-reader/0.1");
  assert.equal(USER_AGENT, "token-index-reader/0.1");
  assert.equal(seen[0].headers.host, `127.0.0.1:${port}`);
  for (const h of ["cookie", "authorization", "referer", "origin", "from"]) assert.equal(seen[0].headers[h], undefined, h);
});

test("the guard, against a server: without the seam the same address is refused and never asked", async () => {
  seen.length = 0;
  assert.deepEqual(await guardedFetch(at("/page"), { want: "page" }), { ok: false, error: "blocked", status: null });
  assert.deepEqual(await guardedFetch("http://127.0.0.1/page", { want: "page" }), { ok: false, error: "blocked", status: null });
  assert.deepEqual(await guardedFetch("http://[::1]/", { want: "page" }), { ok: false, error: "blocked", status: null });
  assert.deepEqual(await guardedFetch("not a link", { want: "page" }), { ok: false, error: "blocked", status: null });
  assert.deepEqual(await guardedFetch("ipfs://bafy/x.png", { want: "picture" }), { ok: false, error: "blocked", status: null });
  assert.equal(seen.length, 0);
});

test("the guard, against a server: a redirect to a refused address is refused, at every hop", async () => {
  const get = seamed({ "inside.test": ["10.0.0.1"] });
  for (const p of ["/to-private", "/to-metadata", "/to-loopback6", "/to-mapped", "/to-other-port", "/to-default-port", "/to-name", "/to-file", "/to-creds"]) {
    seen.length = 0;
    assert.deepEqual(await get(at(p), { want: "page" }), { ok: false, error: "blocked", status: null }, p);
    assert.equal(seen.length, 1, `${p}: only the first hop was asked`);
  }
});

test("the guard, against a server: names are resolved once and every answer is checked", async () => {
  seen.length = 0;
  const get = seamed({ "site.test": ["127.0.0.1"], "mixed.test": ["127.0.0.1", "10.0.0.1"], "public-and-private.test": ["93.184.216.34", "192.168.1.1"], "nowhere.test": [] });
  const ok = await get(`http://site.test:${port}/page`, { want: "page" });
  assert.equal(ok.ok, true);
  assert.equal(seen[0].headers.host, `site.test:${port}`, "the request is pinned to the address, and still names the host");
  assert.deepEqual(await get(`http://mixed.test:${port}/page`, { want: "page" }), { ok: false, error: "blocked", status: null });
  assert.deepEqual(await get(`http://public-and-private.test:${port}/page`, { want: "page" }), { ok: false, error: "blocked", status: null });
  assert.deepEqual(await get(`http://nowhere.test:${port}/page`, { want: "page" }), { ok: false, error: "unreachable", status: null });
  assert.deepEqual(await get(`http://unknown.test:${port}/page`, { want: "page" }), { ok: false, error: "unreachable", status: null });
  assert.equal(seen.length, 1);
});

test("the guard, against a server: at most 3 redirects", async () => {
  const get = seamed();
  assert.equal(GUARD_LIMITS.redirects, 3);
  const three = await get(at("/hops?n=2"), { want: "page" });
  assert.equal(three.ok && three.url, at("/page"));
  assert.deepEqual(await get(at("/hops?n=3"), { want: "page" }), { ok: false, error: "unreachable", status: null });
});

test("the guard, against a server: the type, the size and the time are limited, and an error holds no word of the answer", async () => {
  const get = seamed();
  assert.deepEqual(await get(at("/json"), { want: "page" }), { ok: false, error: "not-html", status: 200 });
  assert.deepEqual(await get(at("/notype"), { want: "page" }), { ok: false, error: "not-html", status: 200 });
  assert.deepEqual(await get(at("/picture"), { want: "page" }), { ok: false, error: "not-html", status: 200 });
  const picture = await get(at("/picture"), { want: "picture" });
  assert.equal(picture.ok && picture.body.length, 3);
  assert.deepEqual(await get(at("/big"), { want: "page", maxBytes: 4999 }), { ok: false, error: "too-large", status: 200 }, "by the stated length");
  assert.equal((await get(at("/big"), { want: "page", maxBytes: 5000 })).ok, true);
  assert.deepEqual(await get(at("/stream"), { want: "page", maxBytes: 5999 }), { ok: false, error: "too-large", status: 200 }, "counted while read");
  assert.equal((await get(at("/stream"), { want: "page", maxBytes: 6000 })).ok, true);
  const gz = await get(at("/gzip"), { want: "page" });
  assert.equal(gz.ok && gz.body.toString(), PAGE);
  assert.deepEqual(await get(at("/bomb"), { want: "page", maxBytes: 100_000 }), { ok: false, error: "too-large", status: 200 }, "counted after it is unpacked");
  const denied = await get(at("/403"), { want: "page" });
  assert.deepEqual(denied, { ok: false, error: "http", status: 403 });
  assert.equal(JSON.stringify(denied).includes("secret"), false);
  assert.deepEqual(await get(at("/missing"), { want: "page" }), { ok: false, error: "http", status: 404 });
  const started = Date.now();
  assert.deepEqual(await get(at("/hang"), { want: "page", timeoutMs: 200 }), { ok: false, error: "timeout", status: null });
  assert.deepEqual(await get(at("/slow"), { want: "page", timeoutMs: 200 }), { ok: false, error: "timeout", status: null }, "the limit covers the body too");
  assert.ok(Date.now() - started < 5000);
});

/** A small name server on 127.0.0.1. `answer` gives the addresses of a name and kind, "none" (the name is there without that kind), "missing" (no such name), "broken", or null to stay silent. */
async function nameServer(answer: (name: string, type: 1 | 28) => string[] | "none" | "missing" | "broken" | null) {
  const asked: string[] = [];
  const socket = dgram.createSocket("udp4");
  socket.on("message", (msg, from) => {
    let at = 12;
    const labels: string[] = [];
    while (msg[at] !== 0) { labels.push(msg.toString("latin1", at + 1, at + 1 + msg[at])); at += msg[at] + 1; }
    const type = msg.readUInt16BE(at + 1) as 1 | 28;
    const name = labels.join(".");
    asked.push(`${name} ${type === 1 ? "A" : "AAAA"}`);
    const said = answer(name, type);
    if (said === null) return;
    const list = Array.isArray(said) ? said : [];
    const head = Buffer.from(msg.subarray(0, 12));
    head.writeUInt16BE(0x8180 | (said === "missing" ? 3 : said === "broken" ? 2 : 0), 2);
    head.writeUInt16BE(list.length, 6);
    head.writeUInt32BE(0, 8);
    const records = list.map((address) => {
      const data = type === 1 ? Buffer.from(address.split(".").map(Number)) : Buffer.from((parseIpv6(address) ?? []).flatMap((g) => [g >> 8, g & 255]));
      const fixed = Buffer.from([0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, data.length]);
      return Buffer.concat([fixed, data]);
    });
    socket.send(Buffer.concat([head, msg.subarray(12, at + 5), ...records]), from.port, from.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return { asked, servers: [`127.0.0.1:${socket.address().port}`], close: () => new Promise<void>((resolve) => socket.close(() => resolve())) };
}

test("the guard's own lookup: both kinds of address, one kind missing is no failure, any other failure is one", async () => {
  const ns = await nameServer((name, type) => {
    if (name === "both.test") return type === 1 ? ["93.184.216.34"] : ["2606:4700:4700::1111"];
    if (name === "four.test") return type === 1 ? ["93.184.216.34", "10.0.0.1"] : "none";
    if (name === "six.test") return type === 1 ? "missing" : ["2606:4700:4700::1111"];
    if (name === "half.test") return type === 1 ? ["93.184.216.34"] : "broken";
    return "missing";
  });
  try {
    const resolve = systemResolver(ns.servers);
    assert.deepEqual(await resolve("both.test"), ["93.184.216.34", "2606:4700:4700::1111"]);
    assert.deepEqual(ns.asked.slice(0, 2).sort(), ["both.test A", "both.test AAAA"]);
    assert.deepEqual(await resolve("four.test"), ["93.184.216.34", "10.0.0.1"], "every address, so the private one beside it is seen");
    assert.deepEqual(await resolve("six.test"), ["2606:4700:4700::1111"]);
    assert.deepEqual(await resolve("nowhere.test"), []);
    await assert.rejects(resolve("half.test"), "an address that could not be checked is not taken for one that is not there");
    const get = makeGuardedFetch({ resolve });
    assert.deepEqual(await get("http://four.test/", { want: "page" }), { ok: false, error: "blocked", status: null });
    assert.deepEqual(await get("http://nowhere.test/", { want: "page" }), { ok: false, error: "unreachable", status: null });
  } finally {
    await ns.close();
  }
});

test("the guard's own lookup is given up the moment the time limit is reached", async () => {
  const ns = await nameServer(() => null);
  try {
    const real = systemResolver(ns.servers);
    let ended: Promise<unknown> = Promise.resolve();
    const get = makeGuardedFetch({
      resolve: (host, onCancel) => {
        const work = real(host, onCancel);
        ended = work.then(() => "answered", (error: { code?: string }) => error.code);
        return work;
      },
    });
    const started = Date.now();
    assert.deepEqual(await get("http://silent.test/", { want: "page", timeoutMs: 200 }), { ok: false, error: "timeout", status: null });
    assert.equal(await ended, "ECANCELLED");
    assert.ok(Date.now() - started < 1_800, "not left waiting for the name server's own time to run out");
  } finally {
    await ns.close();
  }
});

test("the guard, against a server: a refused connection is a code, not an exception", async () => {
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const gone = (closed.address() as AddressInfo).port;
  await new Promise((resolve) => closed.close(resolve));
  const get = makeGuardedFetch({ allow: { address: "127.0.0.1", port: gone } });
  assert.deepEqual(await get(`http://127.0.0.1:${gone}/`, { want: "page" }), { ok: false, error: "refused", status: null });
});

// ---- what is kept of a link --------------------------------------------------------------------------------------------

test("cleanUrl keeps only web addresses, with no credentials", () => {
  assert.equal(src.cleanUrl("https://example.com"), "https://example.com/");
  assert.equal(src.cleanUrl("  http://example.com/a b  "), "http://example.com/a%20b");
  for (const bad of [null, undefined, "", "example.com", "ipfs://bafy", "javascript:alert(1)", "data:text/html,x", "ftp://example.com/", "https://user:pw@example.com/", `https://example.com/${"a".repeat(3000)}`])
    assert.equal(src.cleanUrl(bad), null, String(bad).slice(0, 40));
});

test("siteKey is the last two labels of the host", () => {
  assert.equal(src.siteKey("https://docs.jup.ag/start"), "jup.ag");
  assert.equal(src.siteKey("https://JUP.AG"), "jup.ag");
  assert.equal(src.siteKey("https://a.b.example.com:443/x"), "example.com");
  assert.equal(src.siteKey("not a link"), null);
  assert.equal(src.siteKey(null), null);
  assert.equal(src.siteKey(""), null);
});

test("githubOwner reads the owner of a GitHub link, in lowercase", () => {
  assert.equal(src.githubOwner("https://github.com/Jup-Ag/core"), "jup-ag");
  assert.equal(src.githubOwner("http://www.github.com/solana-labs"), "solana-labs");
  assert.equal(src.githubOwner("https://github.com/a/b.git"), "a");
  for (const bad of ["https://gitlab.com/a/b", "https://github.com.evil.example/a/b", "https://evil.example/github.com/a", "github.com/a/b", "https://github.com/", "https://github.com/../x", "https://github.com/./x"])
    assert.equal(src.githubOwner(bad), null, bad);
});

// ---- the page parsing ---------------------------------------------------------------------------------------------------

const MINT = "So11111111111111111111111111111111111111112";

test("parsePage: text outside tags and hidden blocks, GitHub links, a documents link, the token's address", () => {
  const html = `<!doctype html><html><head><title>Sample</title><style>body { color: red }</style>
    <script>var hidden = "words words words words";</script><SCRIPT type="x">more</SCRIPT></head>
    <body><h1>Hello   world</h1><noscript>turn it on</noscript><svg><text>drawn</text></svg>
    <a href="https://github.com/sample-org/sample-repo.git">code</a> <a href='https://github.com/sample-org/sample-repo/issues'>issues</a>
    <a href="https://github.com/sample-org">org</a> <a href="https://github.com/sponsors/x">s</a> <a href="https://github.com/login">l</a>
    <a href="https://gitlab.com/a/b">other</a> <a href="/docs/start">docs</a> <a href="https://docs.other.example/">d2</a>
    <p>token: ${MINT}</p></body></html>`;
  const page = src.parsePage(html, "https://sample.example/home", MINT);
  assert.deepEqual(page.githubLinks, ["https://github.com/sample-org/sample-repo", "https://github.com/sample-org"]);
  assert.equal(page.docsLink, "https://sample.example/docs/start");
  assert.equal(page.mentionsMint, true);
  assert.equal(page.textLen, " Sample Hello world code issues org s l other docs d2 token: So11111111111111111111111111111111111111112 ".length);
  assert.deepEqual(src.parsePage("<p>plain</p>", "https://sample.example/", MINT), { textLen: " plain ".length, githubLinks: [], docsLink: null, mentionsMint: false, parked: false, namesCoin: false });
  assert.equal(src.parsePage("<p>x</p>", "https://sample.example/", "").mentionsMint, false);
});

test("parsePage: GitHub's own pages and pump.fun's documents are nobody's code", () => {
  const html = ["pump-fun/pump-public-docs", "Pump-Fun", "users/someone", "marketplace/actions", "sample-org/x"].map((p) => `<a href="https://github.com/${p}">c</a>`).join("");
  assert.deepEqual(src.parsePage(html, "https://sample.example/", MINT).githubLinks, ["https://github.com/sample-org/x"]);
});

test("parsePage: the page of a parked, expired or for-sale domain is told from a site", () => {
  const parked = (html: string, url = "https://sample.example/") => src.parsePage(html, url, MINT).parked;
  assert.equal(parked(`<!DOCTYPE html><html><head><script>window.onload=function(){window.location.href="/lander"}</script></head></html>`), true);
  assert.equal(parked("<p>anything</p>", "https://ww38.sample.example/"), true);
  assert.equal(parked("<p>anything</p>", "https://www.hugedomains.com/domain_profile.cfm?d=sample"), true);
  assert.equal(parked(`<title>sample.example</title><meta name="description" content="Links related to sample.example. Buy this domain.">`), true);
  assert.equal(parked("<h2>Domain registration has\n   expired.</h2>"), true);
  // a page that speaks of domains, links to a page called lander, or has almost no words is still a site
  assert.equal(parked(`<p>Buy this domain</p><p>${"many words of a real page ".repeat(150)}</p>`), false);
  assert.equal(parked(`<a href="/lander">land</a>`), false);
  assert.equal(parked("<title></title><div id=root></div>"), false);
  assert.equal(parked("<script>const s = 'this domain is for sale'</script><p>hello</p>"), false);
});

test("parsePage: a page names a coin by its name or ticker as a whole word, in its words, its description or its host", () => {
  const names = (html: string, name: string, symbol: string, url = "https://site.example/") => src.parsePage(html, url, MINT, { name, symbol }).namesCoin;
  assert.equal(names("<title>The Sample  Coin</title>", "sample coin", "SMP"), true);
  assert.equal(names("<p>get $SMP now</p>", "Another Name", "SMP"), true);
  assert.equal(names("<p>SMPL and unSMP</p>", "Another Name", "SMP"), false);
  assert.equal(names(`<meta content="Fart Coin official">`, "FartCoin", "FRTC"), true, "with the spaces taken out");
  assert.equal(names("<p>x</p>", "Popfrog", "PF", "https://www.popfrogcto.example/"), true);
  assert.equal(names("<p>Salt &amp; Pepper</p>", "salt & pepper", "SP"), true);
  assert.equal(names("<title>Æ LABS</title>", "Æ Coin", "Æ"), true);
  assert.equal(names("<p>a b c</p>", "", "A"), false, "one plain letter says nothing");
  assert.equal(names(`<script>var sample = "smp"</script><div class="smp">guide to forex</div>`, "sample", "SMP"), false, "only what a reader sees");
  assert.equal(src.parsePage("<p>smp</p>", "https://site.example/", MINT).namesCoin, false);
});

test("parsePage: a documents link is kept only as a web address, and at most five code links", () => {
  assert.equal(src.parsePage(`<a href="javascript:alert('/docs/')">x</a><a href="whitepaper.pdf">w</a>`, "https://sample.example/a/", MINT).docsLink, "https://sample.example/a/whitepaper.pdf");
  assert.equal(src.parsePage(`<a href="ftp://docs.sample.example/x">x</a>`, "https://sample.example/", MINT).docsLink, null);
  assert.equal(src.parsePage(`<a href="https://sample.gitbook.io/x">x</a>`, "https://sample.example/", MINT).docsLink, "https://sample.gitbook.io/x");
  const many = Array.from({ length: 9 }, (_, i) => `<a href="https://github.com/o/r${i}">r</a>`).join("");
  assert.equal(src.parsePage(many, "https://sample.example/", MINT).githubLinks.length, 5);
});

test("parsePage: a page built to be slow to read is read in one pass", () => {
  const started = Date.now();
  const hostile = "<script ".repeat(150_000) + "<svg".repeat(50_000) + "<".repeat(100_000) + `href="${"a".repeat(100_000)}#`.repeat(3);
  assert.equal(hostile.length > 1_500_000, true);
  const page = src.parsePage(hostile, "https://sample.example/", MINT);
  assert.equal(page.textLen <= 1, true, "an opening script tag that never closes hides the rest");
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
});

// ---- the fixed API hosts, answered by a stand-in fetch --------------------------------------------------------------

type Call = { url: string; headers: Record<string, string> };
type Reply = { status?: number; json?: unknown; text?: string; headers?: Record<string, string>; from?: string };
/** Swaps the global fetch for one that answers from `route`, and hands back what was asked. */
function standIn(route: (url: URL) => Reply | undefined): { calls: Call[]; restore: () => void } {
  const real = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    const reply = route(new URL(url)) ?? { status: 404 };
    const status = reply.status ?? 200;
    const res = new Response(status === 204 ? null : (reply.text ?? JSON.stringify(reply.json ?? null)), { status, headers: reply.headers });
    if (reply.from) Object.defineProperty(res, "url", { value: reply.from });
    return res;
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

const MINT_A = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const MINT_B = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const MINT_C = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";

test("jupiterVerified: the row mapping keeps the figures that can be right, fixes the two flags, and leaves wrapped assets out", async () => {
  const io = standIn(() => ({
    json: [
      { id: MINT_A, name: "  Sample One\u0000 ", symbol: "SMP1", icon: "https://img.sample.example/a.png", website: "https://one.sample.example", twitter: "https://x.com/sample", holderCount: 1234.9,
        liquidity: 5, mcap: 900, usdPrice: 0.00000165, priceBlockId: 484_900_000, fdv: 7, launchpad: "pump.fun", graduatedAt: "2024-01-02T04:04:05Z", telegram: "https://t.me/sample_group", discord: "javascript:x", stats1h: { priceChange: -0.4 }, stats24h: { buyVolume: 3, numTraders: 219.2, priceChange: 2.25, holderChange: -0.1, numBuys: 14, numSells: 15 }, isVerified: true, tags: ["verified", "community"], firstPool: { createdAt: "2024-01-02T03:04:05Z" },
        audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, topHoldersPercentage: 18.5, devMints: 3, devBalancePercentage: 0.25 } },
      // Jupiter omits the flag when an authority is still set, and names the authority instead
      { id: MINT_B, name: "Sample Two", symbol: "SMP2", launchpad: "pump.fun", mintAuthority: "SomeAuthority", freezeAuthority: "SomeAuthority", liquidity: 40, usdPrice: 0, priceBlockId: 484_999_000, stats24h: { priceChange: -100.5, holderChange: "2", numBuys: -3 }, website: "javascript:alert(1)", icon: "ipfs://bafy/x.png", audit: { topHoldersPercentage: 140 }, firstPool: { createdAt: "soon" } },
      { id: MINT_C, name: "Sample Three", symbol: "SMP3", launchpad: "pump.fun", usdPrice: 2, mcap: -1, dev: MINT_A, stats24h: { numTraders: -1 }, audit: { devMints: "many", devBalancePercentage: -5 } },
      // an address that ends in "pump" and another launchpad's name prove nothing: only the field, exactly
      { id: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", name: "No launchpad", symbol: "NLP" },
      { id: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", name: "Other launchpad", symbol: "OLP", launchpad: "Pump.fun" },
      { id: "So11111111111111111111111111111111111111112", name: "Wrapped", symbol: "WRP", launchpad: "pump.fun", priceBlockId: 485_000_000, tags: ["verified", "lst"] },
      { id: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", name: "Stable", symbol: "STB", launchpad: "pump.fun", tags: ["stable"] },
      { id: "not-an-address", launchpad: "pump.fun", name: "Bad", symbol: "BAD" },
      { id: MINT_A, launchpad: "pump.fun", name: "Twice", symbol: "TWO" },
      { id: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", name: "No ticker", symbol: "  ", launchpad: "pump.fun" },
      null, "words", 7,
    ],
  }));
  try {
    const before = Date.now();
    const rows = await src.jupiterVerified();
    assert.deepEqual(rows.map((r) => [r.mint, r.size]), [[MINT_A, 900], [MINT_B, 40], [MINT_C, 0]]);
    assert.deepEqual(rows[0].market, {
      symbol: "SMP1", name: "Sample One", icon: "https://img.sample.example/a.png", website: "https://one.sample.example/", twitter: "https://x.com/sample", verified: true, holders: 1234,
      firstPoolAt: "2024-01-02T03:04:05.000Z", mintDisabled: true, freezeDisabled: true, topHoldersPct: 18.5,
      launchpad: "pump.fun", graduatedAt: "2024-01-02T04:04:05.000Z", telegram: "https://t.me/sample_group", discord: null, traders24h: 219, creatorCoins: 3, creatorPct: 0.25,
      priceUsd: 0.00000165, priceAt: rows[0].market.priceAt, marketCapUsd: 900, change1h: -0.4, change24h: 2.25, holderChange24h: -0.1, buys24h: 14, sells24h: 15, liquidityUsd: 5,
    });
    // 100,000 slots before the newest slot of the whole answer, a wrapped asset's here, at 216 ms a slot: 6 hours
    const age = before - Date.parse(rows[0].market.priceAt ?? "");
    assert.ok(Math.abs(age - 100_000 * src.SLOT_MS) < 2_000, String(age));
    const bare = { launchpad: "pump.fun", graduatedAt: null, telegram: null, discord: null, traders24h: null, creatorCoins: null, ...NO_FIGURES };
    assert.deepEqual(rows[1].market, { symbol: "SMP2", name: "Sample Two", icon: "ipfs://bafy/x.png", website: null, twitter: null, verified: false, holders: null, firstPoolAt: null, mintDisabled: false, freezeDisabled: false, topHoldersPct: 100, ...bare, creatorPct: null, liquidityUsd: 40 }, "a price of 0, a fall of more than all, text and a count under 0 are not figures");
    assert.deepEqual(rows[2].market, { symbol: "SMP3", name: "Sample Three", icon: null, website: null, twitter: null, verified: false, holders: null, firstPoolAt: null, mintDisabled: null, freezeDisabled: null, topHoldersPct: null, ...bare, creatorPct: 0, priceUsd: 2 }, "a price with no slot has no age");
    assert.equal(io.calls.length, 1);
    assert.equal(io.calls[0].url, "https://api.jup.ag/tokens/v2/tag?query=verified");
    assert.deepEqual(io.calls[0].headers, { accept: "application/json", "user-agent": "token-index-reader/0.1" });
  } finally {
    io.restore();
  }
});

test("jupiterVerified: the answer may be 16 MB and no more", async () => {
  const MB = 1024 * 1024;
  const sized = (bytes: number) => `[${JSON.stringify({ id: MINT_A, name: "Sample One", symbol: "SMP1", launchpad: "pump.fun" })}${" ".repeat(bytes)}]`;
  let io = standIn(() => ({ text: sized(15 * MB) }));
  try {
    assert.equal((await src.jupiterVerified()).length, 1);
  } finally {
    io.restore();
  }
  io = standIn(() => ({ text: sized(17 * MB) }));
  try {
    await assert.rejects(src.jupiterVerified(), /size limit/);
  } finally {
    io.restore();
  }
});

test("the API reads: a failure names the service and the status, never the answer", async () => {
  let io = standIn(() => ({ status: 500, text: "secret words of the server" }));
  try {
    await assert.rejects(src.jupiterVerified(), (e: Error) => e.message === "Jupiter verified list: HTTP 500");
    await assert.rejects(src.jupiterOne(MINT_A), (e: Error) => e.message === "Jupiter search: HTTP 500");
  } finally {
    io.restore();
  }
  io = standIn(() => ({ text: "<html>not json, secret words</html>" }));
  try {
    await assert.rejects(src.jupiterOne(MINT_A), (e: Error) => e.message === "Jupiter search: the answer is not JSON");
  } finally {
    io.restore();
  }
  io = standIn(() => ({ json: [], from: "https://elsewhere.example/tokens" }));
  try {
    await assert.rejects(src.jupiterOne(MINT_A), (e: Error) => e.message === "Jupiter search: answered from another host");
  } finally {
    io.restore();
  }
  const real = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("connect failed to https://api.jup.ag with header secret"); }) as typeof fetch;
  try {
    await assert.rejects(src.jupiterOne(MINT_A), (e: Error) => e.message === "Jupiter search: no answer" && e.cause === undefined);
  } finally {
    globalThis.fetch = real;
  }
});

test("jupiterOne: the token with that very address, or null; an address that is not one is never sent", async () => {
  const io = standIn(() => ({ json: [{ id: MINT_B, name: "Other", symbol: "OTH" }, { id: MINT_A, name: "Sample One", symbol: "SMP1", isVerified: true }] }));
  try {
    assert.equal((await src.jupiterOne(MINT_A))?.name, "Sample One");
    assert.equal(await src.jupiterOne(MINT_C), null);
    assert.equal(io.calls[0].url, `https://api.jup.ag/tokens/v2/search?query=${MINT_A},So11111111111111111111111111111111111111112`, "wrapped SOL is asked for beside it: its price says which slot is now");
    const before = io.calls.length;
    assert.equal(await src.jupiterOne("../../admin?x=1"), null);
    assert.equal(await src.jupiterOne(""), null);
    assert.equal(io.calls.length, before);
  } finally {
    io.restore();
  }
});

test("creatorPct: the share as given; no share but a creator named is 0; no creator, or a share that does not read, is not known", async () => {
  const of = async (more: Record<string, unknown>) => {
    const io = standIn(() => ({ json: [{ id: MINT_A, name: "One", symbol: "ONE", ...more }] }));
    try { return (await src.jupiterOne(MINT_A))?.creatorPct; } finally { io.restore(); }
  };
  assert.equal(await of({ dev: MINT_B, audit: { devBalancePercentage: 3.5 } }), 3.5);
  assert.equal(await of({ dev: MINT_B, audit: { devMints: 2 } }), 0);
  assert.equal(await of({ dev: MINT_B }), 0);
  assert.equal(await of({ audit: { devMints: 2 } }), null);
  assert.equal(await of({ dev: "not an address", audit: {} }), null);
  assert.equal(await of({ dev: MINT_B, audit: { devBalancePercentage: "odd" } }), null);
});

test("jupiterOne: the price's age is counted from wrapped SOL's slot, and is not known without it", async () => {
  const coin = { id: MINT_A, name: "One", symbol: "ONE", usdPrice: 0.5, priceBlockId: 1_000_000 };
  const read = async (json: unknown[]) => { const io = standIn(() => ({ json })); try { return await src.jupiterOne(MINT_A); } finally { io.restore(); } };
  const now = Date.now();
  const at = Date.parse((await read([coin, { id: "So11111111111111111111111111111111111111112", priceBlockId: 1_500_000 }]))?.priceAt ?? "");
  assert.ok(Math.abs(now - at - 500_000 * src.SLOT_MS) < 2_000);
  const alone = await read([coin]);
  assert.deepEqual([alone?.priceUsd, alone?.priceAt], [0.5, null]);
});

// ---- GitHub -------------------------------------------------------------------------------------------------------------

const SUNDAY = 1_700_352_000; // 2023-11-19T00:00:00Z, a Sunday
const weeksOf = (totals: (i: number) => number, n = 52) => Array.from({ length: n }, (_, i) => ({ week: SUNDAY + i * 604_800, total: totals(i), days: [0, 0, 0, 0, 0, 0, 0] }));
const repoJson = (full: string, more: Record<string, unknown> = {}) => ({
  full_name: full, html_url: "https://evil.example/not-github", fork: false, archived: false, homepage: "https://one.sample.example", license: { spdx_id: "MIT" },
  created_at: "2021-05-01T00:00:00Z", pushed_at: "2026-12-01T10:00:00Z", stargazers_count: 12, ...more,
});
/** GitHub as a stand-in: one repository's two answers, with the budget counting down from `start`. */
function github(start: number, over: (url: URL) => Reply | undefined = () => undefined) {
  let left = start;
  return standIn((url) => {
    assert.equal(url.host, "api.github.com");
    left -= 1;
    const headers = { "x-ratelimit-remaining": String(left), "x-ratelimit-reset": "4102444800" };
    const special = over(url);
    if (special) return { ...special, headers: { ...headers, ...special.headers } };
    const p = url.pathname;
    if (p.endsWith("/stats/commit_activity")) return { json: weeksOf((i) => i), headers };
    if (/^\/repos\/[^/]+\/[^/]+$/.test(p)) return { json: repoJson(p.slice("/repos/".length)), headers };
    return { status: 404, headers };
  });
}
const withToken = async (token: string | undefined, run: () => Promise<void>) => {
  const saved = process.env.GITHUB_TOKEN;
  if (token === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = token;
  try {
    await run();
  } finally {
    if (saved === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved;
  }
};

test("readRepo: one repository costs two requests, and the budget follows GitHub's headers", async () => {
  await withToken(undefined, async () => {
    const io = github(60);
    try {
      const dev = await src.readRepo("https://github.com/sample-org/sample-repo.git");
      assert.ok(dev);
      assert.deepEqual({ ...dev, weeks: null }, {
        repo: "sample-org/sample-repo", url: "https://github.com/sample-org/sample-repo", source: "website", fork: false, license: "MIT",
        createdAt: "2021-05-01T00:00:00.000Z", pushedAt: "2026-12-01T10:00:00.000Z", stars: 12, weeks: null,
        repos: ["sample-org/sample-repo"], homepage: "https://one.sample.example/",
      });
      assert.equal("confirmed" in dev, false);
      assert.equal(dev.weeks.length, 52);
      assert.deepEqual(dev.weeks[0], [SUNDAY, 0]);
      assert.deepEqual(dev.weeks[51], [SUNDAY + 51 * 604_800, 51]);
      assert.deepEqual(io.calls.map((c) => new URL(c.url).pathname), ["/repos/sample-org/sample-repo", "/repos/sample-org/sample-repo/stats/commit_activity"]);
      for (const c of io.calls) {
        assert.equal(c.headers.authorization, undefined, "no token set, no header");
        assert.equal(c.headers["user-agent"], "token-index-reader/0.1");
      }
      // the budget arithmetic: 60 at the start, two spent
      assert.deepEqual(src.githubBudget, { remaining: 58, resetAt: 4_102_444_800_000 });
      assert.equal(src.githubReady(58), true);
      assert.equal(src.githubReady(59), false);
      src.githubBudget.remaining = 0;
      assert.equal(src.githubReady(1), false);
      assert.equal(src.githubReady(0), true);
      src.githubBudget.resetAt = Date.now() - 1000;
      assert.equal(src.githubReady(1), true, "the hour has started over");
      src.githubBudget.resetAt = Date.now() + 60_000;
      assert.equal(src.githubReady(1), false);
    } finally {
      io.restore();
    }
  });
});

test("readRepo: the token goes to GitHub as a Bearer header only when it is set, and only if it is shaped like one", async () => {
  await withToken("sample_token_0123456789", async () => {
    const io = github(5000);
    try {
      await src.readRepo("https://github.com/sample-org/sample-repo");
      for (const c of io.calls) assert.equal(c.headers.authorization, "Bearer sample_token_0123456789");
    } finally {
      io.restore();
    }
  });
  await withToken("bad token\r\nx-injected: 1", async () => {
    const io = github(60);
    try {
      await src.readRepo("https://github.com/sample-org/sample-repo");
      for (const c of io.calls) assert.equal(c.headers.authorization, undefined);
    } finally {
      io.restore();
    }
  });
});

test("readRepo: an organisation reads one repository without a token and three with, added together", async () => {
  const org = (url: URL): Reply | undefined => {
    if (url.pathname !== "/users/sample-org/repos") return undefined;
    return { json: [
      repoJson("sample-org/small", { stargazers_count: 1, created_at: "2019-01-01T00:00:00Z", pushed_at: "2026-12-20T00:00:00Z", homepage: null }),
      repoJson("sample-org/a-fork", { stargazers_count: 999, fork: true }),
      repoJson("sample-org/shelved", { stargazers_count: 998, archived: true }),
      repoJson("sample-org/old-deprecated", { stargazers_count: 997 }),
      repoJson("sample-org/big", { stargazers_count: 50, license: { spdx_id: "NOASSERTION" }, homepage: "" }),
      repoJson("sample-org/middle", { stargazers_count: 20 }),
      repoJson("sample-org/tiny", { stargazers_count: 0 }),
      { full_name: "sample-org/../x" }, "words",
    ] };
  };
  await withToken(undefined, async () => {
    const io = github(60, org);
    try {
      const dev = await src.readRepo("https://github.com/sample-org");
      assert.deepEqual(dev?.repos, ["sample-org/big"]);
      assert.equal(dev?.license, null);
      assert.equal(io.calls.length, 2);
      assert.equal(new URL(io.calls[0].url).search, "?sort=pushed&per_page=20&type=owner");
    } finally {
      io.restore();
    }
  });
  await withToken("sample_token_0123456789", async () => {
    const io = github(5000, org);
    try {
      const dev = await src.readRepo("https://github.com/sample-org");
      assert.ok(dev);
      assert.deepEqual(dev.repos, ["sample-org/big", "sample-org/middle", "sample-org/small"]);
      assert.equal(dev.repo, "sample-org/big");
      assert.equal(dev.url, "https://github.com/sample-org/big");
      assert.equal(dev.stars, 50);
      assert.equal(dev.createdAt, "2019-01-01T00:00:00.000Z", "the oldest");
      assert.equal(dev.pushedAt, "2026-12-20T00:00:00.000Z", "the newest");
      assert.equal(dev.homepage, "https://one.sample.example/");
      assert.deepEqual(dev.weeks[51], [SUNDAY + 51 * 604_800, 153]);
      assert.equal(io.calls.length, 4);
      assert.equal(src.githubBudget.remaining, 4996);
    } finally {
      io.restore();
    }
  });
});

test("readRepo: Pending while GitHub computes, RateLimited when the hour is spent, null for no repository, never zero commits for a failed read", async () => {
  await withToken(undefined, async () => {
    let io = github(60, (url) => (url.pathname.endsWith("/stats/commit_activity") ? { status: 202, json: {} } : undefined));
    try {
      await assert.rejects(src.readRepo("https://github.com/sample-org/sample-repo"), (e: Error) => e instanceof src.Pending);
    } finally {
      io.restore();
    }
    io = github(1, (url) => (url.pathname.endsWith("/stats/commit_activity") ? { status: 403, text: "secret words" } : undefined));
    try {
      await assert.rejects(src.readRepo("https://github.com/sample-org/sample-repo"), (e: Error) => e instanceof src.RateLimited);
      assert.equal(src.githubBudget.remaining, 0);
    } finally {
      io.restore();
    }
    io = github(60, (url) => (url.pathname.endsWith("/stats/commit_activity") ? { status: 500, text: "secret words" } : undefined));
    try {
      await assert.rejects(src.readRepo("https://github.com/sample-org/sample-repo"), (e: Error) => e.message === "GitHub commit activity: HTTP 500" && !(e instanceof src.Pending) && !(e instanceof src.RateLimited));
    } finally {
      io.restore();
    }
    // an empty repository: GitHub answers 204, and that is 52 weeks of no commits ending this week
    io = github(60, (url) => (url.pathname.endsWith("/stats/commit_activity") ? { status: 204 } : undefined));
    try {
      const dev = await src.readRepo("https://github.com/sample-org/sample-repo");
      assert.equal(dev?.weeks.length, 52);
      assert.equal(dev?.weeks.every(([, n]) => n === 0), true);
      const last = dev?.weeks[51][0] as number;
      assert.equal(new Date(last * 1000).getUTCDay(), 0, "weeks start on Sunday");
      assert.equal(Date.now() / 1000 - last >= 0 && Date.now() / 1000 - last < 604_800, true, "the last is this week");
      assert.equal((dev?.weeks[51][0] as number) - (dev?.weeks[0][0] as number), 51 * 604_800);
    } finally {
      io.restore();
    }
    // fewer weeks than 52 are filled out in front
    io = github(60, (url) => (url.pathname.endsWith("/stats/commit_activity") ? { json: weeksOf(() => 2, 10) } : undefined));
    try {
      const dev = await src.readRepo("https://github.com/sample-org/sample-repo");
      assert.equal(dev?.weeks.length, 52);
      assert.deepEqual(dev?.weeks[42], [SUNDAY, 2]);
      assert.deepEqual(dev?.weeks[41], [SUNDAY - 604_800, 0]);
    } finally {
      io.restore();
    }
    io = github(60, () => ({ status: 404 }));
    try {
      assert.equal(await src.readRepo("https://github.com/sample-org/gone"), null);
      assert.deepEqual(io.calls.map((c) => new URL(c.url).pathname), ["/repos/sample-org/gone", "/users/sample-org/repos"]);
      const asked = io.calls.length;
      assert.equal(await src.readRepo("https://gitlab.com/a/b"), null);
      assert.equal(await src.readRepo("https://github.com/../.."), null);
      assert.equal(io.calls.length, asked, "what is not a GitHub link is never sent");
    } finally {
      io.restore();
    }
  });
});

test("readRepo: a failure of GitHub's is never read as no public code", async () => {
  await withToken(undefined, async () => {
    // a server error, or a 403 or 429 with requests left (GitHub's secondary limit), on the repository itself
    for (const status of [500, 502, 503, 403, 429]) {
      const io = github(60, (url) => (/^\/repos\/[^/]+\/[^/]+$/.test(url.pathname) ? { status, text: "secret words" } : undefined));
      try {
        await assert.rejects(src.readRepo("https://github.com/sample-org/sample-repo"), (e: Error) => e.message === `GitHub repository: HTTP ${status}` && !(e instanceof src.RateLimited), String(status));
        assert.equal(io.calls.length, 1, "and the owner's list is not asked after it");
      } finally {
        io.restore();
      }
    }
    // the same on the owner's list of repositories
    for (const status of [500, 403]) {
      const io = github(60, () => ({ status }));
      try {
        await assert.rejects(src.readRepo("https://github.com/sample-org"), (e: Error) => e.message === `GitHub repositories: HTTP ${status}`, String(status));
      } finally {
        io.restore();
      }
    }
    // not found, gone and taken down are answers: there is no public code there
    for (const status of [404, 410, 451]) {
      const io = github(60, () => ({ status }));
      try {
        assert.equal(await src.readRepo("https://github.com/sample-org/sample-repo"), null, String(status));
      } finally {
        io.restore();
      }
    }
  });
});

test("readSite and readIcon: an address the guard refuses is a code or nothing, and nothing is asked", async () => {
  const io = standIn(() => ({ json: {} }));
  try {
    assert.deepEqual(await src.readSite("http://127.0.0.1/", MINT), { url: "http://127.0.0.1/", ok: false, status: null, textLen: 0, githubLinks: [], docsLink: null, mentionsMint: false, error: "blocked" });
    assert.equal((await src.readSite("http://169.254.169.254/latest/meta-data/", MINT)).error, "blocked");
    assert.equal((await src.readSite("not a link", MINT)).error, "blocked");
    assert.equal(await src.readIcon("http://127.0.0.1/a.png"), null);
    assert.equal(await src.readIcon("ipfs://bafy/a.png"), null);
    assert.equal(await src.readIcon(""), null);
    assert.equal(io.calls.length, 0);
  } finally {
    io.restore();
  }
});
