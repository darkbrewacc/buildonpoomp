// Reads one coin's launch from the chain, once: JSON-RPC over https to one node, read only. It signs nothing, sends
// nothing and asks no other host. The rule it feeds is lib/groundwork/launch-rules.ts.
//
// How a launch is found without walking a busy coin's whole history: the list says when the coin's first pool opened,
// which is the second it was created. A block about 45 seconds after that is found by its time, and the curve's
// signatures are read backwards from it, so one page nearly always reaches the first one. When that finds no creation
// (or the time is not known) the history is walked from its newest end instead, up to a fixed number of pages.
// Then every successful transaction of the first ten slots is read, one at a time.
//
// Limits: every answer has a time limit and a size cap, pages and transactions are capped, and calls are spaced. A
// launch that does not fit comes back as `failed` with its reason, never as a smaller count. A node that refuses the
// caller (it is asked too often, or turns the address or the key away) is thrown as LaunchRateLimited, so that the caller
// can stop asking for as long as it likes.
//
// Nothing an answer said is ever put in an error or a log. The node's address can hold a key (LAUNCH_RPC_URL), so it
// is in no error either.
//
// No "server-only" import, so scripts/read-launches.ts and the test can run it; the browser never needs it.
import { isAddress } from "../base58";
import { USER_AGENT } from "./guarded-fetch";
import { LAUNCH_LAST_OFFSET, LAUNCH_RULES_VERSION, curveOf, measureLaunch, parseLaunchTx, type LaunchFacts, type LaunchFailure, type LaunchTx } from "./launch-rules";

export type { LaunchFacts } from "./launch-rules";

/** The SDK's constant of the same name. The SDK is ESM only, so the script and the test cannot load it: the test compares the two. */
export const MAX_SUPPORTED_TRANSACTION_VERSION = 1;

/** The public node, used when no other is set. It is slow and shared: ask it at a trickle. */
export const PUBLIC_RPC_URL = "https://api.mainnet-beta.solana.com";

export const LAUNCH_LIMITS = {
  timeoutMs: 30_000,
  /** Bytes of one answer: a page of 1,000 signatures is about 250 KB, a block's signatures about as much. */
  answerBytes: 4_000_000,
  /** Pages of 1,000 signatures, for each of the two ways of looking. */
  pages: 12,
  /** Successful transactions in the window. */
  transactions: 400,
  /** Successful transactions looked at, oldest first, for the creation. */
  creationTries: 8,
  /** Between two calls, when the caller sets nothing: under two a second. */
  gapMs: 600,
} as const;

/**
 * The node will not answer this caller for now: it is asked too often (429), or it turns the address or the key away (401,
 * 402, 403). Not a fact about the coin: stop, and read it another time. `code` is what a log line may say of it.
 */
export class LaunchRateLimited extends Error {
  override name = "LaunchRateLimited";
  readonly code: string;
  constructor(status: number) {
    super("launch read: the node refuses for now");
    this.code = status > 0 ? `HTTP_${status}` : `RPC_${-status}`;
  }
}

export type LaunchReadOptions = {
  fetch?: typeof globalThis.fetch;
  rpcUrl?: string;
  /** Milliseconds since 1970; only dates the facts. */
  now?: () => number;
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Successful transactions the window may hold: LAUNCH_LIMITS.transactions unless set. */
  maxTransactions?: number;
  /** Handed the transactions the facts were made from (scripts/read-launches.ts keeps them, to check the rule against). */
  onTransactions?: (txs: readonly LaunchTx[]) => void;
};

class Failed extends Error {
  constructor(readonly reason: LaunchFailure) {
    super(reason);
  }
}

// ---- one call -----------------------------------------------------------------------------------------------------

type Answer = { result: unknown } | { code: number };
type Rpc = (method: string, params: unknown[]) => Promise<Answer>;

/** The answers that refuse the caller and not the question, as a status or as the code in the body, whatever the status line says. */
const REFUSED = new Set([401, 402, 403, 429, -32429]);

function client(options: LaunchReadOptions): Rpc {
  const ask = options.fetch ?? globalThis.fetch;
  const url = new URL(options.rpcUrl ?? PUBLIC_RPC_URL);
  if (url.protocol !== "https:") throw new Error("launch read: the node's address must be https");
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const gapMs = options.gapMs ?? LAUNCH_LIMITS.gapMs;
  let first = true;

  async function once(method: string, params: unknown[]): Promise<Answer | null> {
    if (!first && gapMs > 0) await sleep(gapMs);
    first = false;
    let text: string;
    try {
      const res = await ask(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "user-agent": USER_AGENT },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(LAUNCH_LIMITS.timeoutMs),
        redirect: "error",
        cache: "no-store",
      });
      if (REFUSED.has(res.status)) {
        await res.body?.cancel().catch(() => {});
        throw new LaunchRateLimited(res.status);
      }
      text = await capped(res);
    } catch (error) {
      if (error instanceof LaunchRateLimited || error instanceof Failed) throw error;
      return null;
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return null;
    }
    if (body === null || typeof body !== "object") return null;
    const code = (body.error as { code?: unknown } | null | undefined)?.code;
    if (typeof code === "number") {
      if (REFUSED.has(code)) throw new LaunchRateLimited(code);
      return { code };
    }
    return "result" in body ? { result: body.result } : null;
  }

  return async (method, params) => {
    // A call that got no usable answer is asked twice more; the node's own refusals are answers.
    for (let tries = 0; tries < 3; tries++) {
      const answer = await once(method, params);
      if (answer) return answer;
      await sleep(Math.max(gapMs, 500) * 2 ** (tries + 1));
    }
    throw new Failed("no-answer");
  };
}

async function capped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LAUNCH_LIMITS.answerBytes) {
      await reader.cancel().catch(() => {});
      throw new Failed("too-busy");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const resultOf = (answer: Answer): unknown => {
  if ("code" in answer) throw new Failed("no-answer");
  return answer.result;
};

// ---- a block shortly after a moment ----------------------------------------------------------------------------------

/** Slots and the times of their blocks (seconds), measured on mainnet: where the search for a block starts from. */
const KNOWN: readonly (readonly [number, number])[] = [
  [253650000, 1710221122], [292966285, 1727735800], [336133496, 1745713919], [360394998, 1755330399],
  [381659967, 1763773672], [400499178, 1771186587], [426848615, 1781611434], [463380706, 1793383738],
];
/** What earlier reads of this process learned, so that a later coin's search is shorter. */
const learned: [number, number][] = [];

function guessSlot(points: readonly (readonly [number, number])[], time: number): number {
  const sorted = [...points].sort((a, b) => a[1] - b[1]);
  const after = Math.max(1, Math.min(sorted.length - 1, sorted.findIndex((p) => p[1] >= time) >>> 0));
  const [a, b] = [sorted[after - 1], sorted[after]];
  const pace = b[1] > a[1] ? (b[0] - a[0]) / (b[1] - a[1]) : 2.5;
  return Math.round(a[0] + (time - a[1]) * Math.min(4, Math.max(1.5, pace)));
}

/** A signature from a block 15 seconds to 4 minutes after `time` and that block's slot, or null when the search does not get there. */
async function blockAfter(rpc: Rpc, time: number): Promise<{ signature: string; slot: number } | null> {
  const points: (readonly [number, number])[] = [...KNOWN, ...learned];
  const target = time + 45;
  let slot = guessSlot(points, target);
  for (let step = 0; step < 12; step++) {
    const answer = await rpc("getBlockTime", [slot]);
    // A slot can have no block: the next ones are tried.
    if ("code" in answer || typeof answer.result !== "number") {
      slot += 1 + step;
      continue;
    }
    const at = answer.result;
    if (at >= time + 15 && at <= time + 240) {
      const block = await rpc("getBlock", [slot, { transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION, commitment: "finalized" }]);
      const signatures = "result" in block ? (block.result as { signatures?: unknown } | null)?.signatures : null;
      const signature = Array.isArray(signatures) ? signatures[0] : null;
      if (typeof signature === "string") {
        learned.push([slot, at]);
        if (learned.length > 500) learned.shift();
        return { signature, slot };
      }
      slot += 1;
      continue;
    }
    points.push([slot, at]);
    // Close by, a straight count at the usual pace is better than the line between two far points.
    const next = Math.abs(target - at) < 6 * 3600 ? slot + Math.round((target - at) * 2.5) : guessSlot(points, target);
    slot = next === slot ? slot + 1 : next;
  }
  return null;
}

// ---- the curve's first signatures --------------------------------------------------------------------------------------

type Signature = { signature: string; slot: number };

/** The curve's successful signatures, oldest first, read back from `before` (or from the newest) to the very first. Null: more pages than allowed. */
async function history(rpc: Rpc, curve: string, before: string | null): Promise<Signature[] | null> {
  let kept: Signature[] = [];
  let cursor = before;
  for (let page = 0; page < LAUNCH_LIMITS.pages; page++) {
    const rows = resultOf(await rpc("getSignaturesForAddress", [curve, { limit: 1000, commitment: "finalized", ...(cursor ? { before: cursor } : {}) }]));
    if (!Array.isArray(rows)) throw new Failed("incomplete");
    const older: Signature[] = [];
    for (const row of rows as Record<string, unknown>[]) {
      if (typeof row?.signature !== "string" || typeof row.slot !== "number") throw new Failed("incomplete");
      cursor = row.signature;
      if (row.err === null) older.push({ signature: row.signature, slot: row.slot });
    }
    // Only the oldest ones matter, so a long history is not held in memory; a window never holds this many.
    kept = [...kept, ...older].slice(-3000);
    if (rows.length < 1000) return kept.reverse();
  }
  return null;
}

/** The launch read from the signatures before `before`, or null when no creation is among the oldest of them. */
async function launchBefore(rpc: Rpc, mint: string, curve: string, before: { signature: string; slot: number } | null, most: number): Promise<LaunchTx[] | null> {
  const signatures = await history(rpc, curve, before?.signature ?? null);
  if (!signatures) throw new Failed("too-busy");
  const read = async (s: Signature): Promise<LaunchTx> => {
    const tx = parseLaunchTx(resultOf(await rpc("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION, commitment: "finalized" }])), s.signature, mint, curve);
    if (!tx || tx.slot !== s.slot) throw new Failed("incomplete");
    return tx;
  };
  for (let i = 0; i < Math.min(signatures.length, LAUNCH_LIMITS.creationTries); i++) {
    const creation = await read(signatures[i]);
    if (!creation.creators) continue;
    const last = creation.slot + LAUNCH_LAST_OFFSET;
    // The page has to start after the window, or its end would be missing.
    if (before && before.slot <= last) return null;
    const rest = signatures.slice(i + 1).filter((s) => s.slot <= last);
    if (rest.length >= most) throw new Failed("too-busy");
    const txs = [creation];
    for (const s of rest) txs.push(await read(s));
    return txs;
  }
  return null;
}

// ---- one coin -----------------------------------------------------------------------------------------------------

/**
 * The launch facts of one pump.fun coin. `firstPoolAt` is the list's time for its first pool; without it the coin's
 * whole history is walked. Answers `failed` when the launch could not be read whole. Throws only LaunchRateLimited,
 * and an Error for a wrong argument.
 */
export async function readLaunch(mint: string, firstPoolAt: string | null, options: LaunchReadOptions = {}): Promise<LaunchFacts> {
  if (!isAddress(mint)) throw new Error("launch read: not a token address");
  const rpc = client(options);
  const now = options.now ?? Date.now;
  const curve = curveOf(mint);
  const most = options.maxTransactions ?? LAUNCH_LIMITS.transactions;
  try {
    const opened = firstPoolAt === null ? Number.NaN : Date.parse(firstPoolAt) / 1000;
    let txs: LaunchTx[] | null = null;
    if (Number.isFinite(opened)) {
      const anchor = await blockAfter(rpc, Math.floor(opened));
      if (anchor) txs = await launchBefore(rpc, mint, curve, anchor, most);
    }
    txs ??= await launchBefore(rpc, mint, curve, null, most);
    if (!txs) throw new Failed("no-creation");
    options.onTransactions?.(txs);
    return { ...measureLaunch(mint, txs), readAt: new Date(now()).toISOString() };
  } catch (error) {
    if (!(error instanceof Failed)) throw error;
    return { state: "failed", rules: LAUNCH_RULES_VERSION, reason: error.reason, readAt: new Date(now()).toISOString() };
  }
}
