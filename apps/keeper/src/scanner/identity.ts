// The coin scanner's identity lookups (docs/SCANNER.md section 8).
//
// Wallets the scanner already holds (the 100 largest holders and the 100
// largest buyers of the coins whose holders snapshot is newest) are asked of
// the Helius Wallet API's identity lookup, one wallet per request. A wallet
// the provider lists under its "Key Opinion Leader" category or tag gets a
// `wallet_labels` row of kind `kol`, source kind `provider`, with the
// provider's public page as its source. Every other answer stores "asked, no
// label", so the wallet is not asked about again before the recheck period.
//
// This is the ONLY file of the keeper that makes a request to anything but a
// Solana node and PostgreSQL, and it is OFF unless SCANNER_IDENTITY_ENABLED=true
// and HELIUS_API_KEY is set, and the scanner reads mainnet-beta. It reads no
// page of pump.fun, fomo or any other site: neither publishes a list of
// wallets, and their terms forbid taking one by machine.
//
// The two other lookups of the same provider (funders.ts, values.ts; docs/SCANNER.md
// section 9) make their requests through `providerGet` below, so the host, the
// header and every rule about the key are written once, here, for all three.
//
// THE KEY. It travels in the `X-Api-Key` request header and nowhere else:
// never in the address of a request, a log line, an error or a stored row.
// The host is fixed below and is no setting. A redirect is an error, so the
// header can never be sent on to another host. No text of an answer is ever
// logged or put in an error: a provider's error body may repeat the key it
// was sent. Should the key still turn up in a message (a library that quotes
// a request), `withoutKey` takes it out before the message goes anywhere.
//
// WHAT AN ANSWER MAY BE. 200 with the documented identity object, read by
// `parseHeliusIdentity` of @bop/sdk, which refuses any other shape; 404, "no
// identity entry"; anything else stores nothing. 401 and 403 (the key, or a
// plan without the lookup) and 429 (too many requests) end the pass and pause
// the task; so does an answer of an undocumented shape, because the next
// answer would be of that shape too.
import { HELIUS_KOL_CATEGORY, heliusKolLabel, isWalletAddress, parseHeliusIdentity } from "@bop/sdk";
import { errorMessage, type Logger } from "../log.js";
import type { ScanRepo } from "../repo-scan.js";

/** The lookup's host. Fixed in code: it is never read from a setting, a file or an answer. */
export const IDENTITY_HOST = "api.helius.xyz";
/** The provider's public page about the lookup: the `source_url` of every label it makes. */
export const IDENTITY_SOURCE_URL = "https://www.helius.dev/docs/wallet-api/identity";
/** The request header the key travels in. */
export const IDENTITY_KEY_HEADER = "X-Api-Key";
/** Longest one request may take. */
export const IDENTITY_TIMEOUT_MS = 15_000;
/** Longest answer that is read at all, in characters. A documented answer is a few hundred. */
export const IDENTITY_MAX_BODY = 65_536;
/** Seconds the task rests after 401 or 403: a person has to change the key or the plan. */
export const IDENTITY_AUTH_PAUSE_SECS = 21_600;
/** Seconds the task rests after 429. */
export const IDENTITY_RATE_PAUSE_SECS = 900;
/** Seconds the task rests after an answer of an undocumented shape. */
export const IDENTITY_SHAPE_PAUSE_SECS = 3_600;
/** Seconds the task rests after any other failed request (no answer, a 5xx). */
export const IDENTITY_ERROR_PAUSE_SECS = 300;
/** Seconds one address is left alone after a request about it failed, so it cannot hold the front of the queue. */
export const IDENTITY_ADDRESS_PAUSE_SECS = 86_400;

/** The provider's documented wallet lookups this keeper asks, as the last part of their path. */
export type WalletLookup = "identity" | "funded-by" | "balances";
/** A lookup's address for one wallet. Only a 32-byte address ends up in the path; the key is never part of it, and there is no query. */
export function walletApiUrl(wallet: string, lookup: WalletLookup): string {
  if (!isWalletAddress(wallet)) throw new Error("a wallet lookup is asked about 32-byte addresses only");
  return `https://${IDENTITY_HOST}/v1/wallet/${wallet}/${lookup}`;
}
/** The identity lookup's address for one wallet. */
export const identityUrl = (wallet: string): string => walletApiUrl(wallet, "identity");

/** What the task asks of `fetch`: one GET. A test passes a fake; nothing but `main.ts` ever passes the real one. */
export interface IdentityRequest {
  method: "GET";
  headers: Record<string, string>;
  redirect: "error";
  signal: AbortSignal;
}
export type IdentityFetch = (url: string, init: IdentityRequest) => Promise<{ status: number; text(): Promise<string> }>;
/** The key as the task is handed it: `reveal()` is called once per request, for the header. */
export interface IdentityKey {
  reveal(): string;
}

/** Why the task is resting. Fixed words: nothing of an answer. */
export type IdentityPauseReason = "auth" | "rate" | "shape" | "error";
/** Kept by the caller between passes. */
export interface IdentityState {
  /** The unix second the task may ask again, and why it rests; null when it does not. */
  pause: { until: number; reason: IdentityPauseReason } | null;
  /** Addresses a request failed for, and the unix second they may be asked about again. */
  skip: Map<string, number>;
}
export const newIdentityState = (): IdentityState => ({ pause: null, skip: new Map() });

export interface ScanIdentityDeps {
  repo: ScanRepo;
  log: Logger;
  fetch: IdentityFetch;
  key: IdentityKey;
  /** Most requests this pass makes, failed ones included. */
  maxRequests: number;
  /** The coins whose wallets are looked through, newest holders snapshot first. */
  maxCoins: number;
  /** A wallet is asked about at most once in this many days. */
  recheckDays: number;
  /** `Date.now()` after which no further request is made. One is always made. */
  deadline: number;
  stopping(): boolean;
  /** Unix seconds. */
  now(): number;
  state: IdentityState;
}
export interface ScanIdentityResult {
  /** Wallets that were due. */
  due: number;
  /** Requests made, failed ones included. */
  requests: number;
  /** Answers that listed a "Key Opinion Leader". */
  found: number;
  /** Answers with no entry, or an entry that is something else. (An entry that lists the wallet under a name that may not be printed counts as `found`.) */
  notFound: number;
  /** Labels written, brought back or renamed. A recheck that changes nothing is not one. */
  labels: number;
  /** Requests that stored nothing: a failed request, or an answer the database did not take. */
  failed: number;
  /** Why the task rests from now on; null when it does not. */
  paused: IdentityPauseReason | null;
  /** True when the time budget ended the pass before every due wallet was asked about. */
  outOfBudget: boolean;
}

/** `message` with every occurrence of the key taken out. */
export function withoutKey(message: string, key: IdentityKey): string {
  const k = key.reveal();
  return k.length > 0 ? message.split(k).join("[key]") : message;
}

/** A request that stored nothing and rests the task. Fixed words: nothing of an answer. */
export interface ProviderPause {
  kind: "pause";
  reason: IdentityPauseReason;
  secs: number;
  status: number | null;
  detail: string;
}
/** What one request came to: the JSON of a 200, a 404 where the lookup documents one, or a rest. */
export type ProviderAnswer = { kind: "json"; body: unknown } | { kind: "no_entry" } | ProviderPause;

/**
 * One GET to the provider, for every lookup of the keeper. The key goes into
 * the `X-Api-Key` header and nowhere else, a redirect is an error, and only
 * the body of a 200 is ever read. `notFound`: whether the lookup's pages
 * document 404 as an answer ("no entry"); where they do not, a 404 is an
 * answer of an undocumented shape. An answer that repeats the key, is longer
 * than `maxBody` characters or is not JSON is refused whole.
 */
export async function providerGet(deps: { fetch: IdentityFetch; key: IdentityKey }, url: string, opts: { maxBody: number; notFound: boolean }): Promise<ProviderAnswer> {
  let status: number;
  let body: string | null = null;
  try {
    const res = await deps.fetch(url, {
      method: "GET",
      headers: { [IDENTITY_KEY_HEADER]: deps.key.reveal(), accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
    });
    status = res.status;
    // only a 200 is read: the body of an error may repeat the key it was sent
    if (status === 200) body = await res.text();
  } catch (e) {
    return { kind: "pause", reason: "error", secs: IDENTITY_ERROR_PAUSE_SECS, status: null, detail: withoutKey(errorMessage(e), deps.key) };
  }
  if (status === 404 && opts.notFound) return { kind: "no_entry" };
  if (status === 404) return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status, detail: "the provider answered 404, which its pages do not document for this lookup" };
  if (status === 401 || status === 403) return { kind: "pause", reason: "auth", secs: IDENTITY_AUTH_PAUSE_SECS, status, detail: status === 401 ? "the provider refused the key" : "the provider's plan does not include the lookup" };
  if (status === 429) return { kind: "pause", reason: "rate", secs: IDENTITY_RATE_PAUSE_SECS, status, detail: "the provider answered too many requests" };
  if (status !== 200 || body === null) return { kind: "pause", reason: "error", secs: IDENTITY_ERROR_PAUSE_SECS, status, detail: "the provider answered with a status the lookup does not document as an answer" };
  // The key is never part of a documented answer. An answer that repeats it (as a name, say) is refused whole,
  // before it is read: nothing of it may reach a stored row.
  if (body.includes(deps.key.reveal())) return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status, detail: "the answer repeats the key it was sent" };
  if (body.length > opts.maxBody) return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status, detail: "the answer is longer than any documented answer" };
  try {
    return { kind: "json", body: JSON.parse(body) as unknown };
  } catch {
    return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status, detail: "the answer is not JSON" };
  }
}

/** One answer, reduced to what the task acts on. No text of the answer is in it. */
type Outcome =
  | { kind: "label"; displayName: string }
  | { kind: "none"; why: "no_entry" | "not_kol" | "name_not_printable"; detail?: string }
  | ProviderPause;

async function ask(deps: ScanIdentityDeps, address: string): Promise<Outcome> {
  const got = await providerGet(deps, identityUrl(address), { maxBody: IDENTITY_MAX_BODY, notFound: true });
  if (got.kind === "no_entry") return { kind: "none", why: "no_entry" };
  if (got.kind === "pause") return got;
  try {
    const made = heliusKolLabel(parseHeliusIdentity(got.body, address), IDENTITY_SOURCE_URL);
    if (made.label) return { kind: "label", displayName: made.label.displayName };
    return made.problem ? { kind: "none", why: "name_not_printable", detail: made.problem } : { kind: "none", why: "not_kol" };
  } catch (e) {
    // HeliusIdentityShapeError says which rule failed and never what the answer held
    return { kind: "pause", reason: "shape", secs: IDENTITY_SHAPE_PAUSE_SECS, status: 200, detail: withoutKey(errorMessage(e), deps.key) };
  }
}

/**
 * One pass of the identity task. It never throws for an answer: a request
 * that fails stores nothing, is logged without the key and without the
 * answer's text, and rests the task.
 */
export async function scanIdentity(deps: ScanIdentityDeps): Promise<ScanIdentityResult> {
  const out: ScanIdentityResult = { due: 0, requests: 0, found: 0, notFound: 0, labels: 0, failed: 0, paused: null, outOfBudget: false };
  if (!deps.repo.writable) return out;
  const at = deps.now();
  const { state } = deps;
  if (state.pause && state.pause.until > at) return { ...out, paused: state.pause.reason };
  state.pause = null;
  for (const [address, until] of state.skip) if (until <= at) state.skip.delete(address);

  const before = new Date((at - deps.recheckDays * 86_400) * 1000);
  const due = await deps.repo.identityDue({ limit: deps.maxRequests, coins: deps.maxCoins, before, skip: [...state.skip.keys()] });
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
    const answer = await ask(deps, address);
    if (answer.kind === "pause") {
      out.failed += 1;
      out.paused = answer.reason;
      state.pause = { until: deps.now() + answer.secs, reason: answer.reason };
      state.skip.set(address, deps.now() + IDENTITY_ADDRESS_PAUSE_SECS);
      const fields = { address, status: answer.status, why: answer.detail, pausedSecs: answer.secs };
      if (answer.reason === "auth") deps.log.error("ALERT: the identity lookup was refused; no label is looked up until HELIUS_API_KEY or the provider's plan is put right", fields);
      else if (answer.reason === "shape") deps.log.error("ALERT: an identity answer does not match the provider's documented shape; nothing of it is stored and the task rests", fields);
      else if (answer.reason === "rate") deps.log.warn("the identity lookup was rate limited; the task rests", fields);
      else deps.log.warn("an identity request failed; nothing is stored and the task rests", fields);
      break;
    }
    const checkedAt = new Date(deps.now() * 1000);
    // the provider listed the wallet under its category, whether or not its name may be printed
    const listed = answer.kind === "label" || answer.why === "name_not_printable";
    let saved: { labelWritten: boolean; labelRetired: boolean };
    try {
      saved = await deps.repo.saveIdentity({ address, checkedAt, found: listed, label: answer.kind === "label" ? { displayName: answer.displayName, sourceUrl: IDENTITY_SOURCE_URL } : null });
    } catch (e) {
      // The answer was paid for and could not be stored. Left as it was, the same address was asked about again on
      // every pass for as long as the database failed: the task rests, and this address waits its turn.
      out.failed += 1;
      out.paused = "error";
      state.pause = { until: deps.now() + IDENTITY_ERROR_PAUSE_SECS, reason: "error" };
      state.skip.set(address, deps.now() + IDENTITY_ADDRESS_PAUSE_SECS);
      deps.log.error("an identity answer could not be stored; the task rests", { address, why: withoutKey(errorMessage(e), deps.key), pausedSecs: IDENTITY_ERROR_PAUSE_SECS });
      break;
    }
    if (listed) out.found += 1;
    else out.notFound += 1;
    if (answer.kind === "label") {
      if (saved.labelWritten) out.labels += 1;
      deps.log.info("identity lookup: the provider lists the wallet under its category", { address, category: HELIUS_KOL_CATEGORY, labelWritten: saved.labelWritten });
    } else if (answer.why === "name_not_printable") deps.log.warn("identity lookup: the provider's name for the wallet does not pass the label rules; no label is written", { address, why: answer.detail, labelRetired: saved.labelRetired });
    else if (saved.labelRetired) deps.log.info("identity lookup: the provider no longer lists the wallet; its label is retired", { address });
    else deps.log.debug("identity lookup: no label", { address, why: answer.why });
  }
  return out;
}
