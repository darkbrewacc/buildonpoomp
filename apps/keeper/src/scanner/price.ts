// The coin scanner's SOL/USD price (migration 0009_scanner_prices.sql).
//
// The site prints a SOL coin's market cap in US dollars only from a price the
// scanner stored. This task reads Pyth's SOL/USD price from the raw bytes of
// Pyth's two sponsored price feed accounts (`PYTH_SOL_USD_ACCOUNTS` of
// @bop/sdk), both in one getMultipleAccounts call at `confirmed`, through the
// scanner's own connection: the node and the network it reads blocks from.
// No HTTP service is asked (Pyth's own needs a key), and nothing here holds a
// key.
//
// Each account's bytes go through `decodePriceUpdate` of @bop/sdk, which
// takes them only when the owner, the size, the account type, a Full
// verification, the feed id, a price above 0 and a confidence interval of at
// most 2% of the price all check out. This file refuses one thing more: a
// publish time that is not above 0, or that is more than
// SCAN_PRICE_AHEAD_SECS ahead of the scanner's clock. Such a row would read as
// fresh to the site for as long as it is ahead, and it would hold the row,
// because a row is replaced only by a read with a later publish time.
//
// Of the reads taken, the one with the newest publish time is kept
// (`pickNewest`) and written to the one row of the wrapped SOL mint, and only
// when it is newer than that row (`ScanRepo.savePrice`). A missing or refused
// account stores nothing new. The site prints US dollars only from a row at
// most PYTH_PRICE_MAX_AGE_SECS (300) old, so without new reads its figures go
// back to SOL by themselves.
//
// Every figure stays the integer Pyth stores; nothing is a float.
//
// It signs and sends nothing. OFF unless SCANNER_PRICE_ENABLED=true and the
// scanner reads mainnet-beta (`Scanner.priceOn`): SOL on another network has
// no US dollar price, and a price applied to it would print a made-up figure.
import { PublicKey, type Connection } from "@solana/web3.js";
import { PYTH_PRICE_MAX_AGE_SECS, PYTH_SOL_USD_ACCOUNTS, PYTH_SOL_USD_FEED_ID, WSOL_MINT, decodePriceUpdate, isPythRefusal, pickNewest, type PythRefusalReason } from "@bop/sdk";
import type { ScanCluster, ScanRepo } from "../repo-scan.js";

/** A publish time more than this many seconds after the scanner's clock is refused (`publish-time`). */
export const SCAN_PRICE_AHEAD_SECS = 60;
/** The level both accounts are read at: about 13 seconds fresher than `finalized`, as the holders snapshots read. */
export const SCAN_PRICE_COMMITMENT = "confirmed";

/** The refusals of this file, beside the decoder's: the node has no such account; a publish time not above 0 or ahead of the clock. */
export const SCAN_PRICE_OWN_REFUSALS = ["missing", "publish-time"] as const;
/** Why an account gave no price: one of the decoder's fixed words (`PYTH_REFUSALS` of @bop/sdk) or of `SCAN_PRICE_OWN_REFUSALS`. */
export type ScanPriceRefusal = PythRefusalReason | (typeof SCAN_PRICE_OWN_REFUSALS)[number];

export interface ScanPriceDeps {
  /** The scanner's own connection. This one call is the only one made on it here. */
  connection: Pick<Connection, "getMultipleAccountsInfoAndContext">;
  repo: ScanRepo;
  /** The network the scanner reads (only ever mainnet-beta, see `Scanner.priceOn`): written on the row. */
  cluster: ScanCluster;
  /** Unix seconds. */
  now(): number;
}

export interface ScanPriceResult {
  /** Calls made to the node: one a pass, for both accounts. 0 when there is nowhere to write. */
  reads: number;
  /** The accounts that gave no price and why, in the order of `PYTH_SOL_USD_ACCOUNTS`. */
  refused: { account: string; why: ScanPriceRefusal }[];
  /** The read kept: its account and its publish time (unix seconds). Null when no account gave a price. */
  kept: { account: string; publishTime: number } | null;
  /** True when the kept read was written: there was no row, or the row's publish time was older. */
  saved: boolean;
  /** True when the kept read is at most PYTH_PRICE_MAX_AGE_SECS old by the scanner's clock: a price the site can print. */
  fresh: boolean;
}

/** One pass of the price task. It throws only when the read or the write itself fails (the node, the database). */
export async function scanPrice(deps: ScanPriceDeps): Promise<ScanPriceResult> {
  const out: ScanPriceResult = { reads: 0, refused: [], kept: null, saved: false, fresh: false };
  // nowhere to write: nothing is read either
  if (!deps.repo.writable) return out;
  const keys = PYTH_SOL_USD_ACCOUNTS.map((a) => new PublicKey(a.account));
  const { context, value } = await deps.connection.getMultipleAccountsInfoAndContext(keys, SCAN_PRICE_COMMITMENT);
  out.reads = 1;
  const at = deps.now();
  const latest = BigInt(at + SCAN_PRICE_AHEAD_SECS);
  const reads = PYTH_SOL_USD_ACCOUNTS.map((a, i) => {
    const refuse = (why: ScanPriceRefusal) => {
      out.refused.push({ account: a.account, why });
      return null;
    };
    // an answer shorter than the list is read as the account missing, never as another account's bytes
    const info = value[i] ?? null;
    if (info === null) return refuse("missing");
    const r = decodePriceUpdate(info.data, info.owner.toBase58(), { owner: a.owner, feedId: PYTH_SOL_USD_FEED_ID });
    if (isPythRefusal(r)) return refuse(r.refused);
    if (r.publishTime <= 0n || r.publishTime > latest) return refuse("publish-time");
    return { ...r, account: a.account };
  });
  const best = pickNewest(reads);
  if (best === null) return out;
  // safe: above 0 and at most a minute ahead of the clock
  const publishTime = Number(best.publishTime);
  out.kept = { account: best.account, publishTime };
  out.fresh = at - publishTime <= PYTH_PRICE_MAX_AGE_SECS;
  out.saved = await deps.repo.savePrice({
    quoteMint: WSOL_MINT.toBase58(),
    price: best.price,
    conf: best.conf,
    expo: best.expo,
    publishTime: best.publishTime,
    postedSlot: best.postedSlot,
    readSlot: context.slot,
    readAt: new Date(at * 1000),
    account: best.account,
    feedId: PYTH_SOL_USD_FEED_ID,
    cluster: deps.cluster,
  });
  return out;
}
