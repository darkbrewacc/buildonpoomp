// A5, the time-travel half: the PRODUCTION build (no `short-timelocks`) with its real locks waited out on a local
// validator whose clock is moved between phases. scripts/test-prod-timetravel.sh runs this file five times, once
// per phase (A5_PHASE=1..5), and between two phases it stops the validator and starts it again on the same ledger
// with `--warp-slot` (the warp starts from the newest full snapshot, so each phase ends by waiting for one). A warped validator's clock runs at 0.3 seconds a slot from the start of the epoch (the
// runtime lets the clock fall at most 25% behind 0.4 seconds a slot), so a warp of N slots is N x 0.3 seconds of
// chain time. No test dependency is added: this is solana-test-validator alone.
//
// What is waited out, each from both sides (refused just before, accepted after):
//   24 hours   the claim delay of a reward round, and the gap between two rounds
//   48 hours   the lock on a new rewards authority
//   3 days     the shortest claim window, then the round's expiry
//   14 days    the shortest stall period (the creator's opt-in rule), on a coin nobody posts a round for
// Local validator only: helpers.localConnection refuses anything else. Keys are the local test keys in .keys/.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Buffer } from "node:buffer";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram } from "@solana/web3.js";
import { PROGRAM_ID, airdrop, bal, buildTree, epochPda, expectFail, inboxPda, mustSend, platformPda, programDataPda, tokenBalance, vaultPda, type RewardLeaf } from "../helpers";
import { Q_SOL, SOL, admin, ata, big, bn, collectIx, conn, cranker, curveOf, fetchVault, guardian, initVaultIx, launch, launcher, m, namedKey, program, rewardsAuthority, setKindsIx, setupPlatform, split, trader, traderBuyCurve, traderSellCurveIx, treasuryKp, type Quote } from "../v2-helpers";
import { releaseStalledRewardsIx } from "../v3-helpers";

const PHASE = Number(process.env.A5_PHASE ?? 0);
const STATE_FILE = process.env.A5_STATE ?? "";
if (![1, 2, 3, 4, 5].includes(PHASE) || !STATE_FILE) throw new Error("run this through scripts/test-prod-timetravel.sh (A5_PHASE and A5_STATE are not set)");

const HOUR = 3_600;
const DAY = 24 * HOUR;
// programs/vault/src/constants.rs, the block WITHOUT the short-timelocks feature
const REWARDS_CLAIM_DELAY_SECS = DAY;
const REWARDS_AUTHORITY_TIMELOCK_SECS = 2 * DAY;
const MIN_CLAIM_WINDOW_SECS = 3 * DAY;
const MIN_REWARDS_STALL_SECS = 14 * DAY;
const REWARDS_STALL_FLOOR_LAMPORTS = 50_000_000n;
/** Seconds of chain time one slot is worth on a warped validator. */
const WARPED_SECS_PER_SLOT = 0.3;
/** How far past a lock each phase lands, so the test has room to run before the next lock. */
const PAST = 15 * 60;

interface State {
  mintA: string;
  mintB: string;
  leaves: { index: number; holder: string; amount: string }[];
  postedAt0: number;
  proposedAt: number;
  dueSinceB: number;
  postedAt1?: number;
  /** Chain time the next phase must start at or after, and the slot to warp to for it. */
  nextNotBefore: number;
  warpSlot: number;
}
const load = (): State => JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as State;

const holders = [namedKey("test-a5-holder-0"), namedKey("test-a5-holder-1")];
const nextRewards = namedKey("test-a5-next-rewards");
const HOLDERS = split(0, 10_000, 0);
const HOLDER_PAIR = [HOLDERS, HOLDERS] as [typeof HOLDERS, typeof HOLDERS];
const COMMIT = [...Buffer.alloc(32, 5)];
const fetchP = () => (program.account as any).platform.fetch(platformPda());

async function clock() {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  const d = info!.data;
  return { slot: Number(d.readBigUInt64LE(0)), epochStart: Number(d.readBigInt64LE(8)), now: Number(d.readBigInt64LE(32)) };
}
/** Writes the state with the slot the script must warp to so that the chain clock is at `notBefore` or later. */
async function save(s: Omit<State, "warpSlot" | "nextNotBefore">, notBefore: number) {
  const c = await clock();
  // A warp starts from the node's newest full snapshot (the test validator writes one every 100 slots): anything
  // newer is dropped when the validator comes back. So the phase is over only when a snapshot holds its work.
  const snapshotSlot = async (): Promise<number> => {
    // web3.js has no call for it; the node answers an error until its first snapshot exists
    const r = await fetch(conn.rpcEndpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHighestSnapshotSlot" }) });
    const j = (await r.json()) as { result?: { full?: number } };
    return j.result?.full ?? 0;
  };
  let kept = await snapshotSlot();
  for (let i = 0; i < 1_200 && kept <= c.slot; i++) {
    await new Promise((r) => setTimeout(r, 500));
    kept = await snapshotSlot();
  }
  assert.ok(kept > c.slot, `no full snapshot past slot ${c.slot} within 10 minutes (the newest is at ${kept}): the next phase would start without this one's work`);
  const warpSlot = Math.max(c.slot + 10_000, Math.ceil((notBefore - c.epochStart) / WARPED_SECS_PER_SLOT) + 1_000);
  fs.writeFileSync(STATE_FILE, JSON.stringify({ ...s, nextNotBefore: notBefore, warpSlot }, null, 2));
  console.log(`      phase ${PHASE} done at chain time ${c.now} (slot ${c.slot}); next phase needs ${notBefore}, a warp to slot ${warpSlot}`);
}
/** The warp landed where the last phase asked: the chain clock is past `nextNotBefore`. */
async function arrived(s: State): Promise<number> {
  let c = await clock();
  for (let i = 0; i < 240 && c.now < s.nextNotBefore; i++) {
    await new Promise((r) => setTimeout(r, 500));
    c = await clock();
  }
  assert.ok(c.now >= s.nextNotBefore, `the chain clock is at ${c.now}, before the ${s.nextNotBefore} this phase needs (slot ${c.slot}): the warp did not move it far enough`);
  console.log(`      phase ${PHASE} starts at chain time ${c.now}, slot ${c.slot}`);
  return c.now;
}

const postIx = (mint: PublicKey, id: number, by: PublicKey, root: number[], total: bigint, leaves: number, windowSecs: number) =>
  m
    .postRewardsEpoch(root, bn(total), leaves, bn(windowSecs), COMMIT, bn(0))
    .accountsPartial({ rewardsAuthority: by, platform: platformPda(), vault: vaultPda(mint), epoch: epochPda(vaultPda(mint), id), systemProgram: SystemProgram.programId })
    .instruction();
const claimIx = (mint: PublicKey, id: number, l: RewardLeaf, proof: number[][]) =>
  m.claimReward(l.index, bn(l.amount), proof).accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), epoch: epochPda(vaultPda(mint), id), holder: l.holder, systemProgram: SystemProgram.programId }).instruction();
const expireIx = (mint: PublicKey, id: number, payer: PublicKey) => m.expireRewardsEpoch().accountsPartial({ vault: vaultPda(mint), epoch: epochPda(vaultPda(mint), id), payer }).instruction();
const applyIx = () => m.applyRewardsAuthority().accountsPartial({ platform: platformPda() }).instruction();
const leavesOf = (s: State): RewardLeaf[] => s.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: BigInt(l.amount) }));
const round0 = (s: State) => {
  const mint = new PublicKey(s.mintA);
  const leaves = leavesOf(s);
  return { mint, leaves, tree: buildTree(epochPda(vaultPda(mint), 0), leaves) };
};

/** Buys and sells on the curve (both sides pay the creator fee) and collects, until the holder bucket holds `target`. */
async function fillHolders(mint: PublicKey, q: Quote, target: bigint, step: bigint) {
  for (let round = 1; round <= 16 && big((await fetchVault(mint)).rewardsAmount) < target; round++) {
    await traderBuyCurve(mint, q, step);
    assert.equal((await curveOf(mint)).complete, false, "the curve must keep trading");
    const held = await tokenBalance(conn, ata(mint, trader.publicKey));
    if (held > 0n) await mustSend(conn, `the trader sells (round ${round})`, [await traderSellCurveIx(mint, q, held)], [trader]);
    await mustSend(conn, `collect (round ${round})`, [await collectIx(mint, q)], [cranker], 800_000);
  }
  const v = await fetchVault(mint);
  assert.ok(big(v.rewardsAmount) >= target, `the holder bucket reached ${v.rewardsAmount}, under ${target}`);
  return v;
}

before(async () => {
  if ((await bal(conn, admin.publicKey)) < SOL(50)) await airdrop(conn, admin.publicKey, 100);
  if (PHASE === 1 && !(await conn.getAccountInfo(platformPda()))) {
    // the production floor: 3 days. The test build would take 5 seconds here; scripts/test-prod-locks.sh checks that it is refused.
    await mustSend(
      conn,
      "initialize_platform (production floor)",
      [
        await m
          .initializePlatform({ admin: admin.publicKey, guardian: guardian.publicKey, treasury: treasuryKp.publicKey, rewardsAuthority: rewardsAuthority.publicKey, platformFeeBps: 100, minClaimWindowSecs: bn(MIN_CLAIM_WINDOW_SECS) })
          .accountsPartial({ upgradeAuthority: admin.publicKey, platform: platformPda(), program: PROGRAM_ID, programData: programDataPda(), systemProgram: SystemProgram.programId })
          .instruction(),
        await setKindsIx(0b1111),
      ],
      [admin],
    );
  }
  // funds the shared wallets; the platform exists by now in every phase, so it initialises nothing
  await setupPlatform();
  for (const k of [nextRewards, ...holders]) if ((await bal(conn, k.publicKey)) < SOL(1)) await airdrop(conn, k.publicKey, 5);
});

test("phase 1, hour 0: a round is posted, a new rewards authority is proposed, a stall clock starts; nothing can be had early", { skip: PHASE !== 1 }, async () => {
  // coin A: every fee to eligible holders, one round of two leaves with the shortest window the platform allows
  const a = await launch({ rules: { splits: HOLDER_PAIR } });
  const va = await fillHolders(a.mint, Q_SOL, 12_000_000n, SOL(5));
  const leaves: RewardLeaf[] = holders.map((h, index) => ({ index, holder: h.publicKey, amount: 2_000_000n }));
  const tree = buildTree(epochPda(vaultPda(a.mint), 0), leaves);
  await expectFail(conn, "a claim window one second under 3 days", [await postIx(a.mint, 0, rewardsAuthority.publicKey, tree.root, 4_000_000n, 2, MIN_CLAIM_WINDOW_SECS - 1)], [rewardsAuthority], /ClaimWindowTooShort/);
  const post = await mustSend(conn, "post round 0", [await postIx(a.mint, 0, rewardsAuthority.publicKey, tree.root, 4_000_000n, 2, MIN_CLAIM_WINDOW_SECS)], [rewardsAuthority]);
  const postedAt0 = (await conn.getBlockTime(post.slot!))!;
  const e = await (program.account as any).rewardEpoch.fetch(epochPda(vaultPda(a.mint), 0));
  assert.equal(Number(e.claimStart), postedAt0 + REWARDS_CLAIM_DELAY_SECS, "claims open 24 hours after the post");
  assert.equal(Number(e.expiresAt), postedAt0 + REWARDS_CLAIM_DELAY_SECS + MIN_CLAIM_WINDOW_SECS, "and close 3 days after that");
  assert.equal(big((await fetchVault(a.mint)).rewardsAmount), big(va.rewardsAmount) - 4_000_000n);
  await expectFail(conn, "claim in the first minute", [await claimIx(a.mint, 0, leaves[0]!, tree.proof(0))], [cranker], /ClaimNotOpen/);
  await expectFail(conn, "a second round in the first minute", [await postIx(a.mint, 1, rewardsAuthority.publicKey, tree.root, 1_000_000n, 1, MIN_CLAIM_WINDOW_SECS)], [rewardsAuthority], /EpochTooSoon/);

  // the rewards authority: a new key is proposed and waits 48 hours
  const upd = await m
    .updatePlatform({ newAdmin: null, treasury: null, rewardsAuthority: nextRewards.publicKey, platformFeeBps: null, minClaimWindowSecs: null, allowedQuoteKinds: null })
    .accountsPartial({ admin: admin.publicKey, platform: platformPda() })
    .instruction();
  const prop = await mustSend(conn, "propose a new rewards authority", [upd], [admin]);
  const proposedAt = (await conn.getBlockTime(prop.slot!))!;
  assert.equal(Number((await fetchP()).rewardsAuthorityEffectiveAt), proposedAt + REWARDS_AUTHORITY_TIMELOCK_SECS);
  await expectFail(conn, "apply in the first minute", [await applyIx()], [cranker], /TimelockNotElapsed/);

  // coin B: the creator's stall rule at its shortest period, 14 days, and a bucket over the floor that nobody posts a round for
  const short = Keypair.generate();
  await expectFail(conn, "a stall period one second under 14 days", [await initVaultIx(short.publicKey, { rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS - 1 } })], [launcher, short], /InvalidRewardsStall/);
  const b = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  const vb = await fillHolders(b.mint, Q_SOL, REWARDS_STALL_FLOOR_LAMPORTS, SOL(20));
  const dueSinceB = Number(vb.rewardsDueSince);
  assert.ok(dueSinceB > 0, "the stall clock started when the bucket crossed the floor");
  await expectFail(conn, "release in the first minute", [await releaseStalledRewardsIx(b.mint)], [cranker], /RewardsNotStalled/);

  await save(
    { mintA: a.mint.toBase58(), mintB: b.mint.toBase58(), leaves: leaves.map((l) => ({ index: l.index, holder: l.holder.toBase58(), amount: l.amount.toString() })), postedAt0, proposedAt, dueSinceB },
    Math.max(postedAt0, proposedAt) + REWARDS_CLAIM_DELAY_SECS + PAST,
  );
});

test("phase 2, past 24 hours: claims are open and a second round may be posted; the new rewards authority still waits", { skip: PHASE !== 2 }, async () => {
  const s = load();
  const now = await arrived(s);
  assert.ok(now < s.proposedAt + REWARDS_AUTHORITY_TIMELOCK_SECS - HOUR, "well inside the 48 hours");
  const { mint, leaves, tree } = round0(s);
  const beforeBal = await bal(conn, leaves[0]!.holder);
  await mustSend(conn, "holder 0 claims after 24 hours", [await claimIx(mint, 0, leaves[0]!, tree.proof(0))], [cranker]);
  assert.equal((await bal(conn, leaves[0]!.holder)) - beforeBal, leaves[0]!.amount);
  await expectFail(conn, "apply after 24 hours", [await applyIx()], [cranker], /TimelockNotElapsed/);
  assert.equal((await fetchP()).rewardsAuthority.toBase58(), rewardsAuthority.publicKey.toBase58());
  await expectFail(conn, "expire round 0 on day 1", [await expireIx(mint, 0, rewardsAuthority.publicKey)], [cranker], /EpochNotExpired/);
  // one round per 24 hours: the gap has passed, so the next one is taken
  const one: RewardLeaf[] = [{ index: 0, holder: holders[1]!.publicKey, amount: 1_000_000n }];
  const post = await mustSend(conn, "post round 1 after 24 hours", [await postIx(mint, 1, rewardsAuthority.publicKey, buildTree(epochPda(vaultPda(mint), 1), one).root, 1_000_000n, 1, MIN_CLAIM_WINDOW_SECS)], [rewardsAuthority]);
  await expectFail(conn, "release coin B on day 1", [await releaseStalledRewardsIx(new PublicKey(s.mintB))], [cranker], /RewardsNotStalled/);
  await save({ ...s, postedAt1: (await conn.getBlockTime(post.slot!))! }, s.proposedAt + REWARDS_AUTHORITY_TIMELOCK_SECS + PAST);
});

test("phase 3, past 48 hours: the new rewards authority takes the role, and the old key can post nothing", { skip: PHASE !== 3 }, async () => {
  const s = load();
  await arrived(s);
  const { mint, tree } = round0(s);
  await mustSend(conn, "apply after 48 hours (anyone may send it)", [await applyIx()], [cranker]);
  const p = await fetchP();
  assert.equal(p.rewardsAuthority.toBase58(), nextRewards.publicKey.toBase58());
  assert.equal(p.pendingRewardsAuthority.toBase58(), PublicKey.default.toBase58());
  await expectFail(conn, "the old rewards key posts", [await postIx(mint, 2, rewardsAuthority.publicKey, tree.root, 1_000_000n, 1, MIN_CLAIM_WINDOW_SECS)], [rewardsAuthority], /NotRewardsAuthority/);
  await expectFail(conn, "expire round 0 on day 2", [await expireIx(mint, 0, rewardsAuthority.publicKey)], [cranker], /EpochNotExpired/);
  await save(s, s.postedAt0 + REWARDS_CLAIM_DELAY_SECS + MIN_CLAIM_WINDOW_SECS + PAST);
});

test("phase 4, past day 4: the 3 day claim window has closed; the unclaimed leaf goes back to the bucket; the new key posts", { skip: PHASE !== 4 }, async () => {
  const s = load();
  const now = await arrived(s);
  const { mint, leaves, tree } = round0(s);
  await expectFail(conn, "holder 1 claims after the window", [await claimIx(mint, 0, leaves[1]!, tree.proof(1))], [cranker], /EpochExpired/);
  const v0 = await fetchVault(mint);
  await mustSend(conn, "expire round 0", [await expireIx(mint, 0, rewardsAuthority.publicKey)], [cranker]);
  const v1 = await fetchVault(mint);
  assert.equal(big(v1.rewardsAmount) - big(v0.rewardsAmount), leaves[1]!.amount, "the unclaimed 2,000,000 lamports are back in the holder bucket");
  assert.equal(big(v0.rewardsReservedAmount) - big(v1.rewardsReservedAmount), leaves[1]!.amount);
  assert.equal(await conn.getAccountInfo(epochPda(vaultPda(mint), 0)), null, "the round's account is closed");
  const one: RewardLeaf[] = [{ index: 0, holder: holders[0]!.publicKey, amount: 1_000_000n }];
  await mustSend(conn, "the new rewards key posts round 2", [await postIx(mint, 2, nextRewards.publicKey, buildTree(epochPda(vaultPda(mint), 2), one).root, 1_000_000n, 1, MIN_CLAIM_WINDOW_SECS)], [nextRewards]);
  assert.ok(now < s.dueSinceB + MIN_REWARDS_STALL_SECS - DAY, "well inside coin B's 14 days");
  await expectFail(conn, "release coin B on day 4", [await releaseStalledRewardsIx(new PublicKey(s.mintB))], [cranker], /RewardsNotStalled/);
  await save(s, s.dueSinceB + MIN_REWARDS_STALL_SECS + PAST);
});

test("phase 5, past day 14: coin B's stall period is over, and anyone may release its holder bucket to buy and burn", { skip: PHASE !== 5 }, async () => {
  const s = load();
  await arrived(s);
  const mint = new PublicKey(s.mintB);
  const v0 = await fetchVault(mint);
  assert.equal(Number(v0.rewardsDueSince), s.dueSinceB, "nothing moved the clock in 14 days");
  const stranger = Keypair.generate();
  await airdrop(conn, stranger.publicKey, 1);
  await mustSend(conn, "release_stalled_rewards by a stranger", [await releaseStalledRewardsIx(mint)], [stranger]);
  const v1 = await fetchVault(mint);
  assert.equal(big(v1.rewardsAmount), 0n);
  assert.equal(big(v1.buybackAmount) - big(v0.buybackAmount), big(v0.rewardsAmount), "the whole bucket moved to buy and burn; nothing left the vault");
});
