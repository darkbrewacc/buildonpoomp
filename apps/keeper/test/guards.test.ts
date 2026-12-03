// KF8 and KF9: what the keeper refuses to start with. No network: the three
// facts about the cluster are handed in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { KEEPER_MAINNET_APPROVAL_PHRASE, advisoryLockKeys, instanceLockName, startupVerdict } from "../src/guards.js";
import { lockClient, takeInstanceLock, type LockClient } from "../src/instance-lock.js";

const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOCAL = "9oCcMzsSrFJcTnRzZ2eQ4nW2bRZhhSgkqcVNsWZEvMGq"; // any genesis this build does not know

const keeper = Keypair.generate();
const rewards = Keypair.generate();
const [admin, guardian] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
const platform = { admin, guardian, rewardsAuthority: rewards.publicKey };
const cfg = { rpcUrl: "https://rpc.example", keeper, rewardsKey: rewards };
/** Everything mainnet asks for. The two key values are placeholders: only "is it set" is read from the environment. */
const mainnetEnv = { EXPECTED_CLUSTER: "mainnet-beta", KEEPER_MAINNET_APPROVED: KEEPER_MAINNET_APPROVAL_PHRASE, REWARDS_KEYPAIR: "set", SAMPLE_MASTER_SECRET: "set" };

test("KF8: nothing starts on mainnet without the approval phrase, and the refusal names every reason at once", () => {
  const bare = startupVerdict({ ...cfg, rpcUrl: "http://rpc.example", rewardsKey: keeper }, {}, { genesisHash: MAINNET, platform: null });
  assert.equal(bare.cluster, "mainnet-beta");
  assert.deepEqual(bare.refusals, [
    "the node at RPC_URL is mainnet-beta and EXPECTED_CLUSTER is not mainnet-beta",
    "mainnet-beta is refused: KEEPER_MAINNET_APPROVED is not set to the approval phrase",
    "RPC_URL must be https on mainnet-beta",
    "on mainnet-beta REWARDS_KEYPAIR must be set and must not be the keeper key: one secret may not hold both hot roles",
    "on mainnet-beta SAMPLE_MASTER_SECRET must be set: derived from the rewards key, a thief of that key would also know every future sample slot",
    "no platform account under BOP_VAULT_PROGRAM_ID on mainnet-beta: the program id is wrong or the platform is not initialised",
  ]);
  // each one alone is enough
  const ok = startupVerdict(cfg, mainnetEnv, { genesisHash: MAINNET, platform });
  assert.deepEqual([ok.cluster, ok.refusals, ok.warnings], ["mainnet-beta", [], []]);
  const without = (name: keyof typeof mainnetEnv) => startupVerdict(cfg, { ...mainnetEnv, [name]: undefined }, { genesisHash: MAINNET, platform }).refusals;
  assert.equal(without("KEEPER_MAINNET_APPROVED").length, 1);
  assert.equal(without("EXPECTED_CLUSTER").length, 1);
  assert.equal(without("SAMPLE_MASTER_SECRET").length, 1);
  assert.equal(without("REWARDS_KEYPAIR").length, 1);
  assert.equal(startupVerdict(cfg, { ...mainnetEnv, KEEPER_MAINNET_APPROVED: "yes" }, { genesisHash: MAINNET, platform }).refusals.length, 1, "only the exact phrase counts");
  assert.equal(startupVerdict(cfg, { ...mainnetEnv, DRY_RUN: "true", KEEPER_MAINNET_APPROVED: "" }, { genesisHash: MAINNET, platform }).refusals.length, 1, "a dry run still loads the keys and is held to the same rule");
});

test("KF8: on mainnet the rewards key must be the on-chain rewards authority, and no hot key may be the admin or the guardian", () => {
  const other = Keypair.generate().publicKey;
  assert.deepEqual(startupVerdict(cfg, mainnetEnv, { genesisHash: MAINNET, platform: { ...platform, rewardsAuthority: other } }).refusals, [`REWARDS_KEYPAIR is ${rewards.publicKey.toBase58()}, and the platform's rewards authority is ${other.toBase58()}`]);
  assert.match(startupVerdict(cfg, mainnetEnv, { genesisHash: MAINNET, platform: { ...platform, admin: keeper.publicKey } }).refusals.join("|"), /^the keeper key is the platform's admin/);
  assert.match(startupVerdict(cfg, mainnetEnv, { genesisHash: MAINNET, platform: { ...platform, guardian: rewards.publicKey } }).refusals.join("|"), /^the rewards key is the platform's guardian/);
});

test("KF8: off mainnet the keeper starts as before, says what it noticed, and still refuses the wrong cluster", () => {
  const dev = startupVerdict(cfg, {}, { genesisHash: DEVNET, platform });
  assert.deepEqual([dev.cluster, dev.refusals], ["devnet", []]);
  assert.match(dev.warnings.join("|"), /EXPECTED_CLUSTER is not set/);
  assert.deepEqual(startupVerdict(cfg, { EXPECTED_CLUSTER: "devnet" }, { genesisHash: DEVNET, platform }).warnings, []);
  const foreign = startupVerdict(cfg, { EXPECTED_CLUSTER: "devnet" }, { genesisHash: DEVNET, platform: { ...platform, rewardsAuthority: admin } });
  assert.deepEqual(foreign.refusals, []);
  assert.match(foreign.warnings.join("|"), /is not the platform's rewards authority/);
  assert.deepEqual(startupVerdict(cfg, { EXPECTED_CLUSTER: "localnet" }, { genesisHash: LOCAL, platform: null }).refusals, []);
  // the RPC URL points somewhere other than the operator meant
  assert.deepEqual(startupVerdict(cfg, { EXPECTED_CLUSTER: "devnet" }, { genesisHash: LOCAL, platform }).refusals, ["EXPECTED_CLUSTER is devnet, but the node at RPC_URL is local"]);
  assert.deepEqual(startupVerdict(cfg, { ...mainnetEnv }, { genesisHash: DEVNET, platform }).refusals, ["EXPECTED_CLUSTER is mainnet-beta, but the node at RPC_URL is devnet"]);
  assert.match(startupVerdict(cfg, { EXPECTED_CLUSTER: "mainnet" }, { genesisHash: DEVNET, platform }).refusals.join("|"), /^EXPECTED_CLUSTER must be one of/);
  // a node that does not answer is never taken for a safe cluster
  assert.deepEqual(startupVerdict(cfg, mainnetEnv, { genesisHash: null, platform: null }).refusals, ["the node at RPC_URL did not say which cluster it is, so nothing may be signed"]);
});

test("KF9: the lock name is made of public values, and differs with the cluster, the program and either key", () => {
  const program = Keypair.generate().publicKey;
  const name = instanceLockName(DEVNET, program, keeper.publicKey, rewards.publicKey);
  assert.match(name, /^[0-9a-f]{64}$/);
  assert.equal(name, instanceLockName(DEVNET, program, keeper.publicKey, rewards.publicKey));
  const others = [instanceLockName(MAINNET, program, keeper.publicKey, rewards.publicKey), instanceLockName(DEVNET, Keypair.generate().publicKey, keeper.publicKey, rewards.publicKey), instanceLockName(DEVNET, program, rewards.publicKey, rewards.publicKey), instanceLockName(DEVNET, program, keeper.publicKey, keeper.publicKey)];
  assert.equal(new Set([name, ...others]).size, 5);
  const [a, b] = advisoryLockKeys(name);
  assert.ok(Number.isInteger(a) && Number.isInteger(b) && Math.abs(a) < 2 ** 31 && Math.abs(b) < 2 ** 31);
  assert.throws(() => advisoryLockKeys("short"));
});

/** A stand-in for one database session: `held` is the server's view of who holds which lock. */
function fakeSession(held: Set<string>, id: string) {
  const listeners: Record<string, ((e?: unknown) => void)[]> = { error: [], end: [] };
  const mine = new Set<string>();
  let dead = false;
  const client: LockClient = {
    connect: async () => {},
    query: async (text, values = []) => {
      if (dead) throw new Error("connection terminated");
      const key = values.join(",");
      if (text.includes("pg_try_advisory_lock")) {
        if (held.has(key)) return { rows: [{ held: false }] };
        held.add(key);
        mine.add(key);
        return { rows: [{ held: true }] };
      }
      if (text.includes("pg_advisory_unlock")) {
        if (mine.delete(key)) held.delete(key);
        return { rows: [{}] };
      }
      return { rows: [{}] };
    },
    end: async () => {
      // a session that ends gives up its locks, whatever the client did or did not say
      for (const k of mine) held.delete(k);
      mine.clear();
      dead = true;
    },
    on: (event, listener) => void listeners[event]!.push(listener),
  };
  return { client, id, drop: () => { for (const k of mine) held.delete(k); mine.clear(); dead = true; for (const l of listeners.end!) l(); } };
}

test("KF9: a second keeper with the same keys is refused while the first one lives, and may start once it is gone", async () => {
  const server = new Set<string>();
  const name = instanceLockName(DEVNET, Keypair.generate().publicKey, keeper.publicKey, rewards.publicKey);
  const first = fakeSession(server, "first");
  const lost: string[] = [];
  const lock = await takeInstanceLock(first.client, name, (why) => lost.push(why), { probeMs: 5 });
  assert.ok(lock, "the first keeper takes the lock");
  assert.equal(await takeInstanceLock(fakeSession(server, "second").client, name, () => {}), null, "the second is refused");
  // another pair of keys is another lock
  const otherName = instanceLockName(DEVNET, Keypair.generate().publicKey, Keypair.generate().publicKey, rewards.publicKey);
  const other = await takeInstanceLock(fakeSession(server, "other").client, otherName, () => {});
  assert.ok(other);
  // a clean stop gives the lock back and reports nothing
  await lock.release();
  assert.equal(lost.length, 0);
  const again = fakeSession(server, "again");
  const lock2 = await takeInstanceLock(again.client, name, (why) => lost.push(why), { probeMs: 5 });
  assert.ok(lock2, "after a clean stop the next keeper starts");
  // the session dying under a running keeper is reported exactly once, so the keeper can stop
  again.drop();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(lost, ["the lock's database connection ended"]);
  assert.ok(await takeInstanceLock(fakeSession(server, "third").client, name, () => {}), "and the lock went with the session");
  await other.release();
});

test("KF9: a lock connection that stops answering without an error is a lost lock", async () => {
  const server = new Set<string>();
  const name = instanceLockName(DEVNET, Keypair.generate().publicKey, keeper.publicKey, rewards.publicKey);
  const session = fakeSession(server, "silent");
  const lost: string[] = [];
  const lock = await takeInstanceLock(session.client, name, (why) => lost.push(why), { probeMs: 10, releaseMs: 50 });
  assert.ok(lock);
  assert.equal(lock.lostWhy(), null);
  // from now on the connection swallows every question: no answer, no error, no event
  const realQuery = session.client.query.bind(session.client);
  session.client.query = () => new Promise(() => {});
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(lost, ["the lock's database connection did not answer in time"]);
  // review 16: the reason stays readable for a caller whose handler was not in place when the loss came
  assert.equal(lock.lostWhy(), "the lock's database connection did not answer in time");
  // review 15: the connection is STILL silent, and release() returns all the same, so the shutdown reaches its exit
  session.client.end = () => new Promise(() => {});
  const t0 = Date.now();
  await lock.release();
  assert.ok(Date.now() - t0 < 1_000, "release() gave up on a connection that does not answer");
  void realQuery;
});

test("KF9, SQL: two real sessions cannot hold the same instance lock", { skip: process.env.TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)" }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  const name = instanceLockName(DEVNET, Keypair.generate().publicKey, keeper.publicKey, rewards.publicKey);
  const lost: string[] = [];
  const a = await takeInstanceLock(lockClient(url, false), name, (why) => lost.push(why));
  assert.ok(a);
  assert.equal(await takeInstanceLock(lockClient(url, false), name, () => {}), null);
  await a.release();
  const b = await takeInstanceLock(lockClient(url, false), name, () => {});
  assert.ok(b);
  await b.release();
  assert.deepEqual(lost, []);
});
