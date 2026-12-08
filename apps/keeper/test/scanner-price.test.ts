// The coin scanner's SOL/USD price (src/scanner/price.ts, migration 0009): its switch and its interval, the networks
// it reads on, every refusal, the newer of two reads, the row handed to the database, what is logged and what
// /healthz says. Two real reads of Pyth's two price feed accounts (packages/sdk/test/fixtures/pyth-sol-usd.json, public
// chain data) through a fake node. No network, no database (the SQL is tested in scanner.test.ts), nothing signed or
// sent. The edited bytes below are test inputs, not prices anyone read.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey, type Connection } from "@solana/web3.js";
import { PYTH_PRICE_MAX_AGE_SECS, PYTH_REFUSALS, PYTH_SOL_USD_ACCOUNTS, PYTH_SOL_USD_FEED_ID, WSOL_MINT, decodePriceUpdate, isPythRefusal } from "@bop/sdk";
import { loadScannerConfig, loadScannerServiceConfig, scannerWantsKey } from "../src/config.js";
import { healthSnapshot } from "../src/health.js";
import { createLogger } from "../src/log.js";
import type { ScanCluster, ScanQuotePriceRow, ScanRepo } from "../src/repo-scan.js";
import { SCAN_PRICE_AHEAD_SECS, SCAN_PRICE_COMMITMENT, SCAN_PRICE_OWN_REFUSALS, scanPrice, type ScanPriceRefusal } from "../src/scanner/price.js";
import { SCANNER_TASKS, SCAN_STALL_ALERT_AFTER, Scanner } from "../src/scanner/scanner.js";
import type { ScanSource } from "../src/scanner/source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
interface FixtureAccount {
  address: string;
  owner: string;
  data: string;
}
interface FixtureRead {
  contextSlot: number;
  accounts: FixtureAccount[];
}
const reads = (JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/sdk/test/fixtures/pyth-sol-usd.json"), "utf8")) as { reads: FixtureRead[] }).reads;
const [PRIMARY, COMPAT] = PYTH_SOL_USD_ACCOUNTS;
/** The answer both accounts were read in together: the receiver's published at 1796749392, the Core Compatible one at 1796749405. */
const BOTH = reads[1];
const PUBLISHED = 1_796_749_405;
/** When the receiver's account in that same answer was published. */
const PRIMARY_PUBLISHED = 1_796_749_392;
/** Ten seconds after the newer of the two was published. */
const NOW = PUBLISHED + 10;
const ON = { SCANNER_PRICE_ENABLED: "true" };

/** What the fake node holds for an address: an account's bytes and owner, or nothing. */
type Held = { data: Buffer; owner: string } | null;
const real = (address: string, read: FixtureRead = BOTH): Held => {
  const a = read.accounts.find((x) => x.address === address);
  assert.ok(a, `the fixture's read holds ${address}`);
  return { data: Buffer.from(a.data, "base64"), owner: a.owner };
};
const bothReal = (): Record<string, Held> => ({ [PRIMARY.account]: real(PRIMARY.account), [COMPAT.account]: real(COMPAT.account) });
/** PriceUpdateV2 as `decodePriceUpdate` reads it (the first test checks these against the decoder). */
const AT = { verification: 40, feed: 41, price: 73, conf: 81, publishTime: 93 };
const edited = (h: Held, f: (b: Buffer) => Buffer | void): Held => {
  assert.ok(h);
  const copy = Buffer.from(h.data);
  return { owner: h.owner, data: f(copy) ?? copy };
};
const withPublishTime = (h: Held, t: bigint): Held => edited(h, (b) => void b.writeBigInt64LE(t, AT.publishTime));

/** A node that answers getMultipleAccountsInfoAndContext with what it holds for each address asked about, in that order. */
function fakeNode(held: Record<string, Held> = bothReal(), slot = BOTH.contextSlot) {
  const n = {
    held,
    calls: [] as { keys: string[]; commitment: unknown }[],
    /** When set, the call fails with this. */
    fails: null as Error | null,
    /** When set, the answer lists this many accounts only. */
    short: null as number | null,
    connection: null as unknown as Connection,
  };
  n.connection = {
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[], commitment: unknown) => {
      n.calls.push({ keys: keys.map((k) => k.toBase58()), commitment });
      if (n.fails) throw n.fails;
      const value = keys.map((k) => {
        const h = n.held[k.toBase58()] ?? null;
        return h === null ? null : { data: h.data, owner: new PublicKey(h.owner), lamports: 1, executable: false, rentEpoch: 0 };
      });
      return { context: { slot }, value: n.short === null ? value : value.slice(0, n.short) };
    },
  } as unknown as Connection;
  return n;
}

/** The one statement the task writes, kept as the SQL keeps it: a row is replaced only by a later publish time. */
function priceRepo(writable = true) {
  const rows = new Map<string, ScanQuotePriceRow>();
  const given: ScanQuotePriceRow[] = [];
  const repo = {
    writable,
    claimCluster: async () => ({ ok: true, others: [], unrecorded: 0 }),
    savePrice: async (row: ScanQuotePriceRow) => {
      given.push(row);
      const had = rows.get(row.quoteMint);
      if (had && had.publishTime >= row.publishTime) return false;
      rows.set(row.quoteMint, row);
      return true;
    },
  } as unknown as ScanRepo;
  return { repo, rows, given };
}

const source: ScanSource = { name: "blocks", tip: async () => 1, deliveredThrough: () => null, pump: async () => assert.fail("no block is read here") };
function scannerWith(o: { env?: Record<string, string>; cluster: ScanCluster; connection: Connection; repo: ScanRepo; now?: () => number; lines?: string[] }): Scanner {
  const log = createLogger("debug", {}, (l) => void o.lines?.push(l));
  return new Scanner({ cfg: loadScannerConfig({ SCANNER_ENABLED: "true", ...o.env }), source, repo: o.repo, log, connection: o.connection, cluster: o.cluster, now: o.now ?? (() => NOW) });
}
const said = (lines: string[]) => lines.map((l) => JSON.parse(l) as { level: string; msg: string; missedPasses?: number; refused?: unknown; saved?: boolean }).filter((l) => /SOL\/USD/.test(l.msg));
const iso = (secs: number) => new Date(secs * 1000).toISOString();

test("SCANNER_PRICE_ENABLED and SCANNER_PRICE_INTERVAL_SECS: off by default, every 60 seconds, validated like the scanner's other settings, and no key wanted", () => {
  const d = loadScannerConfig({});
  assert.deepEqual([d.price, d.intervals.scanPrice], [{ enabled: false }, 60]);
  assert.deepEqual(loadScannerConfig({ SCANNER_ENABLED: "true" }).price, { enabled: false }, "the scanner's own switch does not turn the price on");
  for (const off of ["", " ", "false", "0", "no", "off", "OFF"]) assert.equal(loadScannerConfig({ SCANNER_PRICE_ENABLED: off }).price.enabled, false, `"${off}"`);
  for (const on of ["true", "1", "yes", "on", "TRUE", " true "]) assert.equal(loadScannerConfig({ SCANNER_PRICE_ENABLED: on }).price.enabled, true, `"${on}"`);
  for (const bad of ["maybe", "enabled", "2"]) assert.throws(() => loadScannerConfig({ SCANNER_PRICE_ENABLED: bad }), /SCANNER_PRICE_ENABLED must be true or false/, bad);

  for (const [raw, secs] of [["10", 10], ["60", 60], ["3600", 3600], ["", 60]] as const) assert.equal(loadScannerConfig({ SCANNER_PRICE_INTERVAL_SECS: raw }).intervals.scanPrice, secs, `"${raw}"`);
  for (const bad of ["9", "0", "3601", "86400"]) assert.throws(() => loadScannerConfig({ SCANNER_PRICE_INTERVAL_SECS: bad }), /SCANNER_PRICE_INTERVAL_SECS must be between 10 and 3600/, bad);
  for (const bad of ["-1", "1.5", "60s", "soon"]) assert.throws(() => loadScannerConfig({ SCANNER_PRICE_INTERVAL_SECS: bad }), /SCANNER_PRICE_INTERVAL_SECS must be a whole number/, bad);
  // the interval changes no other one, and the switch no other switch
  const set = loadScannerConfig({ SCANNER_PRICE_INTERVAL_SECS: "120", SCANNER_PRICE_ENABLED: "true" });
  assert.deepEqual({ ...set, price: d.price, intervals: { ...set.intervals, scanPrice: 60 } }, d);

  // the service of its own stops on a mistake (it has nothing else to run); inside the keeper a mistake turns the
  // scanner off and keeps the keeper running, as scanner-config.test.ts pins for every scanner setting
  const service = { RPC_URL: "http://127.0.0.1:18899", DATABASE_URL: "postgres://u@h/db", SCANNER_ENABLED: "true" };
  assert.throws(() => loadScannerServiceConfig({ ...service, SCANNER_PRICE_INTERVAL_SECS: "5" }), /SCANNER_PRICE_INTERVAL_SECS/);
  assert.throws(() => loadScannerServiceConfig({ ...service, SCANNER_PRICE_ENABLED: "maybe" }), /SCANNER_PRICE_ENABLED/);
  // no key: the price alone wants none, so none is checked or held
  const priced = loadScannerServiceConfig({ ...service, ...ON });
  assert.deepEqual([priced.scanner.price.enabled, scannerWantsKey(priced.scanner), priced.identityKey], [true, false, null]);
});

test("the price is read only with its switch and on mainnet-beta: without the switch, on devnet, testnet or a local validator, nothing is read or written", async () => {
  for (const [what, env, cluster] of [
    ["no switch", {}, "mainnet-beta"],
    ["devnet", ON, "devnet"],
    ["testnet", ON, "testnet"],
    ["a local validator", ON, "localnet"],
  ] as const) {
    const node = fakeNode();
    const r = priceRepo();
    const s = scannerWith({ env, cluster, connection: node.connection, repo: r.repo });
    assert.equal(s.priceOn, false, what);
    assert.equal(await s.scanPrice(), null, what);
    assert.equal(await s.runTask("scanPrice"), true, `${what}: the task does nothing, so it cannot fail`);
    assert.deepEqual([node.calls.length, r.given.length], [0, 0], `${what}: no call to the node and nothing written`);
    const report = s.report();
    assert.deepEqual(report.price, { on: false, publishedAt: null, missedPasses: 0, refused: [] }, what);
    assert.deepEqual([report.totals.priceReads, report.totals.priceSaved, report.totals.priceRefused], [0, 0, 0], what);
  }

  // on: one call for both accounts, in the order of PYTH_SOL_USD_ACCOUNTS, at confirmed, through the scanner's own connection
  const node = fakeNode();
  const r = priceRepo();
  const s = scannerWith({ env: ON, cluster: "mainnet-beta", connection: node.connection, repo: r.repo });
  assert.equal(s.priceOn, true);
  assert.equal(await s.runTask("scanPrice"), true);
  assert.equal(SCAN_PRICE_COMMITMENT, "confirmed");
  assert.deepEqual(node.calls, [{ keys: [PRIMARY.account, COMPAT.account], commitment: "confirmed" }]);
  assert.deepEqual([s.status.scanPrice.runs, s.status.scanPrice.lastError, r.given.length], [1, null, 1]);
  assert.deepEqual(s.report().price, { on: true, publishedAt: iso(PUBLISHED), missedPasses: 0, refused: [] });

  // with nowhere to write, nothing is read either
  const dry = fakeNode();
  assert.deepEqual(await scanPrice({ connection: dry.connection, repo: priceRepo(false).repo, cluster: "mainnet-beta", now: () => NOW }), { reads: 0, refused: [], kept: null, saved: false, fresh: false });
  assert.equal(await scannerWith({ env: ON, cluster: "mainnet-beta", connection: dry.connection, repo: priceRepo(false).repo }).runTask("scanPrice"), true);
  assert.equal(dry.calls.length, 0);
});

test("every refusal is a fixed word: an account that is refused or missing writes nothing and is counted, and so is a publish time ahead of the clock", async () => {
  // the offsets the edits below use read the figures the decoder reads
  const bytes = real(COMPAT.account)!.data;
  const decoded = decodePriceUpdate(bytes, COMPAT.owner, { owner: COMPAT.owner, feedId: PYTH_SOL_USD_FEED_ID });
  assert.ok(!isPythRefusal(decoded));
  assert.deepEqual([bytes[AT.verification], bytes.subarray(AT.feed, AT.feed + 32).toString("hex"), bytes.readBigInt64LE(AT.price), bytes.readBigUInt64LE(AT.conf), bytes.readBigInt64LE(AT.publishTime)], [1, PYTH_SOL_USD_FEED_ID, decoded.price, decoded.conf, decoded.publishTime]);

  // each case is applied to both accounts; `at` moves the scanner's clock
  const cases: { why: ScanPriceRefusal; what: string; edit: (h: Held, owner: string) => Held; at?: number }[] = [
    { why: "wrong-owner", what: "owned by the other receiver", edit: (h, owner) => ({ ...h!, owner: owner === PRIMARY.owner ? COMPAT.owner : PRIMARY.owner }) },
    { why: "wrong-length", what: "one byte short", edit: (h) => edited(h, (b) => b.subarray(0, 133)) },
    { why: "wrong-length", what: "one byte long", edit: (h) => edited(h, (b) => Buffer.concat([b, Buffer.from([0])])) },
    { why: "wrong-discriminator", what: "another account type", edit: (h) => edited(h, (b) => void (b[0] ^= 0xff)) },
    { why: "not-full", what: "a partial verification", edit: (h) => edited(h, (b) => void (b[AT.verification] = 0)) },
    { why: "wrong-feed", what: "another feed", edit: (h) => edited(h, (b) => void (b[AT.feed + 31] ^= 0x01)) },
    { why: "price-not-above-zero", what: "a price of 0", edit: (h) => edited(h, (b) => void b.writeBigInt64LE(0n, AT.price)) },
    { why: "price-not-above-zero", what: "a price below 0", edit: (h) => edited(h, (b) => void b.writeBigInt64LE(-1n, AT.price)) },
    { why: "conf-too-wide", what: "a confidence just over 2% of the price", edit: (h) => edited(h, (b) => void b.writeBigUInt64LE((b.readBigInt64LE(AT.price) * 200n) / 10_000n + 1n, AT.conf)) },
    { why: "missing", what: "no such account", edit: () => null },
    { why: "publish-time", what: "a publish time of 0", edit: (h) => withPublishTime(h, 0n) },
    { why: "publish-time", what: "a publish time below 0", edit: (h) => withPublishTime(h, -1n) },
    { why: "publish-time", what: `more than ${SCAN_PRICE_AHEAD_SECS} seconds ahead of the clock`, edit: (h) => h, at: PRIMARY_PUBLISHED - SCAN_PRICE_AHEAD_SECS - 1 },
  ];
  assert.deepEqual([...new Set(cases.map((c) => c.why))].sort(), [...PYTH_REFUSALS, ...SCAN_PRICE_OWN_REFUSALS].sort(), "every word of the decoder and of the task is tried");

  const node = fakeNode();
  const r = priceRepo();
  let now = NOW;
  const lines: string[] = [];
  const s = scannerWith({ env: ON, cluster: "mainnet-beta", connection: node.connection, repo: r.repo, now: () => now, lines });
  for (const [i, c] of cases.entries()) {
    now = c.at ?? NOW;
    node.held = { [PRIMARY.account]: c.edit(real(PRIMARY.account), PRIMARY.owner), [COMPAT.account]: c.edit(real(COMPAT.account), COMPAT.owner) };
    const out = await s.scanPrice();
    assert.deepEqual(out, { reads: 1, refused: [{ account: PRIMARY.account, why: c.why }, { account: COMPAT.account, why: c.why }], kept: null, saved: false, fresh: false }, c.what);
    assert.deepEqual(r.given, [], `${c.what}: nothing is handed to the database`);
    const report = s.report();
    assert.deepEqual([report.totals.priceReads, report.totals.priceRefused, report.totals.priceSaved], [i + 1, 2 * (i + 1), 0], `${c.what}: both refusals counted`);
    assert.deepEqual([report.price.refused, report.price.missedPasses, report.price.publishedAt], [[c.why, c.why], i + 1, null], c.what);
    assert.equal(JSON.stringify(report.price).includes(PRIMARY.account) || JSON.stringify(report.price).includes(COMPAT.account), false, "the report holds words, never an address");
  }
  // every one of those passes was said in the log, with the account and the word, never with a figure
  assert.equal(said(lines).length, cases.length);
  assert.deepEqual(said(lines)[0].refused, [{ account: PRIMARY.account, why: "wrong-owner" }, { account: COMPAT.account, why: "wrong-owner" }]);

  // one refused and one taken: the taken one is stored, and the refusal is still counted
  node.held = { [PRIMARY.account]: cases.find((c) => c.why === "wrong-feed")!.edit(real(PRIMARY.account), PRIMARY.owner), [COMPAT.account]: real(COMPAT.account) };
  now = NOW;
  assert.deepEqual(await s.scanPrice(), { reads: 1, refused: [{ account: PRIMARY.account, why: "wrong-feed" }], kept: { account: COMPAT.account, publishTime: PUBLISHED }, saved: true, fresh: true });
  assert.deepEqual([s.report().totals.priceRefused, s.report().totals.priceSaved, s.report().price.missedPasses, r.given.length], [2 * cases.length + 1, 1, 0, 1]);

  // an answer that lists fewer accounts than were asked for: the ones left out are missing, never another account's bytes
  const short = fakeNode();
  short.short = 1;
  const out = await scanPrice({ connection: short.connection, repo: priceRepo().repo, cluster: "mainnet-beta", now: () => NOW });
  assert.deepEqual([out.refused, out.kept], [[{ account: COMPAT.account, why: "missing" }], { account: PRIMARY.account, publishTime: PRIMARY_PUBLISHED }]);

  // the clock's margin: exactly SCAN_PRICE_AHEAD_SECS ahead is taken (and fresh: its age is below 0); a second more is not
  const margin = async (now: number) => {
    const o = await scanPrice({ connection: fakeNode().connection, repo: priceRepo().repo, cluster: "mainnet-beta", now: () => now });
    return [o.refused, o.kept, o.saved, o.fresh];
  };
  assert.deepEqual(await margin(PUBLISHED - SCAN_PRICE_AHEAD_SECS), [[], { account: COMPAT.account, publishTime: PUBLISHED }, true, true]);
  assert.deepEqual(await margin(PUBLISHED - SCAN_PRICE_AHEAD_SECS - 1), [[{ account: COMPAT.account, why: "publish-time" }], { account: PRIMARY.account, publishTime: PRIMARY_PUBLISHED }, true, true]);
});

test("of two valid reads the newer is kept, whichever account it is; on a tie the receiver's account, the first listed", async () => {
  const run = async (held: Record<string, Held>) => {
    const r = priceRepo();
    const out = await scanPrice({ connection: fakeNode(held).connection, repo: r.repo, cluster: "mainnet-beta", now: () => NOW });
    return { kept: out.kept, saved: out.saved, stored: r.given.map((g) => [g.account, g.publishTime]) };
  };
  // as read: the Core Compatible account's is 13 seconds newer
  assert.deepEqual(await run(bothReal()), { kept: { account: COMPAT.account, publishTime: PUBLISHED }, saved: true, stored: [[COMPAT.account, BigInt(PUBLISHED)]] });
  // the other way round: the receiver's newer
  assert.deepEqual(await run({ [PRIMARY.account]: real(PRIMARY.account), [COMPAT.account]: withPublishTime(real(COMPAT.account), 1_796_749_391n) }), { kept: { account: PRIMARY.account, publishTime: PRIMARY_PUBLISHED }, saved: true, stored: [[PRIMARY.account, BigInt(PRIMARY_PUBLISHED)]] });
  // the same publish time: the first listed
  assert.deepEqual((await run({ [PRIMARY.account]: real(PRIMARY.account), [COMPAT.account]: withPublishTime(real(COMPAT.account), BigInt(PRIMARY_PUBLISHED)) })).kept, { account: PRIMARY.account, publishTime: PRIMARY_PUBLISHED });
  // the receiver's older read of the fixture alone, the other missing: it is the one there is
  assert.deepEqual((await run({ [PRIMARY.account]: real(PRIMARY.account, reads[0]), [COMPAT.account]: null })).kept, { account: PRIMARY.account, publishTime: 1_796_749_362 });

  // through the scanner: a newer read replaces the row, an older or equal one writes nothing
  const node = fakeNode({ [PRIMARY.account]: real(PRIMARY.account, reads[0]), [COMPAT.account]: null });
  const r = priceRepo();
  const s = scannerWith({ env: ON, cluster: "mainnet-beta", connection: node.connection, repo: r.repo });
  const saved: boolean[] = [];
  saved.push((await s.scanPrice())!.saved);
  node.held = bothReal();
  saved.push((await s.scanPrice())!.saved, (await s.scanPrice())!.saved);
  node.held = { [PRIMARY.account]: real(PRIMARY.account, reads[0]), [COMPAT.account]: null };
  saved.push((await s.scanPrice())!.saved);
  assert.deepEqual(saved, [true, true, false, false]);
  assert.deepEqual([...r.rows.values()].map((x) => [x.account, x.publishTime]), [[COMPAT.account, BigInt(PUBLISHED)]]);
  assert.deepEqual([s.report().totals.priceReads, s.report().totals.priceSaved, s.report().price.publishedAt], [4, 2, iso(PUBLISHED)], "publishedAt is the newest read, not the last one");
});

test("the row handed to the database: the integers Pyth stored, the slot of the node's answer, the time of the read, the account, the feed and the network", async () => {
  const r = priceRepo();
  const out = await scanPrice({ connection: fakeNode().connection, repo: r.repo, cluster: "mainnet-beta", now: () => NOW });
  assert.deepEqual(out, { reads: 1, refused: [], kept: { account: COMPAT.account, publishTime: PUBLISHED }, saved: true, fresh: true });
  assert.deepEqual(r.given, [{
    quoteMint: WSOL_MINT.toBase58(), price: 5_893_878_076n, conf: 1_891_024n, expo: -8, publishTime: BigInt(PUBLISHED), postedSlot: 479_069_067n,
    readSlot: 479_069_087, readAt: new Date(NOW * 1000), account: COMPAT.account, feedId: PYTH_SOL_USD_FEED_ID, cluster: "mainnet-beta",
  }]);
  // fresh means at most PYTH_PRICE_MAX_AGE_SECS old by the scanner's clock; an older read is still stored when it is newer than the row
  const at = async (now: number) => scanPrice({ connection: fakeNode().connection, repo: priceRepo().repo, cluster: "mainnet-beta", now: () => now });
  assert.deepEqual([(await at(PUBLISHED + PYTH_PRICE_MAX_AGE_SECS)).fresh, (await at(PUBLISHED + PYTH_PRICE_MAX_AGE_SECS + 1)).fresh, (await at(PUBLISHED + PYTH_PRICE_MAX_AGE_SECS + 1)).saved], [true, false, true]);
});

test("a pass with no price the site can print is a warning at once and an ALERT every 10 passes in a row; the next good pass says the price is back", async () => {
  const lines: string[] = [];
  const node = fakeNode();
  let now = PUBLISHED + PYTH_PRICE_MAX_AGE_SECS + 1;
  const s = scannerWith({ env: ON, cluster: "mainnet-beta", connection: node.connection, repo: priceRepo().repo, now: () => now, lines });
  for (let i = 0; i < SCAN_STALL_ALERT_AFTER + 1; i++) await s.scanPrice();
  const stale = said(lines);
  assert.deepEqual(stale.map((l) => l.level), [...Array(SCAN_STALL_ALERT_AFTER - 1).fill("warn"), "error", "warn"]);
  assert.deepEqual(stale.map((l) => l.missedPasses), Array.from({ length: SCAN_STALL_ALERT_AFTER + 1 }, (_, i) => i + 1));
  assert.match(stale[SCAN_STALL_ALERT_AFTER - 1].msg, /^ALERT: no SOL\/USD price the site can print/);
  assert.deepEqual(stale.map((l) => l.saved), [true, ...Array(SCAN_STALL_ALERT_AFTER).fill(false)], "the first stale read was still newer than nothing, and was stored");
  assert.deepEqual([s.report().price.missedPasses, s.report().price.publishedAt], [SCAN_STALL_ALERT_AFTER + 1, iso(PUBLISHED)]);

  // a fresh price again: said once, the count back to 0
  now = NOW;
  await s.scanPrice();
  const back = said(lines).at(-1)!;
  assert.deepEqual([back.level, back.msg, back.missedPasses], ["info", "the SOL/USD price is back", SCAN_STALL_ALERT_AFTER + 1]);
  assert.equal(s.report().price.missedPasses, 0);
  // and a fresh pass after that is a debug line only
  await s.scanPrice();
  assert.deepEqual([said(lines).at(-1)!.level, said(lines).at(-1)!.msg], ["debug", "SOL/USD price read; the stored one is as new"]);

  // a pass with every account missing is a miss too
  node.held = {};
  await s.scanPrice();
  assert.deepEqual([said(lines).at(-1)!.level, s.report().price.missedPasses, s.report().price.refused], ["warn", 1, ["missing", "missing"]]);
});

test("/healthz carries the price as the report has it, with no address, and a failed read is a failing task with a fixed word", async () => {
  const node = fakeNode();
  const s = scannerWith({ env: ON, cluster: "mainnet-beta", connection: node.connection, repo: priceRepo().repo });
  await s.runTask("scanPrice");
  node.held = { [PRIMARY.account]: null, [COMPAT.account]: null };
  await s.runTask("scanPrice");
  const ran = { runs: 1, lastStartedAt: null, lastFinishedAt: null, lastOkAt: null, lastError: null, lastDurationMs: 1 };
  const input = { stopping: false, staleMs: 500, longestIntervalMs: 60_000, dryRun: false, startedAt: "2026-12-09T00:00:00.000Z", keeper: "KEEPER", programId: "PROGRAM", coins: 0, upstream: null, overruns: {}, alerts: [], tasks: { index: ran } };
  const snap = healthSnapshot({ ...input, scanner: s.report() });
  const body = snap.body.scanner as { price: unknown; totals: Record<string, number>; tasks: Record<string, { runs: number; failing: boolean; errorCode: string | null }> };
  assert.deepEqual(body.price, { on: true, publishedAt: iso(PUBLISHED), missedPasses: 1, refused: ["missing", "missing"] });
  assert.deepEqual([body.totals.priceReads, body.totals.priceSaved, body.totals.priceRefused], [2, 1, 2]);
  assert.deepEqual([body.tasks.scanPrice!.runs, body.tasks.scanPrice!.failing], [2, false], "a pass with no price is not a failure of the task");
  assert.deepEqual([snap.ok, snap.body.attention], [true, false], "nor a reason for a 503 or for attention");
  const text = JSON.stringify(snap.body);
  for (const leak of [PRIMARY.account, COMPAT.account, PRIMARY.owner, COMPAT.owner, PYTH_SOL_USD_FEED_ID]) assert.equal(text.includes(leak), false, `the body must not carry ${leak}`);

  // the node fails: the pass fails, nothing is thrown, and the body has a fixed word for it
  node.fails = new Error("fetch failed: 429 Too Many Requests from rpc.example.invalid");
  assert.equal(await s.runTask("scanPrice"), false);
  const failed = healthSnapshot({ ...input, scanner: s.report() });
  const tasks = (failed.body.scanner as { tasks: Record<string, { failing: boolean; errorCode: string | null }> }).tasks;
  assert.deepEqual([tasks.scanPrice!.failing, tasks.scanPrice!.errorCode, failed.ok, failed.body.attention], [true, "rpc", true, false]);
  assert.equal(JSON.stringify(failed.body).includes("rpc.example.invalid"), false);
  assert.deepEqual([s.report().totals.priceReads, s.report().price.missedPasses], [2, 1], "a failed read counts as no call made and changes no count");
});

test("price.ts reads no setting, names no host, holds no key, signs nothing and makes one call: both accounts in one getMultipleAccounts", () => {
  const code = fs.readFileSync(path.resolve(here, "../src/scanner/price.ts"), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const banned of [/process\.env/, /\bfetch\(/, /https?:\/\//, /console\./, /\.reveal\(\)/, /helius/i, /hermes|benchmarks/i, /api[-_]?key/i, /\bKeypair\b/, /secretKey/, /sendTransaction|sendRawTransaction|sendAndConfirm/, /\.sign\(|partialSign/, /simulateTransaction/, /requestAirdrop/, /parseFloat|toFixed|Math\./]) {
    assert.equal(banned.test(code), false, `price.ts must not use ${banned}`);
  }
  assert.deepEqual(code.match(/connection\.\w+/g), ["connection.getMultipleAccountsInfoAndContext"], "one call to the node a pass, for both accounts");
  assert.equal(/from "\.\.\/config\.js"/.test(code), false, "it is handed what it needs and reads no setting itself");
  // in the loop: after the wallet value lookups, before the pruning
  assert.deepEqual(SCANNER_TASKS.slice(SCANNER_TASKS.indexOf("scanValues")), ["scanValues", "scanPrice", "scanPrune"]);
});

test("the two settings are named in config.ts, .env.example and the README; nothing in .env.example turns the price on; the README carries the arithmetic", () => {
  const read = (f: string) => fs.readFileSync(path.resolve(here, "..", f), "utf8");
  const [config, env, readme] = [read("src/config.ts"), read(".env.example"), read("README.md")];
  for (const name of ["SCANNER_PRICE_ENABLED", "SCANNER_PRICE_INTERVAL_SECS"]) {
    assert.ok(config.includes(`"${name}"`), `${name} in config.ts`);
    assert.ok(env.includes(`# ${name}=`), `${name} in .env.example, commented out`);
    assert.ok(readme.includes(name), `${name} in the README`);
  }
  assert.deepEqual(env.split("\n").filter((l) => l.includes("SCANNER_PRICE_") && !l.trimStart().startsWith("#")), [], "OFF unless its switch is set");
  assert.ok(env.includes("# SCANNER_PRICE_ENABLED=false") && env.includes("0009_scanner_prices.sql"));
  // one call a pass: 86,400 seconds a day over the default interval
  assert.equal(86_400 / loadScannerConfig({}).intervals.scanPrice, 1_440);
  assert.match(readme, /\*\*1,440 calls a day\*\*/);
  assert.match(readme, /\| `scanPrice` \| `SCANNER_PRICE_INTERVAL_SECS` \(60\) \|/);
  assert.equal(/[\u2013\u2014]/.test(readme + env), false, "no en or em dash");
});
