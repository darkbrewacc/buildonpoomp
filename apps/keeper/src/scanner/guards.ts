// What must be true before the coin scanner may start.
//
// The scanner reads and never signs, and it still does not read mainnet
// without the owner's word: the same `KEEPER_MAINNET_APPROVED` phrase the
// keeper needs (guards.ts), the same `EXPECTED_CLUSTER`, and https. It needs
// no key for any of this and is given none.
import { clusterLabel } from "../chain.js";
import { KEEPER_CLUSTERS, KEEPER_MAINNET_APPROVAL_PHRASE } from "../guards.js";
import { SCAN_CLUSTERS, type ScanCluster, type ScanClusterClaim } from "../repo-scan.js";

type Env = Record<string, string | undefined>;

export interface ScannerVerdict {
  /** The cluster the node really is: mainnet-beta, devnet, testnet, local (any unknown genesis) or unknown (no answer). */
  cluster: string;
  /** Reasons the scanner must not start. Empty means it may. */
  refusals: string[];
}
/** The node the scanner reads, and the name of the setting it came from (for the reasons; `RPC_URL` when left out). */
export interface ScannerNode {
  rpcUrl: string;
  rpcUrlName?: string;
}

const clean = (v: string | undefined): string => (v ?? "").trim();

/**
 * The verdict's cluster as `scan_cursors.cluster` stores it: a local or private
 * ledger is `localnet`, as `EXPECTED_CLUSTER` spells it. Null for a node that
 * did not say which cluster it is; such a node is refused before this is asked.
 */
export function scanClusterOf(cluster: string): ScanCluster | null {
  const name = cluster === "local" ? "localnet" : cluster;
  return (SCAN_CLUSTERS as readonly string[]).includes(name) ? (name as ScanCluster) : null;
}

/**
 * Why a scanner on `cluster` must not write to a database whose `scan_cursors`
 * answered `claim`; null when it may. The site prints every coin in the scan
 * tables as one network's, so one database holds one network.
 */
export function clusterRefusal(cluster: ScanCluster, claim: ScanClusterClaim): string | null {
  if (claim.ok) return null;
  const parts: string[] = [];
  if (claim.others.length > 0) parts.push(`scan_cursors holds rows of ${claim.others.join(", ")}`);
  if (claim.unrecorded > 0) parts.push(`scan_cursors holds ${claim.unrecorded} row(s) written before the cluster was recorded`);
  return `this scanner reads ${cluster}, and ${parts.join(" and ")}: the scan tables would mix two networks' coins, so nothing is read or written (apps/keeper/README.md, "The scanner's network")`;
}

/**
 * Decides, from the node's genesis hash and the environment, whether the
 * scanner may run. Every reason is named at once.
 *
 * On every cluster: the node must say which cluster it is, and when
 * `EXPECTED_CLUSTER` is set it must be that cluster.
 * On mainnet-beta, all of: `EXPECTED_CLUSTER=mainnet-beta`,
 * `KEEPER_MAINNET_APPROVED` set to the keeper's approval phrase, and an
 * https `RPC_URL` (what is stored is built from what the node answers).
 *
 * `beside` is the genesis hash of the keeper's own node when the scanner runs
 * inside the keeper on a node of its own (`SCANNER_RPC_URL`): the two must be
 * one and the same cluster, or the scanner would store another cluster's coins
 * beside the keeper's. Left out: there is no second node to compare with.
 */
export function scannerVerdict(cfg: ScannerNode, env: Env, genesisHash: string | null, beside?: string | null): ScannerVerdict {
  const cluster = clusterLabel(genesisHash);
  const name = cfg.rpcUrlName ?? "RPC_URL";
  if (cluster === "unknown") return { cluster, refusals: [`the node at ${name} did not say which cluster it is, so the scanner reads nothing`] };
  const refusals: string[] = [];
  if (beside !== undefined && beside !== genesisHash) refusals.push(`the node at ${name} is ${cluster}, which is not the cluster the keeper's own RPC_URL is on (${clusterLabel(beside)})`);
  const expected = clean(env.EXPECTED_CLUSTER);
  const valid = (KEEPER_CLUSTERS as readonly string[]).includes(expected);
  if (expected && !valid) refusals.push(`EXPECTED_CLUSTER must be one of ${KEEPER_CLUSTERS.join(", ")}`);
  const actual = cluster === "local" ? "localnet" : cluster;
  if (expected && valid && expected !== actual) refusals.push(`EXPECTED_CLUSTER is ${expected}, but the node at ${name} is ${cluster}`);
  if (cluster !== "mainnet-beta") return { cluster, refusals };
  if (expected !== "mainnet-beta") refusals.push(`the node at ${name} is mainnet-beta and EXPECTED_CLUSTER is not mainnet-beta`);
  if (clean(env.KEEPER_MAINNET_APPROVED) !== KEEPER_MAINNET_APPROVAL_PHRASE) refusals.push("mainnet-beta is refused: KEEPER_MAINNET_APPROVED is not set to the approval phrase");
  let https = false;
  try {
    https = new URL(cfg.rpcUrl).protocol === "https:";
  } catch {
    https = false;
  }
  if (!https) refusals.push(`${name} must be https on mainnet-beta`);
  return { cluster, refusals };
}
