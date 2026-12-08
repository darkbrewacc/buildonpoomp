// The scanner's figures that compare wallets with each other (src/signals.ts):
// pure functions over rows. Every row here is made up for the test, with short
// made-up addresses; nothing is read from a chain and no network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LABEL_LINK_KINDS,
  blockRuns,
  funderGroups,
  funderIsNamed,
  heldByGroup,
  labelLinks,
  sharedFeePayers,
  soldShareBps,
  unexplainedHolders,
  type FunderRow,
  type LabelLinkWallet,
} from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const U64 = 18_446_744_073_709_551_615n;

/** A wallet row whose first buy was in the creation slot, at a position of the block. */
const first = (wallet: string, txIndex: number | null, signature: string | null = `sig${txIndex}`, tip: bigint | string | null = 0n, offset: number | null = 0) => ({
  wallet,
  firstBuySlotOffset: offset,
  firstBuySignature: signature,
  firstBuyTxIndex: txIndex,
  firstBuyTip: tip,
});

test("blockRuns: first buys at consecutive positions right after the creation transaction, two or more", () => {
  // creation at position 10; buys at 11, 12, 13, a gap, then 15
  const rows = [first("wC", 13, "s13", null), first("wA", 11, "s11", "250000"), first("wE", 15, "s15"), first("wB", 12, "s12", 0n)];
  assert.deepEqual(blockRuns(rows, 10), [
    {
      createdTxIndex: 10,
      positions: [
        { txIndex: 11, signature: "s11", wallets: ["wA"], tip: 250_000n },
        { txIndex: 12, signature: "s12", wallets: ["wB"], tip: 0n },
        { txIndex: 13, signature: "s13", wallets: ["wC"], tip: null },
      ],
      tipped: [11],
      tipUnmeasured: 1,
    },
  ]);
  // one transaction after the creation is not a run; nor are buys that do not start right after it
  assert.deepEqual(blockRuns([first("wA", 11)], 10), []);
  assert.deepEqual(blockRuns([first("wA", 12), first("wB", 13), first("wC", 14)], 10), [], "position 11 is somebody else's transaction");
  assert.deepEqual(blockRuns([], 10), []);
  // several wallets that bought in one transaction are one position, by address; with the next position they make a run
  const shared = blockRuns([first("wZ", 1, "one"), first("wA", 1, "one"), first("wM", 2, "two", 5n)], 0);
  assert.deepEqual(shared[0]!.positions.map((p) => [p.txIndex, p.wallets]), [[1, ["wA", "wZ"]], [2, ["wM"]]]);
  assert.deepEqual([shared[0]!.tipped, shared[0]!.tipUnmeasured], [[2], 0]);
  assert.deepEqual(blockRuns([first("wZ", 1, "one"), first("wA", 1, "one")], 0), [], "two wallets in one transaction are one position, not a run");
  // a buy inside the creation transaction itself is not a position after it
  assert.deepEqual(blockRuns([first("dev", 10, "create"), first("wA", 11)], 10), []);
  assert.deepEqual(blockRuns([first("dev", 10, "create"), first("wA", 11), first("wB", 12)], 10)[0]!.positions.map((p) => p.txIndex), [11, 12]);
  // only first buys of the creation slot count; a later slot has positions of another block
  assert.deepEqual(blockRuns([first("wA", 11), first("wB", 12, "s12", 0n, 1)], 10), []);
  assert.deepEqual(blockRuns([first("wA", 11), first("wB", 12, "s12", 0n, null)], 10), []);
  // not measured is not a position: a row with no position, and a creation with none, give nothing (never a guess)
  assert.deepEqual(blockRuns([first("wA", 11), first("wB", null, "s?"), first("wC", 13)], 10), []);
  assert.deepEqual(blockRuns([first("wA", 11), first("wB", 12)], null), []);
  for (const bad of [-1, 1.5, Number.NaN]) assert.deepEqual(blockRuns([first("wA", 11), first("wB", 12)], bad), []);
  assert.deepEqual(blockRuns([first("wA", 11), first("wB", 12, null)], 10), [], "a first buy with no signature cannot be shown");
  // creation at position 0, and a long run is reported whole (no length is cut or judged here)
  const long = blockRuns(Array.from({ length: 7 }, (_, i) => first(`w${i}`, i + 1, `s${i + 1}`, i === 6 ? 1000n : 0n)), 0);
  assert.deepEqual([long[0]!.positions.length, long[0]!.tipped], [7, [7]]);
  // a tip as the decimal text a NUMERIC column gives back, up to a full u64
  assert.equal(blockRuns([first("wA", 1, "a", U64.toString()), first("wB", 2, "b")], 0)[0]!.positions[0]!.tip, U64);
});

const paid = (wallet: string, feePayer: string | null, signature: string | null = `sig-${wallet}`) => ({ wallet, firstBuySignature: signature, firstBuyFeePayer: feePayer });

test("sharedFeePayers: one address that paid the fee of the first buys of two or more other wallets", () => {
  const rows = [paid("wA", "P1"), paid("wB", "P1"), paid("wC", "wC"), paid("wD", "P2"), paid("wE", null), paid("wF", "P3"), paid("wG", "P3"), paid("wH", "P3")];
  const groups = sharedFeePayers(rows);
  assert.deepEqual(groups.map((g) => [g.feePayer, g.wallets.map((w) => w.wallet), g.signatures]), [
    ["P3", ["wF", "wG", "wH"], ["sig-wF", "sig-wG", "sig-wH"]],
    ["P1", ["wA", "wB"], ["sig-wA", "sig-wB"]],
  ]);
  assert.equal(groups[1]!.wallets[0], rows[0], "the caller's own rows come back");
  // a wallet that paid its own fee is in no group, even when it paid for another: one other wallet is not two
  assert.deepEqual(sharedFeePayers([paid("wA", "wA"), paid("wB", "wA")]), []);
  assert.deepEqual(sharedFeePayers([paid("wA", "wA"), paid("wB", "wA"), paid("wC", "wA")]).map((g) => [g.feePayer, g.wallets.map((w) => w.wallet)]), [["wA", ["wB", "wC"]]]);
  // wallets that bought in one transaction share its fee payer: one signature, said so by the count
  const one = sharedFeePayers([paid("wA", "P", "same"), paid("wB", "P", "same")]);
  assert.deepEqual([one[0]!.wallets.length, one[0]!.signatures], [2, ["same"]]);
  // not measured is left out, a wallet given twice counts once, ties go by the fee payer's address
  assert.deepEqual(sharedFeePayers([paid("wA", null), paid("wB", null)]), []);
  assert.deepEqual(sharedFeePayers([paid("wA", "P"), paid("wA", "P")]), []);
  assert.deepEqual(sharedFeePayers([paid("wA", "P", null), paid("wB", "P", null)]), []);
  assert.deepEqual(sharedFeePayers([paid("w1", "Pb"), paid("w2", "Pb"), paid("w3", "Pa"), paid("w4", "Pa")]).map((g) => g.feePayer), ["Pa", "Pb"]);
  assert.deepEqual(sharedFeePayers([]), []);
});

const funded = (address: string, funder: string, funderName: string | null = null, funderType: string | null = null, fundedSignature: string | null = `fund-${address}`): FunderRow => ({ address, funder, funderName, funderType, fundedSignature });

test("funderGroups: two or more wallets with the same first funder, named funders apart from unnamed ones", () => {
  const rows = [
    funded("wA", "F1"),
    funded("wB", "F1"),
    funded("wC", "X1", "Test exchange name", "Centralized Exchange"),
    funded("wD", "X1", "Test exchange name", "Centralized Exchange"),
    funded("wE", "X1", "Test exchange name", "Centralized Exchange"),
    funded("wF", "F2"), // alone with its funder
    funded("wG", "T1", null, "Trading App/Bot"), // a category and no name is still the provider naming it
    funded("wH", "T1", null, "Trading App/Bot"),
    funded("wI", "F3"),
    funded("wJ", "F3"),
    funded("wK", "F3"),
  ];
  const g = funderGroups(rows);
  assert.deepEqual(g.unnamed, [
    { funder: "F3", funderName: null, funderType: null, wallets: ["wI", "wJ", "wK"] },
    { funder: "F1", funderName: null, funderType: null, wallets: ["wA", "wB"] },
  ]);
  assert.deepEqual(g.named, [
    { funder: "X1", funderName: "Test exchange name", funderType: "Centralized Exchange", wallets: ["wC", "wD", "wE"] },
    { funder: "T1", funderName: null, funderType: "Trading App/Bot", wallets: ["wG", "wH"] },
  ]);
  assert.equal(funderIsNamed({ funderName: null, funderType: null }), false);
  assert.equal(funderIsNamed({ funderName: "n", funderType: null }), true);
  assert.equal(funderIsNamed({ funderName: null, funderType: "t" }), true);
  // a wallet given twice counts once; a wallet that is its own funder is left out; no rows, no groups
  assert.deepEqual(funderGroups([funded("wA", "F"), funded("wA", "F")]), { named: [], unnamed: [] });
  assert.deepEqual(funderGroups([funded("F", "F"), funded("wA", "F")]), { named: [], unnamed: [] });
  assert.deepEqual(funderGroups([]), { named: [], unnamed: [] });
  // wallets in any order come back by address, and the caller's rows are not changed
  const copy = structuredClone(rows);
  assert.deepEqual(funderGroups([...rows].reverse()), g);
  assert.deepEqual(rows, copy);
  // the provider's words are about the funder: a group is named when any of its rows carries them
  assert.deepEqual(funderGroups([funded("wA", "X"), funded("wB", "X", "Test name")]).named.map((x) => [x.funder, x.funderName, x.wallets]), [["X", "Test name", ["wA", "wB"]]]);
});

test("soldShareBps: the share of what a wallet bought that it sold, rounded down, and null with no buy on record", () => {
  assert.equal(soldShareBps(1000n, 0n), 0);
  assert.equal(soldShareBps(1000n, 250n), 2500);
  assert.equal(soldShareBps(1000n, 1000n), 10_000);
  assert.equal(soldShareBps(3n, 1n), 3333, "rounded down");
  assert.equal(soldShareBps(3n, 2n), 6666);
  assert.equal(soldShareBps("1000", "999"), 9990, "decimal strings, as the database gives them");
  assert.equal(soldShareBps(1000n, 1500n), 15_000, "it sold coins that were sent to it too: printed as it is");
  assert.equal(soldShareBps(0n, 0n), null);
  assert.equal(soldShareBps(0n, 500n), null, "no buy on record: there is no share to speak of");
  assert.equal(soldShareBps(U64 * 1000n, U64 * 999n), 9990, "sums of u64 amounts, exact");
  assert.equal(soldShareBps(10n, -1n), null);
});

test("heldByGroup: what a set of wallets held in a snapshot's list, and null when the list was not measured", () => {
  const early = [{ wallet: "wA", amount: "600" }, { wallet: "wB", amount: "300" }, { wallet: "wC", amount: "50" }];
  assert.deepEqual(heldByGroup(early, ["wA", "wC", "wZ"], 10_000n), { held: 650n, shareBps: 650, holders: 2 });
  assert.deepEqual(heldByGroup(early, new Set(["wB"]), "10000"), { held: 300n, shareBps: 300, holders: 1 });
  assert.deepEqual(heldByGroup(early, [], 10_000n), { held: 0n, shareBps: 0, holders: 0 });
  assert.deepEqual(heldByGroup([], ["wA"], 10_000n), { held: 0n, shareBps: 0, holders: 0 }, "looked for, and none held: a measured zero");
  // the snapshot was taken before the list existed: not measured, never zero
  assert.equal(heldByGroup(null, ["wA"], 10_000n), null);
  assert.equal(heldByGroup(undefined, ["wA"], 10_000n), null);
  // rounded down, exact past what a float holds, a supply of zero has no share, a wallet listed twice counts once
  assert.equal(heldByGroup([{ wallet: "w", amount: "1" }], ["w"], 3n)!.shareBps, 3333);
  assert.deepEqual(heldByGroup([{ wallet: "w", amount: U64 }], ["w"], U64), { held: U64, shareBps: 10_000, holders: 1 });
  assert.equal(heldByGroup(early, ["wA"], 0n)!.shareBps, null);
  assert.deepEqual(heldByGroup([{ wallet: "w", amount: "5" }, { wallet: "w", amount: "5" }], ["w"], 100n), { held: 5n, shareBps: 500, holders: 1 });
  assert.deepEqual(heldByGroup([{ wallet: "w", amount: "0" }], ["w"], 100n), { held: 0n, shareBps: 0, holders: 0 });
  // the 10 largest holders of a snapshot, from its `top`
  const top = Array.from({ length: 100 }, (_, i) => ({ wallet: `h${String(i).padStart(3, "0")}`, amount: String(1000 - i) }));
  assert.deepEqual(heldByGroup(top, top.slice(0, 10).map((t) => t.wallet), 1_000_000n), { held: 9955n, shareBps: 99, holders: 10 });
});

test("unexplainedHolders: the largest holders with no buy on record, in the order given", () => {
  const top = [{ wallet: "h1", amount: "900" }, { wallet: "h2", amount: "800" }, { wallet: "h3", amount: "700" }, { wallet: "h4", amount: "600" }];
  const bought = new Map<string, bigint | string>([["h1", 5000n], ["h3", "0"], ["h4", "1"], ["other", 9n]]);
  const out = unexplainedHolders(top, bought);
  assert.deepEqual(out.map((h) => h.wallet), ["h2", "h3"], "no row at all, and a row that only sold");
  assert.equal(out[0], top[1], "the caller's own entries come back");
  assert.deepEqual(unexplainedHolders(top, new Map()), top);
  assert.deepEqual(unexplainedHolders([], bought), []);
});

const buyer = (wallet: string, firstBuySignature: string | null, firstBuyFeePayer: string | null): LabelLinkWallet => ({ wallet, firstBuySignature, firstBuyFeePayer });

test("labelLinks: each fact that ties a wallet to a labelled wallet of the same coin, with its evidence", () => {
  assert.deepEqual(LABEL_LINK_KINDS, ["same-transaction", "fee-paid-by-labelled", "same-fee-payer", "funded-by-labelled", "same-unnamed-funder"]);
  const L = buyer("L1", "sigL", "L1");
  // one transaction
  assert.deepEqual(labelLinks([buyer("wA", "sigL", "L1")], [L]), [{ wallet: "wA", labelled: "L1", kind: "same-transaction", signature: "sigL", address: null }], "one transaction has one fee payer: not said twice");
  // the labelled wallet paid the fee of another transaction
  assert.deepEqual(labelLinks([buyer("wB", "sigB", "L1")], [L]), [{ wallet: "wB", labelled: "L1", kind: "fee-paid-by-labelled", signature: "sigB", address: null }]);
  // one third address paid for both, in two transactions
  assert.deepEqual(labelLinks([buyer("wC", "sigC", "P")], [buyer("L2", "sigL2", "P")]), [{ wallet: "wC", labelled: "L2", kind: "same-fee-payer", signature: "sigC", address: "P" }]);
  // each paid its own fee: the same kind of thing, not the same payer
  assert.deepEqual(labelLinks([buyer("wD", "sigD", "wD")], [L]), []);
  // not measured on either side is not looked for
  assert.deepEqual(labelLinks([buyer("wE", "sigE", null)], [buyer("L2", "sigL2", null)]), []);
  assert.deepEqual(labelLinks([buyer("wE", null, null)], [buyer("L2", null, null)]), [], "two wallets with no first buy do not share one");
  assert.deepEqual(labelLinks([buyer("wE", null, "P")], [buyer("L2", "sigL2", "P")]), []);
  assert.deepEqual(labelLinks([buyer("wE", "sigE", "P")], [buyer("L2", null, "P")]), [], "a labelled wallet with no buy on record has no first-buy fee payer to share");

  // funders
  const funders = [
    funded("wF", "L1"), // funded by the labelled wallet itself
    funded("wG", "F9"), // the same unnamed funder as L3
    funded("L3", "F9"),
    funded("wH", "X1", "Test exchange name", "Centralized Exchange"), // the same NAMED funder as L4: ties nobody to anybody
    funded("L4", "X1", "Test exchange name", "Centralized Exchange"),
    funded("wI", "F8"), // a funder of its own
    funded("wJ", "T1", null, "Trading App/Bot"), // a category alone is the provider naming it
    funded("L5", "T1", null, "Trading App/Bot"),
  ];
  const plain = (w: string) => buyer(w, `sig-${w}`, w);
  const labelled = ["L1", "L3", "L4", "L5"].map(plain);
  assert.deepEqual(labelLinks(["wF", "wG", "wH", "wI", "wJ", "wK"].map(plain), labelled, funders), [
    { wallet: "wF", labelled: "L1", kind: "funded-by-labelled", signature: "fund-wF", address: null },
    { wallet: "wG", labelled: "L3", kind: "same-unnamed-funder", signature: null, address: "F9" },
  ]);
  // the evidence of a funding is its signature when the row has one
  assert.deepEqual(labelLinks([plain("wF")], [plain("L1")], [{ address: "wF", funder: "L1", funderName: null, funderType: null }]).map((l) => l.signature), [null]);
  // a labelled wallet is never tied to itself, and it can be tied to another labelled wallet
  assert.deepEqual(labelLinks(labelled, labelled, funders), []);
  assert.deepEqual(labelLinks([buyer("L1", "sigX", "L1"), buyer("L2", "sigX", "L1")], [buyer("L1", "sigX", "L1"), buyer("L2", "sigX", "L1")]).map((l) => [l.wallet, l.labelled, l.kind]), [
    ["L1", "L2", "same-transaction"],
    ["L2", "L1", "same-transaction"],
  ]);
  // several facts for one pair come in the fixed order; pairs by wallet, then labelled wallet; a wallet given twice counts once
  const many = labelLinks(
    [buyer("wB", "sigB", "L1"), buyer("wA", "sigL", "L1"), buyer("wA", "sigL", "L1")],
    [buyer("L3", "sigL3", "L3"), L],
    [funded("wA", "L1"), funded("wB", "L1"), funded("wA", "ZZ")],
  );
  assert.deepEqual(many.map((l) => [l.wallet, l.labelled, l.kind]), [
    ["wA", "L1", "same-transaction"],
    ["wA", "L1", "funded-by-labelled"],
    ["wB", "L1", "fee-paid-by-labelled"],
    ["wB", "L1", "funded-by-labelled"],
  ]);
  assert.deepEqual(labelLinks([], [L]), []);
  assert.deepEqual(labelLinks([plain("wA")], []), []);
});

test("signals.ts is pure, names no endpoint, and uses none of the words the site must not print", () => {
  const code = fs.readFileSync(path.resolve(here, "../src/signals.ts"), "utf8");
  for (const banned of [/\bfetch\s*\(/, /XMLHttpRequest/, /node:https?/, /process\.env/, /https?:\/\//, /Date\.now|new Date/, /Math\.random/]) assert.equal(banned.test(code), false, `signals.ts must not hold ${banned}`);
  // identifiers and strings a caller could end up printing: no judgement, and none of the words ruled out
  const names = code.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const banned of [/score/i, /rating/i, /verdict/i, /risk/i, /\bsafe/i, /alert/i, /suspect/i, /insider/i, /cabal/i, /\bdump/i, /exit.?liquidity/i, /side.?wallet/i, /controlled/i, /jito.?bundle/i, /sybil/i, /cluster/i]) {
    assert.equal(banned.test(names), false, `signals.ts must not name anything like ${banned}`);
  }
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => code.includes(d)), "no em or en dash");
});
