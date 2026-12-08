"use server";
import { updateTag } from "next/cache";

// The scanner's views are cached reads tagged "scan" (lib/scan-read.ts). A cached read answers at once and refreshes
// itself in the background, which is right for a page nobody is looking at and slow for one that is open. This lets
// an open view ask for a true read, on the pattern of the coin board (components/coin-showcase/actions.ts).
// It is public, so it is throttled here: however many people ask, the cache is dropped at most once every
// MIN_GAP_MS per server process. The tag is written out here: a "use server" file exports only its actions.
const MIN_GAP_MS = 5_000;
let last = 0;

/**
 * Drops the cached scanner reads so the next one asks the database. Returns 0 when it did, or how many milliseconds
 * the caller should wait before asking again when the cache was dropped too recently.
 */
export async function freshenScan(): Promise<number> {
  const now = Date.now();
  const wait = last + MIN_GAP_MS - now;
  if (wait > 0) return wait;
  last = now;
  updateTag("scan");
  return 0;
}
