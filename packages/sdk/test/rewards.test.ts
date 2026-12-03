import { test } from "node:test";
import assert from "node:assert/strict";
import BN from "bn.js";
import { BorshCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { keccak_256 } from "@noble/hashes/sha3";
import {
  DEFAULT_EXCLUDED_OWNERS,
  KNOWN_VENUE_OWNERS,
  isOnCurveAddress,
  offCurveOwners,
  bopVaultIdl,
  buildRewardTree,
  canonicalJson,
  computeEarlyWeights,
  computeLoyaltyWeights,
  decodeSampleFile,
  deriveSampleSeed,
  encodeSampleFile,
  epochFileCommitment,
  fetchPostedBucketBefore,
  planDevShares,
  planEpoch,
  sampleCommitment,
  sampleFileRoot,
  sampleTargetSlots,
  toHex,
  verifyEpochFile,
  type CountedBuys,
  type EpochFile,
  epochAddress,
} from "../src/index.js";

const wallets = Array.from({ length: 6 }, () => Keypair.generate().publicKey.toBase58()).sort();
const [A, B, C, D] = wallets as [string, string, string, string];
const map = (o: Record<string, bigint>) => new Map(Object.entries(o));

/** What the verifier says of a fee file older than version 3: fine as far as it goes, and the chain of rounds was not checked. */
const oldFile = (version: 1 | 2) => ({ ok: true, problems: [], notChecked: [`a version ${version} file does not name the round before it, so its opening accruals were not checked against the chain of rounds`] });

test("sampling periods: derived seeds, the program's commitment, one secret slot per stratum", () => {
  const vault = Keypair.generate().publicKey;
  const master = new Uint8Array(32).fill(9);
  const s1 = deriveSampleSeed(master, vault, 1n);
  assert.equal(s1.length, 32);
  assert.deepEqual(deriveSampleSeed(master, vault, 1n), s1, "the same inputs always give the same seed: a wiped database can still reveal");
  assert.notDeepEqual(deriveSampleSeed(master, vault, 2n), s1);
  assert.notDeepEqual(deriveSampleSeed(master, Keypair.generate().publicKey, 1n), s1);
  assert.notDeepEqual(deriveSampleSeed(new Uint8Array(32).fill(8), vault, 1n), s1);
  // commitment = keccak(seed || vault || index u64 LE), byte for byte what reveal_samples checks
  const idx = Buffer.alloc(8);
  idx.writeBigUInt64LE(5n);
  assert.deepEqual(sampleCommitment(s1, vault, 5n), keccak_256(Buffer.concat([s1, vault.toBuffer(), idx])));

  const t = sampleTargetSlots(s1, 1_000n, 9_000n);
  assert.equal(t.length, 8);
  const stratum = 9_000n / 8n;
  t.forEach((slot, i) => assert.ok(slot >= 1_000n + BigInt(i) * stratum && slot < 1_000n + BigInt(i + 1) * stratum, `sample ${i} is inside its own eighth of the period`));
  const h = keccak_256(Buffer.concat([s1, Buffer.from([3])]));
  assert.equal(t[3], 1_000n + 3n * stratum + (Buffer.from(h).readBigUInt64LE(0) % stratum));
  assert.notDeepEqual(sampleTargetSlots(deriveSampleSeed(master, vault, 2n), 1_000n, 9_000n), t, "another seed, other slots");
  // a period shorter than eight slots still gives distinct, ordered targets
  assert.deepEqual(sampleTargetSlots(s1, 10n, 4n), [10n, 11n, 12n, 13n]);
});

test("sample files: 40-byte records sorted by wallet, a root anyone can recompute", () => {
  const body = encodeSampleFile(map({ [C]: 30n, [A]: 10n, [B]: 2n ** 64n - 1n, [D]: 0n }));
  assert.equal(body.length, 120, "zero balances are not written");
  const back = decodeSampleFile(body);
  assert.deepEqual([...back.keys()].map((k) => new PublicKey(k).toBuffer().toString("hex")), [...back.keys()].map((k) => new PublicKey(k).toBuffer().toString("hex")).sort(), "sorted by wallet bytes");
  assert.deepEqual([back.get(A), back.get(B), back.get(C)], [10n, 2n ** 64n - 1n, 30n]);
  const root = sampleFileRoot(body);
  assert.deepEqual(sampleFileRoot(encodeSampleFile(map({ [A]: 10n, [B]: 2n ** 64n - 1n, [C]: 30n }))), root, "insertion order does not matter");
  assert.notDeepEqual(sampleFileRoot(encodeSampleFile(map({ [A]: 11n, [B]: 2n ** 64n - 1n, [C]: 30n }))), root);
  assert.deepEqual(sampleFileRoot(new Uint8Array(0)), new Uint8Array(32));
  assert.throws(() => decodeSampleFile(body.subarray(0, 41)));
});

test("F2 weights: average balance over the window plus the boost on what was held without a break", () => {
  // four samples; A holds 100 throughout, B buys before the last sample, C sells half midway, D dips to zero once
  const s = [map({ [A]: 100n, [C]: 100n, [D]: 100n }), map({ [A]: 100n, [C]: 100n }), map({ [A]: 100n, [C]: 50n, [D]: 100n }), map({ [A]: 100n, [B]: 400n, [C]: 50n, [D]: 100n })];
  const w = computeLoyaltyWeights(s, s, 5000);
  assert.deepEqual(w.get(A), { avg: 100n, floor: 100n, weight: 100n * 10_000n + 100n * 5000n });
  assert.deepEqual(w.get(B), { avg: 100n, floor: 0n, weight: 1_000_000n }, "bought before the last sample: a quarter of the balance, no boost");
  assert.deepEqual(w.get(C), { avg: 75n, floor: 50n, weight: 750_000n + 250_000n });
  assert.deepEqual(w.get(D), { avg: 75n, floor: 0n, weight: 750_000n }, "one sample at zero resets the floor");
  // nobody weighs more than (1 + boost) x their average; with the maximum boost that is twice
  for (const x of computeLoyaltyWeights(s, s, 10_000).values()) assert.ok(x.floor <= x.avg && x.weight <= x.avg * 20_000n);
  // splitting a balance over two wallets gains nothing
  const whole = computeLoyaltyWeights([map({ [A]: 100n })], [map({ [A]: 100n })], 5000).get(A)!.weight;
  const halves = computeLoyaltyWeights([map({ [A]: 50n, [B]: 50n })], [map({ [A]: 50n, [B]: 50n })], 5000);
  assert.equal(halves.get(A)!.weight + halves.get(B)!.weight, whole);
  // the lookback reaches further back than the window: a wallet that was absent earlier in it gets no boost
  const earlier = map({ [A]: 100n });
  const now = map({ [A]: 100n, [B]: 100n });
  const lw = computeLoyaltyWeights([now], [earlier, now], 10_000);
  assert.deepEqual([lw.get(A)!.weight, lw.get(B)!.weight], [2_000_000n, 1_000_000n]);
  // one snapshot, no boost: the plain balance (version 1 rewards)
  assert.deepEqual([...computeLoyaltyWeights([now], [now], 0)].map(([k, v]) => [k, v.weight]).sort(), [[A, 1_000_000n], [B, 1_000_000n]].sort());
  assert.throws(() => computeLoyaltyWeights([], [], 0), /no samples/);
  assert.throws(() => computeLoyaltyWeights([now], [now], 10_001));
});

test("planDevShares: the whole tranche is handed out, no dust leaves, largest remainders first", () => {
  const p = planDevShares(1_000_000n, map({ [A]: 5n, [B]: 3n, [C]: 2n }));
  assert.deepEqual(p.leaves.map((l) => [l.holder, l.amount]), [[A, 500_000n], [B, 300_000n], [C, 200_000n]]);
  assert.deepEqual([p.total, p.minLeaf, p.dropped], [1_000_000n, 100n, 0]);
  // rounding: 100 over three equal weights = 33 each and one unit to the first address
  const q = planDevShares(100n, map({ [C]: 1n, [A]: 1n, [B]: 1n }));
  assert.deepEqual(q.leaves.map((l) => [l.holder, l.amount]), [[A, 34n], [B, 33n], [C, 33n]]);
  assert.equal(q.leaves.reduce((n, l) => n + l.amount, 0n), 100n);
  // a share under one ten-thousandth of the tranche is dropped and its weight goes to the others
  const r = planDevShares(10_000_000n, map({ [A]: 1_000_000n, [B]: 1_000_000n, [C]: 99n }));
  assert.deepEqual([r.leaves.length, r.dropped, r.minLeaf, r.leaves.reduce((n, l) => n + l.amount, 0n)], [2, 1, 1_000n, 10_000_000n]);
  assert.ok(r.leaves.every((l) => l.amount >= r.minLeaf));
  // dropping can cascade but always ends; leaves are indexed 0..n-1 in order
  let seed = 3;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 200; i++) {
    const weights = new Map(Array.from({ length: 1 + Math.floor(rnd() * 40) }, (_, j) => [`w${String(j).padStart(2, "0")}`, BigInt(Math.floor(rnd() ** 6 * 1e9))]));
    const total = BigInt(1 + Math.floor(rnd() * 1e12));
    const x = planDevShares(total, weights);
    if (x.leaves.length === 0) continue;
    assert.equal(x.leaves.reduce((n, l) => n + l.amount, 0n), total);
    assert.ok(x.leaves.every((l, j) => l.index === j && l.amount >= x.minLeaf && (j === 0 || l.amount <= x.leaves[j - 1]!.amount)));
  }
  assert.deepEqual(planDevShares(5n, map({ [A]: 0n })).leaves, []);
  assert.throws(() => planDevShares(0n, map({ [A]: 1n })));
});

test("published epoch files: canonical bytes, and an epoch that recomputes from them (or does not)", async () => {
  assert.equal(canonicalJson({ b: 1n, a: [{ d: 2, c: "x" }], z: null }), '{"a":[{"c":"x","d":2}],"b":"1","z":null}');
  const programId = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const epoch = Keypair.generate().publicKey;
  const seed = deriveSampleSeed(new Uint8Array(32).fill(1), vault, 1n);
  const targets = sampleTargetSlots(seed, 100n, 80n);
  const balances = [map({ [A]: 100n, [B]: 300n }), map({ [A]: 100n, [B]: 300n, [C]: 400n })];
  const bodies = balances.map(encodeSampleFile);
  const samples = bodies.map((b, i) => ({ id: `p1-${i}`, slot: (targets[i]! + 1n).toString(), targetSlot: targets[i]!.toString(), late: false, wallets: balances[i]!.size, root: toHex(sampleFileRoot(b)), path: `/samples/x/p1-${i}.bin` }));
  const weights = computeLoyaltyWeights(balances, balances, 5000);
  const plain = new Map([...weights].map(([k, v]) => [k, v.weight]));
  const accruals = map({ [A]: 7n });
  const plan = planEpoch({ bucket: 1_000_000n, balances: plain, accruals, minLeaf: 10n });
  const tree = buildRewardTree(epoch, plan.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
  const file: EpochFile = {
    version: 1,
    programId: programId.toBase58(),
    mint: Keypair.generate().publicKey.toBase58(),
    vault: vault.toBase58(),
    epoch: epoch.toBase58(),
    epochId: "0",
    asset: 0,
    quoteMint: "So11111111111111111111111111111111111111112",
    loyaltyMode: 1,
    loyaltyBoostBps: 5000,
    loyaltyLookbackSecs: "86400",
    minEligibleBalance: "50",
    bucket: "1000000",
    minLeaf: "10",
    milestoneIndex: null,
    windowStartSlot: null,
    periods: [{ index: "1", status: "revealed", seed: toHex(seed), commitment: toHex(sampleCommitment(seed, vault, 1n)), startSlot: "100", periodSlots: "80" }],
    excludedOwners: [D],
    excludedTokenAccounts: [],
    samples,
    window: ["p1-0", "p1-1"],
    lookback: ["p1-0", "p1-1"],
    accrualsBefore: { [A]: "7" },
    weights: [...weights].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([wallet, w]) => ({ wallet, avg: w.avg.toString(), floor: w.floor.toString(), weight: w.weight.toString() })),
    leaves: plan.leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })),
    merkleRoot: toHex(tree.root),
  };
  const text = canonicalJson(file);
  const fetchSample = async (s: { id: string }) => bodies[Number(s.id.split("-")[1])]!;
  const onChain = { commitment: epochFileCommitment(text), merkleRoot: tree.root };
  assert.deepEqual(await verifyEpochFile(text, { fetchSample, onChain: { ...onChain, bucketBefore: BigInt((JSON.parse(text) as EpochFile).bucket) } }), oldFile(1));
  // the late buyer C is in one of two samples: half her balance, no boost, so less per coin than A and B
  const w = (k: string) => weights.get(k)!.weight;
  assert.ok(w(C) * 100n < w(A) * 400n);

  const broken = async (change: (f: EpochFile) => void, expect: RegExp, opts: Partial<Parameters<typeof verifyEpochFile>[1]> = {}) => {
    const f = JSON.parse(text) as EpochFile;
    change(f);
    const v = await verifyEpochFile(canonicalJson(f), { fetchSample, ...opts });
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => expect.test(p)), `${v.problems.join("; ")} should match ${expect}`);
  };
  await broken((f) => (f.leaves[0]!.amount = (BigInt(f.leaves[0]!.amount) + 1n).toString()), /leaves are not what the weights give/);
  await broken((f) => (f.weights[0]!.weight = "1"), /weight of .* differs/);
  await broken((f) => (f.merkleRoot = "00".repeat(32)), /merkle root is not the root/);
  await broken((f) => (f.loyaltyBoostBps = 10_000), /weight of/);
  await broken((f) => (f.accrualsBefore = {}), /leaves/);
  await broken((f) => (f.periods[0]!.seed = toHex(new Uint8Array(32).fill(2))), /seed does not match its commitment/);
  await broken((f) => (f.samples[0]!.targetSlot = "1"), /target slot is not the one its seed gives/);
  await broken((f) => (f.samples[0]!.slot = (BigInt(f.samples[0]!.targetSlot) - 1n).toString()), /before its target slot/);
  await broken((f) => (f.minEligibleBalance = "200"), /under the minimum eligible balance/);
  await broken((f) => (f.excludedOwners = [A]), /excluded owner/);
  await broken((f) => (f.window = ["p1-0", "p1-7"]), /names a sample/);
  await broken((f) => (f.lookback = ["p1-0"]), /lookback does not contain the window/);
  await broken(() => {}, /does not match its root/, { fetchSample: async () => encodeSampleFile(map({ [A]: 1n })) });
  await broken(() => {}, /commitment is not the hash/, { onChain: { commitment: new Uint8Array(32), merkleRoot: tree.root } });
  await broken(() => {}, /on-chain merkle root/, { onChain: { commitment: epochFileCommitment(text), merkleRoot: new Uint8Array(32) } });
  assert.deepEqual((await verifyEpochFile("{not json", { fetchSample })).ok, false);
  assert.equal((await verifyEpochFile(JSON.stringify(JSON.parse(text), null, 2), { fetchSample })).problems[0], "the file is not in canonical form");

  // a dev-token epoch: the whole tranche by weight, and no sample from after the window opened
  const dev = JSON.parse(text) as EpochFile;
  const shares = planDevShares(5_000n, plain);
  const devTree = buildRewardTree(epoch, shares.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
  Object.assign(dev, { asset: 1, bucket: "5000", minLeaf: shares.minLeaf.toString(), milestoneIndex: 1, windowStartSlot: "100000", accrualsBefore: {}, leaves: shares.leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })), merkleRoot: toHex(devTree.root) });
  assert.deepEqual(await verifyEpochFile(canonicalJson(dev), { fetchSample }), { ok: true, problems: [] });
  dev.windowStartSlot = samples[1]!.slot;
  assert.ok((await verifyEpochFile(canonicalJson(dev), { fetchSample })).problems.some((p) => /after the milestone's window opened/.test(p)));
});

// ---- version 2 (WP15): the early rule and the reset marker -------------------------------------------------
/** A fee round of a coin, version 1 or 2, built the way the keeper builds one. */
function buildRound(o: { trueEpoch?: boolean; counted?: Map<string, CountedBuys>; resets?: { kind: "stall_release"; signature: string }[]; version?: 1 | 2 | 3; accruals?: Record<string, bigint>; asset?: 0 | 1; epochId?: string; previous?: { epochId: string; commitment: string } | null; programId?: PublicKey; mint?: PublicKey; bucket?: bigint } = {}) {
  const programId = o.programId ?? Keypair.generate().publicKey;
  const mint = o.mint ?? Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const epoch = o.trueEpoch ? epochAddress(programId, mint, BigInt(o.epochId ?? "0"), o.asset ?? 0) : Keypair.generate().publicKey;
  const seed = new Uint8Array(32).fill(4);
  const targets = sampleTargetSlots(seed, 100n, 80n);
  // A bought 1000 in the window and 400 later; B bought 700 later; C was sent 900 and never bought; D arrives for the second sample
  const balances = [map({ [A]: 1_400n, [B]: 700n, [C]: 900n }), map({ [A]: 1_400n, [B]: 300n, [C]: 900n, [D]: 80n })];
  const bodies = balances.map(encodeSampleFile);
  const samples = bodies.map((b, i) => ({ id: `p1-${i}`, slot: (targets[i]! + 1n).toString(), targetSlot: targets[i]!.toString(), late: false, wallets: balances[i]!.size, root: toHex(sampleFileRoot(b)), path: `/samples/x/p1-${i}.bin` }));
  const boost = 5000;
  const lines = o.counted
    ? [...computeEarlyWeights(balances, balances, boost, o.counted)].map(([wallet, w]) => ({ wallet, avg: w.avg.toString(), floor: w.floor.toString(), weight: w.weight.toString(), countable: w.countable.toString() }))
    : [...computeLoyaltyWeights(balances, balances, boost)].map(([wallet, w]) => ({ wallet, avg: w.avg.toString(), floor: w.floor.toString(), weight: w.weight.toString() }));
  lines.sort((x, y) => (x.wallet < y.wallet ? -1 : 1));
  const plain = new Map(lines.map((l) => [l.wallet, BigInt(l.weight)]));
  const accruals = new Map(Object.entries(o.accruals ?? {}));
  const bucket = o.bucket ?? 1_000_000n;
  const feePlan = planEpoch({ bucket, balances: plain, accruals, minLeaf: 10n });
  const leaves = o.asset === 1 ? planDevShares(5_000n, plain).leaves : feePlan.leaves;
  const tree = buildRewardTree(epoch, leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
  const lastSlot = samples[1]!.slot;
  const file: EpochFile = {
    version: o.version ?? (o.counted || o.resets ? 2 : 1),
    programId: programId.toBase58(),
    mint: mint.toBase58(),
    vault: vault.toBase58(),
    epoch: epoch.toBase58(),
    epochId: o.epochId ?? "3",
    asset: o.asset ?? 0,
    quoteMint: "So11111111111111111111111111111111111111112",
    loyaltyMode: 1,
    loyaltyBoostBps: boost,
    loyaltyLookbackSecs: "86400",
    minEligibleBalance: "50",
    bucket: o.asset === 1 ? "5000" : bucket.toString(),
    minLeaf: o.asset === 1 ? planDevShares(5_000n, plain).minLeaf.toString() : "10",
    milestoneIndex: o.asset === 1 ? 1 : null,
    windowStartSlot: o.asset === 1 ? "100000" : null,
    periods: [{ index: "1", status: "revealed", seed: toHex(seed), commitment: toHex(sampleCommitment(seed, vault, 1n)), startSlot: "100", periodSlots: "80" }],
    excludedOwners: [],
    excludedTokenAccounts: [],
    samples,
    window: ["p1-0", "p1-1"],
    lookback: ["p1-0", "p1-1"],
    accrualsBefore: Object.fromEntries([...accruals].map(([k, v]) => [k, v.toString()])),
    weights: lines,
    leaves: leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })),
    merkleRoot: toHex(tree.root),
    ...(o.counted ? { early: { windowSlots: 10, createdSlot: "40", createdSlotSource: "curve" as const, lastSlot, tradesThroughSlot: lastSlot } } : {}),
    ...(o.resets ? { resets: o.resets } : {}),
    ...(o.version === 3
      ? {
          excludedReasons: {},
          offCurveAllowed: [],
          accrualsAfter: o.asset === 1 ? {} : Object.fromEntries([...feePlan.accrualsAfter].map(([k, v]) => [k, v.toString()])),
          previous: o.previous === undefined ? null : o.previous,
        }
      : {}),
  };
  const fetchSample = async (s: { id: string }) => bodies[Number(s.id.split("-")[1])]!;
  return { file, text: canonicalJson(file), fetchSample, programId, mint, tree, balances, feePlan };
}

test("verifyEpochFile version 2: a round on a coin with the early rule recomputes from its countable figures", async () => {
  const counted = new Map<string, CountedBuys>([[A, { bought: 400n, sold: 0n }], [B, { bought: 700n, sold: 0n }], [D, { bought: 80n, sold: 0n }]]);
  const r = buildRound({ counted });
  assert.equal(r.file.version, 2);
  assert.deepEqual(r.file.weights.map((w) => w.wallet).sort(), [A, B, D].sort(), "C holds only coins it was sent: no line and no leaf");
  assert.ok(!r.file.leaves.some((l) => l.holder === C));
  const lineA = r.file.weights.find((w) => w.wallet === A)!;
  assert.deepEqual([lineA.avg, lineA.countable, lineA.floor, lineA.weight], ["1400", "400", "400", (400n * 15_000n).toString()], "the 1000 window coins weigh nothing");
  const onChain = { commitment: epochFileCommitment(r.text), merkleRoot: r.tree.root, sniperWindowSlots: 10 };
  assert.deepEqual(await verifyEpochFile(r.text, { fetchSample: r.fetchSample, onChain: { ...onChain, bucketBefore: BigInt(r.file.bucket) } }), oldFile(2));
  // with the trades in hand every countable figure is recomputed, not just bounded
  assert.deepEqual(await verifyEpochFile(r.text, { fetchSample: r.fetchSample, onChain: { ...onChain, bucketBefore: BigInt(r.file.bucket) }, countedBuys: counted, programId: r.programId }), oldFile(2));

  const broken = async (change: (f: EpochFile) => void, expect: RegExp, opts: Partial<Parameters<typeof verifyEpochFile>[1]> = {}) => {
    const f = JSON.parse(r.text) as EpochFile;
    change(f);
    const v = await verifyEpochFile(canonicalJson(f), { fetchSample: r.fetchSample, ...opts });
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => expect.test(p)), `${v.problems.join("; ")} should match ${expect}`);
  };
  const line = (f: EpochFile, w: string) => f.weights.find((x) => x.wallet === w)!;
  // the window coins slipped back in: more counts than the weight says, or more than the wallet held
  await broken((f) => (line(f, A).countable = "1400"), /weight of .* differs/);
  await broken((f) => Object.assign(line(f, A), { countable: "1500", floor: "1400", weight: (1500n * 10_000n + 1400n * 5_000n).toString() }), /more coins count than the wallet held/);
  await broken((f) => (line(f, A).weight = (1_400n * 15_000n).toString()), /weight of .* differs/);
  await broken((f) => (line(f, B).floor = "500"), /weight of .* differs/);
  await broken((f) => delete line(f, A).countable, /no countable part/);
  await broken((f) => (line(f, A).countable = "0"), /no countable part/);
  await broken((f) => (line(f, A).avg = "400"), /weight of .* differs/);
  // a wallet that is in no sample cannot have a line
  await broken((f) => f.weights.push({ wallet: Keypair.generate().publicKey.toBase58(), avg: "5", floor: "5", weight: "75000", countable: "5" }), /in no sample of the window/);
  await broken((f) => f.weights.push({ ...line(f, A) }), /more than one weight line/);
  // the leaves follow the counted weights, not the balances
  await broken((f) => (f.leaves[0]!.amount = (BigInt(f.leaves[0]!.amount) + 1n).toString()), /leaves are not what the weights give/);
  // the early block itself
  await broken((f) => (f.early!.tradesThroughSlot = (BigInt(f.early!.lastSlot) - 1n).toString()), /trade history stops before/);
  await broken((f) => (f.early!.lastSlot = "1"), /stops before the round's newest sample/);
  await broken((f) => (f.early!.windowSlots = 151), /not 1 to 150 slots/);
  await broken((f) => (f.early!.windowSlots = 0), /not 1 to 150 slots/);
  await broken((f) => (f.early!.createdSlot = "0"), /no creation slot/);
  await broken((f) => (f.early!.createdSlot = "soon"), /slots are not numbers/);
  await broken((f) => (f.early!.createdSlotSource = "keeper" as never), /names no source/);
  // against the vault's own field
  await broken(() => {}, /early window is not the vault's/, { onChain: { ...onChain, sniperWindowSlots: 50 } });
  await broken(() => {}, /applies an early rule the coin does not have/, { onChain: { ...onChain, sniperWindowSlots: 0 } });
  await broken(() => {}, /for another program/, { programId: Keypair.generate().publicKey });

  // a wallet with a listed line that its own trades do not support (C let in), found only with the trades
  const friend = new Map(counted).set(C, { bought: 900n, sold: 0n });
  const generous = buildRound({ counted: friend });
  assert.deepEqual(await verifyEpochFile(generous.text, { fetchSample: generous.fetchSample }), oldFile(2), "the file alone is consistent");
  const caught = await verifyEpochFile(generous.text, { fetchSample: generous.fetchSample, countedBuys: counted });
  assert.ok(caught.problems.some((p) => p === `weight of ${C}: by its trades none of its coins count`), caught.problems.join("; "));
  // a wallet left out that did buy after the window, and a figure that is too small
  const stingy = buildRound({ counted: new Map([[A, { bought: 100n, sold: 0n }], [B, { bought: 700n, sold: 0n }]]) });
  const short = await verifyEpochFile(stingy.text, { fetchSample: stingy.fetchSample, countedBuys: counted });
  assert.ok(short.problems.some((p) => p === `${D} bought after the window and has no weight line`));
  assert.ok(short.problems.some((p) => p === `weight of ${A}: 400 coins count by its trades, the file says 100`));

  // a coin that has the rule cannot be given a round that ignores it
  const ignored = buildRound({});
  assert.deepEqual(await verifyEpochFile(ignored.text, { fetchSample: ignored.fetchSample }), oldFile(1));
  const refused = await verifyEpochFile(ignored.text, { fetchSample: ignored.fetchSample, onChain: { commitment: epochFileCommitment(ignored.text), merkleRoot: ignored.tree.root, sniperWindowSlots: 10 } });
  assert.deepEqual(refused.problems, ["the coin has an early rule and the file does not apply it"]);

  // dev-token rounds are weighed the same way
  const dev = buildRound({ counted, asset: 1 });
  assert.deepEqual(await verifyEpochFile(dev.text, { fetchSample: dev.fetchSample, countedBuys: counted }), { ok: true, problems: [] });
  assert.ok(!dev.file.leaves.some((l) => l.holder === C));
});

test("verifyEpochFile: version 1 files are unchanged, and a version it does not know is refused", async () => {
  const v1 = buildRound({ accruals: { [A]: 7n } });
  assert.equal(v1.file.version, 1);
  assert.deepEqual(await verifyEpochFile(v1.text, { fetchSample: v1.fetchSample, onChain: { commitment: epochFileCommitment(v1.text), merkleRoot: v1.tree.root, sniperWindowSlots: 0, bucketBefore: BigInt(v1.file.bucket) } }), oldFile(1));
  assert.ok(v1.file.leaves.some((l) => l.holder === C), "with no rule a transfer receiver earns like anyone");
  const change = async (f: (x: EpochFile) => void) => {
    const x = JSON.parse(v1.text) as EpochFile;
    f(x);
    return (await verifyEpochFile(canonicalJson(x), { fetchSample: v1.fetchSample })).problems;
  };
  // version 2's fields do nothing in a version 1 file, so their presence is a problem, not a silent no-op
  assert.deepEqual(await change((x) => (x.early = { windowSlots: 10, createdSlot: "40", createdSlotSource: "curve", lastSlot: "200", tradesThroughSlot: "200" })), ["a version 1 file carries version 2 fields"]);
  assert.deepEqual(await change((x) => (x.resets = [])), ["a version 1 file carries version 2 fields"]);
  assert.deepEqual(await change((x) => (x.weights[0]!.countable = x.weights[0]!.avg)), ["a version 1 file carries version 2 fields"]);
  assert.deepEqual(await change((x) => ((x as { version: number }).version = 4)), ["the file is a version this build does not know"]);
  assert.deepEqual(await change((x) => delete (x as { version?: number }).version), ["the file is a version this build does not know"]);
  // version 2 without the rule (a coin with no window): weighed exactly as version 1
  const plainV2 = buildRound({ version: 2 });
  assert.deepEqual(await verifyEpochFile(plainV2.text, { fetchSample: plainV2.fetchSample }), oldFile(2));
  const x = JSON.parse(plainV2.text) as EpochFile;
  x.weights[0]!.countable = "1";
  assert.ok((await verifyEpochFile(canonicalJson(x), { fetchSample: plainV2.fetchSample })).problems.some((p) => /countable part on a coin with no early rule/.test(p)));
});

test("verifyEpochFile: a reset marker is accepted only when the chain holds the stall release", async () => {
  const signature = "5stallReleaseSignature";
  const r = buildRound({ resets: [{ kind: "stall_release", signature }] });
  assert.equal(r.file.version, 2);
  const idl = bopVaultIdl(r.programId) as unknown as { events: { name: string; discriminator: number[] }[] };
  const coder = new BorshCoder(idl as unknown as Idl);
  const emit = (name: string, data: Record<string, unknown>) => `Program data: ${Buffer.concat([Buffer.from(idl.events.find((e) => e.name === name)!.discriminator), coder.types.encode(name, data)]).toString("base64")}`;
  const released = (mint: PublicKey) => emit("StalledRewardsReleased", { mint, amount: new BN(9_000), due_since: new BN(1_000), stall_secs: 1_209_600 });
  const tx = (logs: string[], err: unknown = null) => ({ slot: 9, meta: { err, logMessages: logs } });
  const wrap = (program: PublicKey, line: string) => [`Program ${program.toBase58()} invoke [1]`, "Program log: Instruction: ReleaseStalledRewards", line, `Program ${program.toBase58()} success`];
  const node = (answers: Record<string, unknown>) => {
    const asked: string[] = [];
    return { asked, connection: { getTransaction: async (s: string) => (asked.push(s), answers[s] ?? null) } as never };
  };
  const verify = (connection?: never, text = r.text) => verifyEpochFile(text, { fetchSample: r.fetchSample, connection });

  // with the event: the round is accepted
  const good = node({ [signature]: tx(wrap(r.programId, released(r.mint))) });
  assert.deepEqual(await verify(good.connection), oldFile(2));
  assert.deepEqual(good.asked, [signature]);

  // without it: every way the marker can be untrue
  const refused = async (connection: never | undefined, expect: RegExp, text = r.text) => {
    const v = await verify(connection, text);
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => expect.test(p)), `${v.problems.join("; ")} should match ${expect}`);
  };
  await refused(undefined, /no connection was given, so the stall release cannot be confirmed/);
  await refused(node({}).connection, /the chain holds no stall release of this coin under that signature/);
  await refused(node({ [signature]: tx(wrap(r.programId, released(Keypair.generate().publicKey))) }).connection, /holds no stall release of this coin/);
  await refused(node({ [signature]: tx(wrap(r.programId, released(r.mint)), { InstructionError: [0, "Custom"] }) }).connection, /holds no stall release/);
  await refused(node({ [signature]: tx(wrap(r.programId, emit("StalledDevTokensBurned", { mint: r.mint, milestone_index: 0, tokens: new BN(1) }))) }).connection, /holds no stall release/);
  // the same bytes logged by another program are not the vault's event
  await refused(node({ [signature]: tx(wrap(Keypair.generate().publicKey, released(r.mint))) }).connection, /holds no stall release/);
  await refused(node({ [signature]: tx([]) }).connection, /holds no stall release/);
  await refused({ getTransaction: async () => { throw new Error("node down"); } } as never, /holds no stall release/);

  // two markers: each is looked up, and one bad one is enough
  const two = buildRound({ resets: [{ kind: "stall_release", signature }, { kind: "stall_release", signature: "other" }] });
  const twoNode = (answers: Record<string, unknown>) => node(answers).connection;
  const twoLogs = wrap(two.programId, emit("StalledRewardsReleased", { mint: two.mint, amount: new BN(1), due_since: new BN(1), stall_secs: 1_209_600 }));
  assert.deepEqual(await verifyEpochFile(two.text, { fetchSample: two.fetchSample, connection: twoNode({ [signature]: tx(twoLogs), other: tx(twoLogs) }) }), oldFile(2));
  assert.deepEqual((await verifyEpochFile(two.text, { fetchSample: two.fetchSample, connection: twoNode({ [signature]: tx(twoLogs) }) })).problems, ["reset other: the chain holds no stall release of this coin under that signature"]);

  // a marker of a kind this build does not know, and one that is not a list
  const odd = JSON.parse(r.text) as EpochFile;
  (odd.resets![0] as { kind: string }).kind = "admin_reset";
  await refused(good.connection, /reset marker of a kind this build does not know/, canonicalJson(odd));
  (odd as { resets: unknown }).resets = { kind: "stall_release", signature };
  await refused(good.connection, /reset marker is not a list/, canonicalJson(odd));

  // a release empties the bucket and the accruals with it: the round after one starts from nothing
  const carried = buildRound({ resets: [{ kind: "stall_release", signature }], accruals: { [A]: 7n } });
  const carriedNode = node({ [signature]: tx(wrap(carried.programId, emit("StalledRewardsReleased", { mint: carried.mint, amount: new BN(1), due_since: new BN(1), stall_secs: 1_209_600 }))) });
  assert.deepEqual((await verifyEpochFile(carried.text, { fetchSample: carried.fetchSample, connection: carriedNode.connection })).problems, ["a round that follows a stall release starts from no accruals"]);

  // both at once: the rule and a release
  const counted = new Map<string, CountedBuys>([[A, { bought: 400n, sold: 0n }], [B, { bought: 700n, sold: 0n }]]);
  const both = buildRound({ counted, resets: [{ kind: "stall_release", signature }] });
  const bothNode = node({ [signature]: tx(wrap(both.programId, emit("StalledRewardsReleased", { mint: both.mint, amount: new BN(1), due_since: new BN(1), stall_secs: 1_209_600 }))) });
  assert.deepEqual(await verifyEpochFile(both.text, { fetchSample: both.fetchSample, connection: bothNode.connection, countedBuys: counted }), oldFile(2));
  // no marker, no lookup: a file without one never touches the connection
  const none = buildRound({});
  const idle = node({});
  assert.deepEqual(await verifyEpochFile(none.text, { fetchSample: none.fetchSample, connection: idle.connection }), oldFile(1));
  assert.deepEqual(idle.asked, []);
});

// ---- SR-02: owners no key can spend from, and file version 3 ---------------------------------------
test("SR-02: an off-curve owner is never a holder, in a file of any version, unless the file and the caller allow it", async () => {
  const pda = PublicKey.findProgramAddressSync([Buffer.from("pool_authority")], Keypair.generate().publicKey)[0].toBase58();
  assert.equal(isOnCurveAddress(A), true);
  assert.equal(isOnCurveAddress(pda), false);
  assert.equal(isOnCurveAddress("not an address"), false);
  assert.deepEqual(offCurveOwners([A, pda, B]), [pda]);
  assert.deepEqual(offCurveOwners([A, pda, B], new Set([pda])), []);
  // the shipped venue list: every address re-derives from its program and seed, and none is a wallet
  assert.ok(KNOWN_VENUE_OWNERS.length >= 4);
  for (const v of KNOWN_VENUE_OWNERS) {
    assert.equal(PublicKey.findProgramAddressSync([Buffer.from(v.seed)], new PublicKey(v.program))[0].toBase58(), v.address, v.what);
    assert.equal(isOnCurveAddress(v.address), false, v.what);
  }
  assert.deepEqual([...DEFAULT_EXCLUDED_OWNERS], KNOWN_VENUE_OWNERS.map((v) => v.address));

  const v1 = buildRound();
  const v3 = buildRound({ version: 3, epochId: "0" });
  const changeOf = (base: typeof v1) => async (f: (x: EpochFile) => void, opts: Partial<Parameters<typeof verifyEpochFile>[1]> = {}) => {
    const x = JSON.parse(base.text) as EpochFile;
    f(x);
    return (await verifyEpochFile(canonicalJson(x), { fetchSample: base.fetchSample, ...opts })).problems;
  };
  const change = changeOf(v3);
  assert.deepEqual(await changeOf(v1)((x) => (x.leaves[0]!.holder = pda)).then((p) => p.filter((x) => /off the ed25519 curve/.test(x))), [`leaf 0: ${pda} is off the ed25519 curve, so no key can spend what it is paid`], "a version 1 file is held to the same test");
  assert.deepEqual(await changeOf(v1)((x) => (x.offCurveAllowed = [])), ["a version 1 file carries version 3 fields"]);
  const offCurve = (p: string[]) => p.filter((x) => /off the ed25519 curve/.test(x));
  // a leaf that pays a derived address is named, whatever else is wrong with the file
  assert.deepEqual(offCurve(await change((x) => (x.leaves[0]!.holder = pda))), [`leaf 0: ${pda} is off the ed25519 curve, so no key can spend what it is paid`]);
  // version 3 says who was kept out and why
  const toV3 = (_x: EpochFile) => {};
  assert.deepEqual(await change(toV3), []);
  assert.deepEqual(await change((x) => { toV3(x); delete x.offCurveAllowed; }), ["a version 3 file has no list of allowed off-curve owners"]);
  assert.deepEqual(await change((x) => { toV3(x); delete x.excludedReasons; }), ["a version 3 file does not say why its excluded owners are excluded"]);
  const other = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(await change((x) => { toV3(x); x.excludedOwners = [other]; }), [`excluded owner ${other} has no reason this build knows`]);
  assert.deepEqual(await change((x) => { toV3(x); x.excludedOwners = [other]; x.excludedReasons = { [other]: "because" }; }), [`excluded owner ${other} has no reason this build knows`]);
  assert.deepEqual(await change((x) => { toV3(x); x.excludedOwners = [other]; x.excludedReasons = { [other]: "venue" }; }), []);
  assert.deepEqual(await change((x) => { toV3(x); x.excludedReasons = { [other]: "venue" }; }), [`a reason is given for ${other}, which is not an excluded owner`]);
  // the file's own allowlist: a wallet does not belong on it, and the caller's list decides what is accepted
  assert.deepEqual(await change((x) => { toV3(x); x.offCurveAllowed = [A]; }), [`${A} is on the allowed off-curve list and is an ordinary wallet address`]);
  assert.deepEqual(await change((x) => { toV3(x); x.offCurveAllowed = [pda]; }), []);
  assert.deepEqual(await change((x) => { toV3(x); x.offCurveAllowed = [pda]; }, { offCurveAllowed: new Set() }), [`the file counts the off-curve owner ${pda} as a holder and the caller did not allow it`]);
  assert.deepEqual(await change((x) => { toV3(x); x.offCurveAllowed = [pda]; }, { offCurveAllowed: new Set([pda]) }), []);
  assert.deepEqual(offCurve(await change((x) => { toV3(x); x.offCurveAllowed = [pda]; x.leaves[0]!.holder = pda; })), [], "an allowed owner's leaf is not reported as unspendable");
});

// ---- review 5 and 6: the file is tied to the round being checked, and an old version cannot skip the chain ----
test("verifyEpochFile: a file must be for the coin, kind and round the caller is checking, and an old version can be refused", async () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const r0 = buildRound({ version: 3, epochId: "0", programId, mint, bucket: 60n, trueEpoch: true });
  assert.ok(r0.feePlan.accrualsAfter.size > 0, "round 0 leaves something owed");
  const ref = { epochId: "0", commitment: toHex(epochFileCommitment(r0.text)) };
  const previous = { fetchFile: async () => r0.text, onChainCommitment: async () => epochFileCommitment(r0.text) };
  const expected = (epochId: bigint, over: Partial<{ mint: PublicKey; asset: 0 | 1 }> = {}) => ({ mint, asset: 0 as const, epochId, ...over });
  // the honest files pass with the round named
  assert.deepEqual(await verifyEpochFile(r0.text, { fetchSample: r0.fetchSample, programId, expected: expected(0n), previous }), { ok: true, problems: [] });
  const r1 = buildRound({ version: 3, epochId: "1", programId, mint, accruals: Object.fromEntries([...r0.feePlan.accrualsAfter]), previous: ref, trueEpoch: true });
  assert.deepEqual(await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, programId, expected: expected(1n), previous }), { ok: true, problems: [] });

  // a file posted as round 1 that calls itself round 0 needs no previous round and drops what round 0 left owed:
  // consistent with itself, and refused only because the caller says which round it is checking
  const relabelled = buildRound({ version: 3, epochId: "0", programId, mint, trueEpoch: true });
  assert.deepEqual(await verifyEpochFile(relabelled.text, { fetchSample: relabelled.fetchSample, programId, previous }), { ok: true, problems: [] }, "this is the gap");
  assert.deepEqual((await verifyEpochFile(relabelled.text, { fetchSample: relabelled.fetchSample, programId, previous, expected: expected(1n) })).problems, [
    "the file says it is round 0, and the round checked is round 1",
    "the file's epoch address is not the address of the round checked",
  ]);
  // another coin's file, another kind of round, and a made-up epoch address
  assert.match((await verifyEpochFile(r0.text, { fetchSample: r0.fetchSample, programId, expected: expected(0n, { mint: Keypair.generate().publicKey }) })).problems.join("|"), /^the file is for coin .*\|the file's epoch address is not the address of the round checked$/);
  assert.match((await verifyEpochFile(r0.text, { fetchSample: r0.fetchSample, programId, expected: expected(0n, { asset: 1 }) })).problems.join("|"), /the file says it is a fee round, and the round checked is a dev-token round/);
  const loose = buildRound({ version: 3, epochId: "0", programId, mint });
  assert.deepEqual((await verifyEpochFile(loose.text, { fetchSample: loose.fetchSample, programId, expected: expected(0n) })).problems, ["the file's epoch address is not the address of the round checked"]);

  // a version 2 file for a later round states any opening accruals it likes: it says so, and minVersion refuses it
  const v2 = buildRound({ version: 2, epochId: "1", programId, mint, accruals: { [D]: 900_000n }, trueEpoch: true });
  assert.deepEqual(await verifyEpochFile(v2.text, { fetchSample: v2.fetchSample, programId, expected: expected(1n), previous }), oldFile(2));
  assert.deepEqual((await verifyEpochFile(v2.text, { fetchSample: v2.fetchSample, programId, expected: expected(1n), previous, minVersion: 3 })).problems, ["the file is version 2, and nothing older than version 3 is accepted here"]);
  assert.deepEqual(await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, programId, expected: expected(1n), previous, minVersion: 3 }), { ok: true, problems: [] });
});

// ---- SR-04: rounds form a chain ---------------------------------------------------------------------
test("SR-04: a round's opening accruals must be what the round before it closed with", async () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  // round 0: a small bucket, so most wallets are owed less than a leaf and close with accruals
  const r0 = buildRound({ version: 3, epochId: "0", programId, mint, bucket: 60n });
  assert.ok(r0.feePlan.accrualsAfter.size > 0, "round 0 leaves something owed");
  assert.deepEqual(await verifyEpochFile(r0.text, { fetchSample: r0.fetchSample }), { ok: true, problems: [] });
  const ref = { epochId: "0", commitment: toHex(epochFileCommitment(r0.text)) };
  const closed = Object.fromEntries([...r0.feePlan.accrualsAfter]);
  const files = new Map([[ref.commitment, r0.text]]);
  const previous = { fetchFile: async (p: { commitment: string }) => files.get(p.commitment) ?? null, onChainCommitment: async () => epochFileCommitment(r0.text) };

  // the honest round 1 starts from exactly what round 0 closed with
  const r1 = buildRound({ version: 3, epochId: "1", programId, mint, accruals: closed, previous: ref });
  assert.deepEqual(await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, previous }), { ok: true, problems: [] });
  // without a way to fetch round 0 the file still checks against itself, and the result says what was left out
  const alone = await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample });
  assert.equal(alone.ok, true);
  assert.deepEqual(alone.notChecked, ["the opening accruals were not checked against the previous round's file: no way to fetch it was given"]);
  const noChain = await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, previous: { fetchFile: previous.fetchFile } });
  assert.deepEqual([noChain.ok, noChain.notChecked], [true, ["round 0's file was not tied to the chain: no on-chain commitment was given"]]);

  // a round that states opening accruals round 0 never closed with is refused, though it is consistent with itself
  const inflated = buildRound({ version: 3, epochId: "1", programId, mint, accruals: { ...closed, [D]: 900_000n }, previous: ref });
  assert.deepEqual(await verifyEpochFile(inflated.text, { fetchSample: inflated.fetchSample }).then((r) => r.problems), [], "self-consistent: this is why the chain is needed");
  assert.deepEqual((await verifyEpochFile(inflated.text, { fetchSample: inflated.fetchSample, previous })).problems, [`the opening accruals are not what round 0 closed with (1 wallets differ, first ${D})`]);
  // dropping what somebody was owed is refused the same way
  const dropped = buildRound({ version: 3, epochId: "1", programId, mint, accruals: {}, previous: ref });
  assert.match((await verifyEpochFile(dropped.text, { fetchSample: dropped.fetchSample, previous })).problems.join("|"), /^the opening accruals are not what round 0 closed with \(\d+ wallets differ/);

  // the previous file must be the one named, and the one the chain carries
  assert.deepEqual((await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, previous: { fetchFile: async () => null } })).problems, ["the previous round's file (round 0) could not be fetched, so the opening accruals are unproven"]);
  assert.deepEqual((await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, previous: { fetchFile: async () => inflated.text } })).problems, ["the previous round's file does not hash to the commitment this file names"]);
  assert.deepEqual((await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, previous: { ...previous, onChainCommitment: async () => new Uint8Array(32).fill(9) } })).problems, ["round 0 on chain does not carry the commitment this file names for it"]);
  const gone = await verifyEpochFile(r1.text, { fetchSample: r1.fetchSample, previous: { ...previous, onChainCommitment: async () => null } });
  assert.deepEqual([gone.ok, gone.notChecked], [true, ["round 0's epoch account could not be read, so its file was not tied to the chain"]]);
  // a file of another coin cannot stand in as the previous round
  const elsewhere = buildRound({ version: 3, epochId: "0", bucket: 60n });
  const wrongRef = { epochId: "0", commitment: toHex(epochFileCommitment(elsewhere.text)) };
  const r1wrong = buildRound({ version: 3, epochId: "1", programId, mint, accruals: Object.fromEntries([...elsewhere.feePlan.accrualsAfter]), previous: wrongRef });
  assert.deepEqual((await verifyEpochFile(r1wrong.text, { fetchSample: r1wrong.fetchSample, previous: { fetchFile: async () => elsewhere.text } })).problems, ["the previous round's file is not the fee round of this coin that this file names"]);
  // an older file has no closing accruals to chain to
  const old = buildRound({ programId, mint, epochId: "0" });
  const r1old = buildRound({ version: 3, epochId: "1", programId, mint, previous: { epochId: "0", commitment: toHex(epochFileCommitment(old.text)) } });
  assert.deepEqual((await verifyEpochFile(r1old.text, { fetchSample: r1old.fetchSample, previous: { fetchFile: async () => old.text } })).problems, ["the previous round's file states no closing accruals, so this round cannot be chained to it"]);

  // the shape of the chain: ids count up one by one, and only round 0 has nothing before it
  const change = async (base: ReturnType<typeof buildRound>, f: (x: EpochFile) => void) => {
    const x = JSON.parse(base.text) as EpochFile;
    f(x);
    return (await verifyEpochFile(canonicalJson(x), { fetchSample: base.fetchSample, previous })).problems;
  };
  assert.deepEqual(await change(r1, (x) => (x.previous = null)), ["round 1 names no previous round, and only a coin's first round has none"]);
  assert.deepEqual(await change(r1, (x) => (x.previous = { epochId: "5", commitment: ref.commitment })), ["round 1 names round 5 as the one before it"]);
  assert.deepEqual(await change(r1, (x) => delete x.previous), ["a version 3 file does not say which round came before it"]);
  assert.deepEqual(await change(r1, (x) => (x.previous = { epochId: "0", commitment: "xyz" })), ["a version 3 file does not say which round came before it"]);
  assert.deepEqual(await change(r1, (x) => delete x.accrualsAfter), ["a version 3 fee file does not state its closing accruals"]);
  const first = Object.keys(r1.file.accrualsAfter!)[0] ?? A;
  assert.match((await change(r1, (x) => (x.accrualsAfter = { ...x.accrualsAfter, [first]: "999999" }))).join("|"), /^the closing accruals are not what the round leaves owed \(1 wallets differ/);
  assert.deepEqual(await change(buildRound({ version: 3, epochId: "0", accruals: { [A]: 5n } }), () => {}), ["a coin's first round starts from no accruals"]);
  assert.deepEqual(await change(buildRound(), (x) => (x.accrualsAfter = {})), ["a version 1 file carries version 3 fields"]);

  // the plan's own start from nothing: closing accruals of weighted wallets above the bucket (the plan discards them)
  const tiny = buildRound({ version: 3, epochId: "1", programId, mint, accruals: {}, previous: ref, bucket: 20n });
  let owed = 0n;
  for (const [w, a] of r0.feePlan.accrualsAfter) if (tiny.file.weights.some((l) => l.wallet === w)) owed += a;
  assert.ok(owed > 20n, "what round 0 left owed is more than this bucket holds");
  assert.deepEqual((await verifyEpochFile(tiny.text, { fetchSample: tiny.fetchSample, previous })).problems, []);

  // a dev-token round stands outside the chain
  const dev = buildRound({ version: 3, asset: 1 });
  assert.deepEqual(await verifyEpochFile(dev.text, { fetchSample: dev.fetchSample, previous }), { ok: true, problems: [] });
  assert.deepEqual(await change(dev, (x) => (x.previous = ref)), ["a dev-token round carries no accruals and follows no round"]);
});

// ---- SR-04, the program half: the bucket a file shares out against the bucket the chain held ----------------
test("SR-04: a fee file may not share out a larger bucket than the chain held before the round", async () => {
  const r = buildRound({ version: 3, epochId: "0", previous: null });
  const bucket = BigInt(r.file.bucket);
  const onChain = { commitment: epochFileCommitment(r.text), merkleRoot: r.tree.root };
  const run = (bucketBefore?: bigint) => verifyEpochFile(r.text, { fetchSample: r.fetchSample, onChain: { ...onChain, ...(bucketBefore === undefined ? {} : { bucketBefore }) } });
  // the same bucket: nothing to say
  assert.deepEqual(await run(bucket), { ok: true, problems: [] });
  // the chain held less than the file shares out: refused
  assert.deepEqual((await run(bucket - 1n)).problems, [`the file shares out a bucket of ${bucket} and the chain held ${bucket - 1n} before the round`]);
  // the chain held more (fees booked between the plan and the post): accepted, and said
  const more = await run(bucket + 5n);
  assert.equal(more.ok, true);
  assert.deepEqual(more.notChecked, [`the file's bucket (${bucket}) is smaller than the chain's before the round (${bucket + 5n}): fees booked between the plan and the post, which only makes the round smaller`]);
  // no event given: the round is not refused, and the result says the bucket was not compared
  const none = await run();
  assert.equal(none.ok, true);
  assert.deepEqual(none.notChecked, ["the file's bucket was not compared with the chain: the round's posted event was not given"]);
  // a dev-token round has no holder bucket on chain to compare
  const dev = buildRound({ asset: 1 });
  assert.deepEqual(await verifyEpochFile(dev.text, { fetchSample: dev.fetchSample, onChain: { commitment: epochFileCommitment(dev.text), merkleRoot: dev.tree.root, bucketBefore: 1n } }), { ok: true, problems: [] });
});

test("SR-04: the posted event of a round is read from the transaction that made its epoch account", async () => {
  const programId = Keypair.generate().publicKey;
  const other = Keypair.generate().publicKey;
  const epoch = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const idl = bopVaultIdl(programId) as unknown as { events: { name: string; discriminator: number[] }[] };
  const coder = new BorshCoder(idl as unknown as Idl);
  const posted = (e: PublicKey, bucketBefore: number) =>
    `Program data: ${Buffer.concat([
      Buffer.from(idl.events.find((x) => x.name === "RewardsEpochPosted")!.discriminator),
      coder.types.encode("RewardsEpochPosted", { mint, epoch: e, epoch_id: new BN(3), merkle_root: Array(32).fill(1), total_amount: new BN(500), num_leaves: 2, claim_start: new BN(10), expires_at: new BN(20), min_leaf_amount: new BN(1), commitment: Array(32).fill(2), weighting: 0, asset: 0, bucket_before: new BN(bucketBefore) }),
    ]).toString("base64")}`;
  const wrap = (program: PublicKey, line: string) => [`Program ${program.toBase58()} invoke [1]`, "Program log: Instruction: PostRewardsEpoch", line, `Program ${program.toBase58()} success`];
  const node = (history: { signature: string; err?: unknown; logs?: string[] }[]) => {
    const asked: string[] = [];
    return {
      asked,
      connection: {
        // newest first, as a node answers
        getSignaturesForAddress: async (_a: PublicKey, o: { limit: number; before?: string }) => {
          const all = [...history].reverse();
          const from = o.before ? all.findIndex((h) => h.signature === o.before) + 1 : 0;
          return all.slice(from, from + o.limit).map((h) => ({ signature: h.signature, err: h.err ?? null }));
        },
        getTransaction: async (sig: string) => {
          asked.push(sig);
          const h = history.find((x) => x.signature === sig);
          return h?.logs ? { slot: 1, meta: { err: h.err ?? null, logMessages: h.logs } } : null;
        },
      } as never,
    };
  };
  // the creation, then later transactions that name the account (claims, spam)
  const later = Array.from({ length: 30 }, (_, i) => ({ signature: `later${i}`, logs: [] as string[] }));
  const good = node([{ signature: "post", logs: wrap(programId, posted(epoch, 12_345)) }, ...later]);
  assert.equal(await fetchPostedBucketBefore(good.connection, programId, epoch), 12_345n);
  assert.deepEqual(good.asked, ["post"], "the oldest transaction is read first");
  // transactions that named the address before its round existed are stepped over; a failed one is never read
  const early = node([{ signature: "spam0", logs: [] }, { signature: "failed", err: { InstructionError: [0, "Custom"] }, logs: wrap(programId, posted(epoch, 1)) }, { signature: "post", logs: wrap(programId, posted(epoch, 777)) }]);
  assert.equal(await fetchPostedBucketBefore(early.connection, programId, epoch), 777n);
  assert.deepEqual(early.asked, ["spam0", "post"]);
  // an event of another epoch account, or printed by another program, is not this round's
  assert.equal(await fetchPostedBucketBefore(node([{ signature: "x", logs: wrap(programId, posted(Keypair.generate().publicKey, 5)) }]).connection, programId, epoch), null);
  assert.equal(await fetchPostedBucketBefore(node([{ signature: "x", logs: wrap(other, posted(epoch, 5)) }]).connection, programId, epoch), null);
  // nothing to read, a node that no longer serves the transaction, a history past the limit: null, never a guess
  assert.equal(await fetchPostedBucketBefore(node([]).connection, programId, epoch), null);
  // an event from a build before the field existed is 8 bytes shorter: the decoder would read the missing bytes as 0, the reader says null
  const oldLayout = `Program data: ${Buffer.from(posted(epoch, 4_242).slice("Program data: ".length), "base64").subarray(0, -8).toString("base64")}`;
  assert.equal(await fetchPostedBucketBefore(node([{ signature: "old", logs: wrap(programId, oldLayout) }]).connection, programId, epoch), null);
  assert.equal(await fetchPostedBucketBefore(node([{ signature: "gone" }]).connection, programId, epoch), null);
  const long = node([{ signature: "post", logs: wrap(programId, posted(epoch, 9)) }, ...Array.from({ length: 2_500 }, (_, i) => ({ signature: `s${i}`, logs: [] as string[] }))]);
  assert.equal(await fetchPostedBucketBefore(long.connection, programId, epoch, { maxSignatures: 2_000 }), null);
  assert.equal(await fetchPostedBucketBefore(long.connection, programId, epoch), 9n);
});
