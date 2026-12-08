// The scanner's labelled wallets (docs/SCANNER.md): the whale rule, labelled
// holders, the rules a label row passes, and the provider's identity, funding
// and balances answers. The answers below are the example responses of the
// provider's own public pages (read on 2026-12-08), copied as they are printed
// there. No network is used: nothing here, and nothing in src/labels.ts, can make a request.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";
import {
  HELIUS_IDENTITY_ADDED_BY,
  HELIUS_KOL_CATEGORY,
  HELIUS_BALANCES_PAGE_MAX,
  HeliusIdentityShapeError,
  HeliusWalletShapeError,
  LABEL_NAME_MAX,
  SCAN_LABELLED_MAX,
  WHALE_MIN_USD,
  bondingCurvePda,
  heliusFundingRow,
  heliusIdentityIsKol,
  heliusKolLabel,
  holdersTop,
  isWalletAddress,
  isWhale,
  labelNameProblem,
  labelRowProblems,
  labelSourceUrlProblem,
  labelledHolders,
  parseHeliusBalancesPage,
  parseHeliusBatchIdentity,
  parseHeliusFundedBy,
  parseHeliusIdentity,
  scanExcludedOwners,
  walletValue,
  whaleReading,
} from "../src/index.js";
import * as sdk from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pk = () => Keypair.generate().publicKey.toBase58();

// ---- the documented examples -------------------------------------------------------------------
const BINANCE = "HXsKP7wrBWaQ8T2Vtjry3Nj3oUgwYcqq9vrHDM12G664";
const TOLY = "7v91N7iZ9mNicL8WfG6cgSCKyRXydQjLh6UYBWwm6y1Q";
/** "Response format", the single lookup. */
const DOC_SINGLE = { address: BINANCE, type: "exchange", name: "Binance 1", category: "Centralized Exchange", tags: ["Centralized Exchange"] };
/** "Response format", a batch entry asked for by a domain name. */
const DOC_BATCH_DOMAIN = { address: TOLY, type: "wallet", name: "toly", category: "Key Opinion Leader", tags: ["Key Opinion Leader"], inputDomain: "toly.sol" };
/** "Response format", a domain name that did not resolve. */
const DOC_BATCH_UNRESOLVED = { address: null, type: "unknown", inputDomain: "nonexistent-xyz.sol", unresolved: true };
/** The 404 body of the single lookup. */
const DOC_404 = { error: "No identity information available for this address", code: 404 };
/** The 401 body. */
const DOC_401 = { error: "API key required. Pass via ?api-key=xxx or X-Api-Key header", code: 401 };
/** The same wallet as the single lookup would answer it: the batch entry without its domain marker. */
/** A public page about the lookup, as the keeper names one. */
const SOURCE = "https://docs.example.test/identity";
const KOL_SINGLE = { address: TOLY, type: "wallet", name: "toly", category: "Key Opinion Leader", tags: ["Key Opinion Leader"] };

test("the whale rule: holdings valued at more than WHALE_MIN_USD US dollars, exact to the cent, and one constant", () => {
  assert.equal(WHALE_MIN_USD, 10_000, "the owner's decision of 2026-12-08");
  // "more than": the line itself is not a whale
  assert.equal(isWhale(10_000), false);
  assert.equal(isWhale(10_000.01), true);
  assert.equal(isWhale(9_999.99), false);
  assert.equal(isWhale(0), false);
  // the text a NUMERIC(20,2) column gives back, compared in whole cents and never as a float
  assert.equal(isWhale("10000.00"), false);
  assert.equal(isWhale("10000.01"), true);
  assert.equal(isWhale("10000"), false);
  assert.equal(isWhale("10000.1"), true);
  assert.equal(isWhale("0.00"), false);
  assert.equal(isWhale("123456789012345678.99"), true, "the widest value the column holds");
  assert.equal(isWhale("9007199254740993.00"), true, "past what a float holds exactly");
  // another line
  assert.equal(isWhale("50.00", 50), false);
  assert.equal(isWhale("50.01", 50), true);
  // a value that is not an amount is refused, never read as "not a whale"
  for (const bad of ["", " 10001", "10001 ", "1e5", "10,001", "-1", "10001.001", "abc", "Infinity", "NaN", "0x10", "+10001"]) assert.throws(() => isWhale(bad), /not an amount/, JSON.stringify(bad));
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, -0.01, 1e15]) assert.throws(() => isWhale(bad), /not an amount/, String(bad));
  assert.throws(() => isWhale(null as never), /not an amount|null/);

  // the rule on a stored reading: what was not measured is never "not a whale"
  assert.equal(whaleReading({ found: true, totalUsd: "25000.50", complete: true }), "whale");
  assert.equal(whaleReading({ found: true, totalUsd: "9000.00", complete: true }), "not-whale");
  assert.equal(whaleReading({ found: true, totalUsd: "10000.00", complete: true }), "not-whale");
  assert.equal(whaleReading({ found: true, totalUsd: "25000.50", complete: false }), "whale", "a floor above the line: more can only add");
  assert.equal(whaleReading({ found: true, totalUsd: "9000.00", complete: false }), "not-measured", "a floor at or under the line decides nothing");
  assert.equal(whaleReading({ found: true, totalUsd: "9000.00", complete: null }), "not-measured");
  assert.equal(whaleReading({ found: false, totalUsd: null, complete: null }), "not-measured");
  assert.equal(whaleReading({ found: true, totalUsd: null, complete: null }), "not-measured");
  assert.equal(whaleReading(null), "not-measured", "a wallet that was never looked up");
  assert.equal(whaleReading(undefined), "not-measured");

  // the rule by share of supply is gone, with everything that went by it
  for (const gone of ["WHALE_SHARE_BPS", "whalesOf", "whaleRuleFitsTop"]) assert.equal(gone in sdk, false, `${gone} is no longer exported`);
  const code = fs.readFileSync(path.resolve(here, "../src/labels.ts"), "utf8");
  assert.equal(/WHALE_SHARE_BPS|whalesOf|whaleRuleFitsTop/.test(code), false);
});

test("labelled holders: any rank, an owner's accounts added up, the curve and burn addresses left out, capped", () => {
  const mint = Keypair.generate().publicKey;
  const [kol, kolSmall, plain, kolEmpty] = [pk(), pk(), pk(), pk()];
  const curve = bondingCurvePda(mint).toBase58();
  const rows: [string, bigint][] = [
    [plain, 9_000n],
    [kol, 40n],
    [kol, 60n], // two accounts of one wallet
    [kolSmall, 1n], // far below the 100 largest: still listed
    [kolEmpty, 0n], // holds nothing: not listed
    [curve, 5_000n], // labelled or not, the curve is not a holder
  ];
  const labelled = new Set([kol, kolSmall, kolEmpty, curve, pk()]);
  const out = labelledHolders(rows, labelled, scanExcludedOwners(mint));
  assert.deepEqual(out, { total: 2, holders: [{ wallet: kol, tokens: 100n }, { wallet: kolSmall, tokens: 1n }] });
  // the same rows, the same sums as the snapshot's own list
  assert.equal(holdersTop(rows, scanExcludedOwners(mint)).top.find((t) => t.wallet === kol)!.tokens, 100n);
  // no label, no work and no row
  assert.deepEqual(labelledHolders(rows, new Set(), scanExcludedOwners(mint)), { total: 0, holders: [] });
  // ties by address, and the cap says how many there were
  const many = Array.from({ length: SCAN_LABELLED_MAX + 7 }, () => pk());
  const capped = labelledHolders(many.map((w) => [w, "5"] as const), new Set(many));
  assert.equal(capped.total, SCAN_LABELLED_MAX + 7);
  assert.equal(capped.holders.length, SCAN_LABELLED_MAX);
  assert.deepEqual(capped.holders.map((h) => h.wallet), [...many].sort((a, b) => (a < b ? -1 : 1)).slice(0, SCAN_LABELLED_MAX));
  assert.equal(labelledHolders(many.map((w) => [w, 5n] as const), new Set(many), [], 3).holders.length, 3);
});

test("a label row: a 32-byte base58 address, a known kind, a plain one-line name, an https source", () => {
  const address = pk();
  assert.equal(isWalletAddress(address), true);
  assert.equal(isWalletAddress(BINANCE), true);
  // a leading "1" is a zero byte in front: 33 bytes, or the same key written a second way
  for (const bad of ["", "abc", `1${address}`, address.replace(/.$/, "0"), address.replace(/.$/, "l"), ` ${address}`, "toly.sol", 5, null, undefined, {}]) {
    assert.equal(isWalletAddress(bad), false, `${String(bad)} is not an address`);
  }
  // 64 bytes of base58 (a signature, a private key) is not an address
  assert.equal(isWalletAddress("5".repeat(88)), false);

  for (const ok of ["Test label one", "a", "x".repeat(LABEL_NAME_MAX), "Señor Ñandú", "名前", "A.B-C_D (team)"]) assert.equal(labelNameProblem(ok), null, ok);
  for (const [bad, why] of [
    ["", /empty/], ["   ", /empty/], [" a", /space/], ["a ", /space/], ["x".repeat(LABEL_NAME_MAX + 1), /longer/], ["a\nb", /control/], ["a\u0000b", /control/], ["a‮b", /control/], ["a​b", /control/],
    ["<b>a</b>", /angle/], ["see https://example.test", /link/], ["www.example.test", /link/], [5, /not text/], [null, /not text/],
  ] as const) {
    assert.match(labelNameProblem(bad) ?? "", why, `name ${JSON.stringify(bad)}`);
  }
  assert.equal((labelNameProblem("secret-looking-name\u0000") ?? "").includes("secret-looking-name"), false, "a reason never repeats the name");

  for (const ok of ["https://example.test/one", "https://x.example.test/a?b=c#d", SOURCE]) assert.equal(labelSourceUrlProblem(ok), null, ok);
  for (const bad of ["http://example.test/one", "example.test/one", "", "https://", "ftp://example.test", "HTTPS://example.test", " https://example.test", "https://example.test/a b", "javascript:alert(1)", "https://user:pw@example.test/", "https://localhost/x", "https://example./x", `https://example.test/${"a".repeat(300)}`, 5, null]) {
    assert.notEqual(labelSourceUrlProblem(bad), null, `source ${JSON.stringify(bad)} is refused`);
  }
  assert.equal((labelSourceUrlProblem("https://user:hunter2@example.test/") ?? "").includes("hunter2"), false, "a reason never repeats the link");

  const row = { address, kind: "kol", displayName: "Test label one", sourceUrl: "https://example.test/one", sourceKind: "self" };
  assert.deepEqual(labelRowProblems(row), []);
  assert.deepEqual(labelRowProblems({ ...row, kind: "trader", sourceKind: "list" }), []);
  assert.deepEqual(labelRowProblems({ ...row, sourceKind: "provider" }), []);
  // a file never writes a provider label
  assert.match(labelRowProblems({ ...row, sourceKind: "provider" }, ["self", "list"]).join(), /source kind is not one of self, list/);
  for (const kind of ["whale", "KOL", "dev", "", undefined]) assert.match(labelRowProblems({ ...row, kind }).join(), /kind is not one of kol, trader/, `kind ${String(kind)}`);
  // every reason at once
  assert.equal(labelRowProblems({ address: "x", kind: "whale", displayName: "", sourceUrl: "http://x", sourceKind: "guess" }).length, 5);
  assert.equal(labelRowProblems({}).length, 5);
});

test("the module makes no request, names no endpoint and reads no setting", () => {
  assert.equal(HELIUS_IDENTITY_ADDED_BY, "helius-identity");
  const code = fs.readFileSync(path.resolve(here, "../src/labels.ts"), "utf8");
  for (const banned of [/\bfetch\s*\(/, /XMLHttpRequest/, /node:https?/, /process\.env/, /[?&]api-key/i, /https?:\/\//, /helius\.(xyz|dev)/, /kolscan/i]) assert.equal(banned.test(code), false, `labels.ts must not hold ${banned}`);
});

test("the documented single answer is read as it is printed, and the KOL category is the documented text", () => {
  assert.deepEqual(parseHeliusIdentity(DOC_SINGLE, BINANCE), DOC_SINGLE);
  assert.deepEqual(parseHeliusIdentity(JSON.parse(JSON.stringify(DOC_SINGLE)), BINANCE), DOC_SINGLE);
  // the one optional field of the schema
  const withDomains = { ...KOL_SINGLE, domainNames: ["toly.sol", "kash.superteam"] };
  assert.deepEqual(parseHeliusIdentity(withDomains, TOLY), withDomains);
  assert.deepEqual(parseHeliusIdentity({ ...DOC_SINGLE, tags: [] }, BINANCE).tags, []);

  assert.equal(HELIUS_KOL_CATEGORY, "Key Opinion Leader");
  assert.equal(heliusIdentityIsKol(parseHeliusIdentity(KOL_SINGLE, TOLY)), true);
  assert.equal(heliusIdentityIsKol(parseHeliusIdentity(DOC_SINGLE, BINANCE)), false);
  assert.equal(heliusIdentityIsKol({ category: "Other", tags: ["Centralized Exchange", "Key Opinion Leader"] }), true, "the tag alone counts");
  assert.equal(heliusIdentityIsKol({ category: "Key Opinion Leader", tags: [] }), true, "the category alone counts");
  for (const near of ["key opinion leader", "Key Opinion Leaders", "KOL", "Key Opinion Leader ", "Trading Firm", "Market Maker", ""]) {
    assert.equal(heliusIdentityIsKol({ category: near, tags: [near] }), false, `"${near}" is not the documented text`);
  }

  assert.deepEqual(heliusKolLabel(parseHeliusIdentity(KOL_SINGLE, TOLY), SOURCE), {
    label: { address: TOLY, kind: "kol", displayName: "toly", sourceUrl: SOURCE, sourceKind: "provider" },
    problem: null,
  });
  assert.deepEqual(heliusKolLabel(parseHeliusIdentity(DOC_SINGLE, BINANCE), SOURCE), { label: null, problem: null }, "an exchange gets no label");
  // a name that fails the rules every display name passes makes no label, and the reason does not repeat it
  const odd = heliusKolLabel({ ...KOL_SINGLE, name: "visit https://example.test now" }, SOURCE);
  assert.equal(odd.label, null);
  assert.match(odd.problem ?? "", /link/);
  assert.equal(heliusKolLabel({ ...KOL_SINGLE, name: "" }, SOURCE).label, null);
  assert.equal(heliusKolLabel(KOL_SINGLE, "http://docs.example.test/identity").label, null, "a source that is not https makes no label");
});

test("an answer of any other shape is refused, and the refusal never repeats what the answer said", () => {
  const refused: [string, unknown, string?][] = [
    ["the 404 body", DOC_404],
    ["the 401 body", DOC_401],
    ["a batch entry with its domain marker", DOC_BATCH_DOMAIN, TOLY],
    ["an unresolved batch entry", DOC_BATCH_UNRESOLVED],
    ["a list", [DOC_SINGLE]],
    ["null", null],
    ["text", JSON.stringify(DOC_SINGLE)],
    ["a number", 200],
    ["an empty object", {}],
    ["no address", { ...DOC_SINGLE, address: undefined }],
    ["no type", (({ type: _t, ...rest }) => rest)(DOC_SINGLE)],
    ["no name", (({ name: _n, ...rest }) => rest)(DOC_SINGLE)],
    ["no category", (({ category: _c, ...rest }) => rest)(DOC_SINGLE)],
    ["no tags", (({ tags: _g, ...rest }) => rest)(DOC_SINGLE)],
    ["a null address", { ...DOC_SINGLE, address: null }],
    ["an address that is not one", { ...DOC_SINGLE, address: "toly.sol" }],
    ["another address than the one asked", { ...DOC_SINGLE, address: TOLY }],
    ["a name that is a number", { ...DOC_SINGLE, name: 7 }],
    ["a name that is an object", { ...DOC_SINGLE, name: { text: "Binance 1" } }],
    ["a category that is a list", { ...DOC_SINGLE, category: ["Centralized Exchange"] }],
    ["an empty type", { ...DOC_SINGLE, type: "" }],
    ["tags that are text", { ...DOC_SINGLE, tags: "Centralized Exchange" }],
    ["a tag that is a number", { ...DOC_SINGLE, tags: ["Centralized Exchange", 5] }],
    ["a tag that is null", { ...DOC_SINGLE, tags: [null] }],
    ["domain names that are text", { ...DOC_SINGLE, domainNames: "toly.sol" }],
    ["a field the pages do not name", { ...DOC_SINGLE, verified: true }],
    ["an error beside the identity", { ...DOC_SINGLE, error: "RATE_LIMIT_EXCEEDED" }],
    ["a very long name", { ...DOC_SINGLE, name: "n".repeat(513) }],
    ["very many tags", { ...DOC_SINGLE, tags: Array.from({ length: 257 }, () => "t") }],
  ];
  for (const [what, body, asked] of refused) {
    assert.throws(() => parseHeliusIdentity(body, asked ?? BINANCE), HeliusIdentityShapeError, what);
  }
  // what an answer held is a stranger's text: it never reaches the error
  for (const body of [{ ...DOC_SINGLE, name: 7, leak: "LEAK-9f3a" }, { ...DOC_SINGLE, address: "LEAK-9f3a" }, { ...DOC_SINGLE, tags: ["ok", { deep: "LEAK-9f3a" }] }, { "LEAK-9f3a": 1 }, "LEAK-9f3a"]) {
    try {
      parseHeliusIdentity(body, BINANCE);
      assert.fail("it must be refused");
    } catch (e) {
      assert.ok(e instanceof HeliusIdentityShapeError);
      assert.equal(e.message.includes("LEAK-9f3a"), false);
      assert.match(e.message, /^the identity answer does not match the documented shape: /);
    }
  }
  // the object is not changed and nothing of it is kept beyond the documented fields
  const frozen = Object.freeze({ ...KOL_SINGLE, tags: Object.freeze([...KOL_SINGLE.tags]) });
  const read = parseHeliusIdentity(frozen, TOLY);
  assert.notEqual(read.tags, frozen.tags);
  assert.deepEqual(Object.keys(read), ["address", "type", "name", "category", "tags"]);
});

test("the documented batch answer: identities, a domain marker, an unresolved domain, and nothing that was not asked", () => {
  const asked = [BINANCE, "toly.sol", "nonexistent-xyz.sol"];
  assert.deepEqual(parseHeliusBatchIdentity([DOC_SINGLE, DOC_BATCH_DOMAIN, DOC_BATCH_UNRESOLVED], asked), [DOC_SINGLE, DOC_BATCH_DOMAIN, { address: null, inputDomain: "nonexistent-xyz.sol", unresolved: true }]);
  assert.deepEqual(parseHeliusBatchIdentity([], asked), []);
  for (const [what, body] of [
    ["an object", { identities: [DOC_SINGLE] }],
    ["the single answer", DOC_SINGLE],
    ["more entries than were asked for", [DOC_SINGLE, DOC_BATCH_DOMAIN, DOC_BATCH_UNRESOLVED, DOC_BATCH_UNRESOLVED]],
    ["an address that was not asked", [KOL_SINGLE]],
    ["an address answered twice", [DOC_SINGLE, DOC_SINGLE]],
    ["an entry that is a list", [[DOC_SINGLE]]],
    ["an unresolved entry with an address", [{ ...DOC_BATCH_UNRESOLVED, address: BINANCE }]],
    ["an unresolved entry that is not true", [{ ...DOC_BATCH_UNRESOLVED, unresolved: false }]],
    ["an unresolved entry with no domain", [{ address: null, type: "unknown", unresolved: true }]],
    ["an entry with an undocumented field", [{ ...DOC_SINGLE, score: 5 }]],
    ["an entry with no name", [{ ...DOC_SINGLE, name: undefined }]],
  ] as const) {
    assert.throws(() => parseHeliusBatchIdentity(body, asked), HeliusIdentityShapeError, what);
  }
  assert.throws(() => parseHeliusBatchIdentity(Array.from({ length: 101 }, () => DOC_BATCH_UNRESOLVED), Array.from({ length: 200 }, () => "x.sol")), HeliusIdentityShapeError, "more than the documented 100");
});

// ---- the funding lookup ------------------------------------------------------------------------
/** "Response format" of the guide page, as printed (its funder has no name and no category). */
const DOC_FUNDING = {
  funder: "26MAyPNpK4At8LgRECMMbgiKQuJyg3oACtw1Q9FRyuba",
  funderName: null,
  funderType: null,
  mint: "So11111111111111111111111111111111111111111",
  symbol: "SOL",
  amount: 0.09811972,
  amountRaw: "98119720",
  decimals: 9,
  date: "2022-01-19T20:46:34.000Z",
  signature: "5WX9C5kCQNULGGrSHJBR1WDFyetVyekbUpe1KQ45p3zEBe6jVgSsJuMqLWijjTDcnaAK2518ZriktRMCNycnsNAG",
  timestamp: 1642625194,
  slot: 116984883,
  explorerUrl: "https://orbmarkets.io/tx/5WX9C5kCQNULGGrSHJBR1WDFyetVyekbUpe1KQ45p3zEBe6jVgSsJuMqLWijjTDcnaAK2518ZriktRMCNycnsNAG?tab=summary",
};
/** The example values of the API reference's schema: a named funder, and the other spelling of the SOL mint. */
const DOC_FUNDING_NAMED = {
  ...DOC_FUNDING,
  funder: "2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S",
  funderName: "Coinbase 2",
  funderType: "exchange",
  mint: "So11111111111111111111111111111111111111112",
  amount: 0.05,
  amountRaw: "50000000",
  timestamp: 1704067200,
  date: "2024-01-01T00:00:00.000Z",
  slot: 250000000,
};
/** The documented 404 body. */
const DOC_FUNDING_404 = { error: "No funding transaction found", code: 404 };

test("the documented funding answer is read as it is printed: the funder, its name and category, the slot and the signature", () => {
  const plain = parseHeliusFundedBy(DOC_FUNDING);
  assert.deepEqual(plain, { funder: DOC_FUNDING.funder, funderName: null, funderType: null, slot: 116984883, signature: DOC_FUNDING.signature, timestamp: 1642625194, amountRaw: "98119720" });
  assert.deepEqual(parseHeliusFundedBy(JSON.parse(JSON.stringify(DOC_FUNDING))), plain);
  const named = parseHeliusFundedBy(DOC_FUNDING_NAMED);
  assert.deepEqual([named.funder, named.funderName, named.funderType, named.slot], [DOC_FUNDING_NAMED.funder, "Coinbase 2", "exchange", 250000000]);
  // the two fields the schema does not require may be left out: then the provider gave none
  const { funderName: _n, funderType: _t, ...bare } = DOC_FUNDING;
  assert.deepEqual(parseHeliusFundedBy(bare), plain);
  // the pages spell the SOL mint two ways and name the categories two ways: neither is built on
  assert.equal(parseHeliusFundedBy({ ...DOC_FUNDING, mint: "anything the provider writes" }).funder, DOC_FUNDING.funder);
  assert.equal(parseHeliusFundedBy({ ...DOC_FUNDING, funderType: "Centralized Exchange" }).funderType, "Centralized Exchange");

  // the row it makes
  assert.deepEqual(heliusFundingRow(plain), { row: { funder: DOC_FUNDING.funder, funderName: null, funderType: null, funderWordsHeld: false, fundedSlot: 116984883, fundedSignature: DOC_FUNDING.signature }, problem: null });
  assert.deepEqual(heliusFundingRow(named), { row: { funder: DOC_FUNDING_NAMED.funder, funderName: "Coinbase 2", funderType: "exchange", funderWordsHeld: false, fundedSlot: 250000000, fundedSignature: DOC_FUNDING.signature }, problem: null });
  // A name or category that fails the rules every printed name passes is left out of the row, and the row SAYS so
  // (never a row with the text silently dropped: that would read as "the provider has no entry for the funder").
  // The row is made all the same, so the wallet is not asked about again; the reason does not repeat the text.
  for (const [field, text, rule] of [
    ["funderName", "visit https://example.test now", /funder name: .*link/],
    ["funderName", "", /funder name: .*empty/],
    ["funderName", "<b>x</b>", /funder name: .*angle/],
    ["funderType", " exchange", /funder type: .*space/],
    ["funderType", "x".repeat(65), /funder type: .*longer/],
    ["funderType", "a\u200Bb", /funder type: .*invisible/],
  ] as const) {
    const made = heliusFundingRow({ ...named, [field]: text });
    const other = field === "funderName" ? "funderType" : "funderName";
    assert.deepEqual(made.row, { funder: DOC_FUNDING_NAMED.funder, funderName: "Coinbase 2", funderType: "exchange", fundedSlot: 250000000, fundedSignature: DOC_FUNDING.signature, [field]: null, funderWordsHeld: true }, `${field} ${JSON.stringify(text)}`);
    assert.equal(made.row[other], named[other], "the word that passes is kept");
    assert.match(made.problem ?? "", rule);
    if (text.length > 3) assert.ok(!made.problem!.includes(text));
    assert.ok(!JSON.stringify(made.row).includes(text) || text.length === 0, "the text is in no field of the row");
  }
  // both fail: both are left out, both rules are named, and the funder is still marked as one the provider names
  const both = heliusFundingRow({ ...named, funderName: "see https://example.test", funderType: "" });
  assert.deepEqual([both.row.funderName, both.row.funderType, both.row.funderWordsHeld], [null, null, true]);
  assert.match(both.problem ?? "", /funder name: .*; the funder type: /);
});

test("a funding answer of any other shape is refused, and the refusal never repeats what the answer said", () => {
  const without = (key: keyof typeof DOC_FUNDING) => Object.fromEntries(Object.entries(DOC_FUNDING).filter(([k]) => k !== key));
  const refused: [string, unknown][] = [
    ["the 404 body", DOC_FUNDING_404],
    ["the 401 body", DOC_401],
    ["an identity answer", DOC_SINGLE],
    ["a list", [DOC_FUNDING]],
    ["null", null],
    ["text", JSON.stringify(DOC_FUNDING)],
    ["an empty object", {}],
    ...(["funder", "mint", "symbol", "amount", "amountRaw", "decimals", "signature", "timestamp", "date", "slot", "explorerUrl"] as const).map((k): [string, unknown] => [`no ${k}`, without(k)]),
    ["a field the pages do not name", { ...DOC_FUNDING, ultimateFunder: DOC_FUNDING.funder }],
    ["a funder that is not an address", { ...DOC_FUNDING, funder: "not-an-address" }],
    ["a funder that is a domain name", { ...DOC_FUNDING, funder: "toly.sol" }],
    ["a funder of null", { ...DOC_FUNDING, funder: null }],
    ["a name that is a number", { ...DOC_FUNDING, funderName: 7 }],
    ["a category that is a list", { ...DOC_FUNDING, funderType: ["exchange"] }],
    ["a name longer than any name", { ...DOC_FUNDING, funderName: "n".repeat(513) }],
    ["a slot as text", { ...DOC_FUNDING, slot: "116984883" }],
    ["a slot below zero", { ...DOC_FUNDING, slot: -1 }],
    ["a slot that is not whole", { ...DOC_FUNDING, slot: 1.5 }],
    ["a slot past what a number holds", { ...DOC_FUNDING, slot: 2 ** 60 }],
    ["a time as text", { ...DOC_FUNDING, timestamp: "1642625194" }],
    ["an amount as text", { ...DOC_FUNDING, amount: "0.09" }],
    ["an amount below zero", { ...DOC_FUNDING, amount: -1 }],
    ["a raw amount as a number", { ...DOC_FUNDING, amountRaw: 98119720 }],
    ["a raw amount that is not digits", { ...DOC_FUNDING, amountRaw: "98119720.5" }],
    ["decimals as text", { ...DOC_FUNDING, decimals: "9" }],
    ["a signature that is too short", { ...DOC_FUNDING, signature: "5WX9C5kCQNULGG" }],
    ["a signature with a character base58 does not have", { ...DOC_FUNDING, signature: `${DOC_FUNDING.signature.slice(0, -1)}0` }],
    ["a signature that is a link", { ...DOC_FUNDING, signature: DOC_FUNDING.explorerUrl }],
  ];
  for (const [what, body] of refused) {
    assert.throws(() => parseHeliusFundedBy(body), (e: unknown) => e instanceof HeliusWalletShapeError && /^the funding answer does not match the documented shape: /.test(e.message), what);
  }
  // nothing of the answer ends up in the error
  const secretish = "Zx9-marker-text-that-must-not-leak";
  for (const body of [{ ...DOC_FUNDING, funder: secretish }, { ...DOC_FUNDING, [secretish]: 1 }, { ...DOC_FUNDING, signature: secretish }, { ...DOC_FUNDING, slot: secretish }]) {
    try {
      parseHeliusFundedBy(body);
      assert.fail("it must throw");
    } catch (e) {
      assert.ok(e instanceof HeliusWalletShapeError);
      assert.ok(!e.message.includes(secretish) && !String(e.stack).includes(secretish));
    }
  }
});

// ---- the balances lookup -----------------------------------------------------------------------
/** "Response format" of the guide page, as printed: SOL and one token, both valued, and a further page. */
const DOC_BALANCES = {
  balances: [
    { mint: "So11111111111111111111111111111111111111111", symbol: "SOL", name: "Solana", balance: 1.5, decimals: 9, pricePerToken: 145.32, usdValue: 217.98, logoUri: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png", tokenProgram: "spl-token" },
    { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin", balance: 1000.5, decimals: 6, pricePerToken: 1.0, usdValue: 1000.5, logoUri: "https://example.com/usdc-logo.png", tokenProgram: "spl-token" },
  ],
  nfts: [{ mint: "7Xq8wXyXVqfBPPqVJjPDwG9zN5wCVxBYZ6z7vPYBzr6F", name: "Degen Ape #1234", imageUri: "https://example.com/nft.png", collectionName: "Degen Ape Academy", collectionAddress: "DegN1dXmU2uYa4n7U9qTh7YNYpK4u8L9qXx7XqYqJfGH", compressed: false }],
  totalUsdValue: 1218.48,
  pagination: { page: 1, limit: 100, hasMore: true },
};
const entry = (usdValue: number | null | undefined, more: Record<string, unknown> = {}) => ({ mint: pk(), balance: 5, decimals: 6, tokenProgram: "spl-token", ...(usdValue === undefined ? {} : { usdValue, pricePerToken: usdValue === null ? null : 1 }), ...more });
const balances = (entries: unknown[], hasMore: boolean, page = 1) => ({ balances: entries, totalUsdValue: 0, pagination: { page, limit: 100, hasMore } });

test("the documented balances answer: the sum of the entries' values, SOL included, and whether a further page may hold more", () => {
  const page = parseHeliusBalancesPage(DOC_BALANCES);
  assert.deepEqual({ ...page, usd: page.usd.toFixed(2) }, { page: 1, hasMore: true, entries: 2, valued: 2, usd: "1218.48", lastEntryValued: true });
  // the documented page figure is the sum of the documented entries, SOL's among them: 217.98 + 1000.5
  assert.equal(page.usd.toFixed(2), DOC_BALANCES.totalUsdValue.toFixed(2));
  assert.equal(HELIUS_BALANCES_PAGE_MAX, 100);
  assert.deepEqual(parseHeliusBalancesPage(JSON.parse(JSON.stringify(DOC_BALANCES)), 1), page);
  // nothing of an entry is kept: no mint, no amount, no name
  assert.deepEqual(Object.keys(page).sort(), ["entries", "hasMore", "lastEntryValued", "page", "usd", "valued"]);

  // the page as printed says more pages exist and ends in a valued entry: its sum is a floor, not the wallet's figure
  assert.deepEqual(walletValue([page]), { totalUsd: "1218.48", complete: false });
  // no further page: the sum is the whole wallet's
  assert.deepEqual(walletValue([parseHeliusBalancesPage({ ...DOC_BALANCES, pagination: { page: 1, limit: 100, hasMore: false } })]), { totalUsd: "1218.48", complete: true });
  // valued entries come first, so a page that ends in an entry with no value has them all, whatever follows
  const mixed = parseHeliusBalancesPage(balances([entry(20_000.25), entry(3.1), entry(null), entry(undefined)], true));
  assert.deepEqual([mixed.entries, mixed.valued, mixed.lastEntryValued], [4, 2, false]);
  assert.deepEqual(walletValue([mixed]), { totalUsd: "20003.35", complete: true });
  // a holding the provider does not value adds nothing; a wallet of only such holdings is valued at 0.00, complete
  assert.deepEqual(walletValue([parseHeliusBalancesPage(balances([entry(null), entry(null)], true))]), { totalUsd: "0.00", complete: true });
  // an empty wallet as the schema allows it: no entries
  assert.deepEqual(walletValue([parseHeliusBalancesPage(balances([], false))]), { totalUsd: "0.00", complete: true });
  // optional fields may be null or left out; token-2022 is the other documented program
  const sparse = parseHeliusBalancesPage(balances([entry(12.5, { symbol: null, name: null, logoUri: null, tokenProgram: "token-2022" }), { mint: pk(), balance: 0, decimals: 0, tokenProgram: "spl-token" }], false));
  assert.deepEqual([sparse.valued, sparse.usd, sparse.lastEntryValued], [1, 12.5, false]);
  // 100 cents summed do not drift
  assert.equal(walletValue([parseHeliusBalancesPage(balances(Array.from({ length: 100 }, () => entry(0.1)), false))]).totalUsd, "10.00");
  assert.equal(isWhale(walletValue([mixed]).totalUsd), true);
  // Rounding never moves a sum across the whale line: above it by less than half a cent is stored as the first
  // cent above it, and a sum at or under the line rounds as any other.
  const sum = (usd: number) => walletValue([{ page: 1, hasMore: false, entries: 1, valued: 1, usd, lastEntryValued: true }]).totalUsd;
  assert.deepEqual([sum(10_000.004), sum(10_000.0049), sum(10_000.006)], ["10000.01", "10000.01", "10000.01"]);
  assert.deepEqual([sum(10_000), sum(9_999.996), sum(9_999.994), sum(10_000.02)], ["10000.00", "10000.00", "9999.99", "10000.02"]);
  assert.equal(isWhale(sum(10_000.004)), true);
  assert.equal(isWhale(sum(9_999.996)), false);
  // text or null, of any length: none of the three is kept, and the body cap is the bound
  const longLogo = parseHeliusBalancesPage(balances([{ ...entry(5), logoUri: `data:image/png;base64,${"A".repeat(20_000)}`, name: "n".repeat(5_000), symbol: "s".repeat(5_000) }], false));
  assert.deepEqual([longLogo.entries, longLogo.valued, longLogo.usd], [1, 1, 5]);
  assert.throws(() => parseHeliusBalancesPage(balances([{ ...entry(5), logoUri: 7 }], false)), /"logoUri" is not text or null/);

  // several pages, as the guide's own loop reads them: 1, 2, ... in order
  const p1 = parseHeliusBalancesPage(balances([entry(9_000), entry(600)], true));
  const p2 = parseHeliusBalancesPage(balances([entry(500), entry(null)], true, 2), 2);
  assert.deepEqual(walletValue([p1]), { totalUsd: "9600.00", complete: false });
  assert.deepEqual(walletValue([p1, p2]), { totalUsd: "10100.00", complete: true });
  assert.throws(() => walletValue([]), /no page/);
  assert.throws(() => walletValue([p2]), /in order/);
  assert.throws(() => walletValue([p1, p1]), /in order/);
  assert.throws(() => walletValue([{ ...p1, hasMore: false }, p2]), /said it was the last/);
});

test("a balances answer of any other shape is refused, and the refusal never repeats what the answer said", () => {
  const ok = balances([entry(1)], false);
  const refused: [string, unknown, number?][] = [
    ["the 401 body", DOC_401],
    ["a funding answer", DOC_FUNDING],
    ["a list", [DOC_BALANCES]],
    ["null", null],
    ["text", JSON.stringify(DOC_BALANCES)],
    ["an empty object", {}],
    ["no balances", { totalUsdValue: 0, pagination: ok.pagination }],
    ["no totalUsdValue", { balances: [], pagination: ok.pagination }],
    ["no pagination", { balances: [], totalUsdValue: 0 }],
    ["a field the pages do not name", { ...ok, totalPortfolioUsd: 5 }],
    ["balances that is not a list", { ...ok, balances: {} }],
    ["nfts that is not a list", { ...ok, nfts: {} }],
    ["a total as text", { ...ok, totalUsdValue: "0" }],
    ["a total below zero", { ...ok, totalUsdValue: -1 }],
    ["a total that is not finite", { ...ok, totalUsdValue: Number.POSITIVE_INFINITY }],
    ["pagination that is a list", { ...ok, pagination: [] }],
    ["pagination with a field the pages do not name", { ...ok, pagination: { ...ok.pagination, nextCursor: "x" } }],
    ["no hasMore", { ...ok, pagination: { page: 1, limit: 100 } }],
    ["hasMore as text", { ...ok, pagination: { page: 1, limit: 100, hasMore: "false" } }],
    ["a page number of 0", { ...ok, pagination: { page: 0, limit: 100, hasMore: false } }, 0],
    ["a limit above the documented ceiling", { ...ok, pagination: { page: 1, limit: 101, hasMore: false } }],
    ["another page than the one asked for", balances([entry(1)], false, 2)],
    ["page 1 when page 2 was asked for", ok, 2],
    ["more entries than a page can hold", balances(Array.from({ length: 102 }, () => entry(1)), false)],
    ["an entry that is not an object", balances(["SOL"], false)],
    ["an entry with a field the pages do not name", balances([entry(1, { amountRaw: "5" })], false)],
    ["an entry with no mint", balances([{ balance: 1, decimals: 6, tokenProgram: "spl-token" }], false)],
    ["an entry with no balance", balances([{ mint: pk(), decimals: 6, tokenProgram: "spl-token" }], false)],
    ["an entry with no decimals", balances([{ mint: pk(), balance: 1, tokenProgram: "spl-token" }], false)],
    ["an entry with no tokenProgram", balances([{ mint: pk(), balance: 1, decimals: 6 }], false)],
    ["an entry with another tokenProgram", balances([entry(1, { tokenProgram: "native" })], false)],
    ["a balance as text", balances([entry(1, { balance: "5" })], false)],
    ["a balance below zero", balances([entry(1, { balance: -5 })], false)],
    ["a value as text", balances([entry(1, { usdValue: "1.00" })], false)],
    ["a value below zero", balances([entry(1, { usdValue: -0.01 })], false)],
    ["a value that is not finite", balances([entry(1, { usdValue: Number.NaN })], false)],
    ["a value beyond any holding", balances([entry(1, { usdValue: 1e13 })], false)],
    ["values that add up beyond any holding", balances([entry(9e11), entry(9e11)], false)],
    ["a price as text", balances([entry(1, { pricePerToken: "1" })], false)],
    ["a symbol that is a number", balances([entry(1, { symbol: 7 })], false)],
  ];
  for (const [what, body, asked] of refused) {
    assert.throws(() => parseHeliusBalancesPage(body, asked ?? 1), (e: unknown) => e instanceof HeliusWalletShapeError && /^the balances answer does not match the documented shape: /.test(e.message), what);
  }
  const secretish = "Zx9-marker-text-that-must-not-leak";
  for (const body of [{ ...ok, [secretish]: 1 }, balances([entry(1, { mint: secretish })], false), balances([entry(1, { [secretish]: 1 })], false), balances([entry(1, { tokenProgram: secretish })], false)]) {
    try {
      parseHeliusBalancesPage(body);
      assert.fail("it must throw");
    } catch (e) {
      assert.ok(e instanceof HeliusWalletShapeError);
      assert.ok(!e.message.includes(secretish) && !String(e.stack).includes(secretish));
    }
  }
});
