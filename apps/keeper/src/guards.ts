// What must be true before the keeper may start (KF8, KF9, SR-17, SR-18).
//
// Everything here is decided from the configuration and from three read-only
// facts about the cluster (its genesis hash, the platform account, and
// whether the instance lock was taken). Nothing is sent, and a refusal names
// every reason at once, so an operator fixes the configuration in one go.
import { createHash } from "node:crypto";
import type { PublicKey } from "@solana/web3.js";
import { clusterLabel } from "./chain.js";
import type { Config } from "./config.js";

type Env = Record<string, string | undefined>;

/**
 * The value `KEEPER_MAINNET_APPROVED` must hold before this keeper will run
 * against mainnet-beta. The owner has not set it. It is not a secret: it is a
 * deliberate act, like the site's `NEXT_PUBLIC_MAINNET_APPROVED`, and
 * `docs/DEPLOY.md` says it must not be set until every line of the mainnet
 * checklist has a name and a date.
 */
export const KEEPER_MAINNET_APPROVAL_PHRASE = "the-owner-approved-mainnet-keeper";

export const KEEPER_CLUSTERS = ["localnet", "devnet", "testnet", "mainnet-beta"] as const;
export type KeeperCluster = (typeof KEEPER_CLUSTERS)[number];

export interface StartupFacts {
  /** The node's genesis hash, or null when it did not answer. */
  genesisHash: string | null;
  /** The platform account's roles, or null when there is no platform account under the configured program id. */
  platform: { admin: PublicKey; guardian: PublicKey; rewardsAuthority: PublicKey } | null;
}

export interface StartupVerdict {
  /** The cluster the node really is: mainnet-beta, devnet, testnet, local (any unknown genesis) or unknown (no answer). */
  cluster: string;
  /** Reasons the keeper must not start. Empty means it may. */
  refusals: string[];
  /** Worth a log line, not a refusal. */
  warnings: string[];
}

const clean = (v: string | undefined): string => (v ?? "").trim();

/**
 * Decides whether this configuration may run against the cluster the node
 * turned out to be.
 *
 * On every cluster: when `EXPECTED_CLUSTER` is set it must be the cluster the
 * node really is (a wrong `RPC_URL` is then caught before a key signs).
 *
 * On mainnet-beta, all of these or nothing starts:
 *  - `EXPECTED_CLUSTER=mainnet-beta` and `KEEPER_MAINNET_APPROVED` set to the
 *    approval phrase;
 *  - `RPC_URL` is https (the root a round commits to is built from what the
 *    node answers: SR-17);
 *  - the platform account exists, and `REWARDS_KEYPAIR` is its rewards
 *    authority (a keeper that cannot post would only watch a stall rule send
 *    holders' money to the burn);
 *  - `REWARDS_KEYPAIR` is set and is not `KEEPER_KEYPAIR`, and
 *    `SAMPLE_MASTER_SECRET` is set, so one stolen secret is not both hot
 *    roles and every future sample target (SR-18);
 *  - neither hot key is the platform's admin or guardian (those belong on
 *    hardware wallets, and the guardian is the only brake on the rewards key).
 * `DRY_RUN` changes none of this: a dry run still loads the keys.
 */
export function startupVerdict(cfg: Pick<Config, "rpcUrl" | "keeper" | "rewardsKey">, env: Env, facts: StartupFacts): StartupVerdict {
  const cluster = clusterLabel(facts.genesisHash);
  const refusals: string[] = [];
  const warnings: string[] = [];
  if (cluster === "unknown") return { cluster, refusals: ["the node at RPC_URL did not say which cluster it is, so nothing may be signed"], warnings };

  const expected = clean(env.EXPECTED_CLUSTER);
  if (expected && !(KEEPER_CLUSTERS as readonly string[]).includes(expected)) refusals.push(`EXPECTED_CLUSTER must be one of ${KEEPER_CLUSTERS.join(", ")}`);
  const actual = cluster === "local" ? "localnet" : cluster;
  if (expected && (KEEPER_CLUSTERS as readonly string[]).includes(expected) && expected !== actual) refusals.push(`EXPECTED_CLUSTER is ${expected}, but the node at RPC_URL is ${cluster}`);
  if (!expected && cluster !== "mainnet-beta") warnings.push(`EXPECTED_CLUSTER is not set: the keeper runs against whatever RPC_URL points at (now ${cluster})`);

  const keeper = cfg.keeper.publicKey;
  const rewards = cfg.rewardsKey.publicKey;
  const onChain = facts.platform;
  if (cluster !== "mainnet-beta") {
    if (!onChain) warnings.push("no platform account under BOP_VAULT_PROGRAM_ID on this cluster yet");
    else if (!onChain.rewardsAuthority.equals(rewards)) warnings.push(`this keeper's rewards key ${rewards.toBase58()} is not the platform's rewards authority ${onChain.rewardsAuthority.toBase58()}: it will post no round`);
    return { cluster, refusals, warnings };
  }

  if (expected !== "mainnet-beta") refusals.push("the node at RPC_URL is mainnet-beta and EXPECTED_CLUSTER is not mainnet-beta");
  if (clean(env.KEEPER_MAINNET_APPROVED) !== KEEPER_MAINNET_APPROVAL_PHRASE) refusals.push("mainnet-beta is refused: KEEPER_MAINNET_APPROVED is not set to the approval phrase");
  let https = false;
  try {
    https = new URL(cfg.rpcUrl).protocol === "https:";
  } catch {
    https = false;
  }
  if (!https) refusals.push("RPC_URL must be https on mainnet-beta");
  if (!clean(env.REWARDS_KEYPAIR) || rewards.equals(keeper)) refusals.push("on mainnet-beta REWARDS_KEYPAIR must be set and must not be the keeper key: one secret may not hold both hot roles");
  if (!clean(env.SAMPLE_MASTER_SECRET)) refusals.push("on mainnet-beta SAMPLE_MASTER_SECRET must be set: derived from the rewards key, a thief of that key would also know every future sample slot");
  if (!onChain) refusals.push("no platform account under BOP_VAULT_PROGRAM_ID on mainnet-beta: the program id is wrong or the platform is not initialised");
  else {
    if (!onChain.rewardsAuthority.equals(rewards)) refusals.push(`REWARDS_KEYPAIR is ${rewards.toBase58()}, and the platform's rewards authority is ${onChain.rewardsAuthority.toBase58()}`);
    for (const [name, key] of [["keeper key", keeper], ["rewards key", rewards]] as const) {
      if (key.equals(onChain.admin)) refusals.push(`the ${name} is the platform's admin: the admin belongs on a hardware wallet, never in a service`);
      if (key.equals(onChain.guardian)) refusals.push(`the ${name} is the platform's guardian: the guardian is the brake on the rewards key and must never sit next to it`);
    }
  }
  return { cluster, refusals, warnings };
}

/**
 * KF9: the name of the lock that says "a keeper is running with these keys
 * for this program on this cluster". Two keepers with the same keys race
 * each other's transactions and post rounds from two different sets of
 * accruals. The name is a hash of public values only.
 */
export function instanceLockName(genesisHash: string, programId: PublicKey, keeper: PublicKey, rewards: PublicKey): string {
  return createHash("sha256").update(["bop-keeper-instance", genesisHash, programId.toBase58(), keeper.toBase58(), rewards.toBase58()].join("|")).digest("hex");
}

/** The two signed 32-bit numbers PostgreSQL's advisory lock takes, cut from a lock name. */
export function advisoryLockKeys(lockName: string): [number, number] {
  const b = Buffer.from(lockName.slice(0, 16), "hex");
  if (b.length !== 8) throw new Error("a lock name is 64 hex characters");
  return [b.readInt32BE(0), b.readInt32BE(4)];
}
