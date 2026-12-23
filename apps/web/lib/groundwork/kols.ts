// How many wallets on Solana Tracker's list of known wallets ("KOLs") bought a coin. Server only, and off unless
// SOLANA_TRACKER_KEY is set: without it nothing here asks anything, and a report says "not measured yet".
//
// One request a coin: GET https://data.solanatracker.io/trades/kols/{mint}, as its documents have it (read on
// 2026-12-23: docs.solanatracker.io, "Latest KOL Trades for a Solana Token", and its OpenAPI file). The answer holds the
// newest trades of the wallets on that list, up to 500, and says whether there are more. Each trade carries a wallet and
// may carry a name. Neither leaves this file: only how many different wallets bought, when the newest trade was made,
// and whether the answer was cut are kept.
//
// The key goes to that one host in the header `x-api-key` and nowhere else: the request follows no redirect, and no error
// made here holds a header, an address or a word of the answer. The parser takes the documented shape and nothing else:
// an answer that differs is a failure, never a count. It has not been run against a live answer (that needs the key).
import "server-only";
import { isAddress } from "../base58";
import { api } from "./sources";
import type { Kols } from "./types";

const HOST = "https://data.solanatracker.io";
/** The most trades one answer may hold, which is the service's own limit. */
export const KOL_TRADES_MAX = 500;
const MAX_BYTES = 4 * 1024 * 1024;

/** Solana Tracker will not answer for now: the key is not taken (401, 403), the plan is spent (402) or it is asked too often (429). `code` tells which in the log. */
export class KolsRefused extends Error {
  override name = "KolsRefused";
  readonly code: string;
  constructor(status: number) {
    super(`Solana Tracker: HTTP ${status}`);
    this.code = `HTTP_${status}`;
  }
}

/** The key as a header value, only when it looks like one. Null: none is set, and nothing is asked. */
function key(): string | null {
  const value = process.env.SOLANA_TRACKER_KEY?.trim() ?? "";
  return /^[\x21-\x7e]{8,255}$/.test(value) ? value : null;
}
export const kolsOn = (): boolean => key() !== null;

/** The documented answer as counts, or null when it is not that answer. */
export function parseKols(json: unknown, readAt: number): Kols | null {
  if (json === null || typeof json !== "object") return null;
  const { trades, hasNextPage } = json as Record<string, unknown>;
  if (!Array.isArray(trades) || trades.length > KOL_TRADES_MAX || typeof hasNextPage !== "boolean") return null;
  const buyers = new Set<string>();
  let newest: number | null = null;
  for (const trade of trades) {
    if (trade === null || typeof trade !== "object") return null;
    const { wallet, type, time } = trade as Record<string, unknown>;
    if (typeof wallet !== "string" || !isAddress(wallet) || (type !== "buy" && type !== "sell")) return null;
    // Milliseconds. A time in seconds, or one ahead of the clock by more than an hour, is not the documented field.
    if (typeof time !== "number" || !Number.isInteger(time) || time < 1_500_000_000_000 || time > readAt + 3_600_000) return null;
    if (type === "buy") buyers.add(wallet);
    newest = Math.max(newest ?? 0, time);
  }
  return { buyers: buyers.size, newestAt: newest === null ? null : new Date(newest).toISOString(), truncated: hasNextPage, readAt: new Date(readAt).toISOString() };
}

/** One coin's count. Throws KolsRefused when the service turns the key away or has had enough, and a plain Error for any other failure. */
export async function readKols(mint: string): Promise<Kols> {
  const secret = key();
  if (secret === null) throw new Error("Solana Tracker: no key is set");
  if (!isAddress(mint)) throw new Error("Solana Tracker: not a token address");
  // hideArb keeps the trades in which this coin is one side, so a "buy" is a buy of this coin.
  const res = await api("Solana Tracker", `${HOST}/trades/kols/${mint}?minVolume=0&hideArb=true&limit=${KOL_TRADES_MAX}`, { "x-api-key": secret }, 20_000, MAX_BYTES, "error");
  if ([401, 402, 403, 429].includes(res.status)) throw new KolsRefused(res.status);
  if (!res.ok) throw new Error(`Solana Tracker: HTTP ${res.status}`);
  const kols = parseKols(res.json, Date.now());
  if (kols === null) throw new Error("Solana Tracker: the answer is not the documented one");
  return kols;
}
