// Holder snapshot: every token account of the coin, read in one call. Token-2022
// unless the caller names the classic Token program (the coin scanner does, for
// a pump.fun coin whose mint lives there).
import { type Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { BURN_ADDRESSES, DEFAULT_EXCLUDED_OWNERS, bondingCurvePda, canonicalPoolPda, devLockPda, inboxPda, pumpPoolAuthorityPda, tokenAta, vaultPda, type CoinMarket } from "@bop/sdk";
import type { OwnerExclusionReason } from "@bop/sdk";
import type { ExclusionSet, TokenAccountRow } from "./rewards-plan.js";

/**
 * Owner (offset 32) and amount (offset 64) of every token account of `mint`, plus the slot they were read at.
 * `tokenProgram` is the program the mint lives in: Token-2022 when it is left out, as every vault coin is.
 * SR-12: with `minContextSlot` the node is told the earliest slot it may answer from, and an answer from below it
 * is refused here as well: behind a load balancer the node that serves this call can lag the one that named the slot.
 */
export async function fetchTokenAccounts(connection: Connection, mint: PublicKey, minContextSlot?: number, tokenProgram: PublicKey = TOKEN_2022_PROGRAM_ID): Promise<{ rows: TokenAccountRow[]; slot: number }> {
  // A classic token account is always 165 bytes, and saying so is what lets a node answer from its index by mint.
  // A Token-2022 account carries extensions and has no one size, so that call is the one it always was.
  const filters = [{ memcmp: { offset: 0, bytes: mint.toBase58() } }, ...(tokenProgram.equals(TOKEN_PROGRAM_ID) ? [{ dataSize: 165 }] : [])];
  const r = await connection.getProgramAccounts(tokenProgram, {
    commitment: "confirmed",
    withContext: true,
    ...(minContextSlot !== undefined ? { minContextSlot } : {}),
    filters,
    dataSlice: { offset: 32, length: 40 },
  });
  const rows: TokenAccountRow[] = [];
  for (const a of r.value) {
    const d = a.account.data;
    if (d.length < 40) continue;
    rows.push({ address: a.pubkey.toBase58(), owner: new PublicKey(d.subarray(0, 32)).toBase58(), amount: d.readBigUInt64LE(32) });
  }
  if (minContextSlot !== undefined && r.context.slot < minContextSlot) throw new Error(`the node answered the holder snapshot from slot ${r.context.slot}, below the slot asked for (${minContextSlot})`);
  return { rows, slot: r.context.slot };
}

/** Which of `owners` are not plain wallets: their account is executable or owned by a program other than the System Program. */
export async function findProgramOwned(connection: Connection, owners: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < owners.length; i += 100) {
    const chunk = owners.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk.map((o) => new PublicKey(o)), { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } });
    infos.forEach((info, j) => {
      if (info && (info.executable || !info.owner.equals(SystemProgram.programId))) out.add(chunk[j] as string);
    });
  }
  return out;
}

/**
 * Addresses that hold the coin but are not holders: pump's curve and pool, the vault's own accounts, burn addresses,
 * the known venue authorities (SR-02) and whatever the operator configured. `reasons` says which is which, for the
 * round file. Pass every inbox PDA of the program in `platformOwners`: they are system-owned, so the program-owned
 * test does not catch them, and an inbox can hold another platform coin when that coin is its quote.
 */
export function exclusionsFor(programId: PublicKey, mint: PublicKey, market: (Pick<CoinMarket, "pool"> & { quoteMint?: PublicKey | null }) | null, configuredOwners: readonly string[] = [], platformOwners: readonly string[] = []): ExclusionSet {
  const curve = bondingCurvePda(mint);
  const pool = canonicalPoolPda(mint, market?.quoteMint ?? undefined);
  const inbox = inboxPda(programId, mint);
  const reasons = new Map<string, OwnerExclusionReason>();
  // later lines never overwrite earlier ones: the most specific reason is kept
  const add = (owners: readonly string[], why: OwnerExclusionReason) => {
    for (const o of owners) if (!reasons.has(o)) reasons.set(o, why);
  };
  add([curve.toBase58(), pool.toBase58(), pumpPoolAuthorityPda(mint).toBase58(), vaultPda(programId, mint).toBase58(), inbox.toBase58(), ...platformOwners], "platform");
  add(BURN_ADDRESSES, "burn");
  add(DEFAULT_EXCLUDED_OWNERS, "venue");
  add(configuredOwners, "configured");
  const tokenAccounts = new Set<string>([tokenAta(mint, curve).toBase58(), tokenAta(mint, pool).toBase58(), tokenAta(mint, inbox).toBase58(), devLockPda(programId, mint).toBase58()]);
  if (market?.pool) tokenAccounts.add(market.pool.poolBaseTokenAccount.toBase58());
  return { owners: new Set(reasons.keys()), tokenAccounts, reasons };
}
