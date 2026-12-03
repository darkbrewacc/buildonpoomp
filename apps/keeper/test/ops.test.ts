// The cold-key tool (G6, K6, S1): it builds unsigned transactions and never
// signs or sends. Everything here runs without a network and without a key
// that exists anywhere: the addresses are random public keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AddressLookupTableProgram, Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { platformPda, programDataPda } from "@bop/sdk";
import { BPF_UPGRADEABLE_LOADER, OPS, OPS_MAINNET_APPROVAL_PHRASE, explainTransaction, opsVerdict, planOp, setUpgradeAuthorityInstruction, statusReport, unsigned, upgradeAuthorityOf, type Op } from "../src/ops.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const pk = () => Keypair.generate().publicKey;
const programId = pk();
// never reached: building an instruction needs no network
const ctx = { connection: new Connection("http://127.0.0.1:1"), programId };
const BLOCKHASH = "11111111111111111111111111111111";
const roles = { UPGRADE_AUTHORITY: pk().toBase58(), ADMIN: pk().toBase58(), GUARDIAN: pk().toBase58(), TREASURY: pk().toBase58(), REWARDS_AUTHORITY: pk().toBase58() };
const init = { ...roles, PLATFORM_FEE_BPS: "100", MIN_CLAIM_WINDOW_SECS: "604800" };

test("it refuses a cluster nobody named, mainnet without the phrase, and any environment that holds a key", () => {
  assert.deepEqual(opsVerdict({ EXPECTED_CLUSTER: "devnet" }, DEVNET), { cluster: "devnet", refusals: [] });
  assert.deepEqual(opsVerdict({ EXPECTED_CLUSTER: "localnet" }, "SomeLocalGenesis"), { cluster: "local", refusals: [] });
  assert.match(opsVerdict({}, DEVNET).refusals[0]!, /EXPECTED_CLUSTER is not set/);
  assert.match(opsVerdict({ EXPECTED_CLUSTER: "devnet" }, MAINNET).refusals.join("\n"), /EXPECTED_CLUSTER is devnet, but the node at RPC_URL is mainnet-beta/);
  assert.match(opsVerdict({ EXPECTED_CLUSTER: "devnet" }, null).refusals[0]!, /did not say which cluster/);
  const main = opsVerdict({ EXPECTED_CLUSTER: "mainnet-beta" }, MAINNET);
  assert.equal(main.refusals.length, 1);
  assert.match(main.refusals[0]!, /OPS_MAINNET_APPROVED is not set to the approval phrase/);
  assert.match(opsVerdict({ EXPECTED_CLUSTER: "mainnet-beta", OPS_MAINNET_APPROVED: "yes" }, MAINNET).refusals[0]!, /approval phrase/);
  assert.deepEqual(opsVerdict({ EXPECTED_CLUSTER: "mainnet-beta", OPS_MAINNET_APPROVED: OPS_MAINNET_APPROVAL_PHRASE }, MAINNET).refusals, []);
  for (const name of ["KEEPER_KEYPAIR", "REWARDS_KEYPAIR", "DEPLOYER_KEYPAIR", "SAMPLE_MASTER_SECRET", "ADMIN_PRIVATE_KEY"]) {
    assert.match(opsVerdict({ EXPECTED_CLUSTER: "devnet", [name]: "x" }, DEVNET).refusals.join("\n"), new RegExp(`${name} is set`), name);
  }
});

test("init-platform: one unsigned transaction the upgrade authority signs, and the limits are checked before anyone signs", async () => {
  const plan = await planOp("init-platform", ctx, init);
  assert.equal(plan.transactions.length, 1);
  const u = unsigned(plan.transactions[0]!, BLOCKHASH, ctx);
  const tx = VersionedTransaction.deserialize(Buffer.from(u.base64, "base64"));
  assert.equal(tx.signatures.length, 1);
  assert.ok(tx.signatures[0]!.every((b) => b === 0), "no signature is in it");
  assert.equal(tx.message.staticAccountKeys[0]!.toBase58(), roles.UPGRADE_AUTHORITY);
  const text = u.explained.join("\n");
  assert.match(text, /instruction 1: initializePlatform/);
  assert.match(text, new RegExp(`must sign \\(1\\): ${roles.UPGRADE_AUTHORITY}`));
  assert.match(text, /signatures already in it: 0/);
  assert.ok(text.includes(platformPda(programId).toBase58()) && text.includes(programDataPda(programId).toBase58()));
  assert.match(u.messageSha256, /^[0-9a-f]{64}$/);
  // review 3 and 8: the reading names every key and number the instruction sets, and ends with the digest `build` computed
  for (const [arg, value] of [["admin", roles.ADMIN], ["guardian", roles.GUARDIAN], ["treasury", roles.TREASURY], ["rewardsAuthority", roles.REWARDS_AUTHORITY], ["platformFeeBps", init.PLATFORM_FEE_BPS], ["minClaimWindowSecs", init.MIN_CLAIM_WINDOW_SECS]] as const) {
    assert.ok(u.explained.some((l) => l.startsWith("  argument ") && l.endsWith(`${arg}: ${value}`)), `the reading shows ${arg}: ${value}\n${text}`);
  }
  assert.equal(u.explained[u.explained.length - 1], `message sha256: ${u.messageSha256}`);
  // a different admin is a different reading and a different digest
  const other = unsigned((await planOp("init-platform", ctx, { ...init, TREASURY: pk().toBase58() })).transactions[0]!, BLOCKHASH, ctx);
  assert.notEqual(other.messageSha256, u.messageSha256);
  assert.equal(other.explained.some((l) => l.endsWith(`treasury: ${roles.TREASURY}`)), false);

  await assert.rejects(planOp("init-platform", ctx, { ...init, GUARDIAN: roles.ADMIN }), /GUARDIAN must differ/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, GUARDIAN: roles.REWARDS_AUTHORITY }), /GUARDIAN must differ/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, ADMIN: roles.REWARDS_AUTHORITY }), /ADMIN must differ from REWARDS_AUTHORITY/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, PLATFORM_FEE_BPS: "1001" }), /PLATFORM_FEE_BPS must be from 0 to 1000/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, MIN_CLAIM_WINDOW_SECS: "60" }), /MIN_CLAIM_WINDOW_SECS must be from 259200/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, TREASURY: PublicKey.default.toBase58() }), /all-zero/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, ADMIN: "" }), /ADMIN is required/);
  await assert.rejects(planOp("init-platform", ctx, { ...init, ADMIN: "not-an-address" }), /not a Solana address/);
});

test("the lookup table: create and fill in order, then freeze", async () => {
  const authority = pk();
  const addresses = Array.from({ length: 45 }, pk);
  const plan = await planOp("table-create", ctx, { TABLE_AUTHORITY: authority.toBase58() }, { recentSlot: 1234, tableAddresses: addresses });
  assert.equal(plan.transactions.length, 4, "one create and three extends of at most 20");
  assert.equal(plan.outputs.addresses, "45");
  const [, table] = AddressLookupTableProgram.createLookupTable({ authority, payer: authority, recentSlot: 1234 });
  assert.equal(plan.outputs.table, table.toBase58());
  const names = plan.transactions.map((t) => unsigned(t, BLOCKHASH, ctx).explained.find((l) => l.startsWith("instruction 1"))!);
  assert.match(names[0]!, /CreateLookupTable/);
  for (const n of names.slice(1)) assert.match(n, /ExtendLookupTable/);
  await assert.rejects(planOp("table-create", ctx, { TABLE_AUTHORITY: authority.toBase58() }), /needs a recent slot/);

  const freeze = await planOp("table-freeze", ctx, { TABLE_AUTHORITY: authority.toBase58(), LOOKUP_TABLE: table.toBase58() });
  assert.match(unsigned(freeze.transactions[0]!, BLOCKHASH, ctx).explained.join("\n"), /FreezeLookupTable/);
  assert.match(freeze.transactions[0]!.warnings.join(" "), /cannot be undone/);
});

test("handing over the upgrade authority needs the new address twice, and is the loader's SetAuthority", async () => {
  const next = pk().toBase58();
  const env = { UPGRADE_AUTHORITY: roles.UPGRADE_AUTHORITY, NEW_UPGRADE_AUTHORITY: next };
  await assert.rejects(planOp("set-upgrade-authority", ctx, env), /second time/);
  await assert.rejects(planOp("set-upgrade-authority", ctx, { ...env, NEW_UPGRADE_AUTHORITY_AGAIN: pk().toBase58() }), /second time/);
  await assert.rejects(planOp("set-upgrade-authority", ctx, { UPGRADE_AUTHORITY: next, NEW_UPGRADE_AUTHORITY: next, NEW_UPGRADE_AUTHORITY_AGAIN: next }), /is the current authority/);
  const plan = await planOp("set-upgrade-authority", ctx, { ...env, NEW_UPGRADE_AUTHORITY_AGAIN: next });
  const ix = plan.transactions[0]!.instructions[0]!;
  assert.ok(ix.programId.equals(BPF_UPGRADEABLE_LOADER));
  assert.deepEqual([...ix.data], [4, 0, 0, 0]);
  assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[programDataPda(programId).toBase58(), false, true], [roles.UPGRADE_AUTHORITY, true, false], [next, false, false]]);
  assert.deepEqual(ix, setUpgradeAuthorityInstruction(programId, new PublicKey(roles.UPGRADE_AUTHORITY), new PublicKey(next)));
  const text = unsigned(plan.transactions[0]!, BLOCKHASH, ctx).explained.join("\n");
  assert.match(text, /instruction 1: SetAuthority .*Upgradeable loader/);
  assert.match(plan.transactions[0]!.warnings.join(" "), /never be upgraded or fixed again/);
});

test("the admin's and the guardian's actions name the right instruction and signer", async () => {
  const mint = pk().toBase58();
  const payer = pk().toBase58();
  const newGuardian = pk().toBase58();
  const cases: [Op, Record<string, string>, RegExp, string[]][] = [
    ["update-platform", { ADMIN: roles.ADMIN, NEW_PLATFORM_FEE_BPS: "50" }, /updatePlatform/, [roles.ADMIN]],
    ["accept-admin", { PENDING_ADMIN: roles.ADMIN }, /acceptAdmin/, [roles.ADMIN]],
    ["set-guardian", { GUARDIAN: roles.GUARDIAN, NEW_GUARDIAN: newGuardian }, /setGuardian/, [roles.GUARDIAN, newGuardian]],
    ["veto-rewards-authority", { GUARDIAN: roles.GUARDIAN }, /vetoRewardsAuthority/, [roles.GUARDIAN]],
    ["apply-rewards-authority", { PAYER: payer }, /applyRewardsAuthority/, [payer]],
    ["cancel-round", { GUARDIAN: roles.GUARDIAN, MINT: mint, ROUND_PAYER: payer, ASSET: "0", EPOCH_ID: "7" }, /cancelRewardsEpoch/, [roles.GUARDIAN]],
    ["cancel-round", { GUARDIAN: roles.GUARDIAN, MINT: mint, ROUND_PAYER: payer, ASSET: "1", EPOCH_ID: "7" }, /cancelDevEpoch/, [roles.GUARDIAN]],
  ];
  for (const [op, env, name, signers] of cases) {
    const plan = await planOp(op, ctx, env);
    const u = unsigned(plan.transactions[0]!, BLOCKHASH, ctx);
    const text = u.explained.join("\n");
    assert.match(text, name, op);
    assert.match(text, /\(the vault program\)/, op);
    const must = /must sign \(\d+\): (.*)/.exec(text)![1]!.split(", ").sort();
    assert.deepEqual(must, [...signers].sort(), op);
    // what a second machine reads from the bytes alone is the same
    assert.deepEqual(explainTransaction(u.base64, ctx), u.explained, op);
  }
  // update_platform carries its new keys as arguments, not accounts: the reading must show them
  const rotate = unsigned((await planOp("update-platform", ctx, { ADMIN: roles.ADMIN, NEW_REWARDS_AUTHORITY: newGuardian, NEW_PLATFORM_FEE_BPS: "50" })).transactions[0]!, BLOCKHASH, ctx).explained;
  assert.ok(rotate.some((l) => l.startsWith("  argument ") && l.endsWith(`: ${newGuardian}`)), rotate.join("\n"));
  assert.ok(rotate.some((l) => l.startsWith("  argument ") && /platformFeeBps: 50$/.test(l)), rotate.join("\n"));
  await assert.rejects(planOp("update-platform", ctx, { ADMIN: roles.ADMIN }), /changes nothing/);
  await assert.rejects(planOp("update-platform", ctx, { ADMIN: roles.ADMIN, NEW_PLATFORM_FEE_BPS: "5000" }), /from 0 to 1000/);
  await assert.rejects(planOp("set-guardian", ctx, { GUARDIAN: roles.GUARDIAN, NEW_GUARDIAN: roles.GUARDIAN }), /is the current guardian/);
  await assert.rejects(planOp("cancel-round", ctx, { GUARDIAN: roles.GUARDIAN, MINT: mint, ROUND_PAYER: payer, ASSET: "2", EPOCH_ID: "7" }), /ASSET must be from 0 to 1/);
  assert.equal(OPS.length, 10);
});

test("the read-back compares the chain with what was expected and never passes what it was not told", () => {
  const authority = pk();
  const data = new Uint8Array(45 + 64);
  data[12] = 1;
  data.set(authority.toBytes(), 13);
  data.set(Buffer.from("some program bytes"), 45);
  assert.equal(upgradeAuthorityOf(data)!.toBase58(), authority.toBase58());
  const immutable = data.slice();
  immutable[12] = 0;
  assert.equal(upgradeAuthorityOf(immutable), null);
  const keys = { admin: pk(), guardian: pk(), treasury: pk(), rewardsAuthority: pk() };
  const platform = { ...keys, pendingAdmin: PublicKey.default, pendingRewardsAuthority: PublicKey.default, platformFeeBps: 100, minClaimWindowSecs: 604800n };
  const wanted = [pk(), pk()];
  const good = statusReport(
    { EXPECT_UPGRADE_AUTHORITY: authority.toBase58(), EXPECT_ADMIN: keys.admin.toBase58(), EXPECT_GUARDIAN: keys.guardian.toBase58(), EXPECT_TREASURY: keys.treasury.toBase58(), EXPECT_REWARDS_AUTHORITY: keys.rewardsAuthority.toBase58(), EXPECT_TABLE_FROZEN: "yes" },
    { programData: data, platform, table: { authority: null, addresses: wanted }, wantedTableAddresses: wanted },
  );
  assert.deepEqual(good.problems, []);
  assert.equal(good.notChecked.length, 1, "the program hash was not given, and it says so");
  const hash = /program hash .*: ([0-9a-f]{64})/.exec(good.lines.join("\n"))![1]!;
  assert.deepEqual(statusReport({ EXPECT_PROGRAM_HASH: hash }, { programData: data, platform: null, table: null }).problems, []);

  const test = data.slice();
  test.set(Buffer.from("TEST BUILD"), 70);
  const bad = statusReport(
    { EXPECT_UPGRADE_AUTHORITY: pk().toBase58(), EXPECT_ADMIN: pk().toBase58(), EXPECT_PROGRAM_HASH: "00".repeat(32), EXPECT_TABLE_FROZEN: "yes" },
    { programData: test, platform: { ...platform, guardian: keys.admin }, table: { authority, addresses: [wanted[0]!] }, wantedTableAddresses: wanted },
  ).problems.join("\n");
  for (const what of [/upgrade authority is .* expected/, /admin is .* expected/, /program hash is/, /TEST BUILD/, /guardian is also the admin/, /not frozen/, /lacks 1 address/]) assert.match(bad, what);
  assert.match(statusReport({}, { programData: null, platform: null, table: null }).problems[0]!, /not deployed/);
  assert.match(statusReport({ LOOKUP_TABLE: pk().toBase58() }, { programData: data, platform: null, table: null }).problems[0]!, /names no lookup table/);
});

test("status names the role overlaps a platform set up by an older build can still hold (SA-2)", () => {
  const keys = { admin: pk(), guardian: pk(), treasury: pk(), rewardsAuthority: pk() };
  const platform = { ...keys, pendingAdmin: PublicKey.default, pendingRewardsAuthority: PublicKey.default, platformFeeBps: 100, minClaimWindowSecs: 604800n };
  const problemsOf = (p: typeof platform) => statusReport({}, { programData: null, platform: p, table: null }).problems.filter((x) => !/not deployed/.test(x));
  assert.deepEqual(problemsOf(platform), [], "distinct roles and nothing pending: no problem");
  assert.deepEqual(problemsOf({ ...platform, rewardsAuthority: keys.admin }), ["the admin is also the rewards authority"]);
  assert.deepEqual(problemsOf({ ...platform, pendingAdmin: keys.guardian }), ["the pending admin already holds the guardian role: the program will refuse the hand-over"]);
  assert.deepEqual(problemsOf({ ...platform, pendingAdmin: keys.rewardsAuthority }), ["the pending admin already holds the rewards authority role: the program will refuse the hand-over"]);
  assert.deepEqual(problemsOf({ ...platform, pendingRewardsAuthority: keys.admin }), ["the pending rewards authority already holds the admin role: the program will refuse the hand-over"]);
  assert.deepEqual(problemsOf({ ...platform, pendingRewardsAuthority: keys.guardian }), ["the pending rewards authority already holds the guardian role: the program will refuse the hand-over"]);
  const both = pk();
  assert.deepEqual(problemsOf({ ...platform, pendingAdmin: both, pendingRewardsAuthority: both }), ["one key is both the pending admin and the pending rewards authority"]);
  // a key proposed again for the role it already holds is not an overlap
  assert.deepEqual(problemsOf({ ...platform, pendingAdmin: keys.admin, pendingRewardsAuthority: keys.rewardsAuthority }), []);
});

test("a transaction that hides accounts in a lookup table is called out", async () => {
  const { MessageV0, TransactionMessage } = await import("@solana/web3.js");
  const payer = pk();
  const table = { key: pk(), state: { addresses: [pk()] }, isActive: () => true } as never;
  const ix = (await planOp("accept-admin", ctx, { PENDING_ADMIN: payer.toBase58() })).transactions[0]!.instructions[0]!;
  const withTable = { ...ix, keys: [...ix.keys, { pubkey: (table as { state: { addresses: PublicKey[] } }).state.addresses[0]!, isSigner: false, isWritable: true }] };
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: BLOCKHASH, instructions: [withTable] }).compileToV0Message([table]);
  assert.ok(msg instanceof MessageV0 && msg.addressTableLookups.length === 1);
  const base64 = Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
  assert.match(explainTransaction(base64, ctx)[0]!, /REFUSE TO SIGN BLIND/);
});

test("the tool has no way to sign or send, and reads no file", () => {
  for (const file of ["ops.ts", "ops-main.ts"]) {
    const code = fs.readFileSync(path.join(here, "../src", file), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    for (const banned of [/sendTransaction/, /sendRawTransaction/, /sendAndConfirm/, /\.sign\(/, /partialSign/, /Keypair/, /fromSecretKey/, /readFileSync|readFile\(/, /node:fs/, /requestAirdrop/]) {
      assert.equal(banned.test(code), false, `${file} must not contain ${banned}`);
    }
  }
});
