// The picture route's wiring for the server (spec S2.4): the one gateway and the owner's hide list from the server's
// environment, one fetcher per server process, and the coin's uri, read from scan_coins in a small read-only
// transaction of its own. SCAN_IPFS_GATEWAY (default https://ipfs.filebase.io), SCAN_IPFS_LOCAL_GATEWAY=true (lets a
// production build fetch from http://127.0.0.1, for checks on this machine with scripts/fixture-ipfs.mjs) and
// SCAN_HIDE_PICTURES (mints, separated by commas) are read once, when the first picture is asked for.
import "server-only";
import { databaseConfigured, transaction } from "./db";
import { hidden, parseGateway, parseHideList, type HideList } from "./ipfs-cid";
import { PictureFetcher, type Thumb } from "./ipfs";

type Pictures = { fetcher: PictureFetcher | null; hide: HideList };
declare global {
  // one fetcher per server process, kept across hot reloads in development, so its memory and its limits are shared
  var __bopScanPictures: Pictures | undefined;
}

function pictures(): Pictures {
  if (!globalThis.__bopScanPictures) {
    const gateway = parseGateway(process.env.SCAN_IPFS_GATEWAY, { production: process.env.NODE_ENV === "production", localSwitch: process.env.SCAN_IPFS_LOCAL_GATEWAY === "true" });
    const hide = parseHideList(process.env.SCAN_HIDE_PICTURES);
    if ("error" in gateway) console.error(`scan pictures: ${gateway.error}. No picture is served.`);
    if (hide.all) console.error("scan pictures: SCAN_HIDE_PICTURES holds an entry that is not a mint. Every picture is hidden until it is fixed.");
    const fetcher = "error" in gateway ? null : new PictureFetcher({ gateway: gateway.base, fetch: (url, init) => fetch(url, init), now: () => Date.now(), log: (line) => console.warn(line) });
    globalThis.__bopScanPictures = { fetcher, hide };
  }
  return globalThis.__bopScanPictures;
}

/** True when a coin's picture is shown at all: a gateway is set and the owner has not hidden it. The list asks this before it offers a picture. */
export const pictureShown = (mint: string): boolean => {
  const p = pictures();
  return p.fetcher !== null && !hidden(p.hide, mint);
};

/** The coin's uri as the scanner stored it, null when there is no such coin. Throws when the records do not answer. */
async function coinUri(mint: string): Promise<string | null> {
  return transaction(async (q) => {
    await q("SET TRANSACTION READ ONLY");
    const [row] = await q<{ uri: string }>("SELECT c.uri FROM scan_coins c WHERE c.mint = $1", [mint]);
    return row ? row.uri : null;
  });
}

/** A coin's picture, or null for every way there is none (hidden, no gateway, no records, no coin, nothing usable). */
export async function pictureOf(mint: string): Promise<Thumb | null> {
  const p = pictures();
  if (!p.fetcher || hidden(p.hide, mint) || !databaseConfigured()) return null;
  try {
    const uri = await coinUri(mint);
    return uri === null ? null : await p.fetcher.picture(mint, uri);
  } catch (error) {
    console.error("scan picture read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}
