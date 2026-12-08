// The coin scanner's wallet value lookups (docs/SCANNER.md section 9).
//
// The owner's rule of 2026-12-08: a whale is a wallet whose whole holdings are
// worth more than 10,000 US dollars (`WHALE_MIN_USD` and `whaleReading` of
// @bop/sdk). The scanner has no such figure of its own, so holders it already
// has on file are asked of the Helius Wallet API's balances lookup, one wallet
// per request, and one figure is stored per wallet in `scan_wallet_values`:
// the sum of the US dollar value the provider puts on each holding it lists,
// SOL included. Nothing else of the answer is kept: no mint, no amount, no name.
//
// WHAT THE FIGURE IS. The provider's own valuation, not a market figure: its
// pages say it values only the tokens it has a figure for (its pages say the
// 10,000 largest by market value), from hourly estimates. A holding it does not value adds
// nothing, so a wallet rich in such tokens reads as worth little.
//
// ONE PAGE. The provider documents no total for a whole wallet: its
// `totalUsdValue` is one page's. Page 1 (up to 100 holdings, the valued ones
// first, largest first) is read and summed by `walletValue` of the SDK. When
// page 1 says more follow and ends in a valued holding, the sum is a floor and
// the row says `complete = false`. Further pages are not read: the pages do
// not say whether SOL is listed again on them.
//
// WHICH WALLETS. The 100 largest holders and the labelled holders of the coins
// whose holders snapshot is newest. A wallet is asked about again after
// VALUE_RECHECK_HOURS.
//
// A 404 is not a documented answer of this lookup, so it stores nothing and
// rests the task like any answer of an undocumented shape.
//
// It makes no request of its own: `providerGet` of identity.ts does, with the
// key in the `X-Api-Key` header and nowhere else. OFF unless
// SCANNER_VALUES_ENABLED=true and HELIUS_API_KEY is set, and the scanner reads
// mainnet-beta.
import { parseHeliusBalancesPage, walletValue } from "@bop/sdk";
import { errorMessage } from "../log.js";
import type { ScanWalletValueAnswer } from "../repo-scan.js";
import { IDENTITY_SHAPE_PAUSE_SECS, providerGet, walletApiUrl, withoutKey } from "./identity.js";
import { lookupPass, type LookupDeps, type LookupOutcome, type LookupResult } from "./lookup.js";

/** The provider's public page about the lookup. */
export const VALUES_SOURCE_URL = "https://www.helius.dev/docs/wallet-api/balances";
/** Longest answer that is read at all, in characters. A page of 100 holdings with their names and picture links is tens of thousands. */
export const VALUES_MAX_BODY = 1_048_576;

export interface ScanValuesDeps extends LookupDeps {
  /** A wallet is asked about at most once in this many hours. */
  recheckHours: number;
}
export type ScanValuesResult = LookupResult;

async function ask(deps: ScanValuesDeps, address: string): Promise<LookupOutcome<ScanWalletValueAnswer>> {
  // page 1 with the lookup's defaults: no query at all
  const got = await providerGet(deps, walletApiUrl(address, "balances"), { maxBody: VALUES_MAX_BODY, notFound: false });
  if (got.kind === "pause") return got;
  // never reached: `notFound` is false, so a 404 came back as a rest
  if (got.kind === "no_entry") return { kind: "skip", detail: "the lookup documents no such answer" };
  try {
    const value = walletValue([parseHeliusBalancesPage(got.body, 1)]);
    return { kind: "store", found: true, row: { address, checkedAt: new Date(deps.now() * 1000), totalUsd: value.totalUsd, complete: value.complete } };
  } catch (e) {
    // HeliusWalletShapeError says which rule failed and never what the answer held
    return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status: 200, detail: withoutKey(errorMessage(e), deps.key) };
  }
}

/** One pass of the wallet value task. It never throws for an answer. */
export async function scanValues(deps: ScanValuesDeps): Promise<ScanValuesResult> {
  return lookupPass<ScanWalletValueAnswer>(deps, {
    what: "wallet value",
    due: (skip) => deps.repo.valuesDue({ limit: deps.maxRequests, coins: deps.maxCoins, before: new Date((deps.now() - deps.recheckHours * 3_600) * 1000), skip }),
    ask: (address) => ask(deps, address),
    save: (row) => deps.repo.saveWalletValue(row),
  });
}
