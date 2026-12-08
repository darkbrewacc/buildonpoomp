// The coin scanner's funding and wallet value lookups (docs/SCANNER.md section
// 9): what is asked and how, what each answer stores, the caps and the recheck
// periods, what 404, 401, 403 and 429 do, and that the key is in the request
// header and nowhere else. The request function is a fake: NO test here, and
// no script, calls the real API. The answers are the examples printed on the
// provider's own documentation pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";
import { fileURLToPath } from "node:url";
import { Keypair, type Connection } from "@solana/web3.js";
import { WHALE_MIN_USD, whaleReading } from "@bop/sdk";
import { ApiKey, describeConfig, loadConfig, loadScannerConfig, loadScannerServiceConfig, scannerWantsKey } from "../src/config.js";
import { createLogger } from "../src/log.js";
import type { ScanFunderAnswer, ScanFundersDueQuery, ScanRepo, ScanValuesDueQuery, ScanWalletValueAnswer } from "../src/repo-scan.js";
import { FUNDERS_MAX_BODY, FUNDERS_SOURCE_URL, scanFunders, type ScanFundersDeps } from "../src/scanner/funders.js";
import { SCAN_EARLY_SLOTS } from "../src/scanner/holders.js";
import {
  IDENTITY_ADDRESS_PAUSE_SECS, IDENTITY_AUTH_PAUSE_SECS, IDENTITY_ERROR_PAUSE_SECS, IDENTITY_HOST, IDENTITY_KEY_HEADER, IDENTITY_RATE_PAUSE_SECS, IDENTITY_SHAPE_PAUSE_SECS,
  newIdentityState, walletApiUrl, type IdentityFetch, type IdentityRequest, type IdentityState,
} from "../src/scanner/identity.js";
import type { LookupResult } from "../src/scanner/lookup.js";
import { Scanner } from "../src/scanner/scanner.js";
import type { ScanSource } from "../src/scanner/source.js";
import { VALUES_MAX_BODY, VALUES_SOURCE_URL, scanValues, type ScanValuesDeps } from "../src/scanner/values.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pk = () => Keypair.generate().publicKey.toBase58();
/** Made up for the tests. It opens nothing. */
const KEY = "test-key-7f3c9a1e-not-a-real-key";
const key = new ApiKey(KEY);
const NOW = 1_800_000_000;

// ---- the provider's documented examples --------------------------------------------------------
const SIG = "5WX9C5kCQNULGGrSHJBR1WDFyetVyekbUpe1KQ45p3zEBe6jVgSsJuMqLWijjTDcnaAK2518ZriktRMCNycnsNAG";
/** The funding answer of the API reference: a funder the provider has no name for. */
const DOC_FUNDING = {
  funder: "26MAyPNpK4At8LgRECMMbgiKQuJyg3oACtw1Q9FRyuba", funderName: null, funderType: null, mint: "So11111111111111111111111111111111111111111", symbol: "SOL", amount: 0.09811972, amountRaw: "98119720", decimals: 9,
  date: "2022-01-19T20:46:34.000Z", signature: SIG, timestamp: 1642625194, slot: 116984883, explorerUrl: `https://orbmarkets.io/tx/${SIG}?tab=summary`,
};
/** The funding answer of the guide page: a funder the provider names. */
const DOC_FUNDING_NAMED = { ...DOC_FUNDING, funder: "2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S", funderName: "Coinbase 2", funderType: "exchange", mint: "So11111111111111111111111111111111111111112", amount: 0.05, amountRaw: "50000000", timestamp: 1704067200, date: "2024-01-01T00:00:00.000Z", slot: 250000000 };
const DOC_FUNDING_404 = { error: "No funding transaction found", code: 404 };
/** The balances answer of the guide page: SOL and one token, both valued, and a further page. */
const DOC_BALANCES = {
  balances: [
    { mint: "So11111111111111111111111111111111111111111", symbol: "SOL", name: "Solana", balance: 1.5, decimals: 9, pricePerToken: 145.32, usdValue: 217.98, logoUri: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png", tokenProgram: "spl-token" },
    { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin", balance: 1000.5, decimals: 6, pricePerToken: 1.0, usdValue: 1000.5, logoUri: "https://example.com/usdc-logo.png", tokenProgram: "spl-token" },
  ],
  totalUsdValue: 1218.48,
  pagination: { page: 1, limit: 100, hasMore: true },
};
const entry = (usdValue: number | null) => ({ mint: pk(), symbol: "TOK", name: "A token", balance: 5, decimals: 6, pricePerToken: usdValue === null ? null : 1, usdValue, logoUri: null, tokenProgram: "spl-token" });
const balances = (entries: unknown[], hasMore = false) => ({ balances: entries, totalUsdValue: 0, pagination: { page: 1, limit: 100, hasMore } });

// ---- fakes -------------------------------------------------------------------------------------
type Answer = { status: number; body?: unknown; raw?: string } | { throws: string };
/** A provider that answers from a table, and keeps every request it was sent. */
function fakeProvider(answers: Map<string, Answer>, fallback: Answer) {
  const requests: { url: string; init: IdentityRequest }[] = [];
  let bodiesRead = 0;
  const fetch: IdentityFetch = async (url, init) => {
    requests.push({ url, init });
    const address = new URL(url).pathname.split("/")[3]!;
    const a = answers.get(address) ?? fallback;
    if ("throws" in a) throw new Error(a.throws);
    return { status: a.status, text: async () => (bodiesRead++, a.raw ?? JSON.stringify(a.body)) };
  };
  return { fetch, requests, bodiesRead: () => bodiesRead, asked: () => requests.map((r) => new URL(r.url).pathname.split("/")[3]!) };
}
const NO_RECORD: Answer = { status: 404, body: DOC_FUNDING_404 };
const SMALL: Answer = { status: 200, body: balances([entry(12.5)]) };

/** The funding task's two repo calls over a list: a wallet with a record is never due again, one without is due once `before` passes its check. */
function fundersRepo(queue: string[]) {
  const saved: ScanFunderAnswer[] = [];
  const queries: ScanFundersDueQuery[] = [];
  const rows = new Map<string, ScanFunderAnswer>();
  const repo = {
    writable: true,
    fundersDue: async (q: ScanFundersDueQuery) => {
      queries.push(q);
      return queue.filter((a) => !q.skip.includes(a) && (!rows.has(a) || (!rows.get(a)!.found && rows.get(a)!.checkedAt < q.before))).slice(0, q.limit);
    },
    saveFunder: async (a: ScanFunderAnswer) => {
      saved.push(a);
      rows.set(a.address, a);
    },
  };
  return { repo: repo as unknown as ScanRepo, saved, queries };
}
/** The wallet value task's two repo calls over a list: a wallet is due again once `before` passes its check. */
function valuesRepo(queue: string[]) {
  const saved: ScanWalletValueAnswer[] = [];
  const queries: ScanValuesDueQuery[] = [];
  const rows = new Map<string, ScanWalletValueAnswer>();
  const repo = {
    writable: true,
    valuesDue: async (q: ScanValuesDueQuery) => {
      queries.push(q);
      return queue.filter((a) => !q.skip.includes(a) && !(rows.has(a) && rows.get(a)!.checkedAt >= q.before)).slice(0, q.limit);
    },
    saveWalletValue: async (a: ScanWalletValueAnswer) => {
      saved.push(a);
      rows.set(a.address, a);
    },
  };
  return { repo: repo as unknown as ScanRepo, saved, queries };
}
function common(repo: ScanRepo, fetch: IdentityFetch) {
  const lines: string[] = [];
  const clock = { now: NOW };
  const state: IdentityState = newIdentityState();
  return { lines, clock, state, base: { repo, log: createLogger("debug", {}, (l) => lines.push(l)), fetch, key, maxRequests: 10, maxCoins: 20, deadline: Date.now() + 60_000, stopping: () => false, now: () => clock.now, state } };
}
function fundersDeps(repo: ScanRepo, fetch: IdentityFetch, over: Partial<ScanFundersDeps> = {}) {
  const c = common(repo, fetch);
  return { ...c, deps: { ...c.base, recheckDays: 30, ...over } as ScanFundersDeps };
}
function valuesDeps(repo: ScanRepo, fetch: IdentityFetch, over: Partial<ScanValuesDeps> = {}) {
  const c = common(repo, fetch);
  return { ...c, deps: { ...c.base, recheckHours: 24, ...over } as ScanValuesDeps };
}
const result = (over: Partial<LookupResult>): LookupResult => ({ due: 0, requests: 0, found: 0, notFound: 0, failed: 0, paused: null, outOfBudget: false, ...over });
/** What every request must look like, whichever lookup made it. */
function assertRequest(r: { url: string; init: IdentityRequest }, wallet: string, lookup: "funded-by" | "balances"): void {
  assert.equal(r.url, `https://api.helius.xyz/v1/wallet/${wallet}/${lookup}`);
  const u = new URL(r.url);
  assert.deepEqual([u.protocol, u.host, u.search, u.hash, u.username, u.password], ["https:", IDENTITY_HOST, "", "", "", ""], "the fixed https host, and no query at all");
  assert.equal(r.url.includes(KEY), false, "the key is never part of the address");
  assert.deepEqual({ method: r.init.method, headers: r.init.headers, redirect: r.init.redirect }, { method: "GET", headers: { [IDENTITY_KEY_HEADER]: KEY, accept: "application/json" }, redirect: "error" });
  assert.ok(r.init.signal instanceof AbortSignal, "every request has a time limit");
}

// ---- the funding lookup ------------------------------------------------------------------------
test("funding: one GET per wallet to the documented address with the key in the header only; a record, a named funder and 'no record' are each stored as they are", async () => {
  const [a, b, c] = [pk(), pk(), pk()];
  const provider = fakeProvider(new Map<string, Answer>([[a, { status: 200, body: DOC_FUNDING }], [b, { status: 200, body: DOC_FUNDING_NAMED }], [c, { status: 404, raw: "<html>not json</html>" }]]), NO_RECORD);
  const { repo, saved, queries } = fundersRepo([a, b, c]);
  const { deps, lines } = fundersDeps(repo, provider.fetch);
  assert.deepEqual(await scanFunders(deps), result({ due: 3, requests: 3, found: 2, notFound: 1 }));
  assert.equal(provider.requests.length, 3);
  [a, b, c].forEach((w, i) => assertRequest(provider.requests[i]!, w, "funded-by"));
  const at = new Date(NOW * 1000);
  // exactly the columns of scan_funders: no amount, no time of the transfer, no link, nothing else of the answer
  assert.deepEqual(saved, [
    { address: a, checkedAt: at, found: true, funder: DOC_FUNDING.funder, funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: 116984883, fundedSignature: SIG },
    { address: b, checkedAt: at, found: true, funder: DOC_FUNDING_NAMED.funder, funderName: "Coinbase 2", funderType: "exchange", funderWordsHeld: false, fundedSlot: 250000000, fundedSignature: SIG },
    // 404: the provider has no funding record. Stored as found = false with nothing beside it; never "never funded"
    { address: c, checkedAt: at, found: false, funder: null, funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: null, fundedSignature: null },
  ]);
  assert.equal(provider.bodiesRead(), 2, "the body of a 404 is never read");
  // the database is asked for the early wallets by the same number of slots the holders snapshot calls early
  assert.deepEqual(queries[0], { limit: 10, coins: 20, before: new Date((NOW - 30 * 86_400) * 1000), skip: [], earlySlots: SCAN_EARLY_SLOTS });
  assert.equal(SCAN_EARLY_SLOTS, 10);
  assert.equal(lines.join("\n").includes(KEY), false);
  assert.equal(lines.join("\n").includes("Coinbase"), false, "no text of an answer is logged");
  assert.match(FUNDERS_SOURCE_URL, /^https:\/\/www\.helius\.dev\/docs\/wallet-api\/funded-by$/);
  for (const bad of ["toly.sol", "../identity", `${a}?api-key=x`, `${a}/../x`, "", "a/b"]) assert.throws(() => walletApiUrl(bad, "funded-by"), /32-byte addresses only/, bad);
});

test("funding: a wallet with a record is never asked about again; one the provider had no record for is asked again after FUNDER_RECHECK_DAYS; the cap holds", async () => {
  const [has, none] = [pk(), pk()];
  const provider = fakeProvider(new Map<string, Answer>([[has, { status: 200, body: DOC_FUNDING }]]), NO_RECORD);
  const { repo, saved } = fundersRepo([has, none]);
  const { deps, clock } = fundersDeps(repo, provider.fetch);
  assert.deepEqual(await scanFunders(deps), result({ due: 2, requests: 2, found: 1, notFound: 1 }));
  clock.now += 29 * 86_400;
  assert.deepEqual(await scanFunders(deps), result({}), "inside the period nothing is due and no request is made");
  clock.now += 2 * 86_400;
  assert.deepEqual(await scanFunders(deps), result({ due: 1, requests: 1, notFound: 1 }));
  clock.now += 3650 * 86_400;
  assert.deepEqual((await scanFunders(deps)).requests, 1);
  assert.deepEqual(provider.asked(), [has, none, none, none], "the wallet with a record was asked about once, ever");
  assert.equal(saved.length, 4);

  // the cap, a greedy repo, the time budget, a database that cannot be written, a scanner that is stopping
  const wallets = Array.from({ length: 7 }, () => pk());
  const p1 = fakeProvider(new Map(), NO_RECORD);
  const many = fundersRepo(wallets);
  const capped = fundersDeps(many.repo, p1.fetch, { maxRequests: 3, maxCoins: 4, recheckDays: 7 });
  assert.equal((await scanFunders(capped.deps)).requests, 3);
  assert.deepEqual(many.queries[0], { limit: 3, coins: 4, before: new Date((NOW - 7 * 86_400) * 1000), skip: [], earlySlots: 10 });
  assert.equal((await scanFunders(capped.deps)).requests, 3);
  assert.deepEqual(await scanFunders(capped.deps), result({ due: 1, requests: 1, notFound: 1 }));
  assert.deepEqual(p1.asked(), wallets, "each wallet once, in order");
  const greedy = { writable: true, fundersDue: async () => wallets, saveFunder: async () => {} } as unknown as ScanRepo;
  const p2 = fakeProvider(new Map(), NO_RECORD);
  assert.equal((await scanFunders(fundersDeps(greedy, p2.fetch, { maxRequests: 2 }).deps)).requests, 2);
  assert.equal(p2.requests.length, 2);
  const p3 = fakeProvider(new Map(), NO_RECORD);
  const late = await scanFunders(fundersDeps(fundersRepo(wallets).repo, p3.fetch, { deadline: Date.now() - 1 }).deps);
  assert.deepEqual([late.requests, late.outOfBudget], [1, true], "one request is always made, then the budget ends the pass");
  const p4 = fakeProvider(new Map(), NO_RECORD);
  assert.equal((await scanFunders(fundersDeps({ writable: false } as unknown as ScanRepo, p4.fetch).deps)).requests, 0);
  assert.equal((await scanFunders(fundersDeps(fundersRepo(wallets).repo, p4.fetch, { stopping: () => true }).deps)).requests, 0);
  // what is not a 32-byte address is never put into a request
  assert.deepEqual(await scanFunders(fundersDeps(fundersRepo(["not-an-address", "../identity"]).repo, p4.fetch).deps), result({ due: 2 }));
  assert.equal(p4.requests.length, 0);
});

test("funding: a funder name or type that may not be printed is left out of the row, the row says so, and the wallet is not asked about again", async () => {
  const [a, b, c, d] = [pk(), pk(), pk(), pk()];
  const provider = fakeProvider(new Map<string, Answer>([
    [a, { status: 200, body: { ...DOC_FUNDING_NAMED, funderName: "see https://example.test" } }],
    [b, { status: 200, body: { ...DOC_FUNDING_NAMED, funderType: "line\nbreak" } }],
    [c, { status: 200, body: DOC_FUNDING_NAMED }],
    [d, { status: 200, body: { ...DOC_FUNDING_NAMED, funderName: "n".repeat(65), funderType: "" } }],
  ]), NO_RECORD);
  const { repo, saved } = fundersRepo([a, b, c, d]);
  const { deps, lines, state, clock } = fundersDeps(repo, provider.fetch);
  assert.deepEqual(await scanFunders(deps), result({ due: 4, requests: 4, found: 4 }));
  // Stored, with the text left out and the mark set: a funder the provider names is never listed among the unnamed
  // ones, and the paid answer is on file, so no later pass and no restart asks again.
  const row = { checkedAt: new Date(NOW * 1000), found: true, funder: DOC_FUNDING_NAMED.funder, fundedSlot: 250000000, fundedSignature: SIG };
  assert.deepEqual(saved, [
    { address: a, ...row, funderName: null, funderType: "exchange", funderWordsHeld: true },
    { address: b, ...row, funderName: "Coinbase 2", funderType: null, funderWordsHeld: true },
    { address: c, ...row, funderName: "Coinbase 2", funderType: "exchange", funderWordsHeld: false },
    { address: d, ...row, funderName: null, funderType: null, funderWordsHeld: true },
  ]);
  assert.equal(state.pause, null, "the task does not rest: the answer was of the documented shape");
  assert.deepEqual([...state.skip], [], "no address waits in memory: each has its row");
  assert.equal(lines.filter((l) => /may not be printed; the record is stored without them/.test(l)).length, 3);
  const logged = lines.join("\n");
  assert.equal(logged.includes("example.test") || logged.includes("line\\nbreak") || logged.includes("n".repeat(65)), false, "the refused text is not logged");
  // a wallet with a record is never due again: not on the next pass, not a day later, not after a restart (fresh state)
  assert.deepEqual(await scanFunders(deps), result({}));
  clock.now += 40 * 86_400;
  assert.deepEqual(await scanFunders(deps), result({}));
  assert.deepEqual(await scanFunders(fundersDeps(repo, provider.fetch).deps), result({}));
  assert.equal(provider.requests.length, 4);
});

// ---- the wallet value lookup -------------------------------------------------------------------
test("wallet value: one GET per wallet for page 1 with no query; one figure and whether it is whole are stored, and nothing else of the answer", async () => {
  const [doc, whole, whale, floorOver, floorUnder, empty, unvalued] = Array.from({ length: 7 }, () => pk());
  const provider = fakeProvider(new Map<string, Answer>([
    [doc, { status: 200, body: DOC_BALANCES }],
    [whole, { status: 200, body: { ...DOC_BALANCES, pagination: { page: 1, limit: 100, hasMore: false } } }],
    [whale, { status: 200, body: balances([entry(9_999.99), entry(0.02), entry(null)], true) }],
    [floorOver, { status: 200, body: balances(Array.from({ length: 100 }, () => entry(150)), true) }],
    [floorUnder, { status: 200, body: balances(Array.from({ length: 100 }, () => entry(1)), true) }],
    [empty, { status: 200, body: balances([]) }],
    [unvalued, { status: 200, body: balances([entry(null), entry(null)], true) }],
  ]), SMALL);
  const all = [doc, whole, whale, floorOver, floorUnder, empty, unvalued];
  const { repo, saved, queries } = valuesRepo(all);
  const { deps, lines } = valuesDeps(repo, provider.fetch);
  assert.deepEqual(await scanValues(deps), result({ due: 7, requests: 7, found: 7 }));
  all.forEach((w, i) => assertRequest(provider.requests[i]!, w, "balances"));
  const at = new Date(NOW * 1000);
  assert.deepEqual(saved, [
    // the documented page says more pages follow and ends in a valued holding: its sum (SOL included) is a floor
    { address: doc, checkedAt: at, totalUsd: "1218.48", complete: false },
    { address: whole, checkedAt: at, totalUsd: "1218.48", complete: true },
    // valued holdings come first: a page that ends in one with no value holds every valued one
    { address: whale, checkedAt: at, totalUsd: "10000.01", complete: true },
    { address: floorOver, checkedAt: at, totalUsd: "15000.00", complete: false },
    { address: floorUnder, checkedAt: at, totalUsd: "100.00", complete: false },
    { address: empty, checkedAt: at, totalUsd: "0.00", complete: true },
    { address: unvalued, checkedAt: at, totalUsd: "0.00", complete: true },
  ]);
  for (const s of saved) assert.deepEqual(Object.keys(s).sort(), ["address", "checkedAt", "complete", "totalUsd"], "no mint, no amount, no name of a holding");
  // the owner's rule, read off the stored rows: more than 10,000 US dollars; a floor under it is not a reading
  assert.equal(WHALE_MIN_USD, 10_000);
  assert.deepEqual(saved.map((s) => whaleReading({ found: true, totalUsd: s.totalUsd, complete: s.complete })), ["not-measured", "not-whale", "whale", "whale", "not-measured", "not-whale", "not-whale"]);
  assert.deepEqual(queries[0], { limit: 10, coins: 20, before: new Date((NOW - 24 * 3_600) * 1000), skip: [] });
  assert.equal(lines.join("\n").includes(KEY) || lines.join("\n").includes("USDC") || lines.join("\n").includes("1218"), false, "neither the key nor anything of an answer is logged");
  assert.match(VALUES_SOURCE_URL, /^https:\/\/www\.helius\.dev\/docs\/wallet-api\/balances$/);
  assert.ok(VALUES_MAX_BODY > FUNDERS_MAX_BODY, "a page of 100 holdings is far longer than a funding answer");
  // a page of 100 holdings with names and picture links fits under the cap
  const big = JSON.stringify(balances(Array.from({ length: 100 }, () => ({ ...entry(1), name: "n".repeat(200), logoUri: `https://example.test/${"p".repeat(400)}.png` }))));
  assert.ok(big.length > 65_536 && big.length < VALUES_MAX_BODY);
  const p2 = fakeProvider(new Map(), { status: 200, raw: big });
  const one = valuesRepo([doc]);
  assert.deepEqual(await scanValues(valuesDeps(one.repo, p2.fetch).deps), result({ due: 1, requests: 1, found: 1 }));
  assert.equal(one.saved[0]!.totalUsd, "100.00");
});

test("wallet value: a wallet is asked about once in VALUE_RECHECK_HOURS, under the per-pass cap", async () => {
  const wallets = Array.from({ length: 5 }, () => pk());
  const provider = fakeProvider(new Map(), SMALL);
  const { repo, saved, queries } = valuesRepo(wallets);
  const { deps, clock } = valuesDeps(repo, provider.fetch, { maxRequests: 3, maxCoins: 2, recheckHours: 6 });
  assert.equal((await scanValues(deps)).requests, 3);
  assert.deepEqual(queries[0], { limit: 3, coins: 2, before: new Date((NOW - 6 * 3_600) * 1000), skip: [] });
  assert.deepEqual(await scanValues(deps), result({ due: 2, requests: 2, found: 2 }));
  clock.now += 6 * 3_600 - 1;
  assert.deepEqual(await scanValues(deps), result({}), "inside the period nothing is due and no request is made");
  clock.now += 2;
  assert.equal((await scanValues(deps)).requests, 3);
  assert.deepEqual(provider.asked(), [...wallets, ...wallets.slice(0, 3)]);
  assert.equal(saved.length, 8);
});

test("wallet value: a 404 is not a documented answer of this lookup: nothing is stored, its body is not read, and the task rests", async () => {
  const [a, b] = [pk(), pk()];
  const provider = fakeProvider(new Map<string, Answer>([[a, { status: 404, raw: JSON.stringify({ error: `nothing for ${KEY}`, code: 404 }) }]]), SMALL);
  const { repo, saved } = valuesRepo([a, b]);
  const { deps, lines, state } = valuesDeps(repo, provider.fetch);
  assert.deepEqual(await scanValues(deps), result({ due: 2, requests: 1, failed: 1, paused: "shape" }));
  assert.deepEqual([saved, provider.bodiesRead()], [[], 0]);
  assert.deepEqual(state.pause, { until: NOW + IDENTITY_SHAPE_PAUSE_SECS, reason: "shape" });
  const line = JSON.parse(lines[0]!);
  assert.match(line.msg, /ALERT: a wallet value answer does not match the provider's documented shape/);
  assert.deepEqual([line.status, line.address, /do not document/.test(line.why)], [404, a, true]);
  assert.equal(lines.join("\n").includes(KEY), false);
});

// ---- both --------------------------------------------------------------------------------------
interface Kit {
  name: "funding" | "wallet value";
  ok: Answer;
  run(queue: string[], answers: Map<string, Answer>): { pass(): Promise<LookupResult>; saved: { address: string }[]; provider: ReturnType<typeof fakeProvider>; lines: string[]; clock: { now: number }; state: IdentityState };
}
const KITS: Kit[] = [
  {
    name: "funding",
    ok: { status: 200, body: DOC_FUNDING },
    run(queue, answers) {
      const provider = fakeProvider(answers, { status: 200, body: DOC_FUNDING });
      const { repo, saved } = fundersRepo(queue);
      const d = fundersDeps(repo, provider.fetch);
      return { pass: () => scanFunders(d.deps), saved, provider, lines: d.lines, clock: d.clock, state: d.state };
    },
  },
  {
    name: "wallet value",
    ok: SMALL,
    run(queue, answers) {
      const provider = fakeProvider(answers, SMALL);
      const { repo, saved } = valuesRepo(queue);
      const d = valuesDeps(repo, provider.fetch);
      return { pass: () => scanValues(d.deps), saved, provider, lines: d.lines, clock: d.clock, state: d.state };
    },
  },
];

test("both lookups: 401, 403 and 429 end the pass, store nothing and rest the task; the log says so without the key", async () => {
  for (const kit of KITS) {
    for (const [status, reason, secs, level, said] of [
      [401, "auth", IDENTITY_AUTH_PAUSE_SECS, "error", new RegExp(`ALERT: the ${kit.name} lookup was refused`)],
      [403, "auth", IDENTITY_AUTH_PAUSE_SECS, "error", new RegExp(`ALERT: the ${kit.name} lookup was refused`)],
      [429, "rate", IDENTITY_RATE_PAUSE_SECS, "warn", /rate limited/],
    ] as const) {
      const [a, b, c] = [pk(), pk(), pk()];
      // an error body that repeats the key it was sent: it must never be read, logged or stored
      const k = kit.run([a, b, c], new Map<string, Answer>([[b, { status, raw: JSON.stringify({ error: `key ${KEY} refused`, code: status }) }]]));
      assert.deepEqual(await k.pass(), result({ due: 3, requests: 2, found: 1, failed: 1, paused: reason }), `${kit.name} ${status}`);
      assert.deepEqual(k.saved.map((s) => s.address), [a], "nothing is stored for the refused request, and the wallet after it is not asked about");
      assert.equal(k.provider.bodiesRead(), 1, "the error body is not read");
      assert.deepEqual(k.state.pause, { until: k.clock.now + secs, reason });
      const line = k.lines.map((l) => JSON.parse(l)).find((l) => said.test(l.msg));
      assert.ok(line, `${kit.name} ${status}: it is logged`);
      assert.deepEqual([line.level, line.status, line.address, line.pausedSecs], [level, status, b, secs]);
      assert.equal(k.lines.join("\n").includes(KEY), false);
      // while it rests, no request is made; then it goes on with the next wallet, and the refused one waits a day
      k.clock.now += secs - 1;
      assert.deepEqual(await k.pass(), result({ paused: reason }));
      assert.equal(k.provider.requests.length, 2);
      k.clock.now += 1;
      const next = await k.pass();
      assert.deepEqual([next.requests, next.paused], [1, null]);
      assert.deepEqual(k.saved.map((s) => s.address), [a, c]);
      assert.equal(k.state.skip.get(b), NOW + IDENTITY_ADDRESS_PAUSE_SECS);
    }
  }
});

test("both lookups: an answer of any other shape, an undocumented status and a failed request store nothing and rest the task", async () => {
  const shared: [string, Answer, "shape" | "error", number][] = [
    ["a list", { status: 200, body: [DOC_FUNDING] }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["an error object with a 200", { status: 200, body: { error: "RATE_LIMIT_EXCEEDED", code: 429 } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["not JSON", { status: 200, raw: `<html>${KEY}</html>` }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["500", { status: 500, raw: `INTERNAL_ERROR ${KEY}` }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["400", { status: 400, body: { error: "Invalid wallet address", code: 400 } }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["204", { status: 204, raw: "" }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["302", { status: 302, raw: "" }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["a failed request", { throws: `fetch failed: GET with header X-Api-Key: ${KEY}` }, "error", IDENTITY_ERROR_PAUSE_SECS],
  ];
  const own: Record<Kit["name"], [string, Answer, "shape" | "error", number][]> = {
    funding: [
      ["a field the pages do not name", { status: 200, body: { ...DOC_FUNDING, verified: true } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a funder that is not an address", { status: 200, body: { ...DOC_FUNDING, funder: "toly.sol" } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["no signature", { status: 200, body: { ...DOC_FUNDING, signature: undefined } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a slot that is text", { status: 200, body: { ...DOC_FUNDING, slot: "116984883" } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a well-formed answer whose funder name is the key", { status: 200, body: { ...DOC_FUNDING, funderName: KEY } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a very long body", { status: 200, raw: JSON.stringify({ ...DOC_FUNDING, explorerUrl: "u".repeat(FUNDERS_MAX_BODY) }) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ],
    "wallet value": [
      ["a field the pages do not name", { status: 200, body: { ...DOC_BALANCES, total: 1 } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["another page than the first", { status: 200, body: { ...DOC_BALANCES, pagination: { page: 2, limit: 100, hasMore: false } } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a value that is text", { status: 200, body: balances([{ ...entry(1), usdValue: "20000" }]) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a negative value", { status: 200, body: balances([{ ...entry(1), usdValue: -5 }]) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["no pagination", { status: 200, body: { balances: [], totalUsdValue: 0 } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a well-formed answer with the key as a holding's name", { status: 200, body: balances([{ ...entry(1), name: KEY }]) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
      ["a body longer than the cap", { status: 200, raw: JSON.stringify(balances([{ ...entry(1), logoUri: "u".repeat(VALUES_MAX_BODY) }])) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ],
  };
  for (const kit of KITS) {
    for (const [what, answer, reason, secs] of [...shared, ...own[kit.name]]) {
      const a = pk();
      const k = kit.run([a, pk()], new Map([[a, answer]]));
      assert.deepEqual(await k.pass(), result({ due: 2, requests: 1, failed: 1, paused: reason }), `${kit.name}: ${what}`);
      assert.deepEqual(k.saved, [], `${kit.name}: ${what}: nothing is stored`);
      assert.deepEqual(k.state.pause, { until: k.clock.now + secs, reason }, what);
      assert.equal(k.lines.length, 1, what);
      const text = k.lines.join("\n");
      assert.equal(text.includes(KEY), false, `${kit.name}: ${what}: no log line holds the key`);
      assert.equal(text.includes("RATE_LIMIT_EXCEEDED") || text.includes("<html>") || text.includes("toly.sol"), false, `${kit.name}: ${what}: no text of the answer is logged`);
      if (reason === "shape") assert.match(JSON.parse(k.lines[0]!).msg, new RegExp(`ALERT: a ${kit.name} answer does not match the provider's documented shape`));
    }
  }
});

test("both lookups: an answer the database does not take rests the task and the address waits, so the same request is not paid for again on every pass", async () => {
  for (const kit of KITS) {
    const [a, b] = [pk(), pk()];
    let fail = true;
    const saved: string[] = [];
    const save = async (x: { address: string }) => {
      if (fail) throw new Error(`the connection dropped (${KEY})`);
      saved.push(x.address);
    };
    const due = async (q: { skip: readonly string[]; limit: number }) => [a, b].filter((x) => !q.skip.includes(x) && !saved.includes(x)).slice(0, q.limit);
    const repo = { writable: true, fundersDue: due, valuesDue: due, saveFunder: save, saveWalletValue: save } as unknown as ScanRepo;
    const provider = fakeProvider(new Map(), kit.ok);
    const d = kit.name === "funding" ? fundersDeps(repo, provider.fetch) : valuesDeps(repo, provider.fetch);
    const pass = () => (kit.name === "funding" ? scanFunders(d.deps as ScanFundersDeps) : scanValues(d.deps as ScanValuesDeps));
    assert.deepEqual(await pass(), result({ due: 2, requests: 1, failed: 1, paused: "error" }), kit.name);
    assert.deepEqual(d.state.pause, { until: NOW + IDENTITY_ERROR_PAUSE_SECS, reason: "error" });
    assert.deepEqual([...d.state.skip.keys()], [a]);
    assert.ok(d.lines.some((l) => new RegExp(`a ${kit.name} answer could not be stored`).test(l)) && !d.lines.join("\n").includes(KEY));
    assert.equal((await pass()).requests, 0);
    fail = false;
    d.clock.now += IDENTITY_ERROR_PAUSE_SECS;
    assert.deepEqual(await pass(), result({ due: 1, requests: 1, found: 1 }));
    assert.deepEqual(provider.asked(), [a, b]);
  }
});

test("both lookups: the key never appears, in a log line, a result, a stored row or the state, whatever the provider answers", async () => {
  for (const kit of KITS) {
    const wallets = Array.from({ length: 5 }, () => pk());
    const k = kit.run(wallets, new Map<string, Answer>([
      [wallets[1]!, { status: 404, raw: KEY }],
      [wallets[2]!, { throws: `connect failed for ${KEY}` }],
      [wallets[3]!, { status: 200, raw: JSON.stringify(kit.name === "funding" ? { ...DOC_FUNDING, funderType: KEY } : balances([{ ...entry(1), symbol: KEY }])) }],
      [wallets[4]!, { status: 401, raw: KEY }],
    ]));
    const results = [];
    // four passes, each after the longest rest: every wallet is asked about once (a failed one waits a day)
    for (let i = 0; i < 4; i++) {
      results.push(await k.pass());
      k.clock.now += IDENTITY_AUTH_PAUSE_SECS;
    }
    assert.equal(k.provider.requests.length, 5, kit.name);
    assert.ok(k.provider.requests.every((r) => r.init.headers[IDENTITY_KEY_HEADER] === KEY && !r.url.includes(KEY)));
    const everything = [k.lines.join("\n"), JSON.stringify(results), JSON.stringify(k.saved), JSON.stringify([...k.state.skip]), JSON.stringify(k.state.pause)].join("\n");
    assert.equal(everything.includes(KEY), false, kit.name);
    assert.ok(k.lines.some((l) => l.includes(wallets[3]!) && /the answer repeats the key it was sent/.test(l)), "an answer that repeats the key is refused whole, before it is read");
  }
});

// ---- settings, the switches, and the code ------------------------------------------------------
test("settings: both lookups are off by default with their own switches, caps and recheck periods, and the key is held when any of the three lookups is on", () => {
  const base = { RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db" };
  const off = loadScannerConfig({});
  assert.deepEqual([off.funders, off.values], [{ enabled: false, recheckDays: 30, maxRequestsPerTick: 10, maxCoinsPerTick: 20 }, { enabled: false, recheckHours: 24, maxRequestsPerTick: 10, maxCoinsPerTick: 20 }]);
  assert.deepEqual([off.intervals.scanFunders, off.intervals.scanValues, scannerWantsKey(off)], [300, 300, false]);
  const on = loadScannerConfig({
    SCANNER_FUNDERS_ENABLED: "true", FUNDER_RECHECK_DAYS: "7", SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK: "3", SCANNER_FUNDERS_MAX_COINS_PER_TICK: "5", SCANNER_FUNDERS_INTERVAL_SECS: "60",
    SCANNER_VALUES_ENABLED: "true", VALUE_RECHECK_HOURS: "12", SCANNER_VALUES_MAX_REQUESTS_PER_TICK: "4", SCANNER_VALUES_MAX_COINS_PER_TICK: "6", SCANNER_VALUES_INTERVAL_SECS: "90",
  });
  assert.deepEqual([on.funders, on.intervals.scanFunders], [{ enabled: true, recheckDays: 7, maxRequestsPerTick: 3, maxCoinsPerTick: 5 }, 60]);
  assert.deepEqual([on.values, on.intervals.scanValues], [{ enabled: true, recheckHours: 12, maxRequestsPerTick: 4, maxCoinsPerTick: 6 }, 90]);
  assert.equal(on.identity.enabled, false, "one switch does not turn another lookup on");
  for (const [name, bad] of [
    ["SCANNER_FUNDERS_ENABLED", "maybe"], ["FUNDER_RECHECK_DAYS", "0"], ["FUNDER_RECHECK_DAYS", "3651"], ["SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK", "0"], ["SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK", "1001"],
    ["SCANNER_FUNDERS_MAX_COINS_PER_TICK", "0"], ["SCANNER_FUNDERS_INTERVAL_SECS", "0"],
    ["SCANNER_VALUES_ENABLED", "yes please"], ["VALUE_RECHECK_HOURS", "0"], ["VALUE_RECHECK_HOURS", "soon"], ["SCANNER_VALUES_MAX_REQUESTS_PER_TICK", "0"], ["SCANNER_VALUES_MAX_REQUESTS_PER_TICK", "1001"],
    ["SCANNER_VALUES_MAX_COINS_PER_TICK", "1.5"], ["SCANNER_VALUES_INTERVAL_SECS", "0"],
  ] as const) {
    assert.throws(() => loadScannerConfig({ [name]: bad }), new RegExp(name), `${name}=${bad}`);
  }
  // the key: held for either switch, never without one, and never in what is logged
  for (const sw of ["SCANNER_FUNDERS_ENABLED", "SCANNER_VALUES_ENABLED"]) {
    const svc = loadScannerServiceConfig({ ...base, SCANNER_ENABLED: "true", [sw]: "true", HELIUS_API_KEY: KEY });
    assert.equal(svc.identityKey!.reveal(), KEY, sw);
    assert.equal(JSON.stringify(svc).includes(KEY) || util.inspect(svc, { depth: 9 }).includes(KEY), false);
    assert.equal(loadScannerServiceConfig({ ...base, [sw]: "true" }).identityKey, null, "the switch without a key: no lookup");
    assert.throws(() => loadScannerServiceConfig({ ...base, [sw]: "true", HELIUS_API_KEY: "has a space" }), /HELIUS_API_KEY/);
    const kp = Keypair.generate();
    const keeperBase = { ...base, KEEPER_KEYPAIR: JSON.stringify([...kp.secretKey]), BOP_VAULT_PROGRAM_ID: Keypair.generate().publicKey.toBase58(), SCANNER_ENABLED: "true" };
    const c = loadConfig({ ...keeperBase, [sw]: "true", HELIUS_API_KEY: KEY });
    assert.equal(c.scannerIdentityKey!.reveal(), KEY);
    assert.equal((describeConfig(c).scanner as { identityKey: string }).identityKey, "set");
    assert.equal(JSON.stringify(describeConfig(c)).includes(KEY), false);
    assert.equal((describeConfig(loadConfig({ ...keeperBase, [sw]: "true" })).scanner as { identityKey: string }).identityKey, "not set");
    // inside the keeper a malformed key switches the scanner off and never keeps the keeper from starting
    const typo = loadConfig({ ...keeperBase, [sw]: "true", HELIUS_API_KEY: "has a space" });
    assert.deepEqual([typo.scanner.enabled, typo.scannerIdentityKey, /HELIUS_API_KEY/.test(typo.scannerConfigError ?? "")], [false, null, true]);
  }
  assert.equal(loadScannerServiceConfig({ ...base, HELIUS_API_KEY: "has a space" }).identityKey, null, "with every lookup off the key is neither checked nor held");
  // every setting of the two lookups is named in .env.example and in the README
  const names = ["SCANNER_FUNDERS_ENABLED", "FUNDER_RECHECK_DAYS", "SCANNER_FUNDERS_INTERVAL_SECS", "SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK", "SCANNER_FUNDERS_MAX_COINS_PER_TICK", "SCANNER_VALUES_ENABLED", "VALUE_RECHECK_HOURS", "SCANNER_VALUES_INTERVAL_SECS", "SCANNER_VALUES_MAX_REQUESTS_PER_TICK", "SCANNER_VALUES_MAX_COINS_PER_TICK"];
  const config = fs.readFileSync(path.resolve(here, "../src/config.ts"), "utf8");
  for (const file of [".env.example", "README.md"]) {
    const text = fs.readFileSync(path.resolve(here, "..", file), "utf8");
    for (const name of names) assert.ok(config.includes(`"${name}"`) && text.includes(name), `${name} in ${file}`);
    assert.equal(/WHALE_SHARE_BPS|basis points, threshold/.test(text), false, `${file} no longer describes a whale as a share of supply`);
  }
});

test("the scanner makes a funding or a wallet value lookup only with that lookup's switch, a key and mainnet-beta; the code that makes a request is still one file", async () => {
  const wallet = pk();
  const source: ScanSource = { name: "blocks", tip: async () => 1, deliveredThrough: () => null, pump: async () => assert.fail("not scanned here") };
  const run = async (settings: Record<string, string>, cluster: "mainnet-beta" | "devnet" | "localnet", withKey: boolean) => {
    const funding = fakeProvider(new Map(), { status: 200, body: DOC_FUNDING });
    const value = fakeProvider(new Map(), SMALL);
    // one request function for every lookup, as the entry files hand over: the path says which lookup it is
    const fetch: IdentityFetch = (url, init) => (url.endsWith("/funded-by") ? funding.fetch(url, init) : url.endsWith("/balances") ? value.fetch(url, init) : assert.fail(`an address no lookup of these two makes: ${url}`));
    const f = fundersRepo([wallet]);
    const v = valuesRepo([wallet]);
    const repo = { ...(f.repo as object), ...(v.repo as object), claimCluster: async () => ({ ok: true, others: [], unrecorded: 0 }) } as unknown as ScanRepo;
    const lines: string[] = [];
    const scanner = new Scanner({ cfg: loadScannerConfig({ SCANNER_ENABLED: "true", ...settings }), source, repo, log: createLogger("debug", {}, (l) => lines.push(l)), connection: {} as Connection, cluster, identity: withKey ? { fetch, key } : null, now: () => NOW });
    const results = [await scanner.scanFunders(), await scanner.scanValues()];
    assert.deepEqual([await scanner.runTask("scanFunders"), await scanner.runTask("scanValues"), await scanner.runTask("scanIdentity")], [true, true, true]);
    return { results, requests: [funding.requests.length, value.requests.length], saved: [f.saved.length, v.saved.length], report: scanner.report(), lines, scanner };
  };
  const both = { SCANNER_FUNDERS_ENABLED: "true", SCANNER_VALUES_ENABLED: "true" };
  const offReport = { on: false, paused: null };
  for (const [what, r] of [
    ["no switch", await run({}, "mainnet-beta", true)],
    ["only the identity switch", await run({ SCANNER_IDENTITY_ENABLED: "true" }, "localnet", true)],
    ["no key", await run(both, "mainnet-beta", false)],
    ["devnet", await run(both, "devnet", true)],
    ["a local validator", await run(both, "localnet", true)],
  ] as const) {
    assert.deepEqual([r.results, r.requests, r.saved, r.report.funders, r.report.values], [[null, null], [0, 0], [0, 0], offReport, offReport], what);
    assert.deepEqual([r.scanner.fundersOn, r.scanner.valuesOn], [false, false], what);
  }
  const live = await run(both, "mainnet-beta", true);
  assert.deepEqual(live.results, [result({ due: 1, requests: 1, found: 1 }), result({ due: 1, requests: 1, found: 1 })]);
  assert.deepEqual([live.requests, live.saved, live.report.funders, live.report.values, live.report.identity], [[1, 1], [1, 1], { on: true, paused: null }, { on: true, paused: null }, offReport]);
  const t = live.report.totals;
  assert.deepEqual([t.fundersRequests, t.fundersStored, t.valuesRequests, t.valuesStored, t.identityRequests], [1, 1, 1, 1, 0]);
  assert.equal(JSON.stringify(live.report).includes(KEY) || live.lines.join("\n").includes(KEY), false);
  // each switch alone turns on its own lookup and no other
  const onlyFunders = await run({ SCANNER_FUNDERS_ENABLED: "true" }, "mainnet-beta", true);
  assert.deepEqual([onlyFunders.requests, onlyFunders.report.funders.on, onlyFunders.report.values.on], [[1, 0], true, false]);
  const onlyValues = await run({ SCANNER_VALUES_ENABLED: "true" }, "mainnet-beta", true);
  assert.deepEqual([onlyValues.requests, onlyValues.report.funders.on, onlyValues.report.values.on], [[0, 1], false, true]);
  // a rest is reported as its fixed word, per lookup
  const refused = fakeProvider(new Map(), { status: 403, raw: KEY });
  const f = fundersRepo([wallet]);
  const resting = new Scanner({ cfg: loadScannerConfig({ SCANNER_ENABLED: "true", ...both }), source, repo: { ...(f.repo as object), ...(valuesRepo([]).repo as object), claimCluster: async () => ({ ok: true, others: [], unrecorded: 0 }) } as unknown as ScanRepo, log: createLogger("error", {}, () => {}), connection: {} as Connection, cluster: "mainnet-beta", identity: { fetch: refused.fetch, key }, now: () => NOW });
  await resting.scanFunders();
  await resting.scanValues();
  assert.deepEqual([resting.report().funders, resting.report().values], [{ on: true, paused: "auth" }, { on: true, paused: null }], "one lookup's rest is not another's");

  // the code: neither task file, nor the loop they share, reads a setting, names a host, takes the key's text or calls fetch
  const src = path.resolve(here, "../src");
  const code = (f: string) => fs.readFileSync(path.join(src, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const file of ["scanner/funders.ts", "scanner/values.ts", "scanner/lookup.ts"]) {
    for (const banned of [/process\.env/, /api-key=/i, /\bfetch\(/, /console\./, /\.reveal\(\)/, /helius\.xyz/, /kolscan|pump\.fun|fomo/i, /\?[a-z]+=/i, /getTransfersByAddress|mainnet\.helius-rpc/]) assert.equal(banned.test(code(file)), false, `${file} must not use ${banned}`);
  }
  assert.match(code("scanner/funders.ts"), /providerGet\(deps, walletApiUrl\(address, "funded-by"\)/);
  assert.match(code("scanner/values.ts"), /providerGet\(deps, walletApiUrl\(address, "balances"\)/);
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).map(String).filter((f) => f.endsWith(".ts"));
  assert.deepEqual(files.filter((f) => /\.reveal\(\)/.test(code(f))), ["scanner/identity.ts"], "one file ever takes the key's text out of its holder");
  assert.deepEqual(files.filter((f) => code(f).includes("helius.xyz")), ["scanner/identity.ts"], "one file names the provider's host");
  assert.deepEqual(files.filter((f) => /\bfetch\(url, init\)/.test(code(f))).sort(), ["main.ts", "scanner/main.ts"], "the real request function is handed over in the two entry files only");
  // the old whale rule (a share of supply) is gone from the keeper: only the README's history may name it
  assert.deepEqual(files.filter((f) => /WHALE_SHARE_BPS|whalesOf|whaleRuleFitsTop/.test(fs.readFileSync(path.join(src, f), "utf8"))), []);
});
