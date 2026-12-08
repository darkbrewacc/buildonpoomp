// The coin scanner's holders snapshots (docs/SCANNER.md sections 4 and 5).
//
// Per coin: one read of every token account of the mint, on the coin's own
// token program (the same call the keeper's sampling uses), then
// `scanExcludedOwners` and `holdersTop` of @bop/sdk, and one overwritten
// `scan_holders` row. Every figure is a sum of rows that were read, with the
// slot they were read at; nothing is estimated. It signs and sends nothing.
//
// The same rows also say which labelled wallets hold the coin, at any rank
// (`labelledHolders` of @bop/sdk, written to `scan_holders.labelled`): the
// live label addresses are read from the database once per pass, and the
// snapshot costs no further read of the node for it.
//
// The read is the heaviest one the scanner makes, so it is never made for
// every coin: only coins that traded since their last snapshot, at most
// SCANNER_HOLDERS_MAX_COINS_PER_TICK per pass, inside the task's time budget.
// Coins with no snapshot come first, then the coin whose snapshot is oldest,
// so a coin that trades all the time goes to the back once it was measured
// and leaves room for the rest. A coin whose read failed waits ten minutes,
// so it cannot hold the front of the queue.
import { PublicKey, type Connection } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { SCAN_LABELLED_MAX, holdersTop, labelledHolders, scanExcludedOwners } from "@bop/sdk";
import { errorMessage, type Logger } from "../log.js";
import type { ScanHoldersDue, ScanRepo } from "../repo-scan.js";
import { fetchTokenAccounts } from "../snapshot.js";

/** A coin whose read failed is left alone for this long. */
export const SCAN_HOLDERS_FAILED_PAUSE_SECS = 600;
/** The largest holders one snapshot keeps (`scan_holders_top_check` allows no more). */
export const SCAN_HOLDERS_TOP = 100;

export interface ScanHoldersDeps {
  connection: Connection;
  repo: ScanRepo;
  log: Logger;
  maxCoinsPerTick: number;
  /** `Date.now()` after which no further coin is read. One is always read. */
  deadline: number;
  stopping(): boolean;
  /** Unix seconds. */
  now(): number;
  /** Coins whose read failed, and the unix second they may be tried again. Kept by the caller between passes. */
  paused: Map<string, number>;
}
export interface ScanHoldersResult {
  picked: number;
  written: number;
  failed: number;
  /** True when the time budget ended the pass before every picked coin was read. */
  outOfBudget: boolean;
}

const TOKEN_PROGRAMS = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];

/**
 * The token program a coin's accounts live in. The creation event says it;
 * for an event that carried the zero key the mint account's owner is read
 * from the node. Anything that is not one of the two token programs is
 * refused: the snapshot would be of something that is not a token.
 */
export async function tokenProgramOf(connection: Connection, coin: Pick<ScanHoldersDue, "mint" | "tokenProgram">): Promise<PublicKey> {
  const mint = new PublicKey(coin.mint);
  let program: PublicKey;
  if (coin.tokenProgram) program = new PublicKey(coin.tokenProgram);
  else {
    const info = await connection.getAccountInfo(mint, { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } });
    if (!info) throw new Error("the creation event named no token program and the node has no account for the mint");
    program = info.owner;
  }
  if (!TOKEN_PROGRAMS.some((p) => p.equals(program))) throw new Error(`the mint is owned by ${program.toBase58()}, which is not a token program`);
  return program;
}

/** One pass of the holders task. A coin's failure is logged and counted; it never ends the pass. */
export async function scanHolders(deps: ScanHoldersDeps): Promise<ScanHoldersResult> {
  const out: ScanHoldersResult = { picked: 0, written: 0, failed: 0, outOfBudget: false };
  if (!deps.repo.writable) return out;
  const at = deps.now();
  for (const [mint, until] of deps.paused) if (until <= at) deps.paused.delete(mint);
  const picked = await deps.repo.holdersDue(deps.maxCoinsPerTick, [...deps.paused.keys()]);
  out.picked = picked.length;
  if (picked.length === 0) return out;
  // once per pass: a label added while the pass runs is in the next snapshot
  const labelled = new Set(await deps.repo.liveLabelAddresses());
  for (let i = 0; i < picked.length; i++) {
    const coin = picked[i]!;
    if (deps.stopping()) break;
    if (i > 0 && Date.now() > deps.deadline) {
      out.outOfBudget = true;
      break;
    }
    try {
      const mint = new PublicKey(coin.mint);
      const program = await tokenProgramOf(deps.connection, coin);
      const snap = await fetchTokenAccounts(deps.connection, mint, undefined, program);
      const supply = BigInt((await deps.connection.getTokenSupply(mint, "confirmed")).value.amount);
      // `holdersTop` adds up an owner's accounts. The pool a move to PumpSwap named is passed on, which is what a coin with another quote mint needs.
      const balances = snap.rows.map((r) => [r.owner, r.amount] as const);
      const excluded = new Set(scanExcludedOwners(mint, coin.pool ?? undefined));
      const figures = holdersTop(balances, excluded, SCAN_HOLDERS_TOP);
      // the labelled wallets among the same rows, at any rank; what is not a holder is not a labelled holder either
      const named = labelledHolders(balances, labelled, excluded, SCAN_LABELLED_MAX);
      const amounts = (list: readonly { wallet: string; tokens: bigint }[]) => list.map((t) => ({ wallet: t.wallet, amount: t.tokens.toString() }));
      await deps.repo.saveHolders({ mint: coin.mint, slot: snap.slot, takenAt: new Date(deps.now() * 1000), supply, holders: figures.holders, top: amounts(figures.top), labelled: amounts(named.holders) });
      out.written += 1;
      if (named.total > named.holders.length) deps.log.warn("more labelled wallets hold the coin than one snapshot keeps; the largest are stored", { mint: coin.mint, labelledHolders: named.total, kept: named.holders.length });
      deps.log.debug("holders snapshot written", { mint: coin.mint, slot: snap.slot, holders: figures.holders, labelledHolders: named.holders.length, tokenAccounts: snap.rows.length, lastTradeSlot: coin.lastTradeSlot });
    } catch (e) {
      out.failed += 1;
      deps.paused.set(coin.mint, deps.now() + SCAN_HOLDERS_FAILED_PAUSE_SECS);
      deps.log.error("holders snapshot failed for coin", { mint: coin.mint, error: errorMessage(e), retryInSecs: SCAN_HOLDERS_FAILED_PAUSE_SECS });
    }
  }
  return out;
}
