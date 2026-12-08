// The SDK's safety score (packages/sdk/src/safety.ts) and what it is read with, for the server: lib/scan-read.ts
// scores each coin it reads with it, and the coin's view words the checks with its table (lib/scan.ts, coinScoreView).
// Kept apart from lib/scan.ts for the reason lib/scan-signals.ts is: the SDK is ESM only, and lib/scan.ts is also
// loaded by this package's tests, which run as CommonJS and load the same package with import(). Nothing of the score
// is copied into the site.
import "server-only";
import { PublicKey } from "@solana/web3.js";
import { BOP_VAULT_IDL_JSON, MAYHEM_AGENT, SAFETY_CHECKS, SAFETY_EARLY_SLOTS, inboxPda, safetyScore } from "@bop/sdk";
import { isAddress } from "./base58";
import { CONFIG } from "./config";
import type { Scoring } from "./scan";

/**
 * This platform's vault program, as the site is configured for it and as the program's own IDL names it. A coin
 * launched here has the program's inbox for that coin as its pump.fun creator, and the inbox's balance is the locked
 * dev buy, which no check counts. The scanner may read another network than the site launches on, so both are asked.
 */
const PROGRAMS: PublicKey[] = [...new Set([CONFIG.programId, (BOP_VAULT_IDL_JSON as { address?: unknown } | null)?.address].filter((a): a is string => typeof a === "string" && isAddress(a)))].map((a) => new PublicKey(a));

/** True when `creator` is this platform's vault inbox for `mint`. Anything that does not read is not. */
export function launchedHere(creator: string, mint: string): boolean {
  if (!isAddress(creator) || !isAddress(mint)) return false;
  try {
    const key = new PublicKey(mint);
    return PROGRAMS.some((program) => inboxPda(program, key).toBase58() === creator);
  } catch {
    return false;
  }
}

export const SCORING: Scoring = { safetyScore, checks: SAFETY_CHECKS, earlySlots: SAFETY_EARLY_SLOTS, mayhemAgent: MAYHEM_AGENT, launchedHere };
