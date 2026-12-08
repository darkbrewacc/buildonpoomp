// The coin scanner's funding lookups (docs/SCANNER.md section 9).
//
// Wallets the scanner already holds are asked of the Helius Wallet API's
// funded-by lookup, one wallet per request: who sent the wallet its first
// incoming SOL transfer. What an answer stores is one `scan_funders` row: the
// sender's address, the provider's own name and type for that sender when it
// has them, and the slot and signature of that transfer. Nothing else of the
// answer is kept. A name or type that does not pass the rules every printed
// name passes is not kept either: the row then says the provider names the
// funder in words that are not stored (`funder_words_held`).
//
// WHICH WALLETS. For the coins whose holders snapshot is newest: the wallets
// whose first buy of the coin was in its first SCAN_EARLY_SLOTS slots, the
// coin's creator and the wallet that sent its creation, and the wallets with a
// live `kol` label that bought the coin or held it in that snapshot. No other
// address is ever sent.
//
// HOW OFTEN. A wallet with an answer on file is never asked about again: the
// provider's pages say a funding source never changes. That holds for an
// answer whose words were held back too: it is a row like any other. A wallet the provider
// had no record for (404) is asked about again after FUNDER_RECHECK_DAYS.
//
// WHAT A 404 MEANS. "The provider has no funding record for this address",
// and nothing more: its pages say the records cover wallets created after the
// feature was deployed, with no date. It is never "this wallet was never
// funded". The body of a 404 is not read.
//
// WHAT THE ANSWER IS NOT. The lookup gives the direct sender of the first
// incoming SOL transfer only. It is one transfer, which can be a small one
// from a stranger, and it says nothing of who controls either wallet.
//
// It makes no request of its own: `providerGet` of identity.ts does, with the
// key in the `X-Api-Key` header and nowhere else. OFF unless
// SCANNER_FUNDERS_ENABLED=true and HELIUS_API_KEY is set, and the scanner
// reads mainnet-beta.
import { heliusFundingRow, parseHeliusFundedBy } from "@bop/sdk";
import { errorMessage } from "../log.js";
import type { ScanFunderAnswer } from "../repo-scan.js";
import { SCAN_EARLY_SLOTS } from "./holders.js";
import { IDENTITY_SHAPE_PAUSE_SECS, providerGet, walletApiUrl, withoutKey } from "./identity.js";
import { lookupPass, type LookupDeps, type LookupOutcome, type LookupResult } from "./lookup.js";

/** The provider's public page about the lookup. */
export const FUNDERS_SOURCE_URL = "https://www.helius.dev/docs/wallet-api/funded-by";
/** Longest answer that is read at all, in characters. A documented answer is a few hundred. */
export const FUNDERS_MAX_BODY = 65_536;

export interface ScanFundersDeps extends LookupDeps {
  /** A wallet the provider had no funding record for is asked about again after this many days. */
  recheckDays: number;
}
export type ScanFundersResult = LookupResult;

async function ask(deps: ScanFundersDeps, address: string): Promise<LookupOutcome<ScanFunderAnswer>> {
  const got = await providerGet(deps, walletApiUrl(address, "funded-by"), { maxBody: FUNDERS_MAX_BODY, notFound: true });
  if (got.kind === "pause") return got;
  const checkedAt = new Date(deps.now() * 1000);
  if (got.kind === "no_entry") return { kind: "store", found: false, row: { address, checkedAt, found: false, funder: null, funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: null, fundedSignature: null } };
  try {
    // the answer does not repeat the wallet it is about: it is tied to `address` by the request that was made
    const made = heliusFundingRow(parseHeliusFundedBy(got.body));
    // The provider's name or type for the funder does not pass the rules every printed name passes. That text is
    // not stored, and the row says so (`funderWordsHeld`), so the funder is never listed among the ones the
    // provider does not name. The row IS stored: with none, the wallet was due again after every restart and every
    // day, one paid request each time, for the same answer.
    if (made.problem) deps.log.warn("funding lookup: the provider's words for the funder may not be printed; the record is stored without them", { address, why: made.problem });
    return { kind: "store", found: true, row: { address, checkedAt, found: true, ...made.row } };
  } catch (e) {
    // HeliusWalletShapeError says which rule failed and never what the answer held
    return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status: 200, detail: withoutKey(errorMessage(e), deps.key) };
  }
}

/** One pass of the funding task. It never throws for an answer. */
export async function scanFunders(deps: ScanFundersDeps): Promise<ScanFundersResult> {
  return lookupPass<ScanFunderAnswer>(deps, {
    what: "funding",
    due: (skip) => deps.repo.fundersDue({ limit: deps.maxRequests, coins: deps.maxCoins, before: new Date((deps.now() - deps.recheckDays * 86_400) * 1000), skip, earlySlots: SCAN_EARLY_SLOTS }),
    ask: (address) => ask(deps, address),
    save: (row) => deps.repo.saveFunder(row),
  });
}
