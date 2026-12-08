// The words this site uses for the network it is on (W1). One file, so "devnet preview" is said only while the
// configured network really is devnet, and no page keeps saying it after the configuration changes.
//
// Pure and safe to import anywhere, like lib/config.ts. Nothing here claims anything about mainnet: the owner has not
// approved it, and has not written the mainnet wording. Where a sentence would need that wording, the site shows the
// marked slot MAINNET_WORDING_TO_CONFIRM instead of a sentence somebody made up.
import { CONFIG, type Cluster } from "./config";

/**
 * The network the wording speaks of.
 *  - "devnet": NEXT_PUBLIC_CLUSTER is devnet, or is not set at all (the preview this site has always been).
 *  - "localnet", "mainnet-beta": configured, and for mainnet approved.
 *  - "none": the configuration names mainnet without the approval phrase, or names no cluster this code knows.
 *    Nothing is switched on, so the site names no network.
 */
export type Network = Cluster | "none";

/** `declared` is the raw NEXT_PUBLIC_CLUSTER; `cluster` what lib/config accepted. */
export function networkOf(declared: string | undefined | null, cluster: Cluster | null): Network {
  const raw = (declared ?? "").trim();
  if (!raw) return "devnet";
  if (cluster) return cluster;
  // refused: a devnet or localnet build with a bad RPC or program id is still that network's preview
  return raw === "devnet" || raw === "localnet" ? raw : "none";
}

/** The slot shown where mainnet needs words the owner has not written. Visible on purpose. */
export const MAINNET_WORDING_TO_CONFIRM = "Mainnet wording to confirm";

/** The label on every build that is not on mainnet, or null on mainnet. */
export function previewLabel(network: Network): string | null {
  if (network === "devnet") return "devnet preview";
  if (network === "localnet") return "localnet preview";
  if (network === "none") return "preview";
  return null;
}

/** The first chip of the always-visible status line. */
export const statusLabel = (network: Network): string => previewLabel(network) ?? "mainnet";

/** The fine print's own line about the network. Asked for only on a build that is a preview. */
export function previewSentence(network: Network): string {
  if (network === "devnet") return "This is a devnet preview. The money here is test money.";
  if (network === "localnet") return "This is a localnet preview. The money here is test money.";
  if (network === "none") return "This is a preview. Nothing here is switched on.";
  return MAINNET_WORDING_TO_CONFIRM;
}

/** Said when the launch form may not sign. True on every network: it is only shown while launching is off. */
export function notEnabledMessage(network: Network): string {
  const base = "Launching is not switched on yet.";
  if (network === "devnet") return `${base} This is a devnet preview: the vault program is still being tested.`;
  if (network === "localnet") return `${base} This is a localnet preview: the vault program is still being tested.`;
  return base;
}

/** The notice every status line ends on, on every network. */
export const NOT_AFFILIATED = "Not affiliated with pump.fun.";

/** "Devnet preview. Not affiliated with pump.fun." for the share picture, the page description and the 404 page. */
export function statusSentence(network: Network, opts: { lower?: boolean } = {}): string {
  const label = previewLabel(network);
  const head = label ? `${label[0].toUpperCase()}${label.slice(1)}. ` : "";
  const text = `${head}${NOT_AFFILIATED}`;
  return opts.lower ? text.toLowerCase() : text;
}

/** A cluster name from a wire value (the fine print's facts carry one); anything else is the build's own network. */
export const networkFromCluster = (cluster: unknown): Network => (cluster === "devnet" || cluster === "localnet" || cluster === "mainnet-beta" ? cluster : NETWORK);

/** This build's network. */
export const NETWORK: Network = networkOf(process.env.NEXT_PUBLIC_CLUSTER, CONFIG.cluster);

/**
 * The name this build prints where a cluster must be named (the fine print's facts, the JSON routes): the cluster
 * lib/config accepted, else the network the wording speaks of. So a build with nothing configured is "devnet" as it
 * always was, and a refused mainnet build is "none": nothing it prints calls itself devnet.
 */
export const CLUSTER_NAME: Network = CONFIG.cluster ?? NETWORK;

/**
 * The query Solana Explorer needs to show this build's network. Devnet names itself, localnet points the explorer at
 * the local RPC, and mainnet needs none. A build that names no network ("none") adds none either: it must not send a
 * reader to devnet's explorer, which is what a hard-coded fallback did.
 */
export function explorerQueryOf(network: Network, rpcUrl: string | null | undefined): string {
  if (network === "devnet") return "?cluster=devnet";
  if (network === "localnet") return `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl ?? "http://127.0.0.1:8899")}`;
  return "";
}

/** The explorer's name as a link says it. */
export const explorerNameOf = (network: Network): string => (network === "localnet" ? "Solana Explorer, pointed at this computer" : "Solana Explorer");

/** The network inside a sentence ("on devnet"). A build that names no network says "this network", never "none". */
export const networkWords = (network: Network): string => (network === "none" ? "this network" : network);

/** This build's explorer query, explorer name and in-sentence network name. */
export const EXPLORER_QUERY = explorerQueryOf(CLUSTER_NAME, CONFIG.rpcUrl);
export const EXPLORER_NAME = explorerNameOf(CLUSTER_NAME);
export const NETWORK_WORDS = networkWords(CLUSTER_NAME);
