// The coin scanner's identity lookups (docs/SCANNER.md section 8): what is
// asked and how, what each answer stores, the caps and the recheck period,
// what 404, 401, 403 and 429 do, and that the key is in the request header and
// nowhere else. The request function is a fake: NO test here, and no script,
// calls the real API. The answers are the provider's own documented examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";
import { fileURLToPath } from "node:url";
import { Keypair, type Connection } from "@solana/web3.js";
import { ApiKey, describeConfig, identityKeyOf, loadConfig, loadScannerConfig, loadScannerServiceConfig } from "../src/config.js";
import { createLogger } from "../src/log.js";
import type { ScanIdentityAnswer, ScanIdentityDueQuery, ScanRepo } from "../src/repo-scan.js";
import {
  IDENTITY_ADDRESS_PAUSE_SECS, IDENTITY_AUTH_PAUSE_SECS, IDENTITY_ERROR_PAUSE_SECS, IDENTITY_HOST, IDENTITY_KEY_HEADER, IDENTITY_RATE_PAUSE_SECS, IDENTITY_SHAPE_PAUSE_SECS, IDENTITY_SOURCE_URL,
  identityUrl, newIdentityState, scanIdentity, withoutKey, type IdentityFetch, type IdentityRequest, type IdentityState, type ScanIdentityDeps,
} from "../src/scanner/identity.js";
import { Scanner } from "../src/scanner/scanner.js";
import type { ScanSource } from "../src/scanner/source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pk = () => Keypair.generate().publicKey.toBase58();
/** Made up for the tests. It opens nothing. */
const KEY = "test-key-7f3c9a1e-not-a-real-key";
const key = new ApiKey(KEY);
const BINANCE = "HXsKP7wrBWaQ8T2Vtjry3Nj3oUgwYcqq9vrHDM12G664";
const TOLY = "7v91N7iZ9mNicL8WfG6cgSCKyRXydQjLh6UYBWwm6y1Q";
/** The documented examples: an exchange, and a "Key Opinion Leader". */
const exchange = (address: string) => ({ address, type: "exchange", name: "Binance 1", category: "Centralized Exchange", tags: ["Centralized Exchange"] });
const kol = (address: string, name = "toly") => ({ address, type: "wallet", name, category: "Key Opinion Leader", tags: ["Key Opinion Leader"] });

type Answer = { status: number; body?: unknown; raw?: string } | { throws: string };
/** A provider that answers from a table, and keeps every request it was sent. */
function fakeProvider(answers: Map<string, Answer>, fallback: Answer = { status: 404, body: { error: "No identity information available for this address", code: 404 } }) {
  const requests: { url: string; init: IdentityRequest }[] = [];
  let bodiesRead = 0;
  const fetch: IdentityFetch = async (url, init) => {
    requests.push({ url, init });
    const address = new URL(url).pathname.split("/")[3]!;
    const a = answers.get(address) ?? fallback;
    if ("throws" in a) throw new Error(a.throws);
    return { status: a.status, text: async () => (bodiesRead++, a.raw ?? JSON.stringify(a.body)) };
  };
  return { fetch, requests, bodiesRead: () => bodiesRead };
}
/** The two repo calls the task makes, over a list of addresses; a checked address is due again only after `before` passes its check. */
function fakeRepo(queue: string[]) {
  const saved: ScanIdentityAnswer[] = [];
  const queries: ScanIdentityDueQuery[] = [];
  const checks = new Map<string, Date>();
  const repo = {
    writable: true,
    identityDue: async (q: ScanIdentityDueQuery) => {
      queries.push(q);
      return queue.filter((a) => !q.skip.includes(a) && !(checks.has(a) && checks.get(a)! >= q.before)).slice(0, q.limit);
    },
    saveIdentity: async (a: ScanIdentityAnswer) => {
      saved.push(a);
      checks.set(a.address, a.checkedAt);
      return { labelWritten: a.label !== null, labelRetired: false };
    },
  };
  return { repo: repo as unknown as ScanRepo, saved, queries, checks };
}
function depsOf(repo: ScanRepo, fetch: IdentityFetch, over: Partial<ScanIdentityDeps> = {}): { deps: ScanIdentityDeps; lines: string[]; clock: { now: number }; state: IdentityState } {
  const lines: string[] = [];
  const clock = { now: 1_800_000_000 };
  const state = newIdentityState();
  const deps: ScanIdentityDeps = { repo, log: createLogger("debug", {}, (l) => lines.push(l)), fetch, key, maxRequests: 10, maxCoins: 20, recheckDays: 30, deadline: Date.now() + 60_000, stopping: () => false, now: () => clock.now, state, ...over };
  return { deps, lines, clock, state };
}

test("one GET per wallet to the fixed https host, the key in the X-Api-Key header and nowhere in the address, and a redirect is an error", async () => {
  const [a, b] = [pk(), pk()];
  const provider = fakeProvider(new Map([[a, { status: 200, body: kol(a) }]]));
  const { repo, saved } = fakeRepo([a, b]);
  const { deps } = depsOf(repo, provider.fetch);
  assert.deepEqual(await scanIdentity(deps), { due: 2, requests: 2, found: 1, notFound: 1, labels: 1, failed: 0, paused: null, outOfBudget: false });
  assert.deepEqual(provider.requests.map((r) => r.url), [`https://api.helius.xyz/v1/wallet/${a}/identity`, `https://api.helius.xyz/v1/wallet/${b}/identity`]);
  for (const r of provider.requests) {
    const u = new URL(r.url);
    assert.deepEqual([u.protocol, u.host, u.search, u.hash, u.username, u.password], ["https:", IDENTITY_HOST, "", "", "", ""]);
    assert.equal(r.url.includes(KEY), false, "the key is never part of the address");
    assert.deepEqual({ method: r.init.method, headers: r.init.headers, redirect: r.init.redirect }, { method: "GET", headers: { [IDENTITY_KEY_HEADER]: KEY, accept: "application/json" }, redirect: "error" });
    assert.ok(r.init.signal instanceof AbortSignal, "every request has a time limit");
  }
  assert.equal(IDENTITY_KEY_HEADER, "X-Api-Key");
  assert.equal(IDENTITY_HOST, "api.helius.xyz");
  // what is stored: the address, the time, and the label with the provider's public page as its source
  assert.deepEqual(saved, [
    { address: a, checkedAt: new Date(1_800_000_000_000), found: true, label: { displayName: "toly", sourceUrl: IDENTITY_SOURCE_URL } },
    { address: b, checkedAt: new Date(1_800_000_000_000), found: false, label: null },
  ]);
  assert.match(IDENTITY_SOURCE_URL, /^https:\/\/www\.helius\.dev\/docs\//);
  // nothing but a 32-byte address ends up in the path
  for (const bad of ["toly.sol", "../batch-identity", `${a}?api-key=x`, `${a}/../x`, "", "a/b"]) assert.throws(() => identityUrl(bad), /32-byte addresses only/, bad);
});

test("each documented answer: a KOL is a label, an exchange and a 404 are 'asked, no label', and a 404's body is never read", async () => {
  const [a, b, c, d, e] = [TOLY, BINANCE, pk(), pk(), pk()];
  const provider = fakeProvider(new Map<string, Answer>([
    [a, { status: 200, body: { ...kol(a), domainNames: ["toly.sol"] } }],
    [b, { status: 200, body: exchange(b) }],
    [c, { status: 404, raw: "<html>not json</html>" }],
    [d, { status: 200, body: { ...exchange(d), tags: ["Centralized Exchange", "Key Opinion Leader"] } }], // the tag alone counts
    [e, { status: 200, body: kol(e, "see https://example.test") }], // a name that is not a plain name: no label
  ]));
  const { repo, saved } = fakeRepo([a, b, c, d, e]);
  const { deps, lines } = depsOf(repo, provider.fetch);
  assert.deepEqual(await scanIdentity(deps), { due: 5, requests: 5, found: 3, notFound: 2, labels: 2, failed: 0, paused: null, outOfBudget: false });
  assert.deepEqual(saved.map((s) => [s.address, s.label?.displayName ?? null, s.found]), [[a, "toly", true], [b, null, false], [c, null, false], [d, "Binance 1", true], [e, null, true]], "found says the provider listed the category, with or without a name that may be printed");
  assert.equal(provider.bodiesRead(), 4, "only a 200 is read");
  assert.ok(lines.some((l) => /does not pass the label rules/.test(l) && l.includes(e) && !l.includes("example.test")), "the refused name is said without the name");
});

test("the per-pass cap and the recheck period: no more requests than the cap, and a wallet is asked about once in IDENTITY_RECHECK_DAYS", async () => {
  const wallets = Array.from({ length: 7 }, () => pk());
  const provider = fakeProvider(new Map());
  const { repo, queries, saved } = fakeRepo(wallets);
  const { deps, clock } = depsOf(repo, provider.fetch, { maxRequests: 3, maxCoins: 4, recheckDays: 30 });
  assert.equal((await scanIdentity(deps)).requests, 3);
  assert.deepEqual(queries[0], { limit: 3, coins: 4, before: new Date((1_800_000_000 - 30 * 86_400) * 1000), skip: [] }, "the database is asked for no more than the cap, and for nothing checked inside the period");
  assert.equal((await scanIdentity(deps)).requests, 3);
  assert.deepEqual(await scanIdentity(deps), { due: 1, requests: 1, found: 0, notFound: 1, labels: 0, failed: 0, paused: null, outOfBudget: false });
  assert.deepEqual(provider.requests.map((r) => new URL(r.url).pathname.split("/")[3]), wallets, "each wallet once, in order");
  // nothing is due inside the period: no request at all
  clock.now += 29 * 86_400;
  assert.deepEqual(await scanIdentity(deps), { due: 0, requests: 0, found: 0, notFound: 0, labels: 0, failed: 0, paused: null, outOfBudget: false });
  assert.equal(provider.requests.length, 7);
  // after it, they are asked about again, under the same cap
  clock.now += 2 * 86_400;
  assert.equal((await scanIdentity(deps)).requests, 3);
  assert.equal(provider.requests.length, 10);
  assert.equal(saved.length, 10);
  // a repo that hands back more than it was asked for still gets no more requests than the cap
  const greedy = { writable: true, identityDue: async () => wallets, saveIdentity: async () => ({ labelWritten: false, labelRetired: false }) } as unknown as ScanRepo;
  const p2 = fakeProvider(new Map());
  assert.equal((await scanIdentity(depsOf(greedy, p2.fetch, { maxRequests: 2 }).deps)).requests, 2);
  assert.equal(p2.requests.length, 2);
  // the time budget: one request is always made, then the pass ends
  const p3 = fakeProvider(new Map());
  const late = await scanIdentity(depsOf(fakeRepo(wallets).repo, p3.fetch, { deadline: Date.now() - 1 }).deps);
  assert.deepEqual([late.requests, late.outOfBudget], [1, true]);
  // a database that cannot be written, and a scanner that is stopping, ask nothing
  const p4 = fakeProvider(new Map());
  assert.equal((await scanIdentity(depsOf({ writable: false } as unknown as ScanRepo, p4.fetch).deps)).requests, 0);
  assert.equal((await scanIdentity(depsOf(fakeRepo(wallets).repo, p4.fetch, { stopping: () => true }).deps)).requests, 0);
  assert.equal(p4.requests.length, 0);
});

test("401, 403 and 429 end the pass, store nothing and rest the task; the log says so without the key", async () => {
  for (const [status, reason, secs, level, said] of [
    [401, "auth", IDENTITY_AUTH_PAUSE_SECS, "error", /ALERT: the identity lookup was refused/],
    [403, "auth", IDENTITY_AUTH_PAUSE_SECS, "error", /ALERT: the identity lookup was refused/],
    [429, "rate", IDENTITY_RATE_PAUSE_SECS, "warn", /rate limited/],
  ] as const) {
    const [a, b, c] = [pk(), pk(), pk()];
    // an error body that repeats the key it was sent: it must never be read, logged or stored
    const provider = fakeProvider(new Map<string, Answer>([[b, { status, raw: JSON.stringify({ error: `key ${KEY} refused`, code: status }) }]]));
    const { repo, saved } = fakeRepo([a, b, c]);
    const { deps, lines, clock, state } = depsOf(repo, provider.fetch);
    assert.deepEqual(await scanIdentity(deps), { due: 3, requests: 2, found: 0, notFound: 1, labels: 0, failed: 1, paused: reason, outOfBudget: false }, `${status}`);
    assert.deepEqual(saved.map((s) => s.address), [a], `${status}: nothing is stored for the refused request, and the wallet after it is not asked about`);
    assert.equal(provider.bodiesRead(), 0, "the error body is not read");
    assert.deepEqual(state.pause, { until: clock.now + secs, reason });
    const line = lines.map((l) => JSON.parse(l)).find((l) => said.test(l.msg));
    assert.ok(line, `${status}: it is logged`);
    assert.deepEqual([line.level, line.status, line.address, line.pausedSecs], [level, status, b, secs]);
    assert.equal(lines.join("\n").includes(KEY), false, `${status}: no log line holds the key`);
    // while it rests, no request is made
    clock.now += secs - 1;
    assert.deepEqual(await scanIdentity(deps), { due: 0, requests: 0, found: 0, notFound: 0, labels: 0, failed: 0, paused: reason, outOfBudget: false });
    assert.equal(provider.requests.length, 2);
    // then it goes on with the next wallet; the refused one waits a day, so it cannot hold the front of the queue
    clock.now += 1;
    const next = await scanIdentity(deps);
    assert.deepEqual([next.requests, next.paused], [1, null]);
    assert.deepEqual(saved.map((s) => s.address), [a, c]);
    assert.equal(state.skip.get(b), 1_800_000_000 + IDENTITY_ADDRESS_PAUSE_SECS);
  }
});

test("an answer of any other shape, a status that is not documented as an answer, and a request that fails store nothing and rest the task", async () => {
  const cases: [string, Answer, "shape" | "error", number][] = [
    ["a field the pages do not name", { status: 200, body: { ...kol(TOLY), verified: true } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["another address than the one asked", { status: 200, body: kol(BINANCE) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["a list", { status: 200, body: [kol(TOLY)] }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["an error object with a 200", { status: 200, body: { error: "RATE_LIMIT_EXCEEDED", code: 429 } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["not JSON", { status: 200, raw: `<html>${KEY}</html>` }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["a very long body", { status: 200, raw: JSON.stringify({ ...kol(TOLY), name: "n".repeat(70_000) }) }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["a name that is a number", { status: 200, body: { ...kol(TOLY), name: 7 } }, "shape", IDENTITY_SHAPE_PAUSE_SECS],
    ["500", { status: 500, raw: `INTERNAL_ERROR ${KEY}` }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["400", { status: 400, body: { error: "Invalid wallet address", code: 400 } }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["204", { status: 204, raw: "" }, "error", IDENTITY_ERROR_PAUSE_SECS],
    ["302", { status: 302, raw: "" }, "error", IDENTITY_ERROR_PAUSE_SECS],
    // a library that quotes the request it could not make: the key is taken out before the message goes anywhere
    ["a failed request", { throws: `fetch failed: GET with header X-Api-Key: ${KEY}` }, "error", IDENTITY_ERROR_PAUSE_SECS],
  ];
  for (const [what, answer, reason, secs] of cases) {
    const provider = fakeProvider(new Map([[TOLY, answer]]));
    const { repo, saved } = fakeRepo([TOLY, pk()]);
    const { deps, lines, state, clock } = depsOf(repo, provider.fetch);
    const r = await scanIdentity(deps);
    assert.deepEqual(r, { due: 2, requests: 1, found: 0, notFound: 0, labels: 0, failed: 1, paused: reason, outOfBudget: false }, what);
    assert.deepEqual(saved, [], `${what}: nothing is stored`);
    assert.deepEqual(state.pause, { until: clock.now + secs, reason }, what);
    assert.equal(lines.length, 1, what);
    assert.equal(lines.join("\n").includes(KEY), false, `${what}: no log line holds the key`);
    assert.equal(lines.join("\n").includes("RATE_LIMIT_EXCEEDED") || lines.join("\n").includes("<html>"), false, `${what}: no text of the answer is logged`);
    if (reason === "shape") assert.match(JSON.parse(lines[0]!).msg, /ALERT: an identity answer does not match the provider's documented shape/);
  }
  assert.equal(withoutKey(`a ${KEY} b ${KEY}`, key), "a [key] b [key]");
  assert.equal(withoutKey("nothing here", key), "nothing here");
});

test("an answer the database does not take: the task rests and the address waits, so the same request is not paid for again on every pass", async () => {
  const [a, b] = [pk(), pk()];
  const provider = fakeProvider(new Map([[a, { status: 200, body: kol(a) }]]));
  let fail = true;
  const saved: string[] = [];
  const repo = {
    writable: true,
    identityDue: async (q: ScanIdentityDueQuery) => [a, b].filter((x) => !q.skip.includes(x) && !saved.includes(x)).slice(0, q.limit),
    saveIdentity: async (x: ScanIdentityAnswer) => {
      if (fail) throw new Error(`the connection dropped (${KEY})`);
      saved.push(x.address);
      return { labelWritten: x.label !== null, labelRetired: false };
    },
  } as unknown as ScanRepo;
  const { deps, lines, clock, state } = depsOf(repo, provider.fetch);
  assert.deepEqual(await scanIdentity(deps), { due: 2, requests: 1, found: 0, notFound: 0, labels: 0, failed: 1, paused: "error", outOfBudget: false });
  assert.deepEqual(state.pause, { until: clock.now + IDENTITY_ERROR_PAUSE_SECS, reason: "error" });
  assert.deepEqual([...state.skip.keys()], [a]);
  assert.ok(lines.some((l) => /an identity answer could not be stored/.test(l)) && !lines.join("\n").includes(KEY));
  // while it rests: no request; after it: the other address first, and `a` only once its own wait is over
  assert.equal((await scanIdentity(deps)).requests, 0);
  fail = false;
  clock.now += IDENTITY_ERROR_PAUSE_SECS;
  assert.deepEqual(await scanIdentity(deps), { due: 1, requests: 1, found: 0, notFound: 1, labels: 0, failed: 0, paused: null, outOfBudget: false });
  assert.deepEqual(provider.requests.map((r) => new URL(r.url).pathname.split("/")[3]), [a, b]);
});

test("the key never appears: not in a log line, a result, a stored row, an error or the state, whatever the provider answers", async () => {
  const wallets = Array.from({ length: 6 }, () => pk());
  const answers = new Map<string, Answer>([
    [wallets[0]!, { status: 200, body: kol(wallets[0]!) }],
    [wallets[1]!, { status: 200, body: exchange(wallets[1]!) }],
    [wallets[2]!, { status: 404, raw: KEY }],
    [wallets[3]!, { status: 200, body: kol(wallets[3]!, KEY) }], // a well-formed answer whose NAME is the key: refused whole, nothing of it stored
    [wallets[4]!, { throws: `connect failed for ${KEY}` }],
    [wallets[5]!, { status: 401, raw: KEY }],
  ]);
  const provider = fakeProvider(answers);
  const { repo, saved } = fakeRepo(wallets);
  const { deps, lines, clock, state } = depsOf(repo, provider.fetch);
  const results = [];
  for (let i = 0; i < 4; i++) {
    results.push(await scanIdentity(deps));
    clock.now += IDENTITY_AUTH_PAUSE_SECS;
  }
  assert.equal(provider.requests.length, 6);
  assert.ok(provider.requests.every((r) => r.init.headers[IDENTITY_KEY_HEADER] === KEY && !r.url.includes(KEY)));
  const everything = [lines.join("\n"), JSON.stringify(results), JSON.stringify([...state.skip]), JSON.stringify(state.pause), util.inspect(deps.key), JSON.stringify({ key: deps.key }), `${deps.key}`].join("\n");
  assert.equal(everything.includes(KEY), false);
  // a provider that sent the key back as a wallet's NAME: the answer is refused before it is read, and the task rests as for any undocumented answer
  assert.equal(JSON.stringify(saved).includes(KEY), false, "no stored row holds the key, the echoed name included");
  assert.deepEqual(saved.map((s) => s.address), [wallets[0], wallets[1], wallets[2]]);
  assert.ok(lines.some((l) => l.includes(wallets[3]!) && /the answer repeats the key it was sent/.test(l) && /ALERT: an identity answer does not match/.test(l)));
  assert.ok(lines.length >= 6);

  // the holder of the key prints as "[set]" every way an object is printed
  assert.deepEqual([JSON.stringify({ k: key }), `${key}`, String(key), util.inspect(key), util.inspect({ nested: { key } }, { depth: 5 }), util.format("%s %o %j", key, key, key)].map((t) => t.includes(KEY)), [false, false, false, false, false, false]);
  assert.equal(JSON.stringify(key), '"[set]"');
  assert.equal(key.reveal(), KEY);
  assert.deepEqual(Object.keys(key), [], "no enumerable field holds it");
  assert.deepEqual(structuredClone({ ...key }), {});
});

test("settings: off by default, validated like every SCANNER_* value, and HELIUS_API_KEY is read in the config and logged as set or not set", () => {
  const base = { RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db" };
  assert.deepEqual(loadScannerConfig({}).identity, { enabled: false, recheckDays: 30, maxRequestsPerTick: 10, maxCoinsPerTick: 20 });
  assert.equal(loadScannerConfig({}).intervals.scanIdentity, 300);
  const on = loadScannerConfig({ SCANNER_IDENTITY_ENABLED: "true", IDENTITY_RECHECK_DAYS: "7", SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK: "3", SCANNER_IDENTITY_MAX_COINS_PER_TICK: "5", SCANNER_IDENTITY_INTERVAL_SECS: "60" });
  assert.deepEqual([on.identity, on.intervals.scanIdentity], [{ enabled: true, recheckDays: 7, maxRequestsPerTick: 3, maxCoinsPerTick: 5 }, 60]);
  for (const [name, bad] of [
    ["SCANNER_IDENTITY_ENABLED", "maybe"], ["IDENTITY_RECHECK_DAYS", "0"], ["IDENTITY_RECHECK_DAYS", "3651"], ["IDENTITY_RECHECK_DAYS", "soon"], ["SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK", "0"], ["SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK", "1001"],
    ["SCANNER_IDENTITY_MAX_COINS_PER_TICK", "0"], ["SCANNER_IDENTITY_INTERVAL_SECS", "0"], ["SCANNER_IDENTITY_INTERVAL_SECS", "1.5"],
  ] as const) {
    assert.throws(() => loadScannerConfig({ [name]: bad }), new RegExp(name), `${name}=${bad}`);
  }
  // the key: only its holder comes out, and a value that could not be a header is refused without being repeated
  assert.equal(identityKeyOf({}), null);
  assert.equal(identityKeyOf({ HELIUS_API_KEY: "   " }), null);
  assert.equal(identityKeyOf({ HELIUS_API_KEY: ` ${KEY}\n` })!.reveal(), KEY);
  for (const bad of ["short", "has a space in it", "line\nbreak-in-the-key", "k".repeat(201), "ключ-ключ-ключ"]) {
    try {
      identityKeyOf({ HELIUS_API_KEY: bad });
      assert.fail("it must be refused");
    } catch (e) {
      assert.match((e as Error).message, /^HELIUS_API_KEY must be/);
      assert.equal((e as Error).message.includes(bad.trim()), false, "the value is not repeated");
    }
  }
  // the scanner's own service
  const svc = loadScannerServiceConfig({ ...base, SCANNER_ENABLED: "true", SCANNER_IDENTITY_ENABLED: "true", HELIUS_API_KEY: KEY });
  assert.equal(svc.identityKey!.reveal(), KEY);
  assert.equal(JSON.stringify(svc).includes(KEY), false, "the whole configuration can be printed");
  assert.equal(util.inspect(svc, { depth: 9 }).includes(KEY), false);
  assert.equal(JSON.stringify(svc.scanner).includes("identityKey"), false, "the settings that are logged whole hold no key at all");
  assert.equal(loadScannerServiceConfig({ ...base, SCANNER_IDENTITY_ENABLED: "true" }).identityKey, null, "the switch without a key: no lookup");
  assert.throws(() => loadScannerServiceConfig({ ...base, SCANNER_IDENTITY_ENABLED: "true", HELIUS_API_KEY: "has a space" }), /HELIUS_API_KEY/);
  // with the lookups off the key has no use: a malformed one is neither checked nor held, and block scanning starts
  for (const bad of ["has a space", "line\nbreak-in-the-key", "short"]) {
    const off = loadScannerServiceConfig({ ...base, SCANNER_ENABLED: "true", HELIUS_API_KEY: bad });
    assert.deepEqual([off.scanner.enabled, off.scanner.identity.enabled, off.identityKey], [true, false, null], bad);
  }
  assert.equal(loadScannerServiceConfig({ ...base, HELIUS_API_KEY: KEY }).identityKey, null, "a good key is not held either while the lookups are off");
  assert.equal(identityKeyOf({ HELIUS_API_KEY: "has a space" }, false), null);
  // inside the keeper: the same, and a wrong value never keeps the keeper from starting
  const kp = Keypair.generate();
  const keeperBase = { ...base, KEEPER_KEYPAIR: JSON.stringify([...kp.secretKey]), BOP_VAULT_PROGRAM_ID: Keypair.generate().publicKey.toBase58() };
  const c = loadConfig({ ...keeperBase, SCANNER_ENABLED: "true", SCANNER_IDENTITY_ENABLED: "true", HELIUS_API_KEY: KEY });
  assert.equal(c.scannerIdentityKey!.reveal(), KEY);
  assert.equal((describeConfig(c).scanner as { identityKey: string }).identityKey, "set");
  assert.equal(JSON.stringify(describeConfig(c)).includes(KEY), false);
  assert.equal((describeConfig(loadConfig({ ...keeperBase, SCANNER_ENABLED: "true", SCANNER_IDENTITY_ENABLED: "true" })).scanner as { identityKey: string }).identityKey, "not set");
  assert.equal("identityKey" in (describeConfig(loadConfig({ ...keeperBase, SCANNER_ENABLED: "true", HELIUS_API_KEY: KEY })).scanner as object), false, "with the lookups off the key is not mentioned");
  const offTypo = loadConfig({ ...keeperBase, SCANNER_ENABLED: "true", HELIUS_API_KEY: "has a space" });
  assert.deepEqual([offTypo.scanner.enabled, offTypo.scannerIdentityKey, offTypo.scannerConfigError], [true, null, null], "with the lookups off a malformed key does not switch the scanner off");
  const typo = loadConfig({ ...keeperBase, SCANNER_ENABLED: "true", SCANNER_IDENTITY_ENABLED: "true", HELIUS_API_KEY: "has a space" });
  assert.deepEqual([typo.scanner.enabled, typo.scannerIdentityKey], [false, null]);
  assert.match(typo.scannerConfigError ?? "", /HELIUS_API_KEY/);
  assert.equal((typo.scannerConfigError ?? "").includes("has a space"), false);
});

test("the scanner makes a lookup only with the switch, a key and mainnet-beta; and the code that makes one is one file with a fixed host", async () => {
  const wallet = pk();
  const source: ScanSource = { name: "blocks", tip: async () => 1, deliveredThrough: () => null, pump: async () => assert.fail("not scanned here") };
  const run = async (settings: Record<string, string>, cluster: "mainnet-beta" | "devnet" | "localnet", withKey: boolean) => {
    const provider = fakeProvider(new Map([[wallet, { status: 200, body: kol(wallet) }]]));
    const { repo, saved } = fakeRepo([wallet]);
    Object.assign(repo, { claimCluster: async () => ({ ok: true, others: [], unrecorded: 0 }) });
    const lines: string[] = [];
    const scanner = new Scanner({ cfg: loadScannerConfig({ SCANNER_ENABLED: "true", ...settings }), source, repo, log: createLogger("debug", {}, (l) => lines.push(l)), connection: {} as Connection, cluster, identity: withKey ? { fetch: provider.fetch, key } : null, now: () => 1_800_000_000 });
    const result = await scanner.scanIdentity();
    assert.equal(await scanner.runTask("scanIdentity"), true);
    return { result, requests: provider.requests.length, saved, report: scanner.report(), lines };
  };
  const on = { SCANNER_IDENTITY_ENABLED: "true" };
  for (const [what, r] of [
    ["no switch", await run({}, "mainnet-beta", true)],
    ["no key", await run(on, "mainnet-beta", false)],
    ["devnet", await run(on, "devnet", true)],
    ["a local validator", await run(on, "localnet", true)],
  ] as const) {
    assert.deepEqual([r.result, r.requests, r.saved.length, r.report.identity], [null, 0, 0, { on: false, paused: null }], what);
  }
  const live = await run(on, "mainnet-beta", true);
  assert.deepEqual(live.result, { due: 1, requests: 1, found: 1, notFound: 0, labels: 1, failed: 0, paused: null, outOfBudget: false });
  assert.deepEqual([live.requests, live.report.identity, live.report.totals.identityRequests, live.report.totals.identityLabels, live.report.cluster], [1, { on: true, paused: null }, 1, 1, "mainnet-beta"]);
  assert.equal(JSON.stringify(live.report).includes(KEY) || live.lines.join("\n").includes(KEY), false);

  // the code: the host and the header are constants of one file, which reads no setting; the key's name is read in config.ts only
  const src = path.resolve(here, "../src");
  const read = (f: string) => fs.readFileSync(path.join(src, f), "utf8");
  const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  const identity = code("scanner/identity.ts");
  for (const banned of [/process\.env/, /api-key=/i, /(?<!deps\.)\bfetch\(/, /console\./, /kolscan|pump\.fun|fomo/i]) assert.equal(banned.test(identity), false, `identity.ts must not use ${banned}`);
  assert.equal((identity.match(/\.reveal\(\)/g) ?? []).length, 3, "the key is read for the header, to refuse an answer that repeats it, and to take it out of a message");
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).map(String).filter((f) => f.endsWith(".ts"));
  assert.deepEqual(files.filter((f) => /process\.env\.HELIUS_API_KEY|env\.HELIUS_API_KEY/.test(code(f))), ["config.ts"], "HELIUS_API_KEY is read in the keeper's config and nowhere else");
  assert.deepEqual(files.filter((f) => /\.reveal\(\)/.test(code(f))), ["scanner/identity.ts"], "one file ever takes the key's text out of its holder");
  assert.deepEqual(files.filter((f) => code(f).includes("helius.xyz")), ["scanner/identity.ts"], "one file names the provider's host");
  // the real request function is handed over in the two entry files only
  assert.deepEqual(files.filter((f) => /IdentityFetch = \(url, init\) => fetch\(url, init\)/.test(code(f))).sort(), ["main.ts", "scanner/main.ts"]);
});
