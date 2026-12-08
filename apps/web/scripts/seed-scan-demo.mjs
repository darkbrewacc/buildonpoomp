// FOR LOCAL CHECKS ONLY. Fills the coin scanner's tables (packages/db/migrations/0006_scanner.sql to
// 0009_scanner_prices.sql) with plainly synthetic rows, so the scanner's views (the list on home, /scan and
// /scan/[mint]) can be looked at in a browser on this machine.
//
//   DATABASE_URL=postgres://bop@127.0.0.1:54329/postgres node scripts/seed-scan-demo.mjs
//
// It refuses to run unless DATABASE_URL points at this machine (127.0.0.1, localhost or [::1]). It never touches a
// chain, and nothing in it is real: the coins are called "sample coin 1" and so on, and every address and signature
// is made here from a counter (a hash, written in base58), so none of them is anybody's wallet or a real coin. Three
// addresses are not made up, and none of them is anybody's wallet: the mints of wrapped SOL and of USDC (public
// constants, written as the quote of the coins so the site prints their market caps in SOL and USDC), and the vault
// program's inbox of one made-up mint ("sample launched here"), derived with the SDK as the platform derives it.
// It also refuses a database whose scanner tables hold anything this script did not write (a coin or a trade of a
// mint that is not one of its own, a local keeper's cursor, a label somebody added, a price it did not write): it
// empties those tables before writing, so it only ever empties its own rows. Running it again writes the same rows
// afresh, aged from the moment it runs.
//
// SEED_SCAN_CLUSTER names the network written on the made-up source's cursor row (scan_cursors.cluster), which is
// what the site reads the scanner's network from: mainnet-beta, devnet, testnet or localnet, or "none" for a row
// without one (as written before migration 0007). Default: localnet. It is only a name on synthetic rows: nothing
// here was read from that network, or from any. The made-up SOL price is written under the same name (localnet for
// "none"), and the site prints market caps in US dollars only when it is mainnet-beta.
//
// SEED_SCAN_PRICE: "fresh" (the default) writes a made-up SOL price of exactly 100 US dollars published as the script
// runs (the site uses it for 300 seconds after that), "stale" one published 15 minutes before (market caps then print
// in SOL), and "none" no price at all.
//
// Pictures: the coins' uris name made-up metadata by IPFS content id, in every form the picture route accepts, and
// scripts/fixture-ipfs.mjs serves those files on this machine (start it, then the site with SCAN_IPFS_GATEWAY set to
// it; that file says how). The content ids are worked out from the same files here, so the two always agree.
//
// Ages: each coin's creation time and slot agree (a slot every 400 milliseconds up to the cursor, read a second ago),
// from 5 seconds old to 4 days old.
//
// What it writes:
//   sample coin 1   on the curve, sent by a wallet that is not its creator; 6 first buys in the creation slot (4 in
//                   one transaction right after the creation, which moved lamports to a tip address, 2 in the next
//                   one, their fee paid by an address that is neither of them), 12 first buys in slots 1 to 9 (two
//                   of them sold everything, one has no first-buy facts stored), 140 buyers in all, a holders
//                   snapshot with 130 holders and its early wallets (the creator among them, with no buy on record;
//                   two of the 100 largest have no buy on record either). Six labelled wallets are in its labelled
//                   list (one far below the 100 largest, one whose provider name the site must not print, one whose
//                   label was removed after the snapshot). First funders on file: one address behind two of the
//                   first buyers, a named one behind two others, a labelled wallet behind one sniper, one "no
//                   record", and wallets never asked about. Wallet values on file: whole sums above and below the
//                   whale line, a floor above it, a floor below it (which reads as not measured), a "no data" row,
//                   and holders never asked about. One of the two holders with no buy on record carries a label
//                   ("holds coins with no buy on record here"). Every kind of link to a labelled wallet has a row:
//                   one first-buy transaction for both, the labelled wallet paying another buyer's fee, one address
//                   paying the fee of a buyer and of a labelled wallet (the evidence is a transaction and an
//                   address), the labelled wallet as a first funder, and one unnamed first funder of both.
//                   Its safety score: the six buys right behind the creation take points, and so does what the early
//                   wallets still hold.
//   sample coin 2   completed, with a pool and no trade kept (market cap not measured); every row as written before
//                   migration 0008: no sender, no place in the block, no first-buy facts, no sale slots, and a
//                   holders snapshot that did not look for early wallets (not scored). Two of its 7 holders have a
//                   wallet value on file, one above the line.
//   sample coin 10  104 first buys in the creation slot, so the list is cut at 100 and the page says its counts are
//                   made among the wallets listed; they sat one after another behind the creation, and one of them
//                   has no tip stored and another no fee payer stored (each "not measured", never zero). Two of them
//                   have one funder whose provider name holds the word of the house list, and two more one funder
//                   whose words the scanner held back before storing (funder_words_held): both print "The provider
//                   names this address. Its words are not printed here." Its one later buyer carries a label and no
//                   stored fact ties any buyer to it: the links section says none was found among the wallets
//                   looked at. No holders snapshot.
//   sample coin 6   a holders snapshot with one small holder: early wallets were looked for and none holds it,
//                   labels are on file and none holds it, and no wallet value is on file (safety score 100)
//   sample coin 8   by sample coin 1's creator, completed (as is sample coin 12, by the same creator) with no trade
//                   kept; one first buy in the creation slot, and a holders snapshot whose early list was cut (not
//                   scored: a score is never made from part of its facts)
//   sample coin 3   on the curve, with buyers and no holders snapshot yet (not scored yet)
//   a fourth coin   whose name holds a word of the house list. The word is taken from apps/poomp/src/policy.ts when
//                   this runs and is not written in this file. The site must print that coin as its shortened mint.
//   sample coin 5 to 14   ten in all, so the list has a second page
//   a fifteenth coin     a name of 32 letters and a ticker of 13 with no space in either (for the narrow screen)
//   one coin for each check of the safety score taking points alone (packages/sdk/src/safety.ts; the score is in
//                   brackets): "sample creator holds" (85), "sample early hold" (85), "sample other holders" (85),
//                   "sample in creation" (85), "sample right behind" (85), "sample shared buy" (85), "sample one
//                   payer" (95) and "sample other coins" (95, whose sending wallet sent five more: "sample helper
//                   coin 1" to 5, with no holders snapshot); "sample clean coin" (100); "sample launched here" (100:
//                   its creator is the vault's inbox, which holds a locked dev buy of a fifth of the supply, and no
//                   check counts it); three low ones with different top reasons: "sample low creator" (15: the
//                   creator wallets hold 40%, and the early wallets 45%: "+1 more"), "sample low in creation" (45:
//                   three wallets bought 27% in the creation transaction) and "sample low large holder" (45: one
//                   other wallet holds 45%); and "sample partial coin", from before migration 0008 with a snapshot
//                   taken after it (not scored, and the coin view says some facts were not stored).
//   market caps     the curve's reserves on every coin on the curve (wrapped SOL), "sample usdc coin" quoted in
//                   USDC, "sample other quote coin" in a made-up quote (not measured), and "sample pool coin",
//                   completed with four trades on its pool (two in one transaction): its market cap is the newest one.
//   pictures        the uris in each accepted form (ipfs://<cid>, ipfs://ipfs/<cid>, https://<host>/ipfs/<cid> and
//                   https://<cid>.ipfs.<host>/; CIDv0, raw and dag-pb ids), metadata whose image is an SVG, a PNG too
//                   large to decode, a content id that never answers, one that redirects, one that is not there, and
//                   an image that is not on IPFS; a metadata content id that is not there; one uri that is not IPFS
//                   (https://example.com/sample.json) and one that names no valid content id.
//   wallet_labels   seven live labels, all with an https source on example.com. For wallets of sample coin 1: "sample
//                   label" (source_kind 'self', a buyer with a first and a newest sale), "sample list label"
//                   ('list'), "sample provider label" ('provider', a first buyer and the second largest holder),
//                   "sample far label" ('list', a holder below the 100 largest), and a 'provider' label whose name
//                   holds the word of the house list (read at run time, as the fourth coin's is; that wallet sold
//                   before sale slots were stored), and "sample holder label" ('list', a holder with no buy on
//                   record). For sample coin 10's later buyer: "sample quiet label" ('self'). And one removed label,
//                   which the site must never print.
//   scan_funders, scan_wallet_values   the rows named above. Every funder name is plainly a sample, and no figure in
//                   them came from any provider.
//   scan_quote_prices   the made-up SOL price (SEED_SCAN_PRICE), on a made-up account.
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
const PRICES = ["fresh", "stale", "none"];
const priceState = (process.env.SEED_SCAN_PRICE ?? "fresh").trim();
if (!PRICES.includes(priceState)) {
  console.error(`seed-scan-demo: refused. SEED_SCAN_PRICE must be one of ${PRICES.join(", ")}.`);
  process.exit(1);
}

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

// ---- the pictures' content ids, and the vault inbox of the coin launched here (both only once the checks above passed) --
const { buildCatalog } = await import("./fixture-ipfs.mjs");
const files = await buildCatalog();
const URIS = {
  png: `ipfs://${files.meta.png}`,
  jpeg: `ipfs://ipfs/${files.meta.jpeg}`,
  gif: `https://example.com/ipfs/${files.meta.gif}`,
  webp: `https://${files.meta.webp}.ipfs.example.org/`,
  v0: `ipfs://${files.v0}`,
  pb: `https://example.com/ipfs/${files.pb}`,
  svg: `ipfs://${files.meta.svg}`,
  bomb: `ipfs://${files.meta.bomb}`,
  hang: `ipfs://ipfs/${files.meta.hang}`,
  redirect: `ipfs://${files.meta.redirect}`,
  imageMissing: `ipfs://${files.meta.missing}`,
  imageNotIpfs: `ipfs://${files.meta.http}`,
  metaMissing: `ipfs://${files.missing}`,
  notIpfs: "https://example.com/sample.json",
  badCid: "ipfs://bafkreinotacontentid",
};
const { BOP_VAULT_IDL_JSON, inboxPda } = await import("@bop/sdk");
const { PublicKey } = await import("@solana/web3.js");

const COIN = 1_000_000n;            // base units in one coin
const SUPPLY = 1_000_000_000n * COIN;
/** One per cent of the supply, in coins. */
const P = 10_000_000n;
const BASE_SLOT = 500_000_000;
const now = Date.now();
const minutesAgo = (m) => new Date(now - m * 60_000);
// The made-up source read up to HEAD a second ago, a slot every 400 milliseconds before that.
const HEAD = BASE_SLOT + 1_000_000;
const SLOT_MS = 400;
const slotAgo = (seconds) => HEAD - Math.round((seconds * 1000) / SLOT_MS);
const atSlot = (slot) => new Date(now - 1000 - (HEAD - slot) * SLOT_MS);
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

const ME = "seed-scan-demo";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Every coin this script writes: its rows are recognised by these mints. */
const NUMBERS = Array.from({ length: 39 }, (_, i) => i + 1);
const OWN = NUMBERS.map((n) => address(`coin ${n}`));
const written = new Set();

// pump.fun's curve starts at 1,073,000,000 virtual coins against 30 virtual SOL, and buying moves it along x * y = k.
const START_COINS = 1_073_000_000n * COIN;
const START_SOL = 30_000_000_000n;
/** The virtual reserves once the curve holds `sol` virtual SOL. Its market cap: sol * sol / 30 / 1,073 * 1,000 SOL. */
const curveAt = (sol) => {
  const quote = BigInt(Math.round(sol * 1e9));
  return { token: (START_COINS * START_SOL) / quote, quote };
};

const client = new pg.Client({ connectionString: url });
await client.connect();
const q = (text, params = []) => client.query(text, params);

/**
 * `creator`: the label its creator's address is made from (two coins with one label have one creator), or
 * `creatorAddress` for an address made otherwise. `creatorSender`: the label of the wallet that sent the creation,
 * or null for a row written before migration 0008. `createdTxIndex`: where the creation sat in its block, or null
 * the same way. Null is "not measured", never zero. `reserves`: the curve's virtual reserves (curveAt), stored as
 * of `reservesSlot`; a coin with none has no market cap on the curve.
 */
async function coin({ n, name, symbol, slot, at, uri, quote = WSOL, completeSlot = null, pool = null, lastTradeSlot = null, creator = `creator ${n}`, creatorAddress = null, creatorSender = null, createdTxIndex = null, reserves = null, reservesSlot = null }) {
  const mint = address(`coin ${n}`);
  if (!OWN.includes(mint) || written.has(mint)) throw new Error(`coin ${n} is not in this script's own list once`);
  written.add(mint);
  await q(
    `INSERT INTO scan_coins (mint, name, symbol, uri, creator, bonding_curve, token_program, quote_mint, created_slot, created_at, created_signature, complete_slot, pool, last_trade_slot, creator_sender, created_tx_index,
                             virtual_token_reserves, virtual_quote_reserves, reserves_slot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [mint, name, symbol, uri, creatorAddress ?? address(creator), address(`curve ${n}`), address("token program"), quote, slot, at, signature(`create ${n}`), completeSlot, pool, lastTradeSlot,
      creatorSender === null ? null : address(creatorSender), createdTxIndex, reserves === null ? null : String(reserves.token), reserves === null ? null : String(reserves.quote), reserves === null ? null : reservesSlot ?? lastTradeSlot ?? slot],
  );
  return mint;
}
/**
 * The first buy's own facts (migration 0008): `txIndex` its place in the block, `feePayer` the address that paid its
 * network fee, `firstAmount` its coins, `tip` the lamports it moved to a tip address. `firstSellSlot` and
 * `lastSellSlot`: the wallet's first and newest sale. Each is null when it was not stored, which is how a row written
 * before the migration reads.
 */
async function wallet(mint, label, { bought, sold = 0n, buys = 1, sells = 0, offset = null, slot = null, sig = null, txIndex = null, feePayer = null, firstAmount = null, tip = null, firstSellSlot = null, lastSellSlot = null }) {
  const w = address(label);
  await q(
    `INSERT INTO scan_wallets (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature, first_buy_tx_index, first_buy_fee_payer, first_buy_amount, first_buy_tip, first_sell_slot, last_sell_slot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [mint, w, String(bought), String(sold), buys, sells, offset === null ? null : slot + offset, offset, offset === null ? null : sig ?? signature(`buy ${label}`),
      txIndex, feePayer, firstAmount === null ? null : String(firstAmount), tip === null ? null : String(tip), firstSellSlot, lastSellSlot],
  );
  return w;
}
const largestFirst = (rows) => [...rows].sort((a, b) => (BigInt(a.amount) === BigInt(b.amount) ? (a.wallet < b.wallet ? -1 : 1) : BigInt(a.amount) > BigInt(b.amount) ? -1 : 1));
/**
 * `labelled`: the labelled wallets that held the coin in the same read, at any rank, largest first (migration 0007).
 * `early`: the coin's early wallets that held it in the same read (migration 0008). Null: they were not looked for.
 * An empty list: they were looked for and none held it. `earlyCapped`: the list was cut.
 */
async function holders(mint, slot, at, count, top, { labelled = [], early = null, earlyCapped = false } = {}) {
  await q("INSERT INTO scan_holders (mint, slot, taken_at, supply, holders, top, labelled, early, early_capped) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)",
    [mint, slot, at, String(SUPPLY), count, JSON.stringify(top), JSON.stringify(largestFirst(labelled)), early === null ? null : JSON.stringify(largestFirst(early)), earlyCapped]);
}
/**
 * What a funding lookup answered for one address. `found: false`: no funding record, which is not "never funded".
 * `wordsHeld: true`: the provider named the funder in words the scanner did not store (funder_words_held).
 */
async function funder(wallet, { found, by = null, name = null, type = null, slot = null, wordsHeld = false }) {
  await q("INSERT INTO scan_funders (address, checked_at, found, funder, funder_name, funder_type, funded_slot, funded_signature, funder_words_held) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [wallet, minutesAgo(20), found, found ? by : null, found ? name : null, found ? type : null, found ? slot : null, found ? signature(`funding of ${wallet}`) : null, found && wordsHeld]);
}
/** What a wallet value lookup answered for one address. `complete: false`: the sum is a floor. `found: false`: no data. */
async function value(wallet, { found = true, total = null, complete = null, minutes = 50 }) {
  await q("INSERT INTO scan_wallet_values (address, checked_at, found, total_usd, complete) VALUES ($1,$2,$3,$4,$5)", [wallet, minutesAgo(minutes), found, found ? total : null, found ? complete : null]);
}
// The labels are dated before every holders snapshot here, so a coin's view reads as one whose snapshot looked for
// them. SEED_SCAN_LATE_LABELS=true dates them now, after the snapshots: the view then says that labels added after a
// snapshot were looked for among its 100 largest only (and "sample far label", below the 100 largest, is still listed
// because this script wrote it into the snapshot by hand).
const LABELS_AT = process.env.SEED_SCAN_LATE_LABELS === "true" ? new Date(now) : minutesAgo(600);
async function label(wallet, name, sourceKind, page) {
  await q("INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_at, added_by) VALUES ($1, 'kol', $2, $3, $4, $5, $6)", [wallet, name, `https://example.com/${page}`, sourceKind, LABELS_AT, ME]);
}
/** One trade event on a coin's pool, as the scanner keeps them for 7 days. `cap`: its market cap after the trade, in lamports. */
async function trade(mint, { sig, eventIndex = 0, slot, side, trader, coins, lamports, cap }) {
  await q(
    `INSERT INTO scan_trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after)
     VALUES ($1,$2,$3,$4,$5,'pool',$6,$7,$8,$9,$10,$11)`,
    [mint, sig, eventIndex, slot, atSlot(slot), side, trader, String(coins * COIN), String(lamports), (Number(cap) / 1e9).toFixed(12), String(cap)],
  );
}
/** The slot a coin's holders snapshot is taken at: after its first 10 slots, and before the made-up source's newest read. */
const snapshotSlot = (slot) => Math.min(slot + 3100, HEAD - 2);

/**
 * A coin the site can score (spec S3.3): migration 0008's facts are stored (the wallet that sent the creation and the
 * creation's place in its block, 6) and its holders snapshot looked for its early wallets. Amounts are in coins.
 * `early`: first buys in its first 10 slots, each { offset, bought, held }, with `sig` ("creation": the creation's own
 * transaction; any other text: a transaction shared by every buy that names it), `txIndex` and `payer` (a label) when
 * set; otherwise each is its own transaction, later in the block, its fee paid by the wallet itself. `later`:
 * holders whose first buy came after the first 10 slots. `creatorHeld` and `senderHeld`: what the creator and the
 * wallet that sent the creation hold. The comment at each call gives the score the SDK makes of it.
 */
async function scored(n, { name, seconds, uri, creatorAddress = null, creatorHeld = 0n, senderHeld = 0n, sender = `sender ${n}`, early = [], later = [], sol = 40 }) {
  const slot = slotAgo(seconds);
  const createdTxIndex = 6;
  const mint = await coin({ n, name, symbol: `SAMPLE${n}`, slot, at: atSlot(slot), uri, creatorAddress, creatorSender: sender, createdTxIndex, lastTradeSlot: slot + 12, reserves: curveAt(sol), reservesSlot: slot + 12 });
  const creator = creatorAddress ?? address(`creator ${n}`);
  const balances = new Map();
  const earlyWallets = new Set([creator, address(sender)]);
  // the creator's own first buy, in the creation transaction: a creator wallet's buy, which no check counts
  if (creatorHeld > 0n) {
    await q(
      `INSERT INTO scan_wallets (mint, wallet, bought, sold, buys, sells, first_buy_slot, first_buy_offset, first_buy_signature, first_buy_tx_index, first_buy_fee_payer, first_buy_amount, first_buy_tip)
       VALUES ($1,$2,$3,0,1,0,$4,0,$5,$6,$7,$3,0)`,
      [mint, creator, String(creatorHeld * COIN), slot, signature(`create ${n}`), createdTxIndex, address(sender)],
    );
    balances.set(creator, creatorHeld * COIN);
  }
  if (senderHeld > 0n) balances.set(address(sender), senderHeld * COIN);
  for (const [i, b] of early.entries()) {
    const sig = b.sig === "creation" ? signature(`create ${n}`) : b.sig ? signature(`coin ${n} ${b.sig}`) : undefined;
    const w = await wallet(mint, `coin ${n} early ${i}`, {
      bought: b.bought * COIN, sold: (b.bought - b.held) * COIN, sells: b.held < b.bought ? 1 : 0, offset: b.offset, slot, sig,
      txIndex: b.txIndex ?? (b.sig === "creation" ? createdTxIndex : 20 + i), feePayer: b.payer ? address(b.payer) : address(`coin ${n} early ${i}`),
      firstAmount: b.bought * COIN, tip: 0n, firstSellSlot: b.held < b.bought ? slot + 11 : null, lastSellSlot: b.held < b.bought ? slot + 11 : null,
    });
    earlyWallets.add(w);
    if (b.held > 0n) balances.set(w, b.held * COIN);
  }
  for (const [i, held] of later.entries()) {
    const w = await wallet(mint, `coin ${n} holder ${i}`, { bought: held * COIN, offset: 10 + (i % 10), slot, txIndex: 30 + i, feePayer: address(`coin ${n} holder ${i}`), firstAmount: held * COIN, tip: 0n });
    balances.set(w, held * COIN);
  }
  const rows = [...balances].map(([w, amount]) => ({ wallet: w, amount: String(amount) }));
  const taken = snapshotSlot(slot);
  await holders(mint, taken, atSlot(taken), rows.length, largestFirst(rows).slice(0, 100), { early: rows.filter((r) => earlyWallets.has(r.wallet)) });
  return mint;
}
const PRICE_ACCOUNT = address("price account");

try {
  await q("BEGIN");
  // Only rows this script wrote may be here: everything below is emptied first. Its coins and trades are known by
  // its own mints, its cursor and labels by its name, its price by its made-up account.
  const { rows: [other] } = await q(
    `SELECT (SELECT count(*) FROM scan_coins WHERE NOT (mint = ANY($1::text[])))::int + (SELECT count(*) FROM scan_trades WHERE NOT (mint = ANY($1::text[])))::int
          + (SELECT count(*) FROM scan_cursors WHERE source <> $2)::int + (SELECT count(*) FROM wallet_labels WHERE added_by <> $2)::int
          + (SELECT count(*) FROM scan_quote_prices WHERE account <> $3)::int AS n`,
    [OWN, ME, PRICE_ACCOUNT],
  );
  if (other.n > 0) throw new Error(`this database holds ${other.n} scanner rows this script did not write. Use a throwaway database (scripts/with-test-db.sh).`);
  // scan_funders and scan_wallet_values carry no mark of who wrote them. A scanner writes them only for wallets of
  // coins it has on file, so a database that passed the check above holds none but this script's.
  await q("TRUNCATE scan_trades, scan_wallets, scan_holders, scan_coins, scan_cursors, wallet_labels, scan_funders, scan_wallet_values, scan_quote_prices");

  // ---- sample coin 1: on the curve, bundled first buys, snipers, 140 buyers, 130 holders ----
  const slot1 = slotAgo(30 * MINUTE);
  // The creation sat at place 12 of its block (counted from 0), and a wallet that is not the creator sent it.
  const mint1 = await coin({ n: 1, name: "sample coin 1", symbol: "SAMPLE1", slot: slot1, at: atSlot(slot1), uri: URIS.png, lastTradeSlot: slot1 + 3000, creatorSender: "sender 1", createdTxIndex: 12, reserves: curveAt(55) });
  const buyers1 = [];
  const txA = signature("coin 1 creation slot, first transaction");
  const txB = signature("coin 1 creation slot, second transaction");
  // Six first buys in the creation slot. Four in one transaction at place 13, right after the creation: the first of
  // them paid its fee (each of the four signed it), and it moved lamports to a tip address. Two in the next one, at
  // place 14: an address that is neither of them paid its fee, and it moved nothing to a tip address.
  const payerA = address("coin 1 launch 0");
  const payerB = address("coin 1 fee payer");
  for (let i = 0; i < 6; i += 1) {
    const bought = (9_000_000n - BigInt(i) * 400_000n) * COIN;
    buyers1.push(await wallet(mint1, `coin 1 launch ${i}`, {
      bought, sold: i === 0 ? 1_000_000n * COIN : 0n, sells: i === 0 ? 1 : 0, offset: 0, slot: slot1, sig: i < 4 ? txA : txB,
      txIndex: i < 4 ? 13 : 14, feePayer: i < 4 ? payerA : payerB, firstAmount: bought, tip: i < 4 ? 1_000_000n : 0n,
      firstSellSlot: i === 0 ? slot1 + 40 : null, lastSellSlot: i === 0 ? slot1 + 40 : null,
    }));
  }
  // Twelve first buys in slots 1 to 9. The tenth and eleventh sold everything; the twelfth has no first-buy facts
  // stored (a row as written before migration 0008).
  for (let i = 0; i < 12; i += 1) {
    const label = `coin 1 early ${i}`;
    const bought = (3_000_000n - BigInt(i) * 150_000n) * COIN;
    const offset = 1 + (i % 9);
    const out = i === 9 || i === 10;
    const facts = i === 11 ? { txIndex: null } : { txIndex: 4 + i, feePayer: address(label), firstAmount: bought, tip: 0n };
    buyers1.push(await wallet(mint1, label, { bought, sold: out ? bought : 0n, sells: out ? 2 : 0, offset, slot: slot1, ...facts, firstSellSlot: out ? slot1 + offset + 3 : null, lastSellSlot: out ? slot1 + 900 : null }));
  }
  for (let i = 0; i < 122; i += 1) {
    const label = `coin 1 later ${i}`;
    const bought = (900_000n - BigInt(i) * 7_000n) * COIN + (i === 121 ? 500_000n : 0n);
    const buys = 1 + (i % 3);
    const offset = 10 + i * 20;
    // "sample label" (later 2) has a first and a newest sale on file. Every fifth wallet, and later 12 (the label
    // the site prints by its address), sold before sale slots were stored: sales on record, no first sale slot.
    const sale = i === 2 ? { sold: 100_000n * COIN, sells: 2, firstSellSlot: slot1 + 400, lastSellSlot: slot1 + 1200 } : i % 5 === 0 || i === 12 ? { sold: 40_000n * COIN, sells: 1 } : {};
    // Who paid the fee of the first buy. Each wallet its own, but for three: later 5's was paid by the wallet
    // labelled "sample label" (later 2), and later 22 (labelled "sample list label") and later 23 had theirs paid
    // by one address that is neither of them.
    const feePayer = i === 5 ? buyers1[20] : i === 22 || i === 23 ? address("coin 1 relay") : address(label);
    buyers1.push(await wallet(mint1, label, { bought, buys, offset, slot: slot1, txIndex: 3 + (i % 40), feePayer, firstAmount: bought / BigInt(buys), tip: 0n, ...sale }));
  }
  // one wallet that only sold: it got its coins some other way, and is not a buyer
  await wallet(mint1, "coin 1 seller only", { bought: 0n, sold: 5_000n * COIN, buys: 0, sells: 1 });
  // the wallet that sent the creation: it sold coins it never bought here, and holds none
  await wallet(mint1, "sender 1", { bought: 0n, sold: 3_000n * COIN, buys: 0, sells: 1, firstSellSlot: slot1 + 60, lastSellSlot: slot1 + 60 });
  // The 100 largest. The two snipers that sold everything are not among them: two wallets with no buy on record
  // stand in their places (their coins arrived another way).
  const LARGEST = [30_000_000n, 15_000_000n, 10_000_000n];
  const noBuy = [address("coin 1 holder with no buy a"), address("coin 1 holder with no buy b")];
  const top1 = buyers1.slice(0, 100).map((w, i) => ({ wallet: i === 15 || i === 16 ? noBuy[i - 15] : w, amount: String((LARGEST[i] ?? 8_000_000n - BigInt(i) * 70_000n) * COIN) }));
  // The labelled wallets that held it in that read: the second largest holder, three of the 100 largest, and one far below them.
  // buyers1[21]'s label is removed further down, after the snapshot as it were: the site must not print it.
  const far = { wallet: buyers1[110], amount: String(1_500n * COIN) };
  // The early wallets that held it in that read: the first buyers and the snipers still among the 100 largest, and
  // the creator, which holds a little with no buy on record. The wallet that sent the creation holds none.
  const early1 = [...top1.slice(0, 18).filter((row) => !noBuy.includes(row.wallet)), { wallet: address("creator 1"), amount: String(2_000n * COIN) }];
  // top1[15] is one of the two holders with no buy on record, and it carries a label ("sample holder label").
  await holders(mint1, snapshotSlot(slot1), atSlot(snapshotSlot(slot1)), 130, top1, { labelled: [top1[1], top1[15], top1[20], top1[21], top1[30], top1[40], far], early: early1 });

  // First funders, as a lookup would have answered. Nothing here came from any provider.
  const sharedFunder = address("coin 1 shared funder");
  const namedFunder = address("sample exchange wallet");
  // one address behind the two first buyers of the second transaction, and behind three wallets that are not on this coin
  for (const w of [buyers1[4], buyers1[5], address("other wallet a"), address("other wallet b"), address("other wallet c")]) await funder(w, { found: true, by: sharedFunder, slot: slot1 - 9000 });
  // a funder with a name: listed apart, never as a tie between the two
  for (const w of [buyers1[1], buyers1[2]]) await funder(w, { found: true, by: namedFunder, name: "sample exchange", type: "sample exchange type", slot: slot1 - 20_000 });
  // no funding record for this one, which is not "never funded"
  await funder(buyers1[3], { found: false });
  // a sniper whose first SOL came from the wallet labelled "sample label" (buyers1[20])
  await funder(buyers1[6], { found: true, by: buyers1[20], slot: slot1 - 300 });
  // the wallet labelled "sample list label" (buyers1[40]) has the same unnamed first funder as the two first buyers above
  await funder(buyers1[40], { found: true, by: sharedFunder, slot: slot1 - 8000 });
  // buyers1[0], the other snipers, the creator and the sender were never asked about: no row

  // Wallet values, as a lookup would have answered: every state the whale rule reads. No figure came from any provider.
  await value(top1[0].wallet, { total: "250000.00", complete: true });                 // whole, above the line
  await value(top1[1].wallet, { total: "48000.50", complete: true, minutes: 130 });    // whole, above: labelled too
  await value(top1[2].wallet, { total: "12500.00", complete: false });                 // a floor above the line: still above
  await value(top1[3].wallet, { total: "900.25", complete: true });                    // whole, not above
  await value(top1[4].wallet, { total: "4000.00", complete: false });                  // a floor not above the line: not measured
  await value(top1[5].wallet, { found: false });                                       // the lookup had no data
  await value(top1[20].wallet, { total: "10000.00", complete: true });                 // exactly at the line: not above it
  await value(far.wallet, { total: "120.00", complete: true });                        // the labelled holder far below the 100 largest
  // every other holder of the snapshot was never asked about: no row

  // ---- sample coin 2: completed, with a pool; every row as written before migration 0008 ----
  const slot2 = slotAgo(45 * MINUTE);
  const mint2 = await coin({ n: 2, name: "sample coin 2", symbol: "SAMPLE2", slot: slot2, at: atSlot(slot2), uri: URIS.notIpfs, completeSlot: slot2 + 2500, pool: address("pool 2"), lastTradeSlot: slot2 + 2900, creatorSender: null, createdTxIndex: null });
  const buyers2 = [];
  for (let i = 0; i < 8; i += 1) buyers2.push(await wallet(mint2, `coin 2 buyer ${i}`, { bought: (40_000_000n - BigInt(i) * 3_000_000n) * COIN, sold: BigInt(i) * 1_000_000n * COIN, sells: i > 0 ? 1 : 0, offset: i === 0 ? 0 : 30 + i * 11, slot: slot2, txIndex: null }));
  // seven holders, none of them labelled, in a snapshot that did not look for early wallets
  const top2 = buyers2.slice(0, 7).map((w, i) => ({ wallet: w, amount: String((38_000_000n - BigInt(i) * 4_000_000n) * COIN) }));
  await holders(mint2, slot2 + 2950, atSlot(slot2 + 2950), 7, top2, { early: null });
  // two of the seven were asked about: one above the line, one not. The other five read as not measured.
  await value(top2[0].wallet, { total: "31000.00", complete: true });
  await value(top2[1].wallet, { total: "640.10", complete: true });

  // ---- sample coin 3: buyers, and no holders snapshot yet ----
  const slot3 = slotAgo(60 * MINUTE);
  const mint3 = await coin({ n: 3, name: "sample coin 3", symbol: "SAMPLE3", slot: slot3, at: atSlot(slot3), uri: URIS.jpeg, lastTradeSlot: slot3 + 40, reserves: curveAt(33) });
  for (let i = 0; i < 3; i += 1) await wallet(mint3, `coin 3 buyer ${i}`, { bought: (2_000_000n - BigInt(i) * 500_000n) * COIN, offset: 12 + i, slot: slot3 });

  // ---- the fourth coin: a name the site must not print ----
  const slot4 = slotAgo(75 * MINUTE);
  const mint4 = await coin({ n: 4, name: `sample ${houseWord} coin`, symbol: "SAMPLE4", slot: slot4, at: atSlot(slot4), uri: URIS.gif, reserves: curveAt(31) });

  // ---- ten more, so the list has a second page ----
  /**
   * Sample coin 10's creation slot: 104 first buys, one transaction each, at the places right behind the creation
   * (which sat at place 2, counted from 0). The second has no tip stored and the third no fee payer stored: a run
   * place that is not measured, and a fee payer fact stored for fewer wallets than are listed.
   */
  async function crowdedLaunch(mint, slot) {
    const launch = [];
    for (let i = 0; i < 104; i += 1) {
      const label = `coin 10 launch ${i}`;
      const bought = (5_000_000n - BigInt(i) * 20_000n) * COIN;
      launch.push(await wallet(mint, label, { bought, offset: 0, slot, txIndex: 3 + i, feePayer: i === 2 ? null : address(label), firstAmount: bought, tip: i === 1 ? null : 0n }));
    }
    // A funder the provider names in words the site must not print (the word of the house list, read at run time),
    // and one whose words the scanner held back before storing. Neither is ever a funder "the provider does not name".
    for (const w of [launch[0], launch[1]]) await funder(w, { found: true, by: address("sample unprintable funder"), name: `sample ${houseWord} funder`, slot: slot - 500 });
    for (const w of [launch[2], launch[3]]) await funder(w, { found: true, by: address("sample held funder"), wordsHeld: true, slot: slot - 600 });
  }
  // The pictures of these ten are the ways a picture can fail, after three that work (scripts/fixture-ipfs.mjs).
  const LOOP_URIS = { 5: URIS.webp, 6: URIS.v0, 7: URIS.pb, 8: URIS.svg, 9: URIS.hang, 10: URIS.imageMissing, 11: URIS.metaMissing, 12: URIS.bomb, 13: URIS.imageNotIpfs, 14: URIS.redirect };
  let quietBuyer = null;
  for (let n = 5; n <= 14; n += 1) {
    const slot = slotAgo((90 + (n - 5) * 15) * MINUTE);
    // sample coins 8 and 12 are by sample coin 1's creator, and both completed
    const sameCreator = n === 8 || n === 12;
    const completed = n % 4 === 0;
    const mint = await coin({ n, name: `sample coin ${n}`, symbol: `SAMPLE${n}`, slot, at: atSlot(slot), uri: LOOP_URIS[n], completeSlot: completed ? slot + 900 : null, ...(sameCreator ? { creator: "creator 1" } : {}), creatorSender: sameCreator ? "creator 1" : `creator ${n}`, createdTxIndex: 2, reserves: completed ? null : curveAt(30 + ((n * 7) % 50)), reservesSlot: slot + 30 });
    const label = `coin ${n} buyer`;
    if (n === 10) await crowdedLaunch(mint, slot);
    // sample coin 8's one buyer bought in the creation slot, right after the creation; the others bought later
    const buyer = n % 2 === 0 ? await wallet(mint, label, { bought: 1_000_000n * COIN, offset: n === 8 ? 0 : 25, slot, txIndex: n === 8 ? 3 : 7, feePayer: address(label), firstAmount: 1_000_000n * COIN, tip: 0n }) : null;
    if (n === 10) quietBuyer = buyer;
    // sample coin 6: a snapshot with one small holder. Early wallets were looked for and none holds it, labels are on
    // file and none holds it, and no wallet value is on file.
    if (n === 6) await holders(mint, slot + 500, atSlot(slot + 500), 1, [{ wallet: buyer, amount: String(1_000_000n * COIN) }], { early: [] });
    // sample coin 8: its first buyer still holds, and the early list was cut (as when more than 500 early wallets hold a coin)
    if (n === 8) await holders(mint, slot + 950, atSlot(slot + 950), 1, [{ wallet: buyer, amount: String(1_000_000n * COIN) }], { early: [{ wallet: buyer, amount: String(1_000_000n * COIN) }], earlyCapped: true });
  }

  // ---- the fifteenth: the longest name and ticker a coin can have, with no space to break at (for the 360px check) ----
  const slot15 = slotAgo(250 * MINUTE);
  await coin({ n: 15, name: "samplecoinwithaverylongunbrokenn", symbol: "SAMPLELONGTCK", slot: slot15, at: atSlot(slot15), uri: URIS.badCid, reserves: curveAt(30) });

  // ---- the safety score: one coin for each check taking points alone, a clean one, one launched here, three low ones ----
  // The points are the SDK's (packages/sdk/src/safety.ts, SAFETY_CHECKS). P coins are 1% of the supply.
  const each = (count, coins) => Array.from({ length: count }, () => coins);
  // 100: the creator holds 2%, two early wallets half a per cent each, eight later ones 1% each. No line is crossed.
  await scored(16, { name: "sample clean coin", seconds: 12, uri: URIS.png, creatorHeld: 2n * P, early: [{ offset: 3, bought: P / 2n, held: P / 2n }, { offset: 6, bought: P / 2n, held: P / 2n }], later: each(8, P), sol: 31 });
  // 85: the creator holds 12% (over 10%: 15 points)
  await scored(17, { name: "sample creator holds", seconds: 40, uri: URIS.jpeg, creatorHeld: 12n * P, later: each(5, P), sol: 45 });
  // 85: six early wallets, each in its own transaction a few slots in, hold 30% together (over 25%: 15 points)
  await scored(18, { name: "sample early hold", seconds: 2 * MINUTE, uri: URIS.gif, early: Array.from({ length: 6 }, (_, i) => ({ offset: 2 + i, bought: 5n * P, held: 5n * P })), later: each(5, P), sol: 70 });
  // 85: ten later wallets hold 45% together (over 40%: 15 points), none of them over 15%
  await scored(19, { name: "sample other holders", seconds: 4 * MINUTE, uri: URIS.webp, later: each(10, (9n * P) / 2n), sol: 60 });
  // 85: one wallet bought 1% inside the creation transaction (any such wallet: 15 points)
  await scored(20, { name: "sample in creation", seconds: 7 * MINUTE, uri: URIS.v0, early: [{ offset: 0, sig: "creation", payer: "sender 20", bought: P, held: P }], later: each(5, P), sol: 36 });
  // 85: two wallets bought 1% each in the creation slot, one and three places behind the creation (15 points)
  await scored(21, { name: "sample right behind", seconds: 11 * MINUTE, uri: URIS.pb, early: [{ offset: 0, txIndex: 7, bought: P, held: P }, { offset: 0, txIndex: 9, bought: P, held: P }], later: each(5, P), sol: 38 });
  // 85: three wallets bought 1% each in one transaction two slots in, its fee paid by the first of them (15 points)
  await scored(22, { name: "sample shared buy", seconds: 15 * MINUTE, uri: URIS.png, early: each(3, null).map(() => ({ offset: 2, sig: "shared buy", txIndex: 25, payer: "coin 22 early 0", bought: P, held: P })), later: each(5, P), sol: 42 });
  // 95: one address that bought nothing paid the fees of three early wallets, which bought 1.5% together (5 points)
  await scored(23, { name: "sample one payer", seconds: 20 * MINUTE, uri: URIS.jpeg, early: [0, 1, 2].map((i) => ({ offset: 3 + i, payer: "coin 23 relay", bought: P / 2n, held: P / 2n })), later: each(5, P), sol: 39 });
  // 95: the wallet that sent its creation sent five other coins (5 points): the helper coins below
  await scored(24, { name: "sample other coins", seconds: 26 * MINUTE, uri: URIS.gif, later: each(5, P), sol: 47 });
  const HELPER_AGES = [2 * HOUR, 6 * HOUR, 20 * HOUR, 36 * HOUR, 3 * DAY];
  const HELPER_URIS = [URIS.webp, URIS.notIpfs, URIS.png, URIS.jpeg, URIS.gif];
  for (let k = 0; k < 5; k += 1) {
    const slot = slotAgo(HELPER_AGES[k]);
    await coin({ n: 25 + k, name: `sample helper coin ${k + 1}`, symbol: `HELPER${k + 1}`, slot, at: atSlot(slot), uri: HELPER_URIS[k], creatorSender: "sender 24", createdTxIndex: 4, reserves: curveAt(30 + k * 3), reservesSlot: slot + 8 });
  }
  // 100: launched on this platform. Its creator is the vault's inbox for the coin, which holds the locked dev buy, a
  // fifth of the supply: what the inbox holds is never a creator wallet's holding, and no check counts it.
  const mint30 = address("coin 30");
  const inbox = inboxPda(new PublicKey(BOP_VAULT_IDL_JSON.address), new PublicKey(mint30)).toBase58();
  await scored(30, { name: "sample launched here", seconds: 35 * MINUTE, uri: URIS.webp, creatorAddress: inbox, creatorHeld: 20n * P, later: each(6, P), sol: 50 });
  // 15, low: the creator holds 40% (over 35%: 55 points) and five early wallets 45% (over 40%: 30 points). Top reason: the creator's, "+1 more".
  await scored(31, { name: "sample low creator", seconds: 50, uri: URIS.png, creatorHeld: 40n * P, early: Array.from({ length: 5 }, (_, i) => ({ offset: 1 + i, bought: 9n * P, held: 9n * P })), later: each(3, P), sol: 80 });
  // 45, low: three wallets bought 27% inside the creation transaction (25% or more: 55 points) and still hold 12%.
  await scored(32, { name: "sample low in creation", seconds: 3 * MINUTE, uri: URIS.jpeg, early: each(3, null).map(() => ({ offset: 0, sig: "creation", payer: "sender 32", bought: 9n * P, held: 4n * P })), later: each(4, P), sol: 75 });
  // 45, low: one later wallet holds 45% (over 40%: 55 points); the other holders hold 3% between them
  await scored(33, { name: "sample low large holder", seconds: 9 * MINUTE, uri: URIS.notIpfs, later: [45n * P, P, P, P], sol: 85 });

  // ---- market caps in other quotes, and on a pool ----
  // USDC: 4,000 virtual USDC against 1,073,000,000 virtual coins. No holders snapshot.
  const slot34 = slotAgo(5 * HOUR);
  await coin({ n: 34, name: "sample usdc coin", symbol: "SAMPLE34", slot: slot34, at: atSlot(slot34), uri: URIS.webp, quote: USDC, creatorSender: "sender 34", createdTxIndex: 3, reserves: { token: START_COINS, quote: 4_000_000_000n }, reservesSlot: slot34 + 50 });
  // a made-up quote: its market cap is not measured
  const slot35 = slotAgo(8 * HOUR);
  await coin({ n: 35, name: "sample other quote coin", symbol: "SAMPLE35", slot: slot35, at: atSlot(slot35), uri: URIS.png, quote: address("quote mint"), creatorSender: "sender 35", createdTxIndex: 3, reserves: curveAt(40), reservesSlot: slot35 + 50 });
  // completed, with four trades on its pool kept: its market cap is the newest one's (the second event of one transaction)
  const slot36 = slotAgo(25 * HOUR);
  const tradeSlots = [HEAD - 9000, HEAD - 4000, HEAD - 600];
  const mint36 = await coin({ n: 36, name: "sample pool coin", symbol: "SAMPLE36", slot: slot36, at: atSlot(slot36), uri: URIS.jpeg, completeSlot: slot36 + 20_000, pool: address("pool 36"), lastTradeSlot: tradeSlots[2], creatorSender: "sender 36", createdTxIndex: 5 });
  const traders = ["a", "b", "c", "d"].map((t) => address(`coin 36 trader ${t}`));
  await wallet(mint36, "coin 36 trader a", { bought: 2_000_000n * COIN, offset: tradeSlots[0] - slot36, slot: slot36, txIndex: 40, feePayer: traders[0], firstAmount: 2_000_000n * COIN, tip: 0n });
  await wallet(mint36, "coin 36 trader b", { bought: 3_000_000n * COIN, sold: 1_000_000n * COIN, sells: 1, offset: 5_000, slot: slot36, txIndex: 41, feePayer: traders[1], firstAmount: 3_000_000n * COIN, tip: 0n, firstSellSlot: tradeSlots[1], lastSellSlot: tradeSlots[1] });
  await wallet(mint36, "coin 36 trader c", { bought: 500_000n * COIN, offset: tradeSlots[2] - slot36, slot: slot36, sig: signature("coin 36 trade 3"), txIndex: 42, feePayer: traders[2], firstAmount: 500_000n * COIN, tip: 0n });
  await wallet(mint36, "coin 36 trader d", { bought: 3_000_000n * COIN, offset: tradeSlots[2] - slot36, slot: slot36, sig: signature("coin 36 trade 3"), txIndex: 42, feePayer: traders[2], firstAmount: 3_000_000n * COIN, tip: 0n });
  await trade(mint36, { sig: signature("coin 36 trade 1"), slot: tradeSlots[0], side: "buy", trader: traders[0], coins: 2_000_000n, lamports: 790_000_000n, cap: 395_000_000_000n });
  await trade(mint36, { sig: signature("coin 36 trade 2"), slot: tradeSlots[1], side: "sell", trader: traders[1], coins: 1_000_000n, lamports: 388_000_000n, cap: 388_000_000_000n });
  await trade(mint36, { sig: signature("coin 36 trade 3"), eventIndex: 0, slot: tradeSlots[2], side: "buy", trader: traders[2], coins: 500_000n, lamports: 200_500_000n, cap: 401_000_000_000n });
  await trade(mint36, { sig: signature("coin 36 trade 3"), eventIndex: 1, slot: tradeSlots[2], side: "buy", trader: traders[3], coins: 3_000_000n, lamports: 1_230_000_000n, cap: 412_500_000_000n });

  // ---- not scored: from before migration 0008 with a snapshot taken after it; the oldest; the newest ----
  const slot37 = slotAgo(6.5 * HOUR);
  const mint37 = await coin({ n: 37, name: "sample partial coin", symbol: "SAMPLE37", slot: slot37, at: atSlot(slot37), uri: URIS.gif, lastTradeSlot: slot37 + 400, creatorSender: null, createdTxIndex: null, reserves: curveAt(34) });
  const top37 = [];
  for (let i = 0; i < 3; i += 1) top37.push({ wallet: await wallet(mint37, `coin 37 buyer ${i}`, { bought: (3n - BigInt(i)) * P * COIN, offset: 40 + i, slot: slot37 }), amount: String((3n - BigInt(i)) * P * COIN) });
  await holders(mint37, slot37 + 3000, atSlot(slot37 + 3000), 3, top37, { early: [] });
  const slot38 = slotAgo(4 * DAY);
  await coin({ n: 38, name: "sample old coin", symbol: "SAMPLE38", slot: slot38, at: atSlot(slot38), uri: URIS.webp, creatorSender: "sender 38", createdTxIndex: 1, reserves: curveAt(30.5) });
  const slot39 = slotAgo(5);
  await coin({ n: 39, name: "sample new coin", symbol: "SAMPLE39", slot: slot39, at: atSlot(slot39), uri: URIS.png, creatorSender: "sender 39", createdTxIndex: 9, reserves: curveAt(30) });
  if (written.size !== OWN.length) throw new Error(`wrote ${written.size} coins of the ${OWN.length} this script names`);

  // ---- labels: five live, one removed. Every name is plainly a sample, and every source is on example.com. ----
  await label(buyers1[20], "sample label", "self", "sample-label");
  await label(buyers1[40], "sample list label", "list", "sample-list");
  await label(buyers1[1], "sample provider label", "provider", "sample-provider");
  await label(buyers1[110], "sample far label", "list", "sample-list");
  // a provider's name that holds a word of the house list: the site must print the shortened address in its place
  await label(buyers1[30], `sample ${houseWord} label`, "provider", "sample-provider");
  // a holder with no buy on record here: "holds coins with no buy on record here; anyone can send coins to a wallet"
  await label(noBuy[0], "sample holder label", "list", "sample-list");
  // sample coin 10's later buyer: a labelled buyer that no stored fact ties any other buyer to
  await label(quietBuyer, "sample quiet label", "self", "sample-quiet");
  await q(
    "INSERT INTO wallet_labels (address, kind, display_name, source_url, source_kind, added_by, removed_at, removed_why) VALUES ($1, 'kol', $2, $3, 'list', $4, now(), $5)",
    [buyers1[21], "removed sample label", "https://example.com/sample-list", ME, "a sample of a removed label"],
  );

  // ---- the made-up SOL price (SEED_SCAN_PRICE): 100 US dollars exactly, an integer and a power of ten as Pyth stores one ----
  if (priceState !== "none") {
    const published = priceState === "stale" ? minutesAgo(15) : new Date(now - 2000);
    const readAt = new Date(published.getTime() + 1000);
    await q(
      `INSERT INTO scan_quote_prices (quote_mint, price, conf, expo, publish_time, posted_slot, read_slot, read_at, account, feed_id, cluster, source)
       VALUES ($1, '10000000000', '5000000', -8, $2, $3, $4, $5, $6, $7, $8, 'pyth')`,
      [WSOL, published, slotAgo((now - published.getTime()) / 1000), slotAgo((now - readAt.getTime()) / 1000), readAt, PRICE_ACCOUNT, hash("price feed").toString("hex"), cluster ?? "localnet"],
    );
  }

  // ---- where the made-up source stands ----
  await q("INSERT INTO scan_cursors (source, slot, start_slot, updated_at, cluster) VALUES ($1, $2, $3, $4, $5)", [ME, HEAD, BASE_SLOT, new Date(now - 1000), cluster]);
  await q("COMMIT");

  const { rows: [counts] } = await q(
    `SELECT (SELECT count(*) FROM scan_coins)::int AS coins, (SELECT count(*) FROM scan_holders)::int AS snapshots, (SELECT count(*) FROM scan_trades)::int AS trades,
            (SELECT count(*) FROM wallet_labels)::int AS labels, (SELECT count(*) FROM scan_funders)::int AS funders, (SELECT count(*) FROM scan_wallet_values)::int AS wallet_values`,
  );
  console.log(`seed-scan-demo: wrote ${counts.coins} synthetic coins, their wallets, ${counts.snapshots} holders snapshots, ${counts.trades} pool trades, ${counts.labels} labels, ${counts.funders} first-funder rows, ${counts.wallet_values} wallet value rows, ${priceState === "none" ? "no SOL price" : `a ${priceState} made-up SOL price`} and 1 cursor (network on the cursor: ${cluster ?? "none"}).`);
  console.log(`  sample coin 1 (every figure measured: bundled buys, snipers, funders, labelled holders, wallet values): /scan/${mint1}`);
  console.log(`  sample coin 2 (completed, with a pool; rows as written before migration 0008): /scan/${mint2}`);
  console.log(`  sample coin 6 (a snapshot with no early wallet, no labelled holder, no wallet value): /scan/${address("coin 6")}`);
  console.log(`  sample coin 8 (by sample coin 1's creator; an early list that was cut):  /scan/${address("coin 8")}`);
  console.log(`  sample coin 10 (104 creation-slot buyers, funders whose words are not printed, a label with no link): /scan/${address("coin 10")}`);
  console.log(`  sample coin 3 (no holders snapshot yet):                        /scan/${mint3}`);
  console.log(`  the fourth coin (its name must print as the shortened mint):    /scan/${mint4}`);
  console.log(`  sample low creator (safety score 15, low):                       /scan/${address("coin 31")}`);
  console.log(`  sample launched here (safety score 100, a locked dev buy):       /scan/${mint30}`);
  console.log(`  sample pool coin (market cap from its newest pool trade):        /scan/${mint36}`);
  console.log(`  sample partial coin (not scored: facts from before migration 0008): /scan/${mint37}`);
  console.log("  pictures: start scripts/fixture-ipfs.mjs and set SCAN_IPFS_GATEWAY on the site (see that file).");
} catch (error) {
  await q("ROLLBACK").catch(() => {});
  console.error("seed-scan-demo: failed, nothing was written.", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}
