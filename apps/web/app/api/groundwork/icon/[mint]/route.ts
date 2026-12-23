// GET /api/groundwork/icon/<mint>: a token's picture for the builder index, the 96 px still WebP the background
// reader made on this server and stored (gw_tokens.icon). It is served from this site's own origin: the picture's
// address on somebody else's host is never sent to a browser, and this route contacts nobody.
// A request that is not for a token (the index off, not a mint) is a plain 404, as app/api/scan/image/[mint] answers
// for its own. A token with no picture this route can give (none stored, not read yet, no database, a read that
// failed) gets the same 1 px transparent WebP, cached for 5 minutes and saying nothing more: the letters under it
// show through, and the visitor's console logs no failed load per token.
import { createHash } from "node:crypto";
import { isAddress } from "@/lib/base58";
import { CONFIG } from "@/lib/config";
import { iconOf } from "@/lib/groundwork/store";
import { databaseConfigured } from "@/lib/server/db";

// No `runtime` export: with cacheComponents on, Next 16 refuses one (even "nodejs") and runs routes on Node.js.
const SHIELD = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer" };
const missing = () => new Response(null, { status: 404, headers: { ...SHIELD, "Cache-Control": "public, max-age=300" } });
/** A 1 by 1 fully transparent lossless WebP (34 bytes). */
const NO_PICTURE = Uint8Array.from(atob("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="), (ch) => ch.charCodeAt(0));
const none = () => new Response(NO_PICTURE.slice(), { status: 200, headers: { ...SHIELD, "Content-Type": "image/webp", "Cache-Control": "public, max-age=300", "Content-Length": String(NO_PICTURE.length) } });
/** The bytes start as a WebP file does ("RIFF", four bytes of length, "WEBP"). Anything else in the column is not served as one. */
const isWebp = (b: Buffer) => b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";

async function stored(mint: string): Promise<Buffer | null> {
  if (!databaseConfigured()) return null;
  try {
    const bytes = await iconOf(mint);
    return bytes && isWebp(bytes) ? bytes : null;
  } catch (error) {
    console.error("groundwork picture read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ mint: string }> }) {
  if (!CONFIG.groundwork) return missing();
  const { mint } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || !isAddress(mint)) return missing();
  const picture = await stored(mint);
  if (!picture) return none();
  // The reader makes a token's picture again every 30 days, so a browser and a shared cache keep it for a day. The
  // validator is the hash of the bytes themselves: an unchanged picture is answered with no body.
  const etag = `"${createHash("sha256").update(picture).digest("base64url").slice(0, 27)}"`;
  const headers = { ...SHIELD, "Content-Type": "image/webp", "Cache-Control": "public, max-age=86400", ETag: etag };
  const asked = request.headers.get("if-none-match");
  if (asked && asked.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(picture), { status: 200, headers: { ...headers, "Content-Length": String(picture.length) } });
}
