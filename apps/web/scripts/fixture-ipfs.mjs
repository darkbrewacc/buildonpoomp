// FOR LOCAL CHECKS ONLY. A stand-in for an IPFS gateway on this machine, for the coin scanner's picture route
// (app/api/scan/image/[mint]/route.ts, lib/server/ipfs.ts): it answers GET /ipfs/<content id> with made-up metadata
// and small pictures generated here, so the pictures of scripts/seed-scan-demo.mjs's coins can be looked at in a
// browser without asking any real gateway anything.
//
//   FIXTURE_IPFS_PORT=4805 node scripts/fixture-ipfs.mjs
//   then start the site with SCAN_IPFS_GATEWAY=http://127.0.0.1:4805
//   (a production build fetches over plain http from 127.0.0.1 only with SCAN_IPFS_LOCAL_GATEWAY=true as well)
//
// It binds 127.0.0.1 only, on the port FIXTURE_IPFS_PORT names (there is no default), and stops on Ctrl-C. Every
// file it serves is made here: four pictures (a PNG, a JPEG, a GIF and a WebP of plain shapes in plain colours), an
// SVG (which the route refuses), a PNG whose header claims more pixels than the route decodes, and one metadata file
// per uri the seed writes. Each is served under the raw content id of its own bytes (bafkrei...), so the route's
// sha-256 check passes; two metadata files are also served under a CIDv0 (Qm...) and a dag-pb CIDv1 (bafybei...),
// whose bytes the route cannot check. Three more content ids behave badly on purpose: one never answers, one
// redirects, and one is not here (404). The test of the route (test/scan-pictures.test.ts) starts the same server
// on a free port of 127.0.0.1 inside the test.
import { createHash } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import sharp from "sharp";

// ---- content ids ------------------------------------------------------------------------------------------------------
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
function base32(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(value >> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? out + B32[(value << (5 - bits)) & 31] : out;
}
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = `1${out}`; }
  return out;
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();
/** The raw CIDv1 of some bytes (bafkrei...): what `ipfs add --raw-leaves --cid-version 1` gives for one small block. */
export const rawCid = (bytes) => `b${base32(Buffer.from([0x01, 0x55, 0x12, 0x20, ...sha256(bytes)]))}`;
/** A CIDv0 (Qm...) and a dag-pb CIDv1 (bafybei...) made from a digest of the bytes. A real node would hash a dag-pb node instead; the route does not check these two forms. */
export const v0Cid = (bytes) => base58(Buffer.from([0x12, 0x20, ...sha256(Buffer.concat([Buffer.from("dag-pb "), bytes]))]));
export const pbCid = (bytes) => `b${base32(Buffer.from([0x01, 0x70, 0x12, 0x20, ...sha256(Buffer.concat([Buffer.from("dag-pb "), bytes]))]))}`;

// ---- the pictures -----------------------------------------------------------------------------------------------------
/** Raw RGB pixels painted by `paint(x, y)`: plain shapes in plain colours, no text and no mark of anyone. */
function pixels(width, height, paint) {
  const buf = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) buf.set(paint(x, y), (y * width + x) * 3);
  }
  return { buf, raw: { width, height, channels: 3 } };
}
const BRICK = [181, 82, 59];
const CREAM = [243, 227, 195];
const TEAL = [38, 128, 128];
const SKY = [120, 170, 220];
const GREEN = [96, 160, 80];
const BUTTER = [240, 214, 120];
const PEACH = [240, 170, 130];
const BLUSH = [214, 120, 150];
const png = () => { const p = pixels(64, 64, (x, y) => (x > y ? BRICK : CREAM)); return sharp(p.buf, { raw: p.raw }).png({ compressionLevel: 9 }).toBuffer(); };
const jpeg = () => { const p = pixels(96, 72, (x) => SKY.map((v, i) => Math.round(v + ((TEAL[i] - v) * x) / 95))); return sharp(p.buf, { raw: p.raw }).jpeg({ quality: 80 }).toBuffer(); };
const gif = () => { const p = pixels(40, 40, (x, y) => ((Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? GREEN : BUTTER)); return sharp(p.buf, { raw: p.raw }).gif().toBuffer(); };
const webp = () => { const p = pixels(160, 80, (x) => (Math.floor(x / 20) % 2 === 0 ? PEACH : BLUSH)); return sharp(p.buf, { raw: p.raw }).webp({ quality: 80 }).toBuffer(); };
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#b5523b"/></svg>\n');
/** A PNG whose header says 8000 by 6000 (48 million pixels, over the route's 40 million) and whose data is one row: never decoded. */
function bomb() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8000, 0);
  ihdr.writeUInt32BE(6000, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.alloc(8000 * 3 + 1))), chunk("IEND", Buffer.alloc(0))]);
}

// ---- the catalog --------------------------------------------------------------------------------------------------------
/** What a coin's metadata names as its image, by key. Hosts in a uri are labels on example domains: the route never contacts them. */
const IMAGES = {
  png: (c) => `ipfs://${c.png}`,
  jpeg: (c) => `https://example.com/ipfs/${c.jpeg}`,
  gif: (c) => `ipfs://ipfs/${c.gif}`,
  webp: (c) => `https://${c.webp}.ipfs.example.net/`,
  svg: (c) => `ipfs://${c.svg}`,
  bomb: (c) => `ipfs://${c.bomb}`,
  hang: (c) => `ipfs://${c.hang}`,
  redirect: (c) => `ipfs://${c.redirect}`,
  missing: (c) => `ipfs://${c.missing}`,
  http: () => "https://example.com/sample-picture.png",
};
/**
 * Every content id and file of the fixture. `pictures`: the image content ids by kind. `meta`: one metadata content id
 * per image key above. `v0` and `pb`: the png and jpeg metadata again under a CIDv0 and a dag-pb CIDv1. `hang`,
 * `redirect` and `missing`: the three that behave badly. `files`: what is served, by content id.
 */
export async function buildCatalog() {
  const made = { png: await png(), jpeg: await jpeg(), gif: await gif(), webp: await webp(), svg: SVG, bomb: bomb() };
  const files = new Map();
  const types = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bomb: "image/png" };
  const pictures = {};
  for (const [kind, bytes] of Object.entries(made)) {
    pictures[kind] = rawCid(bytes);
    files.set(pictures[kind], { type: types[kind], bytes });
  }
  const odd = { hang: rawCid(Buffer.from("bop scan demo: a content id that never answers")), redirect: rawCid(Buffer.from("bop scan demo: a content id that redirects")), missing: rawCid(Buffer.from("bop scan demo: a content id that is not here")) };
  const ids = { ...pictures, ...odd };
  const meta = {};
  const metaBytes = {};
  for (const [key, image] of Object.entries(IMAGES)) {
    metaBytes[key] = Buffer.from(`${JSON.stringify({ name: `sample picture ${key}`, symbol: "SAMPLE", description: "Made up for checks on this machine.", image: image(ids) }, null, 2)}\n`);
    meta[key] = rawCid(metaBytes[key]);
    files.set(meta[key], { type: "application/json", bytes: metaBytes[key] });
  }
  const v0 = v0Cid(metaBytes.png);
  const pb = pbCid(metaBytes.jpeg);
  files.set(v0, { type: "application/json", bytes: metaBytes.png });
  files.set(pb, { type: "application/json", bytes: metaBytes.jpeg });
  return { pictures, meta, v0, pb, ...odd, files };
}

// ---- the server ---------------------------------------------------------------------------------------------------------
/**
 * Serves the catalog on 127.0.0.1 at `port` (0: any free port). GET or HEAD /ipfs/<cid> only. Resolves once it listens,
 * with the port and a `close` that also lets go of the requests that are left hanging.
 */
export function serveFixture(catalog, { port }) {
  const hanging = new Set();
  const server = http.createServer((req, res) => {
    const found = /^\/ipfs\/([A-Za-z0-9]{1,100})$/.exec(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    if ((req.method !== "GET" && req.method !== "HEAD") || !found) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not here\n");
      return;
    }
    const cid = found[1];
    if (cid === catalog.hang) {
      hanging.add(res);
      res.on("close", () => hanging.delete(res));
      return;
    }
    if (cid === catalog.redirect) {
      res.writeHead(302, { location: `/ipfs/${catalog.pictures.png}` }).end();
      return;
    }
    const file = catalog.files.get(cid);
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not here\n");
      return;
    }
    res.writeHead(200, { "content-type": file.type, "content-length": String(file.bytes.length), "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : file.bytes);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const close = () => new Promise((done) => {
        for (const res of hanging) res.destroy();
        server.closeAllConnections();
        server.close(() => done());
      });
      resolve({ port: server.address().port, close });
    });
  });
}

// ---- run directly -------------------------------------------------------------------------------------------------------
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const text = (process.env.FIXTURE_IPFS_PORT ?? "").trim();
  const port = /^\d{4,5}$/.test(text) ? Number(text) : Number.NaN;
  // ports this machine's other services use are never taken
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [3100, 3311, 5432, 8899].includes(port)) {
    console.error("fixture-ipfs: refused. FIXTURE_IPFS_PORT must name a free port from 1024 to 65535 (not 3100, 3311, 5432 or 8899). This script is for local checks only.");
    process.exit(1);
  }
  const catalog = await buildCatalog();
  const { close } = await serveFixture(catalog, { port });
  console.log(`fixture-ipfs: serving ${catalog.files.size} made-up files on http://127.0.0.1:${port}/ipfs/<cid> (Ctrl-C stops it).`);
  console.log(`  start the site with SCAN_IPFS_GATEWAY=http://127.0.0.1:${port} (and SCAN_IPFS_LOCAL_GATEWAY=true for a production build).`);
  for (const [kind, cid] of Object.entries(catalog.pictures)) console.log(`  picture ${kind}: ${cid}`);
  console.log(`  never answers: ${catalog.hang}\n  redirects: ${catalog.redirect}\n  not here: ${catalog.missing}`);
  const stop = () => close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
