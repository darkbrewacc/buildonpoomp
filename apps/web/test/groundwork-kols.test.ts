// The count of known wallets (lib/groundwork/kols.ts), against answers in the shape Solana Tracker's documents give.
// Every wallet, name and figure here is made up, and nothing reaches the network. It has not been run against the
// service itself, which needs a key.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describeError } from "../lib/groundwork/reader-rules";
import { kolsOf } from "../lib/groundwork/rows";

let k: typeof import("../lib/groundwork/kols");
before(async () => {
  const req = createRequire(path.resolve("test/groundwork-kols.test.ts"));
  const id = req.resolve("server-only");
  req.cache[id] = { id, filename: id, loaded: true, exports: {} } as unknown as NodeJS.Module;
  k = await import("../lib/groundwork/kols");
});

const NOW = Date.parse("2026-12-23T10:00:00.000Z");
const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const [W1, W2] = ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"];
const KEY = "made-up-key-for-this-test";
const trade = (over: Record<string, unknown> = {}) => ({ tx: "sig", amount: 1200.5, priceUsd: 0.01, volume: 12, volumeSol: 0.2, type: "buy", wallet: W1, time: NOW - 60_000, program: "pump", pools: ["pool"], identity: { name: "Sample Person", twitter: "sample" }, ...over });
const answer = (trades: unknown[], over: Record<string, unknown> = {}) => ({ trades, nextCursor: null, hasNextPage: false, sortDirection: "DESC", ...over });

test("the documented answer becomes counts: distinct wallets that bought, the newest trade of either side, cut or not, and no name or wallet", () => {
  const facts = k.parseKols(answer([trade({ type: "sell", wallet: W2, time: NOW - 1_000 }), trade(), trade(), trade({ wallet: W2, time: NOW - 90_000 })], { hasNextPage: true, nextCursor: "abc" }), NOW);
  assert.deepEqual(facts, { buyers: 2, newestAt: "2026-12-23T09:59:59.000Z", truncated: true, readAt: "2026-12-23T10:00:00.000Z" });
  assert.deepEqual(kolsOf(JSON.parse(JSON.stringify(facts))), facts, "and is read back as it was stored");
});

test("no trade at all is a count of 0; only sales is 0 buyers with a newest trade", () => {
  assert.deepEqual(k.parseKols(answer([]), NOW), { buyers: 0, newestAt: null, truncated: false, readAt: "2026-12-23T10:00:00.000Z" });
  assert.deepEqual([k.parseKols(answer([trade({ type: "sell" })]), NOW)?.buyers, k.parseKols(answer([trade({ type: "sell" })]), NOW)?.newestAt], [0, "2026-12-23T09:59:00.000Z"]);
});

test("anything but the documented answer is no answer, never a count", () => {
  for (const bad of [null, "text", [], {}, { trades: [] }, { trades: {}, hasNextPage: false }, { error: "no" }, answer([], { hasNextPage: "false" }), answer(new Array(501).fill(trade()))]) assert.equal(k.parseKols(bad, NOW), null, JSON.stringify(bad)?.slice(0, 60));
  for (const bad of [{ type: "swap" }, { type: undefined }, { wallet: "not-an-address" }, { wallet: 7 }, { time: "2026-12-23" }, { time: Math.floor(NOW / 1000) }, { time: NOW + 2 * 3_600_000 }, { time: 1.5 }]) assert.equal(k.parseKols(answer([trade(), trade(bad)]), NOW), null, JSON.stringify(bad));
  assert.equal(k.parseKols(answer([trade(), null]), NOW), null);
});

test("a stored count that is not one reads as not measured", () => {
  const good = { buyers: 0, newestAt: null, truncated: false, readAt: "2026-12-23T10:00:00.000Z" };
  assert.deepEqual(kolsOf(good), good);
  for (const bad of [null, 3, {}, { ...good, buyers: -1 }, { ...good, buyers: 1.5 }, { ...good, truncated: null }, { ...good, readAt: null }, { ...good, newestAt: "soon" }]) assert.equal(kolsOf(bad), null, JSON.stringify(bad));
});

/** Runs `fn` with a key set, or none, and fetch stood in for. */
async function withFetch(key: string | null, reply: () => Response | Promise<Response>, fn: (calls: { url: string; init?: RequestInit }[]) => Promise<void>) {
  const [real, had] = [globalThis.fetch, process.env.SOLANA_TRACKER_KEY];
  const calls: { url: string; init?: RequestInit }[] = [];
  if (key === null) delete process.env.SOLANA_TRACKER_KEY;
  else process.env.SOLANA_TRACKER_KEY = key;
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url: String(url), init }); return reply(); }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = real;
    if (had === undefined) delete process.env.SOLANA_TRACKER_KEY;
    else process.env.SOLANA_TRACKER_KEY = had;
  }
}

test("without a key, or with one that cannot be a header, nothing is asked", async () => {
  for (const key of [null, "", "  ", "short", "two words here", "line\nbreak-in-it"]) {
    await withFetch(key, () => new Response("{}"), async (calls) => {
      assert.equal(k.kolsOn(), false);
      await assert.rejects(k.readKols(MINT), /no key is set/);
      assert.equal(calls.length, 0);
    });
  }
});

test("the key goes in one header to one https host, follows no redirect, and is in no address", async () => {
  await withFetch(KEY, () => new Response(JSON.stringify(answer([]))), async (calls) => {
    assert.equal(k.kolsOn(), true);
    assert.equal((await k.readKols(MINT)).buyers, 0);
    await assert.rejects(k.readKols("../../x"), /not a token address/);
    assert.equal(calls.length, 1);
    const url = new URL(calls[0].url);
    assert.deepEqual([url.origin, url.pathname, url.searchParams.get("limit")], ["https://data.solanatracker.io", `/trades/kols/${MINT}`, "500"]);
    const headers = new Headers(calls[0].init?.headers);
    assert.deepEqual([headers.get("x-api-key"), headers.get("user-agent"), calls[0].init?.redirect], [KEY, "token-index-reader/0.1", "error"]);
    assert.ok(!calls[0].url.includes(KEY));
  });
});

test("401, 402, 403 and 429 are a refusal; other failures are not; no error holds the key or a word of the answer", async () => {
  const said = (e: unknown) => String((e as Error).message) + String((e as Error).stack) + JSON.stringify(e) + String((e as Error).cause);
  for (const [status, refused] of [[401, true], [402, true], [403, true], [429, true], [400, false], [500, false]] as const) {
    await withFetch(KEY, () => new Response(JSON.stringify({ error: `private words ${KEY}` }), { status }), async () => {
      await assert.rejects(k.readKols(MINT), (e: unknown) => {
        assert.equal(e instanceof k.KolsRefused, refused, String(status));
        assert.equal(describeError(e), refused ? `KolsRefused HTTP_${status}` : "Error", "the log tells a key that is not taken from a spent quota");
        assert.ok(!said(e).includes(KEY) && !said(e).includes("private words"));
        return true;
      });
    });
  }
  await withFetch(KEY, () => { throw new Error(`connect failed, x-api-key ${KEY}`); }, async () => {
    await assert.rejects(k.readKols(MINT), (e: unknown) => !said(e).includes(KEY));
  });
  await withFetch(KEY, () => new Response(JSON.stringify({ trades: "none" })), async () => {
    await assert.rejects(k.readKols(MINT), /not the documented one/);
  });
});

test("the name of the key is in the one file that needs it, which logs nothing", () => {
  const text = readFileSync("lib/groundwork/kols.ts", "utf8");
  assert.doesNotMatch(text, /console\./);
  for (const file of ["reader.ts", "reader-loop.ts", "read.ts", "store.ts"]) assert.doesNotMatch(readFileSync(`lib/groundwork/${file}`, "utf8"), /SOLANA_TRACKER_KEY|x-api-key/, file);
});
