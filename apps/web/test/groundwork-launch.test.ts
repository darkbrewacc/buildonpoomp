// The pulse index's launch facts (lib/groundwork/launch-rules.ts and launch.ts). The rule runs on six real launches:
// their transactions were read from mainnet and cut down to what the rule reads, and every wallet in them was
// swapped for a made-up address (the coins and pump.fun's own addresses are real). The figures asserted are the ones
// worked out by hand from the full transactions. The reader runs against a stand-in node; nothing reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describeError } from "../lib/groundwork/reader-rules";
import { LaunchRateLimited, MAX_SUPPORTED_TRANSACTION_VERSION, readLaunch, type LaunchReadOptions } from "../lib/groundwork/launch";
import { LAUNCH_RULES_VERSION, curveOf, measureLaunch, notBuyers, parseLaunchFacts, parseLaunchTx, type LaunchTx } from "../lib/groundwork/launch-rules";

type Raw = { slot: number; blockTime: number; meta: Record<string, unknown>; transaction: unknown };
const SAVED = JSON.parse(readFileSync("test/fixtures/groundwork-launches.json", "utf8")) as Record<string, { mint: string; txs: Raw[] }>;
const parsed = (name: string): { mint: string; txs: LaunchTx[] } => {
  const { mint, txs } = SAVED[name];
  return { mint, txs: txs.map((t, i) => parseLaunchTx(t, `sig${i}`, mint, curveOf(mint)) as LaunchTx) };
};
const facts = (name: string) => {
  const { mint, txs } = parsed(name);
  return measureLaunch(mint, txs);
};

test("the rule gives the figures worked out by hand on real launches", () => {
  const head = { state: "measured", rules: LAUNCH_RULES_VERSION };
  assert.deepEqual(facts("traindog"), { ...head, createdAt: "2026-06-16T12:03:54.000Z", slot: 426848615, creatorBuyPct: 5.11, bundled: { wallets: 6, pct: 13.65, together: 0 }, snipers: { wallets: 0, pct: 0 } });
  assert.deepEqual(facts("wasted"), { ...head, createdAt: "2026-10-30T18:08:58.000Z", slot: 463380706, creatorBuyPct: 0.27, bundled: { wallets: 14, pct: 35.02, together: 11 }, snipers: { wallets: 20, pct: 29.34 } });
  assert.deepEqual(facts("griffain"), { ...head, createdAt: "2024-11-02T23:37:45.000Z", slot: 299176630, creatorBuyPct: 15.33, bundled: { wallets: 0, pct: 0, together: 0 }, snipers: { wallets: 0, pct: 0 } });
  assert.deepEqual(facts("bert"), { ...head, createdAt: "2024-09-30T22:36:40.000Z", slot: 292966285, creatorBuyPct: 2.1, bundled: { wallets: 0, pct: 0, together: 0 }, snipers: { wallets: 1, pct: 9.96 } });
});

test("a curve sold out in the window gives no counts, whoever bought it: the creator (verse) or a program (catcoin)", () => {
  assert.deepEqual(facts("verse"), { state: "wholeCurve", rules: LAUNCH_RULES_VERSION, createdAt: "2025-06-09T18:24:08.000Z", slot: 345710498, creatorBuyPct: 79.31, soldOutAfter: 0 });
  assert.deepEqual(facts("catcoin"), { state: "wholeCurve", rules: LAUNCH_RULES_VERSION, createdAt: "2026-09-07T05:44:30.000Z", slot: 444988817, creatorBuyPct: 0, soldOutAfter: 0 });
});

test("a missing transaction is a failure, not a smaller count", () => {
  const { mint, txs } = parsed("wasted");
  const failed = { state: "failed", rules: LAUNCH_RULES_VERSION, reason: "incomplete" };
  for (const gap of [1, 5, 12]) assert.deepEqual(measureLaunch(mint, txs.filter((_, i) => i !== gap)), failed);
  assert.deepEqual(measureLaunch(mint, txs.slice(1)), { ...failed, reason: "no-creation" });
  assert.deepEqual(measureLaunch(mint, []), { ...failed, reason: "no-creation" });
  assert.deepEqual(measureLaunch(mint, [...txs, { ...txs[txs.length - 1], slot: txs[0].slot + 10 }]), failed);
});

// ---- a made-up launch, for the cases the real ones do not hold -----------------------------------------------------

const MINT = SAVED.traindog.mint;
const CURVE = curveOf(MINT);
const POOL = [...notBuyers(MINT)][2];
const B = (n: number) => BigInt(n) * BigInt(10_000_000_000_000);
const tx = (signature: string, slot: number, before: Record<string, bigint>, after: Record<string, bigint>, more: Partial<LaunchTx> = {}): LaunchTx => ({
  signature, slot, blockTime: 1_700_000_000, payer: signature, before: new Map(Object.entries(before)), after: new Map(Object.entries(after)), creators: null, migrates: false, ...more,
});
const created = tx("c", 100, {}, { [CURVE]: B(100) }, { creators: ["maker"] });

test("a transfer, a sale and a move to the pool are no buys; the first buy's slot places a wallet", () => {
  const got = measureLaunch(MINT, [
    created,
    tx("a", 100, { [CURVE]: B(100) }, { [CURVE]: B(98), ann: B(2) }, { payer: "p" }),
    tx("b", 100, { [CURVE]: B(98) }, { [CURVE]: B(97), bob: B(1) }, { payer: "p" }),
    tx("t", 101, { ann: B(2) }, { ann: B(1), cat: B(1) }),
    tx("s", 102, { [CURVE]: B(97), bob: B(1) }, { [CURVE]: B(98) }),
    tx("a2", 104, { [CURVE]: B(98), ann: B(1) }, { [CURVE]: B(97), ann: B(2) }),
    tx("d", 109, { [CURVE]: B(97) }, { [CURVE]: B(96), dan: B(1) }),
    tx("m", 109, { [CURVE]: B(96) }, { [CURVE]: B(90), [POOL]: B(5), helper: B(1) }, { migrates: true }),
  ]);
  assert.equal(got.state, "measured");
  if (got.state !== "measured") return;
  assert.deepEqual(got.bundled, { wallets: 2, pct: 4, together: 2 });
  assert.deepEqual(got.snipers, { wallets: 1, pct: 1 });
});

test("a purchase too small for two decimals is the least share, never 0; 0 stays for nobody", () => {
  const got = measureLaunch(MINT, [
    tx("c", 100, {}, { [CURVE]: B(100) - BigInt(3), maker: BigInt(3) }, { creators: ["maker"] }),
    tx("a", 100, { [CURVE]: B(100) - BigInt(3) }, { [CURVE]: B(100) - BigInt(4), ann: BigInt(1) }),
    tx("b", 108, { [CURVE]: B(100) - BigInt(4) }, { [CURVE]: B(100) - BigInt(5), bob: BigInt(1) }),
  ]);
  assert.ok(got.state === "measured");
  assert.deepEqual([got.creatorBuyPct, got.bundled, got.snipers], [0.01, { wallets: 1, pct: 0.01, together: 0 }, { wallets: 1, pct: 0.01 }]);
  const none = measureLaunch(MINT, [created]);
  assert.ok(none.state === "measured");
  assert.deepEqual([none.creatorBuyPct, none.bundled.pct, none.snipers.pct], [0, 0, 0]);
});

test("several wallets that empty the curve together, over a few slots, are a whole curve too", () => {
  const got = measureLaunch(MINT, [
    tx("c", 100, {}, { [CURVE]: B(28), maker: B(72) }, { creators: ["maker"] }),
    tx("x", 103, { [CURVE]: B(28) }, { [CURVE]: BigInt("206900000000000"), eve: B(28) - BigInt("206900000000000") }),
  ]);
  assert.deepEqual(got, { state: "wholeCurve", rules: LAUNCH_RULES_VERSION, createdAt: "2023-11-14T22:13:20.000Z", slot: 100, creatorBuyPct: 72, soldOutAfter: 3 });
});

test("the addresses that are never buyers hold every one the SDK leaves out", async () => {
  const { scanExcludedOwners } = await import("@bop/sdk");
  for (const { mint } of Object.values(SAVED)) for (const owner of scanExcludedOwners(mint)) assert.ok(notBuyers(mint).has(owner));
});

test("an answer that is not whole is not read: no status, a failed one, no balances, a balance with no owner", () => {
  const raw = SAVED.traindog.txs[1];
  const read = (t: unknown) => parseLaunchTx(t, "s", MINT, CURVE);
  assert.ok(read(raw));
  assert.equal(read(null), null);
  assert.equal(read({ ...raw, meta: null }), null);
  assert.equal(read({ ...raw, meta: { ...raw.meta, err: {} } }), null);
  assert.equal(read({ ...raw, meta: { ...raw.meta, postTokenBalances: null } }), null);
  assert.equal(read({ ...raw, meta: { ...raw.meta, postTokenBalances: [{ mint: MINT, uiTokenAmount: { amount: "1" } }] } }), null);
});

// ---- the reader ---------------------------------------------------------------------------------------------------

type Call = { url: string; method: string; params: unknown[]; headers: Headers };
/** A node that holds one saved launch: the time of a slot, one block, the curve's signatures and its transactions. */
function node(name: string, change: (method: string, params: unknown[], n: number) => Response | undefined = () => undefined) {
  const { mint, txs } = SAVED[name];
  const start = txs[0];
  const calls: Call[] = [];
  const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result });
  const ask = (async (input: string | URL, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: [never, Record<string, unknown>] };
    calls.push({ url: String(input), method, params, headers: new Headers(init.headers) });
    const changed = change(method, params, calls.length);
    if (changed) return changed;
    if (method === "getBlockTime") return answer(start.blockTime + Math.round((params[0] - start.slot) * 0.4));
    if (method === "getBlock") return answer({ signatures: ["anchor"] });
    if (method === "getSignaturesForAddress") {
      const rows = txs.map((t, i) => ({ signature: `sig${i}`, slot: t.slot, err: null }));
      return answer([{ signature: "late", slot: start.slot + 50, err: null }, ...rows.reverse(), { signature: "bad", slot: start.slot - 900, err: {} }]);
    }
    return answer(txs[Number(String(params[0]).slice(3))]);
  }) as unknown as typeof fetch;
  const opened = new Date(start.blockTime * 1000).toISOString();
  const read = (at: string | null = opened, more: LaunchReadOptions = {}) => readLaunch(mint, at, { fetch: ask, rpcUrl: "https://node.test/?key=hidden", gapMs: 0, sleep: async () => {}, now: () => 1_800_000_000_000, ...more });
  return { calls, read };
}

test("the reader finds the launch from the first pool's time, and asks only for its first ten slots", async () => {
  const { calls, read } = node("traindog");
  assert.deepEqual(await read(), { ...facts("traindog"), readAt: "2027-01-15T08:00:00.000Z" });
  assert.equal(calls.filter((c) => c.method === "getSignaturesForAddress").length, 1);
  assert.equal(calls.filter((c) => c.method === "getTransaction").length, SAVED.traindog.txs.length);
  assert.ok(calls.every((c) => ["getBlockTime", "getBlock", "getSignaturesForAddress", "getTransaction"].includes(c.method)));
  assert.ok(calls.every((c) => c.headers.get("user-agent") === "token-index-reader/0.1"));
});

test("with no first pool time the curve's history is walked from its newest end", async () => {
  const { calls, read } = node("griffain");
  assert.equal((await read(null)).state, "measured");
  assert.equal(calls[0].method, "getSignaturesForAddress");
  assert.equal((calls[0].params[1] as Record<string, unknown>).before, undefined);
});

test("a node that refuses the caller (too many requests, or an address or a key turned away) is thrown at once, on the status or in the body; the log can say which and names no address", async () => {
  const body = (code: number, status = 200) => () => Response.json({ jsonrpc: "2.0", id: 1, error: { code, message: "x" } }, { status });
  const replies: [() => Response, string][] = [
    ...[401, 402, 403, 429].map((status): [() => Response, string] => [() => new Response("no", { status }), `HTTP_${status}`]),
    [body(403, 403), "HTTP_403"], [body(401), "HTTP_401"], [body(403), "HTTP_403"], [body(429), "HTTP_429"], [body(-32429), "RPC_32429"],
  ];
  for (const [reply, code] of replies) {
    const { calls, read } = node("traindog", (_m, _p, n) => (n === 3 ? reply() : undefined));
    await assert.rejects(read(), (e: unknown) => e instanceof LaunchRateLimited && !/node\.test|hidden/.test(e.message) && describeError(e) === `LaunchRateLimited ${code}`);
    assert.equal(calls.length, 3);
  }
});

test("a transaction the node does not have, no answer, and a history with no creation are failures with a reason", async () => {
  const reason = async (n: ReturnType<typeof node>) => {
    const got = await n.read();
    return got.state === "failed" ? got.reason : got.state;
  };
  assert.equal(await reason(node("traindog", (m, p) => (m === "getTransaction" && p[0] === "sig4" ? Response.json({ result: null }) : undefined))), "incomplete");
  assert.equal(await reason(node("traindog", (m) => (m === "getSignaturesForAddress" ? new Response("", { status: 502 }) : undefined))), "no-answer");
  assert.equal(await reason(node("traindog", (m) => (m === "getSignaturesForAddress" ? Response.json({ result: [] }) : undefined))), "no-creation");
  const full = Array.from({ length: 1000 }, (_, i) => ({ signature: `x${i}`, slot: 1, err: null }));
  assert.equal(await reason(node("traindog", (m) => (m === "getSignaturesForAddress" ? Response.json({ result: full }) : undefined))), "too-busy");
});

test("a launch with more transactions than one read may ask for is a failure, and the script may raise the limit", async () => {
  const { read } = node("traindog");
  const busy = await read(undefined, { maxTransactions: 9 });
  assert.equal(busy.state === "failed" && busy.reason, "too-busy");
  assert.equal((await read(undefined, { maxTransactions: 10 })).state, "measured");
});

test("a call that got no answer is asked again", async () => {
  const { read } = node("traindog", (_m, _p, n) => (n === 2 || n === 5 ? new Response("", { status: 503 }) : undefined));
  assert.equal((await read()).state, "measured");
});

test("a node that is not on https and an address that is not one are refused before anything is asked", async () => {
  await assert.rejects(readLaunch(MINT, null, { rpcUrl: "http://node.test" }));
  await assert.rejects(readLaunch("nope", null));
});

// ---- the stored facts ----------------------------------------------------------------------------------------------

test("stored facts are read back field by field, and anything else is refused", () => {
  const readAt = "2026-12-23T00:00:00.000Z";
  for (const name of Object.keys(SAVED)) {
    const stored = { ...facts(name), readAt };
    assert.deepEqual(parseLaunchFacts(JSON.parse(JSON.stringify({ ...stored, extra: 1 }))), stored);
  }
  const good = { ...facts("traindog"), readAt } as Record<string, unknown>;
  for (const bad of [null, [], {}, { ...good, state: "new" }, { ...good, createdAt: "x" }, { ...good, bundled: { wallets: -1, pct: 1, together: 0 } }, { ...good, snipers: null }, { state: "failed", rules: 1, reason: "other", readAt }]) {
    assert.equal(parseLaunchFacts(bad), null);
  }
});

test("facts of version 1, which rounded a tiny share to 0: a group with wallets gets the least share, and a creator's 0 is not known", () => {
  const old = { ...facts("bert"), rules: 1, readAt: "2026-12-23T00:00:00.000Z" };
  assert.deepEqual(parseLaunchFacts(old), { ...old, rules: LAUNCH_RULES_VERSION });
  const tiny = parseLaunchFacts({ ...old, bundled: { wallets: 2, pct: 0, together: 0 }, snipers: { wallets: 0, pct: 0 } });
  assert.ok(tiny?.state === "measured");
  assert.deepEqual([tiny.bundled.pct, tiny.snipers.pct], [0.01, 0]);
  assert.equal(parseLaunchFacts({ ...old, creatorBuyPct: 0 }), null);
  assert.equal(parseLaunchFacts({ ...old, rules: LAUNCH_RULES_VERSION, creatorBuyPct: 0 })?.state, "measured");
  assert.equal(parseLaunchFacts({ ...facts("catcoin"), rules: 1, readAt: old.readAt })?.state, "wholeCurve");
});

test("the facts file that ships with the site holds launch facts by coin and no wallet address", () => {
  const text = readFileSync("data/groundwork-launches.json", "utf8");
  const rows = Object.entries(JSON.parse(text) as Record<string, unknown>);
  assert.ok(rows.length > 0);
  for (const [mint, value] of rows) {
    const [got, v] = [parseLaunchFacts(value), value as { state: string; rules: number; creatorBuyPct?: number }];
    // the one thing in it that is not taken: a creator's 0 of version 1, which the reader reads from the chain again
    if (got === null) assert.deepEqual([v.state, v.rules, v.creatorBuyPct], ["measured", 1, 0], mint);
    else if (v.rules === LAUNCH_RULES_VERSION) assert.deepEqual(got, value, mint);
    if (got?.state === "measured") assert.ok([got.bundled, got.snipers].every((g) => (g.wallets === 0) === (g.pct === 0)), mint);
  }
  // The only long base58 words in it are the coins themselves, one each.
  assert.equal((text.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) ?? []).length, rows.length);
});

test("the version ceiling asked for is the SDK's", () => {
  const sdk = readFileSync("../../packages/sdk/src/constants.ts", "utf8").match(/export const MAX_SUPPORTED_TRANSACTION_VERSION = (\d+);/);
  assert.equal(MAX_SUPPORTED_TRANSACTION_VERSION, Number(sdk?.[1]));
});
