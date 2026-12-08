// One pass of a wallet lookup that stores one row per address asked: the loop
// the funding lookup (funders.ts) and the balances lookup (values.ts) share.
// It makes no request itself: `ask` does, through `providerGet` of identity.ts,
// the one place the key is read. What this file holds is the order of a pass:
// rest while paused, ask the database which addresses are due, one request per
// address up to the cap and the time budget, store each answer, and on a
// refusal, a wrong shape or a failed request store nothing, log it without
// the key and without the answer's text, and rest the task.
import { isWalletAddress } from "@bop/sdk";
import { errorMessage, type Logger } from "../log.js";
import type { ScanRepo } from "../repo-scan.js";
import { IDENTITY_ADDRESS_PAUSE_SECS, IDENTITY_ERROR_PAUSE_SECS, withoutKey, type IdentityFetch, type IdentityKey, type IdentityPauseReason, type IdentityState, type ProviderPause } from "./identity.js";

export interface LookupDeps {
  repo: ScanRepo;
  log: Logger;
  fetch: IdentityFetch;
  key: IdentityKey;
  /** Most requests this pass makes, failed ones included. */
  maxRequests: number;
  /** The coins whose wallets are looked through, newest holders snapshot first. */
  maxCoins: number;
  /** `Date.now()` after which no further request is made. One is always made. */
  deadline: number;
  stopping(): boolean;
  /** Unix seconds. */
  now(): number;
  /** The task's own rest and skipped addresses, kept by the caller between passes. */
  state: IdentityState;
}
export interface LookupResult {
  /** Wallets that were due. */
  due: number;
  /** Requests made, failed ones included. */
  requests: number;
  /** Answers stored that held what was asked for. */
  found: number;
  /** Answers stored as "the provider has no record". */
  notFound: number;
  /** Requests that stored nothing: a failed request, an answer that may not be stored, or one the database did not take. */
  failed: number;
  /** Why the task rests from now on; null when it does not. */
  paused: IdentityPauseReason | null;
  /** True when the time budget ended the pass before every due wallet was asked about. */
  outOfBudget: boolean;
}
export const noLookup = (): LookupResult => ({ due: 0, requests: 0, found: 0, notFound: 0, failed: 0, paused: null, outOfBudget: false });

/** One answer, reduced to what the pass acts on. `skip`: a documented answer that may not be stored; the address waits and the pass goes on. */
export type LookupOutcome<T> = { kind: "store"; found: boolean; row: T } | { kind: "skip"; detail: string } | ProviderPause;

export interface LookupSpec<T> {
  /** The lookup's name in a log line: "funding" or "wallet value". */
  what: string;
  /** The addresses that are due, at most `deps.maxRequests`, leaving `skip` out. */
  due(skip: readonly string[]): Promise<string[]>;
  /** One request about one 32-byte address. Never throws for an answer. */
  ask(address: string): Promise<LookupOutcome<T>>;
  save(row: T): Promise<void>;
}

/** One pass. It never throws for an answer. */
export async function lookupPass<T>(deps: LookupDeps, spec: LookupSpec<T>): Promise<LookupResult> {
  const out = noLookup();
  if (!deps.repo.writable) return out;
  const at = deps.now();
  const { state } = deps;
  if (state.pause && state.pause.until > at) return { ...out, paused: state.pause.reason };
  state.pause = null;
  for (const [address, until] of state.skip) if (until <= at) state.skip.delete(address);

  const due = await spec.due([...state.skip.keys()]);
  out.due = due.length;
  for (const address of due) {
    if (deps.stopping()) break;
    if (out.requests >= deps.maxRequests) break;
    if (out.requests > 0 && Date.now() > deps.deadline) {
      out.outOfBudget = true;
      break;
    }
    // an address is public on chain; what is not one is never put into a request
    if (!isWalletAddress(address)) {
      state.skip.set(address, at + IDENTITY_ADDRESS_PAUSE_SECS);
      continue;
    }
    out.requests += 1;
    const answer = await spec.ask(address);
    if (answer.kind === "pause") {
      out.failed += 1;
      out.paused = answer.reason;
      state.pause = { until: deps.now() + answer.secs, reason: answer.reason };
      state.skip.set(address, deps.now() + IDENTITY_ADDRESS_PAUSE_SECS);
      const fields = { address, status: answer.status, why: answer.detail, pausedSecs: answer.secs };
      if (answer.reason === "auth") deps.log.error(`ALERT: the ${spec.what} lookup was refused; nothing is looked up until HELIUS_API_KEY or the provider's plan is put right`, fields);
      else if (answer.reason === "shape") deps.log.error(`ALERT: a ${spec.what} answer does not match the provider's documented shape; nothing of it is stored and the task rests`, fields);
      else if (answer.reason === "rate") deps.log.warn(`the ${spec.what} lookup was rate limited; the task rests`, fields);
      else deps.log.warn(`a ${spec.what} request failed; nothing is stored and the task rests`, fields);
      break;
    }
    if (answer.kind === "skip") {
      // the answer was of the documented shape and still may not be stored: this address waits, the next one is asked
      out.failed += 1;
      state.skip.set(address, deps.now() + IDENTITY_ADDRESS_PAUSE_SECS);
      deps.log.warn(`${spec.what} lookup: the answer may not be stored; nothing of it is kept`, { address, why: answer.detail });
      continue;
    }
    try {
      await spec.save(answer.row);
    } catch (e) {
      // The answer was paid for and could not be stored: the task rests, and this address waits its turn, so the
      // same request is not made again on every pass for as long as the database fails.
      out.failed += 1;
      out.paused = "error";
      state.pause = { until: deps.now() + IDENTITY_ERROR_PAUSE_SECS, reason: "error" };
      state.skip.set(address, deps.now() + IDENTITY_ADDRESS_PAUSE_SECS);
      deps.log.error(`a ${spec.what} answer could not be stored; the task rests`, { address, why: withoutKey(errorMessage(e), deps.key), pausedSecs: IDENTITY_ERROR_PAUSE_SECS });
      break;
    }
    if (answer.found) out.found += 1;
    else out.notFound += 1;
    deps.log.debug(`${spec.what} lookup: stored`, { address, found: answer.found });
  }
  return out;
}
