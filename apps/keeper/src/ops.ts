// Unsigned transactions for the platform's cold keys, and the checks around
// them (checklist items G6, K6 and the mainnet setup S1).
//
// The admin, the guardian, the upgrade authority and the lookup table's
// authority belong on hardware wallets or in a multisig. This file builds the
// transactions those keys sign, and never signs or sends one:
//   - it reads no key file, no seed phrase and no wallet; every key is given
//     as an ADDRESS;
//   - it has no code path that calls sendTransaction, sendRawTransaction or
//     sign. `test/ops.test.ts` fails if one is added;
//   - what it prints is the unsigned transaction and a plain reading of it
//     (`explainTransaction`), so the person at the hardware wallet can check
//     on a second machine what they are about to approve.
//
// Signing happens somewhere else: a multisig's transaction importer, or a
// wallet that signs a serialized transaction with a hardware key. Nobody has
// run any of this against devnet or mainnet; see docs/HANDOFF.md.
import { createHash } from "node:crypto";
import { AddressLookupTableProgram, type Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import {
  acceptAdminInstruction,
  cancelDevEpochInstruction,
  cancelRewardsEpochInstruction,
  getProgram,
  initializePlatformInstruction,
  lookupTableInstructions,
  platformPda,
  programDataPda,
  setGuardianInstruction,
  updatePlatformInstruction,
  applyRewardsAuthorityInstruction,
  vetoRewardsAuthorityInstruction,
  type Ctx,
} from "@bop/sdk";
import { clusterLabel } from "./chain.js";

type Env = Record<string, string | undefined>;

/** The value `OPS_MAINNET_APPROVED` must hold before this tool builds anything for mainnet-beta. The owner has not set it. */
export const OPS_MAINNET_APPROVAL_PHRASE = "the-owner-approved-mainnet-ops";

export const BPF_UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export const OPS = [
  "init-platform",
  "table-create",
  "table-freeze",
  "set-upgrade-authority",
  "update-platform",
  "accept-admin",
  "set-guardian",
  "veto-rewards-authority",
  "apply-rewards-authority",
  "cancel-round",
] as const;
export type Op = (typeof OPS)[number];

const clean = (v: string | undefined): string => (v ?? "").trim();

/**
 * Whether this tool may build for the cluster the node turned out to be.
 * `EXPECTED_CLUSTER` is required on every cluster, so a wrong RPC URL is
 * caught before anything is printed for signing. mainnet-beta also needs the
 * approval phrase. Any variable that looks like a key is a refusal: this tool
 * is built so that it cannot hold one.
 */
export function opsVerdict(env: Env, genesisHash: string | null): { cluster: string; refusals: string[] } {
  const cluster = clusterLabel(genesisHash);
  const refusals: string[] = [];
  if (cluster === "unknown") return { cluster, refusals: ["the node at RPC_URL did not say which cluster it is"] };
  const actual = cluster === "local" ? "localnet" : cluster;
  const expected = clean(env.EXPECTED_CLUSTER);
  if (!expected) refusals.push(`EXPECTED_CLUSTER is not set (the node at RPC_URL is ${actual})`);
  else if (expected !== actual) refusals.push(`EXPECTED_CLUSTER is ${expected}, but the node at RPC_URL is ${actual}`);
  if (cluster === "mainnet-beta" && clean(env.OPS_MAINNET_APPROVED) !== OPS_MAINNET_APPROVAL_PHRASE) refusals.push("mainnet-beta is refused: OPS_MAINNET_APPROVED is not set to the approval phrase");
  for (const [name, value] of Object.entries(env)) {
    if (clean(value) && /(^|_)KEYPAIR$|^SAMPLE_MASTER_SECRET$|PRIVATE_KEY|MNEMONIC|SEED_PHRASE/i.test(name)) refusals.push(`${name} is set: this tool builds unsigned transactions and must run in an environment that holds no key`);
  }
  return { cluster, refusals };
}

const address = (env: Env, name: string): PublicKey => {
  const v = clean(env[name]);
  if (!v) throw new Error(`${name} is required`);
  try {
    return new PublicKey(v);
  } catch {
    throw new Error(`${name} is not a Solana address`);
  }
};
const optionalAddress = (env: Env, name: string): PublicKey | undefined => (clean(env[name]) ? address(env, name) : undefined);
const whole = (env: Env, name: string, min: number, max: number): number => {
  const v = clean(env[name]);
  if (!/^\d+$/.test(v)) throw new Error(`${name} must be a whole number`);
  const n = Number(v);
  if (n < min || n > max) throw new Error(`${name} must be from ${min} to ${max}`);
  return n;
};
const optionalWhole = (env: Env, name: string, min: number, max: number): number | undefined => (clean(env[name]) ? whole(env, name, min, max) : undefined);

/** Limits the production program enforces; checked here so a refusal comes before a signature, not after. */
export const LIMITS = { maxPlatformFeeBps: 1000, minClaimWindowSecs: 259_200, maxClaimWindowSecs: 31_536_000 } as const;

export interface PlannedTransaction {
  /** What this transaction does, one line. */
  title: string;
  /** Pays the fee and signs. */
  payer: PublicKey;
  instructions: TransactionInstruction[];
  /** Worth reading before signing. */
  warnings: string[];
}
export interface OpPlan {
  op: Op;
  /** In the order they must be signed and sent, each confirmed before the next. */
  transactions: PlannedTransaction[];
  /** Values the operator needs afterwards (a new table's address). */
  outputs: Record<string, string>;
}

/** SetAuthority of the upgradeable loader (instruction 4): the current authority signs, the new one does not, so the new one can be a multisig vault. */
export function setUpgradeAuthorityInstruction(programId: PublicKey, current: PublicKey, next: PublicKey): TransactionInstruction {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(4, 0);
  return new TransactionInstruction({
    programId: BPF_UPGRADEABLE_LOADER,
    keys: [
      { pubkey: programDataPda(programId), isSigner: false, isWritable: true },
      { pubkey: current, isSigner: true, isWritable: false },
      { pubkey: next, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Builds the instructions of one operation from addresses and numbers in
 * `env`. Reads nothing from the chain except what `facts` hands in, so every
 * branch has a unit test.
 */
export async function planOp(op: Op, ctx: Ctx, env: Env, facts: { recentSlot?: number; tableAddresses?: PublicKey[] } = {}): Promise<OpPlan> {
  const one = (title: string, payer: PublicKey, instructions: TransactionInstruction[], warnings: string[] = []): OpPlan => ({ op, transactions: [{ title, payer, instructions, warnings }], outputs: {} });
  switch (op) {
    case "init-platform": {
      const upgradeAuthority = address(env, "UPGRADE_AUTHORITY");
      const args = {
        upgradeAuthority,
        admin: address(env, "ADMIN"),
        guardian: address(env, "GUARDIAN"),
        treasury: address(env, "TREASURY"),
        rewardsAuthority: address(env, "REWARDS_AUTHORITY"),
        platformFeeBps: whole(env, "PLATFORM_FEE_BPS", 0, LIMITS.maxPlatformFeeBps),
        minClaimWindowSecs: whole(env, "MIN_CLAIM_WINDOW_SECS", LIMITS.minClaimWindowSecs, LIMITS.maxClaimWindowSecs),
      };
      if (args.guardian.equals(args.admin) || args.guardian.equals(args.rewardsAuthority)) throw new Error("GUARDIAN must differ from ADMIN and from REWARDS_AUTHORITY (the program enforces it)");
      if (args.admin.equals(args.rewardsAuthority)) throw new Error("ADMIN must differ from REWARDS_AUTHORITY: the rewards key is a hot key in a service, the admin is not");
      for (const [name, key] of [["ADMIN", args.admin], ["GUARDIAN", args.guardian], ["TREASURY", args.treasury], ["REWARDS_AUTHORITY", args.rewardsAuthority]] as const) {
        if (key.equals(SystemProgram.programId) || key.equals(PublicKey.default)) throw new Error(`${name} is the all-zero address`);
      }
      return one("initialize_platform: sets the admin, guardian, treasury, rewards authority, platform fee and the shortest claim window. Can be done once.", upgradeAuthority, [await initializePlatformInstruction(ctx, args)], [
        "This can be done once. A wrong ADMIN or GUARDIAN can only be corrected by that wrong key.",
        "The platform fee and the claim window are the owner's decisions; this tool takes them as given and checks only the program's limits.",
      ]);
    }
    case "table-create": {
      const authority = address(env, "TABLE_AUTHORITY");
      if (facts.recentSlot === undefined || !facts.tableAddresses?.length) throw new Error("table-create needs a recent slot and the launch addresses, read from the cluster");
      const lut = lookupTableInstructions({ authority, payer: authority, recentSlot: facts.recentSlot, addresses: facts.tableAddresses });
      return {
        op,
        transactions: [
          { title: `create the lookup table ${lut.table.toBase58()}`, payer: authority, instructions: [lut.create], warnings: ["The create instruction names a recent slot and stops working about a minute after it was built: sign and send it at once, or build again."] },
          ...lut.extend.map((ix, i) => ({ title: `add addresses to the table, part ${i + 1} of ${lut.extend.length}`, payer: authority, instructions: [ix], warnings: [] })),
        ],
        outputs: { table: lut.table.toBase58(), addresses: String(facts.tableAddresses.length) },
      };
    }
    case "table-freeze": {
      const authority = address(env, "TABLE_AUTHORITY");
      const table = address(env, "LOOKUP_TABLE");
      return one(`freeze the lookup table ${table.toBase58()}: nobody can add to it or close it afterwards`, authority, [AddressLookupTableProgram.freezeLookupTable({ lookupTable: table, authority })], [
        "Freezing cannot be undone. Check the table's contents with `status` first: a frozen table with a wrong or missing address has to be replaced by a new one.",
      ]);
    }
    case "set-upgrade-authority": {
      const current = address(env, "UPGRADE_AUTHORITY");
      const next = address(env, "NEW_UPGRADE_AUTHORITY");
      if (clean(env.NEW_UPGRADE_AUTHORITY_AGAIN) !== next.toBase58()) throw new Error("type the new authority a second time in NEW_UPGRADE_AUTHORITY_AGAIN: a wrong address here gives the program away for good");
      if (next.equals(current)) throw new Error("NEW_UPGRADE_AUTHORITY is the current authority");
      return one(`hand the program's upgrade authority from ${current.toBase58()} to ${next.toBase58()}`, current, [setUpgradeAuthorityInstruction(ctx.programId, current, next)], [
        "The new authority does not sign this transaction, so nothing proves anyone controls it. If the address is wrong, the program can never be upgraded or fixed again, and nobody can take it back.",
        "For a multisig, the new authority is the multisig's VAULT address, not the multisig account's own address. Check it in the multisig's interface, on a second device.",
      ]);
    }
    case "update-platform": {
      const admin = address(env, "ADMIN");
      const p = {
        admin,
        newAdmin: optionalAddress(env, "NEW_ADMIN"),
        treasury: optionalAddress(env, "NEW_TREASURY"),
        rewardsAuthority: optionalAddress(env, "NEW_REWARDS_AUTHORITY"),
        platformFeeBps: optionalWhole(env, "NEW_PLATFORM_FEE_BPS", 0, LIMITS.maxPlatformFeeBps),
        minClaimWindowSecs: optionalWhole(env, "NEW_MIN_CLAIM_WINDOW_SECS", LIMITS.minClaimWindowSecs, LIMITS.maxClaimWindowSecs),
        allowedQuoteKinds: optionalWhole(env, "NEW_ALLOWED_QUOTE_KINDS", 0, 15),
      };
      const changed = Object.entries(p).filter(([k, v]) => k !== "admin" && v !== undefined).map(([k]) => k);
      if (changed.length === 0) throw new Error("update-platform changes nothing: set at least one NEW_* value");
      const warnings = [`Changes: ${changed.join(", ")}. Everything else keeps its stored value.`];
      if (p.newAdmin) warnings.push("A new admin takes over only after it signs accept-admin.");
      if (p.rewardsAuthority) warnings.push("A new rewards authority takes effect after the program's time lock, and the guardian can veto it until then.");
      return one("update_platform", admin, [await updatePlatformInstruction(ctx, p)], warnings);
    }
    case "accept-admin": {
      const pendingAdmin = address(env, "PENDING_ADMIN");
      return one("accept_admin: the pending admin takes over the admin role", pendingAdmin, [await acceptAdminInstruction(ctx, { pendingAdmin })]);
    }
    case "set-guardian": {
      const guardian = address(env, "GUARDIAN");
      const newGuardian = address(env, "NEW_GUARDIAN");
      if (newGuardian.equals(guardian)) throw new Error("NEW_GUARDIAN is the current guardian");
      return one(`set_guardian: hand the guardian role to ${newGuardian.toBase58()}`, guardian, [await setGuardianInstruction(ctx, { guardian, newGuardian })], [
        "Both the current and the new guardian sign this one transaction.",
      ]);
    }
    case "veto-rewards-authority": {
      const guardian = address(env, "GUARDIAN");
      return one("veto_rewards_authority: cancel the pending change of the rewards key", guardian, [await vetoRewardsAuthorityInstruction(ctx, { guardian })]);
    }
    case "apply-rewards-authority": {
      // permissionless: the program moves the role only when the time lock has passed and nothing vetoed it
      const payer = address(env, "PAYER");
      return one("apply_rewards_authority: the pending rewards authority takes the role, once its time lock has passed", payer, [await applyRewardsAuthorityInstruction(ctx)], [
        "Anyone may send this; PAYER only pays the fee. The program refuses it before the time lock has passed or when no change is pending.",
        "After it lands the old rewards key can post nothing. Run `status` and check the rewards authority.",
      ]);
    }
    case "cancel-round": {
      const guardian = address(env, "GUARDIAN");
      const mint = address(env, "MINT");
      const payer = address(env, "ROUND_PAYER");
      const asset = whole(env, "ASSET", 0, 1);
      const raw = clean(env.EPOCH_ID);
      if (!/^\d+$/.test(raw)) throw new Error("EPOCH_ID must be a whole number");
      const epochId = BigInt(raw);
      const ix = asset === 0 ? await cancelRewardsEpochInstruction(ctx, { mint, epochId, guardian, payer }) : await cancelDevEpochInstruction(ctx, { mint, epochId, guardian, payer });
      return one(`cancel ${asset === 0 ? "fee" : "dev-token"} round ${epochId} of ${mint.toBase58()}: what is unclaimed goes back to the coin, and the round's rent to ${payer.toBase58()}`, guardian, [ix], [
        "ROUND_PAYER must be the key that posted the round (it gets the rent back); the program refuses any other.",
        "A cancelled round cannot be restored. Holders who already claimed keep what they claimed.",
      ]);
    }
  }
}

export interface UnsignedTransaction {
  title: string;
  warnings: string[];
  /** The whole transaction with empty signatures, base64: what a wallet or a multisig importer takes. */
  base64: string;
  /** sha256 of the message bytes, hex: compare it on the signing device's screen where the device shows a hash. */
  messageSha256: string;
  recentBlockhash: string;
  explained: string[];
}

/** Serialises one planned transaction as a legacy transaction with no signature in it. */
export function unsigned(t: PlannedTransaction, recentBlockhash: string, ctx: Ctx): UnsignedTransaction {
  const tx = new Transaction({ feePayer: t.payer, recentBlockhash }).add(...t.instructions);
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  if (bytes.length > 1232) throw new Error(`the transaction is ${bytes.length} bytes, over the 1232 byte limit`);
  const base64 = Buffer.from(bytes).toString("base64");
  return { title: t.title, warnings: t.warnings, base64, messageSha256: createHash("sha256").update(tx.serializeMessage()).digest("hex"), recentBlockhash, explained: explainTransaction(base64, ctx) };
}

const KNOWN_PROGRAMS: Record<string, string> = {
  [SystemProgram.programId.toBase58()]: "System program",
  [AddressLookupTableProgram.programId.toBase58()]: "Address lookup table program",
  [BPF_UPGRADEABLE_LOADER.toBase58()]: "Upgradeable loader",
  ComputeBudget111111111111111111111111111111: "Compute budget program",
};
const LOADER_INSTRUCTIONS: Record<number, string> = { 3: "Upgrade", 4: "SetAuthority", 5: "Close", 6: "ExtendProgram", 7: "SetAuthorityChecked" };
const TABLE_INSTRUCTIONS: Record<number, string> = { 0: "CreateLookupTable", 1: "FreezeLookupTable", 2: "ExtendLookupTable", 3: "DeactivateLookupTable", 4: "CloseLookupTable" };

/**
 * A plain reading of a serialized transaction: who pays, who must sign, and
 * for each instruction the program, its name where this code knows it, every
 * account with its flags, and the raw data. Made for checking a transaction
 * on a machine other than the one that built it. Lines only; nothing is sent.
 */
export function explainTransaction(base64: string, ctx: Ctx): string[] {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const msg = tx.message;
  const lines: string[] = [];
  if (msg.addressTableLookups.length > 0) {
    lines.push("REFUSE TO SIGN BLIND: this transaction loads accounts from a lookup table, so the accounts below are not all of them.");
  }
  const keys = msg.staticAccountKeys;
  const signers = keys.slice(0, msg.header.numRequiredSignatures);
  lines.push(`version: ${msg.version}   fee payer: ${keys[0]!.toBase58()}   recent blockhash: ${msg.recentBlockhash}`);
  lines.push(`must sign (${signers.length}): ${signers.map((k) => k.toBase58()).join(", ")}`);
  const signed = tx.signatures.filter((s) => s.some((b) => b !== 0)).length;
  lines.push(`signatures already in it: ${signed}`);
  const coder = getProgram(ctx.connection, ctx.programId).coder.instruction as unknown as { decode(data: Buffer): { name: string; data: unknown } | null };
  msg.compiledInstructions.forEach((ix, n) => {
    const program = keys[ix.programIdIndex]!;
    const data = Buffer.from(ix.data);
    let name = "unknown instruction";
    let label = KNOWN_PROGRAMS[program.toBase58()] ?? "UNKNOWN PROGRAM";
    // what the instruction carries besides its accounts: the keys and numbers it sets
    const args: string[] = [];
    if (program.equals(ctx.programId)) {
      label = "the vault program";
      const decoded = coder.decode(data);
      name = decoded?.name ?? "unknown instruction";
      if (decoded) args.push(...argumentLines(decoded.data));
      else args.push("ARGUMENTS NOT DECODED: this code does not know the instruction");
    } else if (program.equals(BPF_UPGRADEABLE_LOADER) && data.length >= 4) name = LOADER_INSTRUCTIONS[data.readUInt32LE(0)] ?? name;
    else if (program.equals(AddressLookupTableProgram.programId) && data.length >= 4) {
      name = TABLE_INSTRUCTIONS[data.readUInt32LE(0)] ?? name;
      if (data.readUInt32LE(0) === 2 && data.length >= 12) {
        const count = Number(data.readBigUInt64LE(4));
        if (data.length === 12 + 32 * count) for (let i = 0; i < count; i++) args.push(`address ${i + 1}: ${new PublicKey(data.subarray(12 + 32 * i, 44 + 32 * i)).toBase58()}`);
        else args.push("ARGUMENTS NOT DECODED: the data is not the length its address count says");
      }
    } else if (program.equals(SystemProgram.programId) && data.length >= 4) {
      name = data.readUInt32LE(0) === 2 ? "Transfer" : `system instruction ${data.readUInt32LE(0)}`;
      if (data.readUInt32LE(0) === 2 && data.length === 12) args.push(`lamports: ${data.readBigUInt64LE(4)}`);
    }
    lines.push(`instruction ${n + 1}: ${name}   program: ${program.toBase58()} (${label})`);
    for (const a of args) lines.push(`  argument ${a}`);
    ix.accountKeyIndexes.forEach((k, i) => {
      const flags = [msg.isAccountSigner(k) ? "signer" : "", msg.isAccountWritable(k) ? "writable" : "read-only"].filter(Boolean).join(", ");
      lines.push(`  account ${i + 1}: ${keys[k]?.toBase58() ?? "NOT SHOWN: loaded from a lookup table"} (${flags})`);
    });
    lines.push(`  data (${data.length} bytes, hex): ${data.toString("hex")}`);
  });
  // the same digest `build` computes: two machines that read the same transaction print the same line
  lines.push(`message sha256: ${createHash("sha256").update(msg.serialize()).digest("hex")}`);
  return lines;
}

/** One line per decoded argument, nested names joined with a dot: keys as base58, numbers as decimals, bytes as hex. */
function argumentLines(value: unknown, prefix = ""): string[] {
  const show = (v: unknown): string | null => {
    if (v === null || v === undefined) return "none (keeps the stored value)";
    if (v instanceof PublicKey) return v.toBase58();
    if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean" || typeof v === "string") return String(v);
    if (typeof v === "object" && typeof (v as { toArrayLike?: unknown }).toArrayLike === "function") return (v as { toString(): string }).toString();
    if (v instanceof Uint8Array) return `0x${Buffer.from(v).toString("hex")}`;
    if (Array.isArray(v) && v.every((x) => typeof x === "number")) return `0x${Buffer.from(v as number[]).toString("hex")}`;
    return null;
  };
  const one = show(value);
  if (one !== null) return [`${prefix || "value"}: ${one}`];
  if (Array.isArray(value)) return value.length === 0 ? [`${prefix}: (empty list)`] : value.flatMap((x, i) => argumentLines(x, `${prefix}[${i}]`));
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return prefix ? [`${prefix}: (nothing)`] : [];
  return entries.flatMap(([k, v]) => argumentLines(v, prefix ? `${prefix}.${k}` : k));
}

export interface StatusFacts {
  /** The program data account's bytes, or null when the program is not deployed. */
  programData: Uint8Array | null;
  platform: { admin: PublicKey; pendingAdmin: PublicKey; guardian: PublicKey; treasury: PublicKey; rewardsAuthority: PublicKey; pendingRewardsAuthority: PublicKey; platformFeeBps: number; minClaimWindowSecs: bigint } | null;
  table: { authority: PublicKey | null; addresses: PublicKey[] } | null;
  /** What the launch needs in the table, when a table is being checked. */
  wantedTableAddresses?: PublicKey[];
}

/** The upgrade authority in a program data account: a 1-byte "some" flag at 12, then the key. Null means the program is immutable. */
export function upgradeAuthorityOf(programData: Uint8Array): PublicKey | null {
  if (programData.length < 45) throw new Error("this is not a program data account");
  return programData[12] === 1 ? new PublicKey(programData.subarray(13, 45)) : null;
}

/**
 * The read-back after each step of the setup: what the chain holds, compared
 * with what the operator says it should hold (`EXPECT_*`). `problems` empty
 * means every stated expectation is met; an expectation left out is listed in
 * `notChecked`, never passed silently.
 */
export function statusReport(env: Env, facts: StatusFacts): { lines: string[]; problems: string[]; notChecked: string[] } {
  const lines: string[] = [];
  const problems: string[] = [];
  const notChecked: string[] = [];
  const expect = (name: string, what: string, actual: PublicKey | null) => {
    const want = clean(env[name]);
    const got = actual?.toBase58() ?? "none";
    lines.push(`${what}: ${got}`);
    if (!want) notChecked.push(`${what} (${name} not given)`);
    else if (want !== got) problems.push(`${what} is ${got}, expected ${want}`);
  };
  if (!facts.programData) problems.push("the program is not deployed at BOP_VAULT_PROGRAM_ID on this cluster");
  else {
    expect("EXPECT_UPGRADE_AUTHORITY", "upgrade authority", upgradeAuthorityOf(facts.programData));
    const code = facts.programData.subarray(45);
    let end = code.length;
    while (end > 0 && code[end - 1] === 0) end--;
    const hash = createHash("sha256").update(code.subarray(0, end)).digest("hex");
    lines.push(`program hash (sha256 of the code without trailing zero bytes): ${hash}`);
    const want = clean(env.EXPECT_PROGRAM_HASH);
    if (!want) notChecked.push("program hash (EXPECT_PROGRAM_HASH not given: take it from the verifiable build of the audited commit)");
    else if (want !== hash) problems.push(`program hash is ${hash}, expected ${want}`);
    if (Buffer.from(code).includes("TEST BUILD")) problems.push("the deployed program carries the TEST BUILD string: it was built with short time locks");
  }
  if (!facts.platform) lines.push("platform: not initialised");
  else {
    const p = facts.platform;
    expect("EXPECT_ADMIN", "admin", p.admin);
    expect("EXPECT_GUARDIAN", "guardian", p.guardian);
    expect("EXPECT_TREASURY", "treasury", p.treasury);
    expect("EXPECT_REWARDS_AUTHORITY", "rewards authority", p.rewardsAuthority);
    lines.push(`platform fee: ${p.platformFeeBps} bps   shortest claim window: ${p.minClaimWindowSecs} s`);
    if (!p.pendingAdmin.equals(PublicKey.default)) lines.push(`pending admin: ${p.pendingAdmin.toBase58()}`);
    if (!p.pendingRewardsAuthority.equals(PublicKey.default)) lines.push(`pending rewards authority: ${p.pendingRewardsAuthority.toBase58()}`);
    if (p.guardian.equals(p.admin) || p.guardian.equals(p.rewardsAuthority)) problems.push("the guardian is also the admin or the rewards authority");
    // SA-2: a platform set up by a build from before the role rules can still hold these overlaps
    if (p.admin.equals(p.rewardsAuthority)) problems.push("the admin is also the rewards authority");
    const zero = PublicKey.default;
    for (const [what, pending] of [["pending admin", p.pendingAdmin], ["pending rewards authority", p.pendingRewardsAuthority]] as const) {
      if (pending.equals(zero)) continue;
      for (const [role, holder] of [["admin", p.admin], ["guardian", p.guardian], ["rewards authority", p.rewardsAuthority]] as const) {
        if (pending.equals(holder) && !(what === "pending admin" && role === "admin") && !(what === "pending rewards authority" && role === "rewards authority")) problems.push(`the ${what} already holds the ${role} role: the program will refuse the hand-over`);
      }
    }
    if (!p.pendingAdmin.equals(zero) && p.pendingAdmin.equals(p.pendingRewardsAuthority)) problems.push("one key is both the pending admin and the pending rewards authority");
  }
  if (facts.table) {
    lines.push(`lookup table: ${facts.table.addresses.length} addresses, ${facts.table.authority ? `NOT frozen (authority ${facts.table.authority.toBase58()})` : "frozen"}`);
    if (clean(env.EXPECT_TABLE_FROZEN) === "yes" && facts.table.authority) problems.push("the lookup table is not frozen");
    if (facts.wantedTableAddresses) {
      const have = new Set(facts.table.addresses.map((a) => a.toBase58()));
      const missing = facts.wantedTableAddresses.filter((a) => !have.has(a.toBase58()));
      if (missing.length) problems.push(`the lookup table lacks ${missing.length} address(es) a launch needs: ${missing.map((a) => a.toBase58()).join(", ")}`);
    }
  } else if (clean(env.LOOKUP_TABLE)) problems.push("LOOKUP_TABLE names no lookup table on this cluster");
  return { lines, problems, notChecked };
}

/** Everything the CLI reads from the chain. Reads only. */
export async function readStatusFacts(connection: Connection, programId: PublicKey, table: PublicKey | undefined, wanted?: PublicKey[]): Promise<StatusFacts> {
  const { getPlatformState } = await import("@bop/sdk");
  const data = await connection.getAccountInfo(programDataPda(programId));
  const platform = (await connection.getAccountInfo(platformPda(programId))) ? await getPlatformState(connection, { programId }) : null;
  const t = table ? (await connection.getAddressLookupTable(table)).value : null;
  return {
    programData: data ? data.data : null,
    platform,
    table: t ? { authority: t.state.authority ?? null, addresses: t.state.addresses } : null,
    wantedTableAddresses: wanted,
  };
}
