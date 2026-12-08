// FOR LOCAL CHECKS ONLY. Fills the coin scanner's tables (packages/db/migrations/0006_scanner.sql and 0007_scanner_labels.sql) with plainly
// synthetic rows, so the two scanner views (/scan and /scan/[mint]) can be looked at in a browser on this machine.
//
//   DATABASE_URL=postgres://bop@127.0.0.1:54329/postgres node scripts/seed-scan-demo.mjs
//
// It refuses to run unless DATABASE_URL points at this machine (127.0.0.1, localhost or [::1]). It never touches a
// chain, and nothing in it is real: the coins are called "sample coin 1" and so on, and every address and signature
// is made here from a counter (a hash, written in base58), so none of them is anybody's wallet or a real coin.
// It also refuses a database whose scanner tables hold anything this script did not write (a local keeper's rows, a
// label somebody added): it empties those tables before writing, so it only ever empties its own rows.
// Running it again writes the same rows afresh.
//
// SEED_SCAN_CLUSTER names the network written on the made-up source's cursor row (scan_cursors.cluster), which is
// what the site reads the scanner's network from: mainnet-beta, devnet, testnet or localnet, or "none" for a row
// without one (as written before migration 0007). Default: localnet. It is only a name on synthetic rows: nothing
// here was read from that network, or from any.
//
// What it writes:
//   sample coin 1   on the curve; 6 first buys in the creation slot (4 in one transaction, 2 in another),
//                   12 first buys in slots 1 to 9, 140 buyers in all, a holders snapshot with 130 holders: three of
//                   them hold 3%, 1.5% and exactly 1% of the supply (whales by the rule), and six labelled wallets
//                   are in its labelled list (one of them a whale, one far below the 100 largest, one whose
//                   provider name the site must not print, one whose label was removed after the snapshot)
//   sample coin 2   completed, with a pool; a small holders snapshot whose 7 holders each hold 1.4% or more (whales,
//                   none of them labelled)
//   sample coin 6   a holders snapshot with one small holder: labels are on file, none holds it, and it has no whale
//   sample coin 3   on the curve, with buyers and no holders snapshot yet
//   a fourth coin   whose name holds a word of the house list. The word is taken from apps/poomp/src/policy.ts when
//                   this runs and is not written in this file. The site must print that coin as its shortened mint.
//   sample coin 5 to 14   ten more, so the list has a second page
//   a fifteenth coin     the oldest, with a name of 32 letters and a ticker of 13 with no space in either (for the
//                   narrow screen): a third page of the list
//   wallet_labels   five live labels for wallets of sample coin 1, all with an https source on example.com: "sample
//                   label" (source_kind 'self', a buyer), "sample list label" ('list'), "sample provider label"
//                   ('provider', on the 1.5% holder), "sample far label" ('list', a holder below the 100 largest),
//                   and a 'provider' label whose name holds the word of the house list (read at run time, as the
//                   fourth coin's is). And one removed label, which the site must never print.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const CLUSTERS = ["mainnet-beta", "devnet", "testnet", "localnet"];
const asked = (process.env.SEED_SCAN_CLUSTER ?? "localnet").trim();
if (asked !== "none" && !CLUSTERS.includes(asked)) {
  console.error(`seed-scan-demo: refused. SEED_SCAN_CLUSTER must be one of ${CLUSTERS.join(", ")}, or none.`);
  process.exit(1);
}
const cluster = asked === "none" ? null : asked;

const url = (process.env.DATABASE_URL ?? "").trim();
let host = "";
let rerouted = true;
try {
  const parsed = new URL(url);
  host = parsed.hostname;
  // pg lets a query parameter name the server (?host=, ?hostaddr=, or a socket folder), over the address's own host.
  // Any of them is refused, whatever it says: the host that was checked must be the host that is connected to.
  rerouted = [...parsed.searchParams.keys()].some((k) => ["host", "hostaddr", "socket", "service"].includes(k.toLowerCase()));
} catch { host = ""; }
if (rerouted || !["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
  console.error("seed-scan-demo: refused. DATABASE_URL must point at this machine (127.0.0.1 or localhost). This script is for local checks only.");
  process.exit(1);
}

// ---- made-up addresses ----------------------------------------------------------------------------------------------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = `1${out}`; }
  return out;
}
const hash = (text) => createHash("sha256").update(`bop scan demo: ${text}`).digest();
/** A 32 byte address that is nobody's: the hash of a label. */
const address = (label) => base58(hash(label));
/** A 64 byte signature that signs nothing. */
const signature = (label) => base58(Buffer.concat([hash(`${label} a`), hash(`${label} b`)]));

// ---- one word of the house list, read at run time ---------------------------------------------------------------------
const here = path.dirname(fileURLToPath(import.meta.url));
const policy = readFileSync(path.join(here, "..", "..", "poomp", "src", "policy.ts"), "utf8");
const stems = /const SLUR_STEMS = \[([^\]]*)\]/.exec(policy);
const houseWord = stems ? /"([^"]+)"/.exec(stems[1])?.[1] : null;
if (!houseWord) {
  console.error("seed-scan-demo: apps/poomp/src/policy.ts no longer lists SLUR_STEMS, so the fourth coin cannot be made.");
  process.exit(1);
}

const COIN = 1_000_000n;            // base units in one coin
const SUPPLY = 1_000_000_000n * COIN;
const BASE_SLOT = 500_000_000;
const now = Date.now();
const minutesAgo = (m) => new Date(now - m * 60_000);

const SAMPLE_URI = "https://example.com/sample.json";
const ME = "seed-scan-demo";

const client = new pg.Client({ connectionString: url });
await client.connect();
const q = (text, params = []) => client.query(text, params);

async function coin({ n, name, symbol, slot, at, completeSlot = null, pool = null, lastTradeSlot = null }) {
  const mint = address(`coin ${n}`);
  await q(
    `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature, complete_slot, pool, last_trade_slot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [mint, name, symbol, SAMPLE_URI, address(`creator ${n}`), address(`curve ${n}`), address("token program"), address("quote mint"), slot, at, signature(`create ${n}`), completeSlot, pool, lastTradeSlot],
  );
  return mint;
}
async function wallet(mint, label, { bought, sold = 0n, buys = 1, sells = 0, offset = null, slot = null, sig = null }) {
  const w = address(label);
  await q(
    `INSERT INTO scan_wallets (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [mint, w, String(bought), String(sold), buys, sells, offset === null ? null : slot + offset, offset, offset === null ? null : sig ?? signature(`buy ${label}`)],
  );
  return w;
}
/** `labelled`: the labelled wallets that held the coin in the same read, at any rank, largest first (migration 0007). */
async function holders(mint, slot, at, count, top, labelled = []) {
  const largestFirst = [...labelled].sort((a, b) => (BigInt(a.amount) === BigInt(b.amount) ? (a.wallet < b.wallet ? -1 : 1) : BigInt(a.amount) > BigInt(b.amount) ? -1 : 1));
  await q("INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top, labelled) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)", [mint, slot, at, String(SUPPLY), count, JSON.stringify(top), JSON.stringify(largestFirst)]);
}
// The labels are dated before every holders snapshot here, so a coin's view reads as one whose snapshot looked for
// them. SEED_SCAN_LATE_LABELS=true dates them now, after the snapshots: the view then says that labels added after a
// snapshot were looked for among its 100 largest only (and "sample far label", below the 100 largest, is still listed
// because this script wrote it into the snapshot by hand).
const LABELS_AT = process.env.SEED_SCAN_LATE_LABELS === "true" ? new Date(now) : minutesAgo(600);
async function label(wallet, name, sourceKind, page) {
  await q("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_at, added_by) VALUES ($1, 'kol', $2, $3, $4, $5, $6)", [wallet, name, `https://example.com/${page}`, sourceKind, LABELS_AT, ME]);
}

try {
  await q("BEGIN");
  // Only rows this script wrote may be here: everything below is emptied first.
  const { rows: [other] } = await q(
    `SELECT (SELECT count(*) FROM scan_coins WHERE uri <> $1)::int + (SELECT count(*) FROM scan_cursors WHERE source <> $2)::int
          + (SELECT count(*) FROM wallet_labels WHERE added_by <> $2)::int + (SELECT count(*) FROM scan_trades)::int AS n`,
    [SAMPLE_URI, ME],
  );
  if (other.n > 0) throw new Error(`this database holds ${other.n} scanner rows this script did not write. Use a throwaway database (scripts/with-test-db.sh).`);
  await q("TRUNCATE scan_trades, scan_wallets, scan_holders, scan_coins, scan_cursors, wallet_labels");

  // ---- sample coin 1: on the curve, bundled first buys, snipers, 140 buyers, 130 holders ----
  const slot1 = BASE_SLOT + 1400;
  const mint1 = await coin({ n: 1, name: "sample coin 1", symbol: "SAMPLE1", slot: slot1, at: minutesAgo(30), lastTradeSlot: slot1 + 3000 });
  const buyers1 = [];
  const txA = signature("coin 1 creation slot, first transaction");
  const txB = signature("coin 1 creation slot, second transaction");
  for (let i = 0; i < 6; i += 1) buyers1.push(await wallet(mint1, `coin 1 launch ${i}`, { bought: (9_000_000n - BigInt(i) * 400_000n) * COIN, sold: i === 0 ? 1_000_000n * COIN : 0n, sells: i === 0 ? 1 : 0, offset: 0, slot: slot1, sig: i < 4 ? txA : txB }));
  for (let i = 0; i < 12; i += 1) buyers1.push(await wallet(mint1, `coin 1 early ${i}`, { bought: (3_000_000n - BigInt(i) * 150_000n) * COIN, offset: 1 + (i % 9), slot: slot1 }));
  for (let i = 0; i < 122; i += 1) buyers1.push(await wallet(mint1, `coin 1 later ${i}`, { bought: (900_000n - BigInt(i) * 7_000n) * COIN + (i === 121 ? 500_000n : 0n), sold: i % 5 === 0 ? 40_000n * COIN : 0n, buys: 1 + (i % 3), sells: i % 5 === 0 ? 1 : 0, offset: 10 + i * 20, slot: slot1 }));
  // one wallet that only sold: it got its coins some other way, and is not a buyer
  await wallet(mint1, "coin 1 seller only", { bought: 0n, sold: 5_000n * COIN, buys: 0, sells: 1 });
  // The 100 largest: three at 3%, 1.5% and exactly 1% of the supply, the rest under 1%.
  const WHALES = [30_000_000n, 15_000_000n, 10_000_000n];
  const top1 = buyers1.slice(0, 100).map((w, i) => ({ wallet: w, amount: String((WHALES[i] ?? 8_000_000n - BigInt(i) * 70_000n) * COIN) }));
  // The labelled wallets that held it in that read: the 1.5% holder, three of the 100 largest, and one far below them.
  // buyers1[21]'s label is removed further down, after the snapshot as it were: the site must not print it.
  const far = { wallet: buyers1[110], amount: String(1_500n * COIN) };
  await holders(mint1, slot1 + 3100, minutesAgo(4), 130, top1, [top1[1], top1[20], top1[21], top1[30], top1[40], far]);

  // ---- sample coin 2: completed, with a pool ----
  const slot2 = BASE_SLOT + 1300;
  const mint2 = await coin({ n: 2, name: "sample coin 2", symbol: "SAMPLE2", slot: slot2, at: minutesAgo(45), completeSlot: slot2 + 2500, pool: address("pool 2"), lastTradeSlot: slot2 + 2900 });
  const buyers2 = [];
  for (let i = 0; i < 8; i += 1) buyers2.push(await wallet(mint2, `coin 2 buyer ${i}`, { bought: (40_000_000n - BigInt(i) * 3_000_000n) * COIN, sold: BigInt(i) * 1_000_000n * COIN, sells: i > 0 ? 1 : 0, offset: i === 0 ? 0 : 30 + i * 11, slot: slot2 }));
  // seven holders from 3.8% down to 1.4% of the supply: every one a whale by the rule, none of them labelled
  await holders(mint2, slot2 + 2950, minutesAgo(6), 7, buyers2.slice(0, 7).map((w, i) => ({ wallet: w, amount: String((38_000_000n - BigInt(i) * 4_000_000n) * COIN) })));

  // ---- sample coin 3: buyers, and no holders snapshot yet ----
  const slot3 = BASE_SLOT + 1200;
  const mint3 = await coin({ n: 3, name: "sample coin 3", symbol: "SAMPLE3", slot: slot3, at: minutesAgo(60), lastTradeSlot: slot3 + 40 });
  for (let i = 0; i < 3; i += 1) await wallet(mint3, `coin 3 buyer ${i}`, { bought: (2_000_000n - BigInt(i) * 500_000n) * COIN, offset: 12 + i, slot: slot3 });

  // ---- the fourth coin: a name the site must not print ----
  const slot4 = BASE_SLOT + 1100;
  const mint4 = await coin({ n: 4, name: `sample ${houseWord} coin`, symbol: "SAMPLE4", slot: slot4, at: minutesAgo(75) });

  // ---- ten more, so the list has a second page ----
  for (let n = 5; n <= 14; n += 1) {
    const slot = BASE_SLOT + 1000 - (n - 5) * 100;
    const mint = await coin({ n, name: `sample coin ${n}`, symbol: `SAMPLE${n}`, slot, at: minutesAgo(90 + (n - 5) * 15), completeSlot: n % 4 === 0 ? slot + 900 : null });
    const buyer = n % 2 === 0 ? await wallet(mint, `coin ${n} buyer`, { bought: 1_000_000n * COIN, offset: 25, slot }) : null;
    // sample coin 6: a snapshot with one small holder. Labels are on file and none holds it; 0.1% is no whale.
    if (n === 6) await holders(mint, slot + 500, minutesAgo(8), 1, [{ wallet: buyer, amount: String(1_000_000n * COIN) }]);
  }

  // ---- the fifteenth: the longest name and ticker a coin can have, with no space to break at (for the 360px check) ----
  await coin({ n: 15, name: "samplecoinwithaverylongunbrokenn", symbol: "SAMPLELONGTCK", slot: BASE_SLOT + 40, at: minutesAgo(250) });

  // ---- labels: five live, one removed. Every name is plainly a sample, and every source is on example.com. ----
  await label(buyers1[20], "sample label", "self", "sample-label");
  await label(buyers1[40], "sample list label", "list", "sample-list");
  await label(buyers1[1], "sample provider label", "provider", "sample-provider");
  await label(buyers1[110], "sample far label", "list", "sample-list");
  // a provider's name that holds a word of the house list: the site must print the shortened address in its place
  await label(buyers1[30], `sample ${houseWord} label`, "provider", "sample-provider");
  await q(
    "INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by, removed_at, removed_why) VALUES ($1, 'kol', $2, $3, 'list', $4, now(), $5)",
    [buyers1[21], "removed sample label", "https://example.com/sample-list", ME, "a sample of a removed label"],
  );

  // ---- where the made-up source stands ----
  await q("INSERT INTO scan_cursors (source, slot, start_slot, updated_at, cluster) VALUES ($1, $2, $3, $4, $5)", [ME, BASE_SLOT + 4600, BASE_SLOT, minutesAgo(1), cluster]);
  await q("COMMIT");

  console.log(`seed-scan-demo: wrote 15 synthetic coins, their wallets, 3 holders snapshots, 6 labels and 1 cursor (network on the cursor: ${cluster ?? "none"}).`);
  console.log(`  sample coin 1 (bundled buys, snipers, 140 buyers, 130 holders, labelled holders, 3 whales): /scan/${mint1}`);
  console.log(`  sample coin 2 (completed, with a pool, 7 whales, no labelled holder): /scan/${mint2}`);
  console.log(`  sample coin 6 (a snapshot with no labelled holder and no whale):      /scan/${address("coin 6")}`);
  console.log(`  sample coin 3 (no holders snapshot yet):                        /scan/${mint3}`);
  console.log(`  the fourth coin (its name must print as the shortened mint):    /scan/${mint4}`);
} catch (error) {
  await q("ROLLBACK").catch(() => {});
  console.error("seed-scan-demo: failed, nothing was written.", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}
