// The coin pictures of the list on home and the coin view (spec S2.4): which uris name a content id, the digest check,
// the one gateway, the owner's hide list, the fetcher against a real server on 127.0.0.1 started here
// (scripts/fixture-ipfs.mjs, made-up files only) and every refusal against made-up answers, and the route's answers.
// Nothing here reaches the network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import { CID_PATTERN, DEFAULT_GATEWAY, base32Decode, base32Encode, bytesMatch, cidOfUri, hidden, isCid, parseGateway, parseHideList, rawCidOf, rawDigest } from "../lib/server/ipfs-cid";
import { PICTURE_LIMITS, PictureFetcher, type FetchLike, type PictureLimits } from "../lib/server/ipfs";

type Catalog = {
  pictures: Record<"png" | "jpeg" | "gif" | "webp" | "svg" | "bomb", string>;
  meta: Record<"png" | "jpeg" | "gif" | "webp" | "svg" | "bomb" | "hang" | "redirect" | "missing" | "http", string>;
  v0: string; pb: string; hang: string; redirect: string; missing: string;
  files: Map<string, { type: string; bytes: Buffer }>;
};
type Fixture = { rawCid(bytes: Uint8Array): string; buildCatalog(): Promise<Catalog>; serveFixture(c: Catalog, o: { port: number }): Promise<{ port: number; close(): Promise<void> }> };

let fx: Fixture;
let catalog: Catalog;
let server: { port: number; close(): Promise<void> };
let gateway: string;
before(async () => {
  fx = (await import(path.resolve("scripts/fixture-ipfs.mjs"))) as Fixture;
  catalog = await fx.buildCatalog();
  server = await fx.serveFixture(catalog, { port: 0 });
  gateway = `http://127.0.0.1:${server.port}`;
});
after(async () => {
  await server?.close();
});

const A = "So11111111111111111111111111111111111111112";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

// ---- content ids ------------------------------------------------------------------------------------------------------
test("a uri names a content id in four forms only, the whole id and nothing after it", () => {
  const raw = catalog.pictures.png;
  const pb = catalog.pb;
  const v0 = catalog.v0;
  assert.match(raw, CID_PATTERN);
  assert.equal(cidOfUri(`ipfs://${raw}`), raw);
  assert.equal(cidOfUri(`ipfs://${v0}`), v0);
  assert.equal(cidOfUri(`ipfs://ipfs/${pb}`), pb);
  assert.equal(cidOfUri(`https://example.com/ipfs/${raw}`), raw);
  assert.equal(cidOfUri(`https://gateway.example-host.io/ipfs/${v0}`), v0);
  assert.equal(cidOfUri(`https://${raw}.ipfs.example.net/`), raw);
  assert.equal(cidOfUri(`https://${raw}.ipfs.example.net`), raw);
  const refused = [
    `ipfs://${raw}/`, `ipfs://${raw}/x.png`, `ipfs://${raw}?x=1`, `ipfs://${raw}#x`, ` ipfs://${raw}`, `IPFS://${raw}`, `http://example.com/ipfs/${raw}`, `https://example.com/ipfs/${raw}/x`,
    `https://user@example.com/ipfs/${raw}`, `https://example.com:8080/ipfs/${raw}`, `https://example.com/foo/ipfs/${raw}`, `https://${v0}.ipfs.example.net/`, `https://${raw}.ipfs.example.net/x`,
    `ipfs://${raw.toUpperCase()}`, `ipfs://${raw.slice(0, -1)}`, `ipfs://${raw}a`, "ipfs://bafkreinotacontentid", "ipfs://", "", "https://example.com/sample.json", `ar://${raw}`, `data:image/png;base64,AAAA`,
    `https://${"a".repeat(260)}.com/ipfs/${raw}`,
  ];
  for (const uri of refused) assert.equal(cidOfUri(uri), null, uri);
  for (const value of [null, undefined, 5, {}, [`ipfs://${raw}`]]) assert.equal(cidOfUri(value), null);
  // an id of the right shape whose bytes do not read as a sha-256 content id is refused too
  const wrongHash = `b${base32Encode(Uint8Array.from([0x01, 0x55, 0x13, 0x20, ...new Uint8Array(32)]))}`;
  assert.equal(wrongHash.length, raw.length);
  assert.equal(isCid(wrongHash), false);
  const wrongCodec = `b${base32Encode(Uint8Array.from([0x01, 0x71, 0x12, 0x20, ...new Uint8Array(32)]))}`;
  assert.equal(isCid(wrongCodec), false);
  assert.equal(isCid(`Qm${"1".repeat(44)}`), false, "a v0 shape that decodes to other bytes");
});

test("base32 round-trips, refuses stray characters and spare bits, and a raw id carries its bytes' sha-256", () => {
  for (const n of [0, 1, 2, 3, 4, 5, 6, 31, 36]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
    assert.deepEqual(base32Decode(base32Encode(bytes)), bytes, String(n));
  }
  assert.equal(base32Decode("ab1"), null);
  assert.equal(base32Decode("AB"), null);
  assert.equal(base32Decode("ab"), null, "spare bits not zero");
  const bytes = catalog.files.get(catalog.pictures.png)!.bytes;
  assert.equal(rawCidOf(bytes), catalog.pictures.png, "the fixture's raw ids are the route's");
  assert.equal(fx.rawCid(bytes), rawCidOf(bytes));
  assert.deepEqual(Buffer.from(rawDigest(catalog.pictures.png)!), sha(bytes));
  assert.equal(rawDigest(catalog.v0), null, "a v0 id's digest is of a node no gateway hands out");
  assert.equal(rawDigest(catalog.pb), null);
  assert.equal(bytesMatch(catalog.pictures.png, bytes), true);
  assert.equal(bytesMatch(catalog.pictures.png, Buffer.concat([bytes, Buffer.from([0])])), false);
  assert.equal(bytesMatch(catalog.v0, Buffer.from("anything")), true);
  for (const cid of catalog.files.keys()) assert.ok(isCid(cid), cid);
});

test("the gateway is one bare https origin; plain http only to 127.0.0.1, and in a production build only with the local switch", () => {
  const dev = { production: false, localSwitch: false };
  const prod = { production: true, localSwitch: false };
  assert.deepEqual(parseGateway(undefined, prod), { base: DEFAULT_GATEWAY });
  assert.deepEqual(parseGateway("  ", prod), { base: DEFAULT_GATEWAY });
  assert.deepEqual(parseGateway("https://gw.example.com", prod), { base: "https://gw.example.com" });
  assert.deepEqual(parseGateway("https://gw.example.com/", prod), { base: "https://gw.example.com" });
  assert.deepEqual(parseGateway("https://gw.example.com:8443", prod), { base: "https://gw.example.com:8443" });
  assert.deepEqual(parseGateway("http://127.0.0.1:4805", dev), { base: "http://127.0.0.1:4805" });
  assert.deepEqual(parseGateway("http://127.0.0.1:4805", { production: true, localSwitch: true }), { base: "http://127.0.0.1:4805" });
  for (const [value, env] of [
    ["http://127.0.0.1:4805", prod], ["http://localhost:4805", dev], ["http://gw.example.com", dev], ["https://gw.example.com/ipfs", dev], ["https://gw.example.com/?x=1", dev],
    ["https://gw.example.com/#x", dev], ["https://u:p@gw.example.com", dev], ["ftp://gw.example.com", dev], ["not a url", dev], ["file:///etc", dev],
  ] as const) assert.ok("error" in parseGateway(value, env), value);
});

test("the hide list: mints separated by commas; one entry that is not a mint hides every picture", () => {
  const list = parseHideList(` ${A} , ,`);
  assert.deepEqual(list, { all: false, mints: new Set([A]) });
  assert.equal(hidden(list, A), true);
  assert.equal(hidden(list, "11111111111111111111111111111111"), false);
  assert.deepEqual(parseHideList(undefined), { all: false, mints: new Set() });
  const bad = parseHideList(`${A},not-a-mint`);
  assert.equal(bad.all, true);
  assert.equal(hidden(bad, "11111111111111111111111111111111"), true);
});

// ---- the fetcher against a real server on 127.0.0.1 -------------------------------------------------------------------
const quick: Partial<PictureLimits> = { metadataTimeoutMs: 1_500, imageTimeoutMs: 1_500, coldWaitMs: 5_000 };
function local(over: Partial<PictureLimits> = {}) {
  const asked: string[] = [];
  let t = 1_800_000_000_000;
  const logs: string[] = [];
  const fetcher = new PictureFetcher({
    gateway, now: () => t, limits: { ...quick, ...over }, log: (l) => logs.push(l),
    fetch: (url, init) => { asked.push(url); return fetch(url, init); },
  });
  return { fetcher, asked, logs, tick: (ms: number) => { t += ms; } };
}

test("each accepted form, through metadata to a picture, gives a 96 px still WebP, from memory the second time", async () => {
  const { fetcher, asked } = local();
  const uris: [string, string, string][] = [
    ["png", `ipfs://${catalog.meta.png}`, catalog.pictures.png],
    ["jpeg", `https://example.com/ipfs/${catalog.meta.jpeg}`, catalog.pictures.jpeg],
    ["gif", `ipfs://ipfs/${catalog.meta.gif}`, catalog.pictures.gif],
    ["webp", `https://${catalog.meta.webp}.ipfs.example.net/`, catalog.pictures.webp],
    ["v0", `ipfs://${catalog.v0}`, catalog.pictures.png],
    ["pb", `ipfs://${catalog.pb}`, catalog.pictures.jpeg],
  ];
  for (const [i, [kind, uri, image]] of uris.entries()) {
    const thumb = await fetcher.picture(`mint ${i}`, uri);
    assert.ok(thumb, kind);
    assert.equal(thumb.cid, image, kind);
    const meta = await sharp(thumb.bytes).metadata();
    assert.equal(meta.format, "webp", kind);
    assert.equal(meta.width, 96, kind);
    assert.equal(meta.height, 96, kind);
    assert.equal(meta.pages ?? 1, 1, `${kind}: one frame`);
  }
  // only ever the gateway, by content id
  for (const url of asked) assert.match(url, new RegExp(`^${gateway.replace(/\./g, "\\.")}/ipfs/(Qm|baf)[A-Za-z0-9]+$`), url);
  assert.ok(!asked.some((u) => u.includes("example")));
  const before = asked.length;
  assert.ok(await fetcher.picture("mint 0", "anything at all: the coin's picture is remembered by mint"));
  assert.ok(await fetcher.picture("another mint", `ipfs://${catalog.v0}`), "same picture for another coin");
  assert.equal(asked.length, before + 1, "the second coin reads its metadata once and finds the picture in memory");
});

test("an SVG, a picture past the pixel limit, a hang, a redirect, a missing file and an image outside IPFS give no picture, and are not asked again for 10 minutes", async () => {
  const { fetcher, asked, logs, tick } = local();
  const bad = ["svg", "bomb", "hang", "redirect", "missing", "http"] as const;
  for (const kind of bad) assert.equal(await fetcher.picture(`bad ${kind}`, `ipfs://${catalog.meta[kind]}`), null, kind);
  assert.equal(await fetcher.picture("no metadata", `ipfs://${catalog.missing}`), null);
  assert.equal(await fetcher.picture("not ipfs", "https://example.com/sample.json"), null);
  assert.equal(logs.length, bad.length, `the coin whose metadata is missing names the id the "missing" picture already backs off: ${logs.join("\n")}`);
  const failures = fetcher.state().failures;
  for (const cid of [catalog.pictures.svg, catalog.pictures.bomb, catalog.hang, catalog.redirect, catalog.missing, catalog.meta.http]) assert.equal(failures.get(cid)?.count, 1, cid);
  const count = asked.length;
  for (const kind of bad) assert.equal(await fetcher.picture(`bad ${kind}`, `ipfs://${catalog.meta[kind]}`), null);
  assert.equal(await fetcher.picture("no metadata", `ipfs://${catalog.missing}`), null);
  assert.equal(asked.length, count, "nothing is asked while it backs off");
  tick(10 * 60_000);
  assert.equal(await fetcher.picture("no metadata", `ipfs://${catalog.missing}`), null);
  assert.equal(asked.length, count + 1);
  assert.equal(fetcher.state().failures.get(catalog.missing)?.count, 2);
  assert.equal(fetcher.state().inFlight, 0);
});

test("a fetch slower than the cold wait answers no picture now and leaves the picture for the next request", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const fetcher = new PictureFetcher({
    gateway, now: () => 0, limits: { coldWaitMs: 50 },
    fetch: async (url, init) => { await gate; return fetch(url, init); },
  });
  assert.equal(await fetcher.picture("slow", `ipfs://${catalog.meta.png}`), null);
  release();
  for (let i = 0; i < 100 && fetcher.state().thumbs === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  const thumb = await fetcher.picture("slow", `ipfs://${catalog.meta.png}`);
  assert.equal(thumb?.cid, catalog.pictures.png);
});

// ---- every refusal, with made-up answers --------------------------------------------------------------------------------
const GW = "https://gw.example.com";
const PNG = () => catalog.files.get(catalog.pictures.png)!.bytes;
const metaFor = (image: unknown) => Buffer.from(JSON.stringify({ name: "x", image }));
type Answer = Response | Error | ((url: string, init: RequestInit) => Response | Promise<Response>);
/** A fetcher whose gateway gives the answers listed per content id (metadata ids come from the made-up metadata). */
function fake(answers: Record<string, Answer>, over: Partial<PictureLimits> = {}, makeThumb?: (b: Uint8Array) => Promise<Buffer>) {
  let t = 1_800_000_000_000;
  const asked: string[] = [];
  const f: FetchLike = async (url, init) => {
    asked.push(url);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    const cid = url.slice(`${GW}/ipfs/`.length);
    const a = answers[cid];
    if (a === undefined) return new Response("not here", { status: 404 });
    if (a instanceof Error) throw a;
    if (typeof a === "function") return a(url, init);
    // a fresh answer each time (a clone shares its stream with the original, whose cancel would then wait)
    const body = [101, 204, 205, 304].includes(a.status) || a.status === 429 ? null : await a.clone().arrayBuffer();
    return new Response(body, { status: a.status, headers: a.headers });
  };
  const fetcher = new PictureFetcher({ gateway: GW, fetch: f, now: () => t, limits: { coldWaitMs: 2_000, ...over }, makeThumb });
  return { fetcher, asked, tick: (ms: number) => { t += ms; }, now: () => t };
}
/** Metadata (by raw id) that names `image`, and its uri. */
const metaOf = (image: unknown) => {
  const bytes = metaFor(image);
  return { cid: rawCidOf(bytes), uri: `ipfs://${rawCidOf(bytes)}`, bytes };
};
const ok = (bytes: Uint8Array, headers: Record<string, string> = {}) => new Response(new Uint8Array(bytes), { status: 200, headers });

test("made-up answers: a good one is a picture; every other answer is refused and backs off 10 minutes, 1 hour, 6 hours, then 24 hours", async () => {
  const png = PNG();
  const image = rawCidOf(png);
  const m = metaOf(`ipfs://${image}`);
  const good = fake({ [m.cid]: ok(m.bytes), [image]: ok(png) });
  assert.equal((await good.fetcher.picture("m", m.uri))?.cid, image);
  assert.deepEqual(good.asked, [`${GW}/ipfs/${m.cid}`, `${GW}/ipfs/${image}`]);

  const refusals: [string, Answer][] = [
    ["status 500", new Response("x", { status: 500 })],
    ["status 404", new Response("x", { status: 404 })],
    ["status 206", new Response(new Uint8Array(png), { status: 206 })],
    ["thrown", new TypeError("fetch failed")],
    ["declared too large", ok(png, { "content-length": String(PICTURE_LIMITS.imageMaxBytes + 1) })],
    ["bytes not the id's", ok(Buffer.concat([png, Buffer.from([0])]))],
  ];
  for (const [why, answer] of refusals) {
    const r = fake({ [m.cid]: ok(m.bytes), [image]: answer });
    assert.equal(await r.fetcher.picture("m", m.uri), null, why);
    assert.equal(r.fetcher.state().failures.get(image)?.count, 1, why);
  }
  // the ladder, on one id
  const r = fake({ [m.cid]: ok(m.bytes), [image]: new Response("x", { status: 500 }) });
  const steps = [10 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000, 24 * 60 * 60_000];
  assert.deepEqual([...PICTURE_LIMITS.backoffMs], steps.slice(0, 4));
  for (const [i, step] of steps.entries()) {
    assert.equal(await r.fetcher.picture("m", m.uri), null);
    const f = r.fetcher.state().failures.get(image)!;
    assert.equal(f.count, i + 1);
    assert.equal(f.until - r.now(), step, `step ${i + 1}`);
    const asked = r.asked.length;
    r.tick(step - 1);
    assert.equal(await r.fetcher.picture("m", m.uri), null);
    assert.equal(r.asked.length, asked, "not asked again before the step ends");
    r.tick(1);
  }
});

test("made-up answers: a body larger than the cap is cut off on the stream, the type is read from the bytes, and a picture sharp cannot make is refused", async () => {
  // a stream past the cap, with no length given: read up to the cap, then cancelled
  let cancelled = false;
  let pulled = 0;
  const chunk = new Uint8Array(1024);
  const endless = () => new Response(new ReadableStream<Uint8Array>({
    pull(c) { pulled += 1; c.enqueue(chunk); },
    cancel() { cancelled = true; },
  }), { status: 200 });
  const big = rawCidOf(Buffer.from("a picture that never ends"));
  const m1 = metaOf(`ipfs://${big}`);
  const r1 = fake({ [m1.cid]: ok(m1.bytes), [big]: endless }, { imageMaxBytes: 10 * 1024 });
  assert.equal(await r1.fetcher.picture("m", m1.uri), null);
  assert.ok(cancelled, "the stream is cancelled");
  assert.ok(pulled <= 12, `read ${pulled} chunks`);
  // metadata over its own cap
  const huge = Buffer.from(JSON.stringify({ image: `ipfs://${big}`, pad: "x".repeat(70 * 1024) }));
  const hugeCid = rawCidOf(huge);
  const r2 = fake({ [hugeCid]: ok(huge) });
  assert.equal(await r2.fetcher.picture("m", `ipfs://${hugeCid}`), null);
  assert.equal(r2.fetcher.state().failures.get(hugeCid)?.count, 1);
  // bytes that are not a PNG, JPEG, GIF or WebP, whatever the header says
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const svgCid = rawCidOf(svg);
  const m3 = metaOf(`ipfs://${svgCid}`);
  const r3 = fake({ [m3.cid]: ok(m3.bytes), [svgCid]: ok(svg, { "content-type": "image/png" }) });
  assert.equal(await r3.fetcher.picture("m", m3.uri), null);
  assert.equal(r3.fetcher.state().failures.get(svgCid)?.count, 1);
  // sharp refuses (made to throw here)
  const png = PNG();
  const image = rawCidOf(png);
  const m4 = metaOf(`ipfs://${image}`);
  const r4 = fake({ [m4.cid]: ok(m4.bytes), [image]: ok(png) }, {}, async () => { throw new Error("too many pixels"); });
  assert.equal(await r4.fetcher.picture("m", m4.uri), null);
  assert.equal(r4.fetcher.state().failures.get(image)?.count, 1);
});

test("made-up metadata: only an object whose image names a content id in an accepted form", async () => {
  const image = rawCidOf(PNG());
  const bodies: Buffer[] = [
    Buffer.from("not json"), Buffer.from("[]"), Buffer.from("null"), Buffer.from('"ipfs://x"'), metaFor(null), metaFor(5), metaFor(`ipfs://${image}/x.png`),
    metaFor(`https://example.com/x.png`), metaFor(`data:image/png;base64,AAAA`), Buffer.from(JSON.stringify({ name: "x" })), Buffer.from([0xff, 0xfe, 0x7b, 0x7d]),
  ];
  for (const body of bodies) {
    const cid = rawCidOf(body);
    const r = fake({ [cid]: ok(body) });
    assert.equal(await r.fetcher.picture("m", `ipfs://${cid}`), null, body.toString());
    assert.deepEqual(r.asked, [`${GW}/ipfs/${cid}`], "the image is never asked for");
    assert.equal(r.fetcher.state().failures.get(cid)?.count, 1);
  }
});

test("a 429 pauses every request for its Retry-After (seconds or a date, at most 15 minutes, else 1 minute) and holds nothing against the content", async () => {
  const png = PNG();
  const image = rawCidOf(png);
  const m = metaOf(`ipfs://${image}`);
  const cases: [string | null, number][] = [["30", 30_000], [null, 60_000], ["nonsense", 60_000], ["99999", 15 * 60_000], ["0", 0]];
  for (const [header, pause] of cases) {
    let first = true;
    const r = fake({ [m.cid]: () => {
      if (first) { first = false; return new Response(null, { status: 429, headers: header === null ? {} : { "retry-after": header } }); }
      return ok(m.bytes);
    }, [image]: ok(png) });
    assert.equal(await r.fetcher.picture("m", m.uri), null, String(header));
    assert.equal(r.fetcher.state().pausedUntil - r.now(), pause, String(header));
    assert.equal(r.fetcher.state().failures.size, 0, "nothing held against the content");
    if (pause > 0) {
      assert.equal(await r.fetcher.picture("m", m.uri), null);
      assert.equal(r.asked.length, 1, "nothing asked while paused");
      r.tick(pause);
    }
    assert.equal((await r.fetcher.picture("m", m.uri))?.cid, image, String(header));
  }
  // a date
  const r = fake({ [m.cid]: () => new Response(null, { status: 429, headers: { "retry-after": new Date(1_800_000_000_000 + 120_000).toUTCString() } }) });
  await r.fetcher.picture("m", m.uri);
  assert.equal(r.fetcher.state().pausedUntil - r.now(), 120_000);
});

test("a pause that starts while requests wait in line lets every waiter go: none is left with nothing to wake it", async () => {
  const png = PNG();
  const image = rawCidOf(png);
  const holds: (() => void)[] = [];
  const answers: Record<string, Answer> = { [image]: ok(png) };
  const metas = Array.from({ length: 7 }, (_, i) => metaOf(`ipfs://${image}?wait${i}`));
  metas.forEach((m, i) => {
    answers[m.cid] = async () => {
      await new Promise<void>((r) => holds.push(r));
      // the first answer to come back starts a pause of a minute; the others are plain answers
      return i === 0 ? new Response(null, { status: 429, headers: { "retry-after": "60" } }) : ok(m.bytes);
    };
  });
  const r = fake(answers, { maxWaiting: 3, coldWaitMs: 60_000 });
  const asks = metas.map((m, i) => r.fetcher.picture(`w${i}`, m.uri));
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.fetcher.state().inFlight, 4);
  assert.equal(r.fetcher.state().waiting, 3);
  holds.shift()?.(); // the 429: its slot frees, the first waiter wakes into the pause
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.fetcher.state().waiting, 0, "each waiter that gave up woke the next");
  while (holds.length) holds.shift()?.();
  await Promise.all(asks);
  assert.equal(r.fetcher.state().inFlight, 0);
});

test("at most 4 requests at a time, 100 a minute and 64 waiting; one fetch per coin however many ask", async () => {
  const png = PNG();
  const image = rawCidOf(png);
  let open = 0;
  let most = 0;
  const releases: (() => void)[] = [];
  const answers: Record<string, Answer> = { [image]: ok(png) };
  const metas = Array.from({ length: 8 }, (_, i) => metaOf(`ipfs://${image}?${i}`)); // refused forms, unique ids: metadata only
  for (const m of metas) answers[m.cid] = async () => {
    open += 1;
    most = Math.max(most, open);
    await new Promise<void>((r) => releases.push(r));
    open -= 1;
    return ok(m.bytes);
  };
  const r = fake(answers, { maxWaiting: 3, coldWaitMs: 5_000 });
  const asks = metas.map((m, i) => r.fetcher.picture(`m${i}`, m.uri));
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.fetcher.state().inFlight, 4);
  assert.equal(r.fetcher.state().waiting, 3);
  // the eighth found 3 waiting already: busy, nothing held against it
  const results = [];
  while (releases.length || r.fetcher.state().inFlight) {
    releases.shift()?.();
    await new Promise((res) => setTimeout(res, 5));
  }
  results.push(...(await Promise.all(asks)));
  assert.equal(most, 4);
  assert.ok(results.every((x) => x === null));
  assert.equal(r.fetcher.state().failures.get(metas[7].cid), undefined, "busy is not a refusal");
  assert.equal(r.fetcher.state().failures.size, 7);

  // one coin asked for many times at once: one fetch
  const m = metaOf(`ipfs://${image}`);
  const one = fake({ [m.cid]: ok(m.bytes), [image]: ok(png) });
  const all = await Promise.all(Array.from({ length: 10 }, () => one.fetcher.picture("same", m.uri)));
  assert.ok(all.every((x) => x?.cid === image));
  assert.equal(one.asked.length, 2);

  // the minute's budget
  const budget = fake({}, { maxPerMinute: 3 });
  const ids = Array.from({ length: 5 }, (_, i) => rawCidOf(Buffer.from(`budget ${i}`)));
  for (const id of ids) await budget.fetcher.picture(id, `ipfs://${id}`);
  assert.equal(budget.asked.length, 3);
  assert.equal(budget.fetcher.state().failures.size, 3, "the two over the budget are not refused");
  budget.tick(60_000);
  await budget.fetcher.picture(ids[4], `ipfs://${ids[4]}`);
  assert.equal(budget.asked.length, 4);
});

test("the pictures kept in memory stay under their byte limit, the oldest let go first", async () => {
  const answers: Record<string, Answer> = {};
  const metas: { uri: string; image: string }[] = [];
  for (let i = 0; i < 5; i += 1) {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: i * 40, g: 10, b: 10 } } }).png().toBuffer();
    const image = rawCidOf(png);
    const m = metaOf(`ipfs://${image}`);
    answers[m.cid] = ok(m.bytes);
    answers[image] = ok(png);
    metas.push({ uri: m.uri, image });
  }
  const r = fake(answers, { thumbCacheBytes: 250 }, async () => Buffer.alloc(100));
  for (const [i, m] of metas.entries()) assert.equal((await r.fetcher.picture(`m${i}`, m.uri))?.cid, m.image);
  assert.equal(r.fetcher.state().thumbs, 2);
  assert.equal(r.fetcher.state().thumbBytes, 200);
  const asked = r.asked.length;
  await r.fetcher.picture("m4", "x");
  assert.equal(r.asked.length, asked, "the newest is kept");
  await r.fetcher.picture("m0", "x");
  assert.equal(r.asked.length, asked + 1, "the oldest was let go: its image is fetched again, its metadata is not");
});

// ---- the route --------------------------------------------------------------------------------------------------------
type RouteModule = { GET(req: Request, ctx: { params: Promise<{ mint: string }> }): Promise<Response> };
const load = async () => {
  const req = createRequire(path.resolve("test/scan-pictures.test.ts"));
  const so = req.resolve("server-only");
  req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as unknown as NodeJS.Module;
  const route = (await import("../app/api/scan/image/[mint]/route")) as RouteModule;
  const { CONFIG } = await import("../lib/config");
  const read = await import("../lib/server/ipfs-read");
  return { route, CONFIG, read };
};
const ask = (route: RouteModule, mint: string) => route.GET(new Request(`http://127.0.0.1/api/scan/image/${mint}`), { params: Promise.resolve({ mint }) });

test("the route: a plain 404 for what is not a coin, one transparent pixel for a coin with no picture, shield headers on both, cached 5 minutes", async () => {
  const saved = { db: process.env.DATABASE_URL, gw: process.env.SCAN_IPFS_GATEWAY, hide: process.env.SCAN_HIDE_PICTURES };
  delete process.env.DATABASE_URL;
  try {
    const { route, CONFIG, read } = await load();
    const was = CONFIG.scanner;
    try {
      for (const scanner of [false, true]) {
        CONFIG.scanner = scanner;
        for (const mint of [A, "not-a-mint", "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl", "1".repeat(45), "11111111111111111111111111111111x"]) {
          const res = await ask(route, mint);
          // the owner's decision of 2026-12-09 (a clean console): a real mint with the scanner on and no picture to
          // give (here: no database) is a 1 px transparent WebP, so the letters show and no failed load is logged
          const pixel = scanner && mint === A;
          assert.equal(res.status, pixel ? 200 : 404, `${scanner} ${mint}`);
          assert.equal(res.headers.get("cache-control"), "public, max-age=300");
          if (pixel) {
            assert.equal(res.headers.get("content-type"), "image/webp");
            assert.equal(res.headers.get("etag"), null);
            const bytes = new Uint8Array(await res.arrayBuffer());
            assert.equal(Buffer.from(bytes).toString("base64"), "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==");
            assert.equal(new TextDecoder().decode(bytes.subarray(8, 12)), "WEBP");
            assert.equal(res.headers.get("x-content-type-options"), "nosniff");
            continue;
          }
          assert.equal(res.headers.get("x-content-type-options"), "nosniff");
          assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; sandbox");
          assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
          assert.equal(res.headers.get("referrer-policy"), "no-referrer");
          assert.equal(await res.text(), "");
        }
      }
      // whether the list offers a picture: a gateway that parses and a mint not hidden
      const fresh = (env: Record<string, string | undefined>) => {
        delete globalThis.__bopScanPictures;
        for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      };
      const quiet = console.error;
      console.error = () => {};
      try {
        fresh({ SCAN_IPFS_GATEWAY: undefined, SCAN_HIDE_PICTURES: undefined });
        assert.equal(read.pictureShown(A), true);
        fresh({ SCAN_HIDE_PICTURES: A });
        assert.equal(read.pictureShown(A), false);
        assert.equal(read.pictureShown("11111111111111111111111111111111"), true);
        fresh({ SCAN_HIDE_PICTURES: "typo" });
        assert.equal(read.pictureShown("11111111111111111111111111111111"), false);
        fresh({ SCAN_HIDE_PICTURES: undefined, SCAN_IPFS_GATEWAY: "http://gw.example.com" });
        assert.equal(read.pictureShown(A), false);
        assert.equal(await read.pictureOf(A), null);
      } finally {
        console.error = quiet;
        delete globalThis.__bopScanPictures;
      }
    } finally {
      CONFIG.scanner = was;
    }
  } finally {
    for (const [k, v] of [["DATABASE_URL", saved.db], ["SCAN_IPFS_GATEWAY", saved.gw], ["SCAN_HIDE_PICTURES", saved.hide]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
