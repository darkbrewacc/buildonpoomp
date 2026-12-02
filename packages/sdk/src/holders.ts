// Who can be a holder at all (SR-02).
//
// A reward leaf pays a WALLET: an address somebody holds a private key for.
// A token account's owner field can also be an address no key exists for: a
// program-derived address such as a DEX pool authority, a lending market
// authority or a locker. Such an address is off the ed25519 curve by
// construction. It often has no account of its own, or an empty
// System-owned one once somebody sent it SOL, so "is its account owned by a
// program" does not catch it, and a round would pay it money nobody can ever
// spend. The rule here: an owner that is off the curve is never a holder,
// unless the operator named it on an allowlist (a multisig vault a real team
// controls is the usual reason).
import { PublicKey } from "@solana/web3.js";

/** True when `address` is a point on the ed25519 curve, which is what every address with a private key is. A program-derived address never is. */
export function isOnCurveAddress(address: string | PublicKey): boolean {
  try {
    return PublicKey.isOnCurve((typeof address === "string" ? new PublicKey(address) : address).toBytes());
  } catch {
    return false;
  }
}

/** A pool, lending or locker authority that holds other people's coins and can never spend a reward. */
export interface KnownVenueOwner {
  address: string;
  /** What it is, in a few words, for the round file. */
  what: string;
  /** The program it is derived from and the seed, so anyone can re-derive the address. */
  program: string;
  seed: string;
}

/**
 * Venue authorities excluded from every snapshot by default, on top of the
 * off-curve rule (which already covers each of them: this list is the second
 * lock, and it gives the round file a readable reason). Each address was
 * re-derived from its program and seed, and read on mainnet on 2026-12-02 as
 * an empty System-owned account holding SOL, which is exactly the shape the
 * old program-owned test let through. The list is not complete and does not
 * need to be: any other derived address falls to the off-curve rule.
 */
export const KNOWN_VENUE_OWNERS: readonly KnownVenueOwner[] = [
  { address: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1", what: "Raydium AMM v4 pool authority", program: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", seed: "amm authority" },
  { address: "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL", what: "Raydium CPMM pool authority", program: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", seed: "vault_and_lp_mint_auth_seed" },
  { address: "HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC", what: "Meteora DAMM v2 pool authority", program: "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", seed: "pool_authority" },
  { address: "FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM", what: "Meteora DBC pool authority", program: "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN", seed: "pool_authority" },
];

/** The addresses of `KNOWN_VENUE_OWNERS`. */
export const DEFAULT_EXCLUDED_OWNERS: readonly string[] = KNOWN_VENUE_OWNERS.map((v) => v.address);

/**
 * Why an owner is not a holder, as written into a round file:
 *  - `platform`: the coin's own curve, pool, pool authority, vault or inbox, or another coin's inbox;
 *  - `burn`: a burn address;
 *  - `venue`: a known pool, lending or locker authority (`KNOWN_VENUE_OWNERS`);
 *  - `configured`: named by the operator (the keeper's `EXCLUDED_HOLDERS`);
 *  - `program-owned`: its account is executable or owned by a program other than the System Program;
 *  - `off-curve`: no private key can exist for it and it is on no allowlist.
 */
export type OwnerExclusionReason = "platform" | "burn" | "venue" | "configured" | "program-owned" | "off-curve";
export const OWNER_EXCLUSION_REASONS: readonly OwnerExclusionReason[] = ["platform", "burn", "venue", "configured", "program-owned", "off-curve"];

/** The owners among `owners` that are off the curve and not in `allowed`. */
export function offCurveOwners(owners: Iterable<string>, allowed: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const o of owners) if (!allowed.has(o) && !isOnCurveAddress(o)) out.push(o);
  return out;
}
