// What the picture route (app/api/scan/image/[mint]/route.ts) accepts from a stranger's metadata, as plain functions
// with no I/O (spec S2.4): the IPFS content id a coin's uri or its metadata's image names, the digest a raw content
// id carries, the one gateway the server fetches through, and the owner's list of coins whose pictures are not shown.
// A host named in a uri is a label only and is never contacted: the only address fetched is `${gateway}/ipfs/${cid}`.
// No "server-only" import, so test/scan-pictures.test.ts can load it; nothing in it reads the environment by itself.
import { createHash } from "node:crypto";
import { base58Decode, isAddress } from "../base58";

/** A CIDv0 (Qm...) or a CIDv1 in base32 of a raw block (bafkrei...) or a dag-pb node (bafybei...), both with a sha-256 digest. */
export const CID_PATTERN = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafkrei[a-z2-7]{52}|bafybei[a-z2-7]{52})$/;
const CID = "(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafkrei[a-z2-7]{52}|bafybei[a-z2-7]{52})";
const HOST = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*";
/**
 * The forms a uri may take, each naming the whole content id and nothing after it: `ipfs://<cid>`,
 * `ipfs://ipfs/<cid>`, `https://<host>/ipfs/<cid>`, and `https://<cid>.ipfs.<host>/` (a subdomain gateway, which only a
 * base32 id fits: a host name has no upper case).
 */
const FORMS = [
  new RegExp(`^ipfs://${CID}$`),
  new RegExp(`^ipfs://ipfs/${CID}$`),
  new RegExp(`^https://${HOST}/ipfs/${CID}$`),
  new RegExp(`^https://(bafkrei[a-z2-7]{52}|bafybei[a-z2-7]{52})\\.ipfs\\.${HOST}/?$`),
];
const MAX_URI = 300;

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
/** RFC 4648 base32, lower case, no padding. Null when a character is outside the alphabet or the spare bits are not 0. */
export function base32Decode(text: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
      value &= (1 << bits) - 1;
    }
  }
  return value === 0 ? Uint8Array.from(out) : null;
}
export function base32Encode(bytes: Uint8Array): string {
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

const SHA256 = [0x12, 0x20];
const RAW = 0x55;
const DAG_PB = 0x70;
/** The bytes of a content id when they read as what its form says: a sha-256 multihash, in a CIDv1 of a raw block or a dag-pb node, or alone (CIDv0). */
function cidBytes(cid: string): { codec: number; digest: Uint8Array } | null {
  if (!CID_PATTERN.test(cid)) return null;
  if (cid.startsWith("Qm")) {
    const b = base58Decode(cid);
    return b && b.length === 34 && b[0] === SHA256[0] && b[1] === SHA256[1] ? { codec: DAG_PB, digest: b.slice(2) } : null;
  }
  const b = base32Decode(cid.slice(1));
  if (!b || b.length !== 36 || b[0] !== 0x01 || b[2] !== SHA256[0] || b[3] !== SHA256[1]) return null;
  if (b[1] !== RAW && b[1] !== DAG_PB) return null;
  return { codec: b[1], digest: b.slice(4) };
}
/** True when `cid` is a content id this route accepts. */
export const isCid = (cid: unknown): cid is string => typeof cid === "string" && cidBytes(cid) !== null;

/** The content id a uri names in one of the accepted forms, or null. The uri is a stranger's text: anything else is refused. */
export function cidOfUri(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length > MAX_URI) return null;
  for (const form of FORMS) {
    const found = form.exec(uri);
    if (found && isCid(found[1])) return found[1];
  }
  return null;
}
/**
 * The sha-256 digest the bytes of a raw content id (bafkrei...) must have. Null for the other forms: their digest is of
 * a dag-pb node, which a gateway does not hand out, so their bytes cannot be checked against it.
 */
export function rawDigest(cid: string): Uint8Array | null {
  const b = cidBytes(cid);
  return b && b.codec === RAW ? b.digest : null;
}
/** True when `bytes` are what the content id says, or the id is not one whose bytes can be checked. */
export function bytesMatch(cid: string, bytes: Uint8Array): boolean {
  const digest = rawDigest(cid);
  if (!digest) return true;
  const got = createHash("sha256").update(bytes).digest();
  return got.length === digest.length && got.every((v, i) => v === digest[i]);
}
/** The raw content id of some bytes (bafkrei...), as `ipfs add --raw-leaves --cid-version 1` gives for one small block. */
export const rawCidOf = (bytes: Uint8Array): string => `b${base32Encode(Uint8Array.from([0x01, RAW, ...SHA256, ...createHash("sha256").update(bytes).digest()]))}`;

// ---- the gateway ------------------------------------------------------------------------------------------------------
/** The gateway when SCAN_IPFS_GATEWAY is not set (spec S2.4, S5.2: free for testing and light use). */
export const DEFAULT_GATEWAY = "https://ipfs.filebase.io";
export type Gateway = { base: string } | { error: string };
/**
 * The one gateway the server fetches pictures through, from SCAN_IPFS_GATEWAY: https with no path, query or
 * credentials. Plain http is allowed only to 127.0.0.1 (scripts/fixture-ipfs.mjs, for checks on this machine), and only
 * when the server is not a production build or the explicit local switch (SCAN_IPFS_LOCAL_GATEWAY=true) is set.
 * Anything else is refused, and the route then serves no picture at all.
 */
export function parseGateway(value: string | undefined, env: { production: boolean; localSwitch: boolean }): Gateway {
  const text = (value ?? "").trim() || DEFAULT_GATEWAY;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: "SCAN_IPFS_GATEWAY is not an address" };
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || /[?#]/.test(text)) return { error: "SCAN_IPFS_GATEWAY must be a bare origin: no path, query or credentials" };
  if (url.protocol === "https:") return { base: url.origin };
  if (url.protocol === "http:" && url.hostname === "127.0.0.1" && (!env.production || env.localSwitch)) return { base: url.origin };
  return { error: "SCAN_IPFS_GATEWAY must be https (plain http only to 127.0.0.1 on a local check)" };
}

// ---- the coins whose pictures are not shown ---------------------------------------------------------------------------
export type HideList = { all: boolean; mints: ReadonlySet<string> };
/**
 * SCAN_HIDE_PICTURES: mints separated by commas. When any entry is not a mint the whole list is unreadable, and then
 * every picture is hidden until it is fixed: a coin the owner meant to hide is never shown by a typing slip.
 */
export function parseHideList(value: string | undefined): HideList {
  const entries = (value ?? "").split(",").map((e) => e.trim()).filter((e) => e.length > 0);
  if (entries.some((e) => !isAddress(e))) return { all: true, mints: new Set() };
  return { all: false, mints: new Set(entries) };
}
export const hidden = (list: HideList, mint: string): boolean => list.all || list.mints.has(mint);
