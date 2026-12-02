// KF1: mainnet carries version 1 transactions. A node refuses to serve one to a
// reader that asks for version 0 at most (JSON-RPC -32015), and a cursor that
// only moves past transactions it read then stops there for good. These tests
// replay a real mainnet version 1 transaction (test/fixtures/mainnet-v1-transaction.json,
// public chain data) through @solana/web3.js exactly as a node would serve it:
// refused below version 1, answered at version 1. No network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  MAX_SUPPORTED_TRANSACTION_VERSION,
  UNSUPPORTED_TRANSACTION_VERSION_RPC_CODE,
  bondingCurvePda,
  fetchRecentTrades,
  isUnsupportedTransactionVersion,
  parseTradeEvents,
} from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const fixture = JSON.parse(fs.readFileSync(path.join(here, "fixtures/mainnet-v1-transaction.json"), "utf8")) as {
  signature: string;
  refusal: { code: number; message: string };
  result: { version: number; slot: number; blockTime: number };
};
/** The coin the fixture's two sells are of. */
const MINT = new PublicKey("DVL7pEkHDqon45Kp7UrQEgCEkzZHkKBzHZSTqrRAksan");

/** A Connection whose node holds exactly the fixture transaction and behaves like mainnet's about versions. */
function fixtureConnection(calls: { method: string; params: unknown[] }[] = []): Connection {
  const answer = (id: unknown, body: Record<string, unknown>) => new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), { status: 200, headers: { "content-type": "application/json" } });
  const fetchFn = async (_url: unknown, init?: { body?: unknown }) => {
    const req = JSON.parse(String(init?.body)) as { id: unknown; method: string; params: unknown[] };
    calls.push({ method: req.method, params: req.params });
    if (req.method === "getSignaturesForAddress") {
      return answer(req.id, { result: [{ signature: fixture.signature, slot: fixture.result.slot, err: null, memo: null, blockTime: fixture.result.blockTime, confirmationStatus: "finalized" }] });
    }
    if (req.method === "getTransaction") {
      const [signature, config] = req.params as [string, { maxSupportedTransactionVersion?: number }];
      if (signature !== fixture.signature) return answer(req.id, { result: null });
      const max = config?.maxSupportedTransactionVersion;
      if (max === undefined || max < fixture.result.version) return answer(req.id, { error: fixture.refusal });
      return answer(req.id, { result: fixture.result });
    }
    return answer(req.id, { error: { code: -32601, message: `the fixture node does not serve ${req.method}` } });
  };
  return new Connection("http://fixture.invalid", { commitment: "confirmed", fetch: fetchFn as unknown as typeof fetch, disableRetryOnRateLimit: true });
}

test("the fixture is a version 1 transaction and the node's refusal is the one mainnet gives", () => {
  assert.equal(fixture.result.version, 1);
  assert.equal(fixture.refusal.code, UNSUPPORTED_TRANSACTION_VERSION_RPC_CODE);
  assert.match(fixture.refusal.message, /Transaction version \(1\) is not supported by the requesting client/);
});

test("a reader that asks for version 0 at most is refused, and the refusal is recognised", async () => {
  const conn = fixtureConnection();
  let thrown: unknown;
  try {
    await conn.getTransaction(fixture.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "version 0 readers do not get the transaction");
  assert.equal(isUnsupportedTransactionVersion(thrown), true);
  assert.equal(isUnsupportedTransactionVersion(new Error("429 Too Many Requests")), false);
  assert.equal(isUnsupportedTransactionVersion(null), false);
  assert.equal(isUnsupportedTransactionVersion({ code: UNSUPPORTED_TRANSACTION_VERSION_RPC_CODE }), true);
});

test("the SDK's ceiling reads the real version 1 transaction and decodes its trades", async () => {
  assert.equal(MAX_SUPPORTED_TRANSACTION_VERSION, 1);
  const conn = fixtureConnection();
  const tx = await conn.getTransaction(fixture.signature, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION });
  assert.ok(tx);
  assert.equal(tx.version, 1);
  assert.equal(tx.transaction.message.version, 1);
  // version 1 messages carry no lookup tables: every key is static
  assert.equal(tx.transaction.message.addressTableLookups.length, 0);
  assert.equal(tx.transaction.message.staticAccountKeys.length, 18);
  const rows = parseTradeEvents(tx, fixture.signature, { mint: MINT, pool: null });
  assert.deepEqual(
    rows.map((r) => [r.venue, r.side, r.trader?.toBase58(), r.tokenAmount, r.quoteAmount, r.feeCreator, r.feeProtocol, r.slot]),
    [
      ["curve", "sell", "B7Ykvn3GvkDtkSJQktdVue1TzcjyCWe7JwTcXW4pjBdS", 15_359_056_301_872n, 449_171_737n, 1_364_573n, 4_321_146n, 476_523_328],
      ["curve", "sell", "EZYaea9mDeniGSyU5ooGq6FzdeMQA1qofy8rotLMvzZh", 21_826_406_703_324n, 616_168_342n, 1_871_904n, 5_927_696n, 476_523_328],
    ],
  );
});

test("fetchRecentTrades asks for version 1 and returns the trades of a version 1 transaction", async () => {
  const calls: { method: string; params: unknown[] }[] = [];
  const conn = fixtureConnection(calls);
  const out = await fetchRecentTrades(conn, { mint: MINT, pool: null });
  assert.equal(out.newest, fixture.signature);
  assert.equal(out.trades.length, 2);
  const read = calls.find((c) => c.method === "getTransaction");
  assert.equal((read?.params[1] as { maxSupportedTransactionVersion: number }).maxSupportedTransactionVersion, MAX_SUPPORTED_TRANSACTION_VERSION);
  assert.equal(calls.find((c) => c.method === "getSignaturesForAddress")?.params[0], bondingCurvePda(MINT).toBase58());
});

test("no reader in the SDK, the keeper or the site asks for less than the shared ceiling", () => {
  const roots = ["packages/sdk/src", "apps/keeper/src", "apps/web/lib", "apps/web/app", "apps/web/components"];
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "generated") walk(p);
      } else if (/\.(ts|tsx)$/.test(e.name)) {
        const text = fs.readFileSync(p, "utf8");
        text.split("\n").forEach((line, i) => {
          if (/maxSupportedTransactionVersion\s*:/.test(line) && !/maxSupportedTransactionVersion\s*:\s*MAX_SUPPORTED_TRANSACTION_VERSION\b/.test(line)) offenders.push(`${path.relative(repo, p)}:${i + 1}`);
          // a getTransaction with no version at all is refused for version 0 transactions too
          if (/\.getTransaction\(/.test(line) && !/maxSupportedTransactionVersion/.test(line)) offenders.push(`${path.relative(repo, p)}:${i + 1} (no version asked for)`);
        });
      }
    }
  };
  for (const r of roots) if (fs.existsSync(path.join(repo, r))) walk(path.join(repo, r));
  assert.deepEqual(offenders, []);
});
