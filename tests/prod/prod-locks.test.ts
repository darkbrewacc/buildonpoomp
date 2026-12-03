// A5, the functional half: the PRODUCTION build (target/deploy/bop_vault.so, no
// `short-timelocks` feature) on a local validator. scripts/test-prod-locks.sh
// deploys it and runs this file; scripts/test-vault.sh never does (it lists
// tests/*.test.ts only, and those need the test build's short locks).
//
// What this can show without moving the clock: the binary is not the test
// build, and its long locks are the ones in force (a 3 day floor on the claim
// window, 48 hours before a new rewards authority can take the role). Waiting
// those periods out, and the 24 hour claim delay, needs a clock that can be
// moved: that is tests/prod/prod-timetravel.test.ts (scripts/test-prod-timetravel.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import BN from "bn.js";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { PROGRAM_ID, airdrop, expectFail, loadKeypair, localConnection, makeProgram, mustSend, platformPda, programDataPda } from "../helpers";

const conn = localConnection();
const admin = loadKeypair("bop-admin");
const program = makeProgram(conn, admin);
const m = program.methods as any;
const guardian = Keypair.generate();
const rewardsAuthority = Keypair.generate();
const treasury = Keypair.generate().publicKey;
const cranker = Keypair.generate();
const bn = (n: number) => new BN(n);

const DAY = 24 * 60 * 60;
// programs/vault/src/constants.rs, the block WITHOUT the short-timelocks feature
const MIN_CLAIM_WINDOW_SECS = 3 * DAY;
const REWARDS_AUTHORITY_TIMELOCK_SECS = 2 * DAY;

const initIx = (minClaimWindowSecs: number) =>
  m
    .initializePlatform({ admin: admin.publicKey, guardian: guardian.publicKey, treasury, rewardsAuthority: rewardsAuthority.publicKey, platformFeeBps: 100, minClaimWindowSecs: bn(minClaimWindowSecs) })
    .accountsPartial({ upgradeAuthority: admin.publicKey, platform: platformPda(), program: PROGRAM_ID, programData: programDataPda(), systemProgram: SystemProgram.programId })
    .instruction();
const updateIx = (a: Record<string, unknown>) =>
  m
    .updatePlatform({ newAdmin: null, treasury: null, rewardsAuthority: null, platformFeeBps: null, minClaimWindowSecs: null, allowedQuoteKinds: null, ...a })
    .accountsPartial({ admin: admin.publicKey, platform: platformPda() })
    .instruction();
const fetchP = () => (program.account as any).platform.fetch(platformPda());

test("the production build is deployed and funded", async () => {
  await airdrop(conn, cranker.publicKey, 5);
  await airdrop(conn, guardian.publicKey, 5);
  const info = await conn.getAccountInfo(PROGRAM_ID);
  assert.ok(info?.executable, "bop_vault is not deployed: run scripts/test-prod-locks.sh");
});

test("production: the claim window has its 3 day floor, and the build does not call itself a test build", async () => {
  // the test build accepts 5 seconds here; production must not
  await expectFail(conn, "a 5 second claim window", [await initIx(5)], [admin], /ClaimWindowTooShort/);
  await expectFail(conn, "one second under 3 days", [await initIx(MIN_CLAIM_WINDOW_SECS - 1)], [admin], /ClaimWindowTooShort/);
  const r = await mustSend(conn, "initialize_platform with the 3 day floor", [await initIx(MIN_CLAIM_WINDOW_SECS)], [admin]);
  assert.equal((r.logs ?? []).some((l: string) => /TEST BUILD/.test(l)), false, "the production build logs no TEST BUILD warning");
  const p = await fetchP();
  assert.equal(Number(p.minClaimWindowSecs.toString()), MIN_CLAIM_WINDOW_SECS);
  await expectFail(conn, "lower the floor later", [await updateIx({ minClaimWindowSecs: bn(60) })], [admin], /ClaimWindowTooShort/);
});

test("production: a new rewards authority waits 48 hours, cannot be applied early, and the guardian can veto it", async () => {
  const next = Keypair.generate();
  const prop = await mustSend(conn, "propose a new rewards authority", [await updateIx({ rewardsAuthority: next.publicKey })], [admin]);
  const proposedAt = (await conn.getBlockTime(prop.slot!))!;
  let p = await fetchP();
  assert.equal(p.pendingRewardsAuthority.toBase58(), next.publicKey.toBase58());
  assert.equal(Number(p.rewardsAuthorityEffectiveAt.toString()), proposedAt + REWARDS_AUTHORITY_TIMELOCK_SECS, "effective 48 hours after the proposal");
  assert.equal(p.rewardsAuthority.toBase58(), rewardsAuthority.publicKey.toBase58(), "not replaced yet");
  const applyIx = () => m.applyRewardsAuthority().accountsPartial({ platform: platformPda() }).instruction();
  await expectFail(conn, "apply before the 48 hours", [await applyIx()], [cranker], /TimelockNotElapsed/);
  // the test build's lock is 8 seconds: wait past it and the production build must still refuse
  await new Promise((r) => setTimeout(r, 12_000));
  await expectFail(conn, "apply after the test build's 8 seconds", [await applyIx()], [cranker], /TimelockNotElapsed/);
  await mustSend(conn, "the guardian vetoes", [await m.vetoRewardsAuthority().accountsPartial({ guardian: guardian.publicKey, platform: platformPda() }).instruction()], [guardian]);
  p = await fetchP();
  assert.equal(p.pendingRewardsAuthority.toBase58(), PublicKey.default.toBase58());
  assert.equal(p.rewardsAuthority.toBase58(), rewardsAuthority.publicKey.toBase58());
});
