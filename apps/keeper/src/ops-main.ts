// `npm run ops -- <command>`: the mainnet setup and the cold-key actions, as
// UNSIGNED transactions (see ops.ts). Run from apps/keeper.
//
//   status                 what the chain holds, compared with EXPECT_* (read-only)
//   build <operation>      print the unsigned transaction(s) of one operation
//   explain <base64>       read a serialized transaction back in plain words (no network)
//
// Operations: init-platform, table-create, table-freeze, set-upgrade-authority,
// update-platform, accept-admin, set-guardian, veto-rewards-authority,
// apply-rewards-authority, cancel-round.
//
// Always:  RPC_URL, BOP_VAULT_PROGRAM_ID, EXPECTED_CLUSTER (localnet | devnet | mainnet-beta)
// Mainnet: OPS_MAINNET_APPROVED set to the approval phrase in ops.ts. The owner has not set it.
//
// This program reads no key and sends nothing. The setup order for mainnet
// (apps/keeper/README.md, "The setup order for mainnet", has the long form), each step followed by `status`:
//   1. deploy the audited artifact            (the owner, outside this tool)
//   2. build init-platform                    signed by the upgrade authority
//   3. build table-create, then table-freeze  signed by the table authority
//   4. build set-upgrade-authority            signed by the upgrade authority, last
import { Connection, PublicKey } from "@solana/web3.js";
import { getLaunchLookupAddresses, type Ctx } from "@bop/sdk";
import { OPS, explainTransaction, opsVerdict, planOp, readStatusFacts, statusReport, unsigned, type Op } from "./ops.js";

const out = (s: string) => process.stdout.write(s + "\n");
const need = (name: string): string => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

async function main(): Promise<number> {
  const [command, arg] = process.argv.slice(2);
  if (!command || !["status", "build", "explain"].includes(command)) {
    out("usage: ops status | ops build <operation> | ops explain <base64>");
    out(`operations: ${OPS.join(", ")}`);
    return 2;
  }
  const programId = new PublicKey(need("BOP_VAULT_PROGRAM_ID"));
  if (command === "explain") {
    if (!arg) throw new Error("explain needs the transaction as base64");
    // no network: the connection is only the SDK's handle for its instruction names
    for (const l of explainTransaction(arg, { connection: new Connection("http://127.0.0.1:1"), programId })) out(l);
    return 0;
  }
  const connection = new Connection(need("RPC_URL"), "confirmed");
  const ctx: Ctx = { connection, programId };
  const verdict = opsVerdict(process.env, await connection.getGenesisHash().catch(() => null));
  if (verdict.refusals.length > 0) {
    for (const r of verdict.refusals) process.stderr.write(`REFUSED: ${r}\n`);
    return 1;
  }
  out(`cluster: ${verdict.cluster}   program: ${programId.toBase58()}`);

  if (command === "status") {
    const table = process.env.LOOKUP_TABLE?.trim() ? new PublicKey(process.env.LOOKUP_TABLE.trim()) : undefined;
    const facts = await readStatusFacts(connection, programId, table);
    if (table && facts.platform) facts.wantedTableAddresses = await getLaunchLookupAddresses(ctx);
    const r = statusReport(process.env, facts);
    for (const l of r.lines) out(l);
    for (const n of r.notChecked) out(`not checked: ${n}`);
    for (const p of r.problems) process.stderr.write(`PROBLEM: ${p}\n`);
    return r.problems.length > 0 ? 1 : 0;
  }

  if (!arg || !(OPS as readonly string[]).includes(arg)) throw new Error(`build needs one of: ${OPS.join(", ")}`);
  const op = arg as Op;
  const facts = op === "table-create" ? { recentSlot: await connection.getSlot("finalized"), tableAddresses: await getLaunchLookupAddresses(ctx) } : {};
  const plan = await planOp(op, ctx, process.env, facts);
  const { blockhash } = await connection.getLatestBlockhash("finalized");
  out(`${plan.transactions.length} transaction(s). Sign and send them in this order, each confirmed before the next. A transaction stops being valid about a minute after it was built.`);
  plan.transactions.forEach((t, i) => {
    const u = unsigned(t, blockhash, ctx);
    out("");
    out(`--- transaction ${i + 1} of ${plan.transactions.length}: ${u.title}`);
    for (const w of u.warnings) out(`READ: ${w}`);
    for (const l of u.explained) out(l); // the last of these lines is the message sha256
    out(`unsigned transaction (base64): ${u.base64}`);
  });
  for (const [k, v] of Object.entries(plan.outputs)) out(`${k}: ${v}`);
  out("");
  out("Nothing was signed and nothing was sent.");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`REFUSED: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  },
);
