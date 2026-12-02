// KF1: the keeper's own readers against a real mainnet version 1 transaction
// (packages/sdk/test/fixtures/mainnet-v1-transaction.json). No network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, PublicKey } from "@solana/web3.js";
import { MAX_SUPPORTED_TRANSACTION_VERSION } from "@bop/sdk";
import { feePayerOf, readCreatedSlot } from "../src/chain.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/sdk/test/fixtures/mainnet-v1-transaction.json"), "utf8")) as {
  signature: string;
  refusal: { code: number; message: string };
  result: { version: number; slot: number; transaction: { message: { accountKeys: string[] } } };
};

/** A node that holds the fixture transaction and, like mainnet, refuses it to a reader that asks for less than version 1. */
function fixtureConnection(asked: number[]): Connection {
  const answer = (id: unknown, body: Record<string, unknown>) => new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), { status: 200, headers: { "content-type": "application/json" } });
  const fetchFn = async (_url: unknown, init?: { body?: unknown }) => {
    const req = JSON.parse(String(init?.body)) as { id: unknown; method: string; params: unknown[] };
    if (req.method === "getSignaturesForAddress") return answer(req.id, { result: [{ signature: fixture.signature, slot: fixture.result.slot, err: null, memo: null, blockTime: null, confirmationStatus: "finalized" }] });
    if (req.method === "getTransaction") {
      const max = (req.params[1] as { maxSupportedTransactionVersion?: number } | undefined)?.maxSupportedTransactionVersion ?? -1;
      asked.push(max);
      return max < fixture.result.version ? answer(req.id, { error: fixture.refusal }) : answer(req.id, { result: fixture.result });
    }
    return answer(req.id, { error: { code: -32601, message: "not served" } });
  };
  return new Connection("http://fixture.invalid", { commitment: "confirmed", fetch: fetchFn as unknown as typeof fetch, disableRetryOnRateLimit: true });
}

test("feePayerOf names the payer of a version 1 transaction", async () => {
  const conn = fixtureConnection([]);
  const t = await conn.getTransaction(fixture.signature, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION });
  assert.equal(t?.version, 1);
  assert.equal(feePayerOf(t), fixture.result.transaction.message.accountKeys[0]);
});

test("readCreatedSlot reads a version 1 transaction instead of being refused", async () => {
  const asked: number[] = [];
  const conn = fixtureConnection(asked);
  // the fee payer signed this transaction, so it stands in for "the mint signed its create transaction"
  const signer = new PublicKey(fixture.result.transaction.message.accountKeys[0]!);
  assert.deepEqual(await readCreatedSlot(conn, signer, 0n), { slot: BigInt(fixture.result.slot), source: "create_tx" });
  // an address that only appears in the transaction, without signing it, is not taken for the creator
  const bystander = new PublicKey(fixture.result.transaction.message.accountKeys[5]!);
  assert.equal(await readCreatedSlot(conn, bystander, 0n), null);
  assert.deepEqual([...new Set(asked)], [MAX_SUPPORTED_TRANSACTION_VERSION]);
});
