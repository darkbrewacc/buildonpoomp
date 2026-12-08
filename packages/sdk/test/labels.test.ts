// The scanner's labelled wallets (docs/SCANNER.md): the whale rule, labelled
// holders, the rules a label row passes, and the provider's identity answer.
// The identity answers below are the example responses of the provider's own
// public pages (read on 2026-12-08), copied as they are printed there. No
// network is used: nothing here, and nothing in src/labels.ts, can make a request.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";
import {
  HELIUS_IDENTITY_ADDED_BY,
  HELIUS_KOL_CATEGORY,
  HeliusIdentityShapeError,
  LABEL_NAME_MAX,
  SCAN_LABELLED_MAX,
  WHALE_SHARE_BPS,
  bondingCurvePda,
  heliusIdentityIsKol,
  heliusKolLabel,
  holdersTop,
  isWalletAddress,
  isWhale,
  labelNameProblem,
  labelRowProblems,
  labelSourceUrlProblem,
  labelledHolders,
  parseHeliusBatchIdentity,
  parseHeliusIdentity,
  scanExcludedOwners,
  whaleRuleFitsTop,
  whalesOf,
} from "../src/index.js";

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

test("the whale rule: at least WHALE_SHARE_BPS of supply, exact, and one constant", () => {
  assert.equal(WHALE_SHARE_BPS, 100, "1% of supply; the threshold is the owner's to confirm");
  const supply = 1_000_000_000_000_000n;
  assert.equal(isWhale(supply / 100n, supply), true, "exactly 1% is a whale");
  assert.equal(isWhale(supply / 100n - 1n, supply), false, "one base unit under is not");
  assert.equal(isWhale("10000000000000", supply.toString()), true, "decimal strings, as the database gives them");
  assert.equal(isWhale(0n, supply), false);
  assert.equal(isWhale(5n, 0n), false, "a supply of zero has no whale");
  // no rounding at the edge of a u64, where a floating point share would be wrong
  const U64 = 18_446_744_073_709_551_615n;
  assert.equal(isWhale(184_467_440_737_095_517n, U64), true);
  assert.equal(isWhale(184_467_440_737_095_516n, U64), false);
  // another share
  assert.equal(isWhale(50n, 10_000n, 50), true);
  assert.equal(isWhale(49n, 10_000n, 50), false);
  for (const bad of [0, -1, 1.5, 10_001, Number.NaN]) assert.throws(() => isWhale(1n, 1n, bad), /basis points/);

  const top = [{ wallet: "a", amount: "500" }, { wallet: "b", amount: "100" }, { wallet: "c", amount: "99" }];
  assert.deepEqual(whalesOf(top, 10_000n).map((w) => w.wallet), ["a", "b"]);
  assert.deepEqual(whalesOf(top, 0n), []);
  // the snapshot's 100 largest hold every wallet with 1% or more; with a lower share they may not
  assert.equal(whaleRuleFitsTop(), true);
  assert.equal(whaleRuleFitsTop(100, 100), true);
  assert.equal(whaleRuleFitsTop(99, 100), false);
  assert.equal(whaleRuleFitsTop(50, 100), false);
  assert.equal(whaleRuleFitsTop(200, 50), true);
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
