// GET /api/scan/image/<mint>: a coin's picture for the coin scanner's list on home and its coin view (spec S2.4), a
// 96 px still WebP made on this server from the image the coin's metadata names, fetched by its IPFS content id
// through one gateway (lib/server/ipfs.ts). The coin's uri is a stranger's text and its host is never contacted.
// A request that is not for a coin (the scanner off, not a mint) is a plain 404. A coin with no picture this route
// can give (none named, refused, hidden, not read yet) gets the same 1 px transparent WebP, cached for 5 minutes and
// saying nothing more: the letters under it show through, and the visitor's console logs no failed load per coin.
import { isAddress } from "@/lib/base58";
import { CONFIG } from "@/lib/config";
import { pictureOf } from "@/lib/server/ipfs-read";

// No `runtime` export: with cacheComponents on, Next 16 refuses one (even "nodejs") and runs routes on Node.js.
const SHIELD = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer" };
const missing = () => new Response(null, { status: 404, headers: { ...SHIELD, "Cache-Control": "public, max-age=300" } });
/** A 1 by 1 fully transparent lossless WebP (34 bytes). */
const NO_PICTURE = Uint8Array.from(atob("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="), (ch) => ch.charCodeAt(0));
const none = () => new Response(NO_PICTURE.slice(), { status: 200, headers: { ...SHIELD, "Content-Type": "image/webp", "Cache-Control": "public, max-age=300", "Content-Length": String(NO_PICTURE.length) } });

export async function GET(request: Request, { params }: { params: Promise<{ mint: string }> }) {
  if (!CONFIG.scanner) return missing();
  const { mint } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || !isAddress(mint)) return missing();
  const picture = await pictureOf(mint);
  if (!picture) return none();
  // The picture of a coin never changes (its uri and the content behind a content id are fixed), so it is cached for
  // good, and its image's content id is a strong validator.
  const etag = `"${picture.cid}"`;
  const headers = { ...SHIELD, "Content-Type": "image/webp", "Cache-Control": "public, max-age=31536000, immutable", ETag: etag };
  const asked = request.headers.get("if-none-match");
  if (asked && asked.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(picture.bytes), { status: 200, headers: { ...headers, "Content-Length": String(picture.bytes.length) } });
}
