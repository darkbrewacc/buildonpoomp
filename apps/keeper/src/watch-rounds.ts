// The round watcher (SR-04, SR-16, checklist item M2): an independent,
// read-only check of every reward round on chain against its published file.
//
// It holds no key and writes nothing. It reads the chain through its own RPC
// URL and the published files through the keeper's public file routes (or a
// mirror of them), so it can run somewhere the keeper does not: a scheduled CI
// job, the guardian's own machine. A round can be cancelled until it expires,
// but only a cancel before claims open (24 hours after the post) saves all of
// it: this is the signal that cancel depends on, so it is meant to run at least hourly and to be
// loud: one line per problem on stderr and exit code 1 when there is any.
//
// What it checks, per coin and per asset (0 fee rounds, 1 dev-token rounds):
//  - every epoch account on chain has a published file, and the file hashes
//    to the commitment the account carries (a round without one is a round
//    nobody can recompute: the mark of a round the keeper did not post);
//  - the file recomputes (`verifyEpochFile`): samples, weights, leaves, root,
//    who was kept out, and the chain of rounds: its opening accruals are what
//    the round before it closed with.
//
// What it cannot check: that a sample's balances are what the chain held at
// that slot (that needs an archive node), and anything about a round whose
// epoch account is already closed.
//
//   WATCH_RPC_URL        the cluster to read (never the keeper's own key or URL)
//   BOP_VAULT_PROGRAM_ID the vault program
//   WATCH_FILES_URL      base URL of the published files (the keeper, or a mirror)
//   WATCH_MINTS          optional: only these coins (comma separated); default every vault of the program
//   WATCH_LOOKBACK       optional: how many of each coin's newest rounds to check (default 8)
//   WATCH_ALLOWED_OFFCURVE  optional: off-curve owners the reader accepts as holders (comma separated)
import { Connection, PublicKey } from "@solana/web3.js";
import { clusterLabel } from "./chain.js";
import { epochAddress, epochFileCommitment, fetchPostedBucketBefore, getRewardEpoch, listVaults, toHex, verifyEpochFile, type EpochAsset, type RewardEpochState, type VaultState } from "@bop/sdk";

export interface RoundFinding {
  mint: string;
  asset: EpochAsset;
  epochId: string;
  problems: string[];
  /** What this run could not check for this round; not a failure by itself. */
  notChecked: string[];
}
export interface WatchReport {
  coins: number;
  roundsChecked: number;
  /** Only rounds with at least one problem. */
  findings: RoundFinding[];
  /** Every `notChecked` line of rounds that had no problem, so a quiet run still says what it left out. */
  notes: RoundFinding[];
  /** Why this run proves nothing even with no finding: no vault was found, or a coin it was told to watch has none. A run with any of these is not green. */
  coverage: string[];
  /** Round ids below a vault's next id that were not checked: their account is closed (expired or cancelled). */
  closedSkipped: number;
  /** Round ids older than the newest `lookback` of their vault: not looked at. */
  belowLookback: number;
}

export interface WatchDeps {
  programId: PublicKey;
  /** Every vault to look at. */
  vaults: () => Promise<Pick<VaultState, "mint" | "nextEpoch" | "nextDevEpoch" | "sniperWindowSlots">[]>;
  /** The epoch account, or null when there is none (never posted, or closed). */
  epoch: (mint: PublicKey, asset: EpochAsset, epochId: bigint) => Promise<Pick<RewardEpochState, "commitment" | "merkleRoot"> | null>;
  /** A published file as text, or null when the place it is published at has none. Throws when that place cannot be reached. */
  fetchText: (path: string) => Promise<string | null>;
  fetchBytes: (path: string) => Promise<Uint8Array | null>;
  /**
   * SR-04: `bucket_before` of the fee round's posted event (`fetchPostedBucketBefore`), or null when it cannot
   * be read. Without this function, or on null, the round's `notChecked` says the bucket was not compared.
   */
  bucketBefore?: (mint: PublicKey, epochId: bigint) => Promise<bigint | null>;
  /** For a `resets` marker: the transaction that released the bucket. */
  connection?: Pick<Connection, "getTransaction">;
  lookback?: number;
  allowedOffCurve?: ReadonlySet<string>;
  /** Mints this run was told to watch (`WATCH_MINTS`). One with no vault is a coverage problem, not a quiet pass. */
  wantedMints?: readonly string[];
  /** The oldest file version accepted (`WATCH_MIN_FILE_VERSION`): 3 on a program that never wrote older files. */
  minVersion?: 1 | 2 | 3;
  /** `WATCH_REQUIRE_BUCKET`: on a program whose every round carries `bucket_before`, an event that cannot be read is a finding, not a note. */
  requireBucket?: boolean;
}

const filePath = (mint: string, asset: EpochAsset, epochId: bigint | string) => `/epoch-files/${mint}/${asset}/${epochId}.json`;

/** Checks the newest `lookback` rounds of every vault. Pure apart from `deps`. */
export async function watchRounds(deps: WatchDeps): Promise<WatchReport> {
  const lookback = BigInt(Math.max(1, deps.lookback ?? 8));
  const report: WatchReport = { coins: 0, roundsChecked: 0, findings: [], notes: [], coverage: [], closedSkipped: 0, belowLookback: 0 };
  const vaults = await deps.vaults();
  // a run that looked at nothing must not read as "all rounds fine": a wrong program id, the wrong cluster and a
  // mistyped mint all look exactly like this
  if (vaults.length === 0) report.coverage.push("no vault was found: nothing was checked (wrong program id, wrong cluster, or a WATCH_MINTS list that matches no coin)");
  const seen = new Set(vaults.map((v) => v.mint.toBase58()));
  for (const m of deps.wantedMints ?? []) if (!seen.has(m)) report.coverage.push(`${m} is in WATCH_MINTS and has no vault under this program on this cluster: its rounds were not checked`);
  for (const v of vaults) {
    report.coins += 1;
    const mint = v.mint.toBase58();
    for (const asset of [0, 1] as const) {
      const next = asset === 0 ? v.nextEpoch : v.nextDevEpoch;
      const from = next > lookback ? next - lookback : 0n;
      report.belowLookback += Number(from);
      for (let id = from; id < next; id++) {
        const onChain = await deps.epoch(v.mint, asset, id);
        if (!onChain) {
          report.closedSkipped += 1; // closed after it expired or was cancelled: nothing left to pay out, nothing to check
          continue;
        }
        report.roundsChecked += 1;
        const finding: RoundFinding = { mint, asset, epochId: id.toString(), problems: [], notChecked: [] };
        let text: string | null = null;
        try {
          text = await deps.fetchText(filePath(mint, asset, id));
        } catch (e) {
          finding.problems.push(`the published file could not be fetched: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (text === null && finding.problems.length === 0) finding.problems.push("this round is on chain and has no published file: nobody can recompute it, which is what a round the keeper did not post looks like");
        if (text !== null) {
          if (toHex(epochFileCommitment(text)) !== toHex(onChain.commitment)) finding.problems.push("the published file does not hash to the commitment the round carries on chain");
          let bucketBefore: bigint | null = null;
          if (asset === 0 && deps.bucketBefore) {
            try {
              bucketBefore = await deps.bucketBefore(v.mint, id);
            } catch {
              bucketBefore = null; // reported below as not compared
            }
          }
          // review 7: the read depends on the epoch address's history, which anyone can pad. Where every round
          // is known to carry the field, an unread event is therefore a finding and the run is red.
          if (asset === 0 && bucketBefore === null && deps.requireBucket) finding.problems.push("the round's posted event could not be read, so the bucket the file shares out was not compared with the chain (WATCH_REQUIRE_BUCKET is set: on this program every round carries it)");
          try {
            const r = await verifyEpochFile(text, {
              fetchSample: async (s) => {
                const body = await deps.fetchBytes(s.path);
                if (!body) throw new Error(`sample ${s.id} is not published`);
                return body;
              },
              onChain: { commitment: onChain.commitment, merkleRoot: onChain.merkleRoot, sniperWindowSlots: v.sniperWindowSlots, ...(bucketBefore !== null ? { bucketBefore } : {}) },
              programId: deps.programId,
              expected: { mint: v.mint, asset, epochId: id },
              ...(deps.minVersion ? { minVersion: deps.minVersion } : {}),
              connection: deps.connection,
              offCurveAllowed: deps.allowedOffCurve ?? new Set(),
              previous: {
                fetchFile: (ref) => deps.fetchText(filePath(mint, 0, ref.epochId)),
                onChainCommitment: async (epochId) => (await deps.epoch(v.mint, 0, epochId))?.commitment ?? null,
              },
            });
            for (const p of r.problems) if (!finding.problems.includes(p)) finding.problems.push(p);
            finding.notChecked.push(...(r.notChecked ?? []));
          } catch (e) {
            finding.problems.push(`the file could not be recomputed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (finding.problems.length > 0) report.findings.push(finding);
        else if (finding.notChecked.length > 0) report.notes.push(finding);
      }
    }
  }
  return report;
}

/** One line per finding, the way an alert mail should read. */
export function formatReport(r: WatchReport): string[] {
  const lines = [`${r.coins} coins, ${r.roundsChecked} rounds checked, ${r.findings.length} with problems; not looked at: ${r.closedSkipped} closed rounds, ${r.belowLookback} older than the lookback`];
  for (const c of r.coverage) lines.push(`ALERT nothing to rely on: ${c}`);
  for (const f of r.findings) for (const p of f.problems) lines.push(`ALERT ${f.mint} ${f.asset === 0 ? "fee" : "dev-token"} round ${f.epochId}: ${p}`);
  for (const f of r.notes) for (const n of f.notChecked) lines.push(`note ${f.mint} ${f.asset === 0 ? "fee" : "dev-token"} round ${f.epochId}: ${n}`);
  return lines;
}

/** Reads the environment; refuses anything that is not a read-only watcher's business. */
export function loadWatchConfig(env: NodeJS.ProcessEnv = process.env) {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const rpcUrl = need("WATCH_RPC_URL");
  const filesUrl = need("WATCH_FILES_URL").replace(/\/+$/, "");
  for (const [name, url] of [["WATCH_RPC_URL", rpcUrl], ["WATCH_FILES_URL", filesUrl]] as const) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error(`${name} is not a URL`);
    }
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error(`${name} must be https (plain http is accepted for localhost only): what the watcher reads decides whether an alert fires`);
  }
  // a watcher that holds a key is no longer independent of the thing it watches
  for (const forbidden of ["KEEPER_KEYPAIR", "REWARDS_KEYPAIR", "SAMPLE_MASTER_SECRET"]) if (env[forbidden]) throw new Error(`${forbidden} is set in the watcher's environment: the watcher is read-only and must never hold a key`);
  const list = (name: string) => (env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => new PublicKey(s));
  const lookback = Number(env.WATCH_LOOKBACK?.trim() || 8); // an empty value (an unset CI variable) is the default
  if (!Number.isInteger(lookback) || lookback < 1 || lookback > 1000) throw new Error("WATCH_LOOKBACK must be a whole number from 1 to 1000");
  // which cluster the RPC must turn out to be: without it a wrong URL reads another cluster's (empty) program and stays green
  const expectedCluster = need("WATCH_EXPECTED_CLUSTER");
  if (!WATCH_CLUSTERS.includes(expectedCluster)) throw new Error(`WATCH_EXPECTED_CLUSTER must be one of ${WATCH_CLUSTERS.join(", ")}`);
  const minRaw = env.WATCH_MIN_FILE_VERSION?.trim() || "";
  if (minRaw && !["1", "2", "3"].includes(minRaw)) throw new Error("WATCH_MIN_FILE_VERSION must be 1, 2 or 3");
  const flag = (name: string): boolean => {
    const v = env[name]?.trim() || "";
    if (v && v !== "yes" && v !== "no") throw new Error(`${name} must be yes or no`);
    return v === "yes";
  };
  return {
    rpcUrl,
    filesUrl,
    expectedCluster,
    programId: new PublicKey(need("BOP_VAULT_PROGRAM_ID")),
    mints: list("WATCH_MINTS"),
    lookback,
    allowedOffCurve: new Set(list("WATCH_ALLOWED_OFFCURVE").map((k) => k.toBase58())),
    minVersion: minRaw ? (Number(minRaw) as 1 | 2 | 3) : undefined,
    requireBucket: flag("WATCH_REQUIRE_BUCKET"),
  };
}

const WATCH_CLUSTERS = ["localnet", "devnet", "mainnet-beta"];
/** The cluster a genesis hash is, in the words `WATCH_EXPECTED_CLUSTER` uses. */
export const watchedCluster = (genesisHash: string | null): string => {
  const label = clusterLabel(genesisHash);
  return label === "local" ? "localnet" : label;
};

/** The process exit code of a run: 1 when a round has a problem or the run checked nothing it can vouch for. */
export const exitCodeOf = (r: WatchReport): number => (r.findings.length > 0 || r.coverage.length > 0 ? 1 : 0);

async function main(): Promise<void> {
  const cfg = loadWatchConfig();
  const connection = new Connection(cfg.rpcUrl, { commitment: "confirmed" });
  const actual = watchedCluster(await connection.getGenesisHash());
  if (actual !== cfg.expectedCluster) throw new Error(`WATCH_EXPECTED_CLUSTER is ${cfg.expectedCluster}, but the node at WATCH_RPC_URL is ${actual}`);
  const get = async (path: string): Promise<Response | null> => {
    const r = await fetch(cfg.filesUrl + path, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${path} answered ${r.status}`);
    return r;
  };
  const only = new Set(cfg.mints.map((m) => m.toBase58()));
  const report = await watchRounds({
    programId: cfg.programId,
    vaults: async () => (await listVaults(connection, { programId: cfg.programId })).filter((v) => only.size === 0 || only.has(v.mint.toBase58())),
    epoch: (mint, asset, epochId) => getRewardEpoch(connection, mint, epochId, { programId: cfg.programId, asset }),
    bucketBefore: (mint, epochId) => fetchPostedBucketBefore(connection, cfg.programId, epochAddress(cfg.programId, mint, epochId, 0)),
    fetchText: async (path) => (await get(path))?.text() ?? null,
    fetchBytes: async (path) => {
      const r = await get(path);
      return r ? new Uint8Array(await r.arrayBuffer()) : null;
    },
    connection,
    lookback: cfg.lookback,
    allowedOffCurve: cfg.allowedOffCurve,
    wantedMints: cfg.mints.map((m) => m.toBase58()),
    minVersion: cfg.minVersion,
    requireBucket: cfg.requireBucket,
  });
  const lines = formatReport(report);
  process.stdout.write(lines[0] + "\n");
  for (const l of lines.slice(1)) (l.startsWith("ALERT") ? process.stderr : process.stdout).write(l + "\n");
  process.exit(exitCodeOf(report));
}

// run only as a program, never on import (the tests import the functions above)
if (process.argv[1] && /watch-rounds\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    process.stderr.write(`ALERT the round watcher could not run: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  });
}
