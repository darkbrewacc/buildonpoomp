// The scanner's reading side (docs/SCANNER.md): every pump.fun event of one
// transaction for all coins, and the figures built from the rows. Events are
// encoded from the vendored official IDLs, the way test/trade.test.ts does it,
// or come from the one recorded mainnet transaction. No network is used and
// no data is made up beyond the synthetic events themselves.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import { Connection, Keypair, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import {
  BURN_ADDRESSES,
  JITO_TIP_ACCOUNTS,
  LAUNCH_SLOT_SPAN,
  MAX_SUPPORTED_TRANSACTION_VERSION,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  SNIPER_DISPLAY_SLOTS,
  USDC_MINT,
  WSOL_MINT,
  applyTradesToWallets,
  bondingCurvePda,
  boostVaultAuthorityPda,
  canonicalPoolPda,
  holdersTop,
  launchFigures,
  parsePumpTransaction,
  parseTradeEvents,
  poolTradeRecord,
  pumpPoolAuthorityPda,
  scanExcludedOwners,
  tipPaid,
  topBuyers,
  type ScanTradeInput,
  type ScanTransaction,
  type ScanWalletPrior,
  type ScanWalletTotals,
} from "../src/index.js";
import { PUMP_AMM_SCAN_EVENT_IDL, PUMP_SCAN_EVENT_IDL, decodePumpAmmScanEvent, decodePumpScanEvent } from "../src/pump-events.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sdkDir = path.resolve(here, "..");
const readIdl = (file: string) => JSON.parse(fs.readFileSync(path.join(sdkDir, "idl/pump", file), "utf8"));

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58 = (bytes: Uint8Array): string => {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out || "1";
};
const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
type Ix = { programIdIndex: number; data: string };

/** Anchor's self-CPI event instruction, encoded from the vendored IDL as pump.fun's program would write it. `truncate` cuts bytes off the end of the body. */
function eventIx(file: "pump.json" | "pump_amm.json", event: string, values: Record<string, unknown>, truncate = 0): Ix {
  const idl = readIdl(file);
  const type = idl.types.find((t: { name: string }) => t.name === event);
  const filled: Record<string, unknown> = {};
  for (const f of type.type.fields as { name: string; type: unknown }[]) {
    if (f.name in values) filled[f.name] = values[f.name];
    else if (f.type === "bool") filled[f.name] = false;
    else if (f.type === "pubkey") filled[f.name] = PublicKey.default;
    else if (f.type === "string") filled[f.name] = "";
    else if (typeof f.type === "object" && f.type !== null && "vec" in (f.type as object)) filled[f.name] = [];
    else if (f.type === "u8" || f.type === "u16") filled[f.name] = 0;
    else filled[f.name] = new BN(0);
  }
  for (const k of Object.keys(values)) assert.ok(k in filled, `${event} has no field ${k} in the vendored IDL`);
  const coder = new BorshCoder({
    address: idl.address,
    metadata: { name: idl.metadata.name, version: "0.0.0", spec: "0.1.0" },
    instructions: [],
    accounts: [],
    events: [],
    types: idl.types.filter((t: { name: string }) => t.name === event || t.name === "Shareholder"),
  } as never);
  const body = Buffer.from(coder.types.encode(event, filled));
  const discriminator = Buffer.from((idl.events.find((e: { name: string }) => e.name === event) as { discriminator: number[] }).discriminator);
  const data = Buffer.concat([Buffer.from(EVENT_IX_TAG), discriminator, truncate ? body.subarray(0, body.length - truncate) : body]);
  return { programIdIndex: file === "pump.json" ? 0 : 1, data: base58(data) };
}

/** A fetched transaction holding the given inner instructions (account 0 is pump, 1 is PumpSwap, 2 is neither). */
const fakeTx = (instructions: Ix[], over: { slot?: number; blockTime?: number | null; err?: unknown } = {}) =>
  ({
    slot: over.slot ?? 7,
    blockTime: over.blockTime === undefined ? 1_764_000_000 : over.blockTime,
    meta: { err: over.err ?? null, innerInstructions: [{ index: 0, instructions }], loadedAddresses: undefined },
    transaction: { message: { getAccountKeys: () => ({ get: (i: number) => [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, TOKEN_2022_PROGRAM_ID][i] }) } },
  }) as unknown as VersionedTransactionResponse;

const pk = () => Keypair.generate().publicKey;
const buyIx = (mint: PublicKey, user: PublicKey, tokens: number, more: Record<string, unknown> = {}) =>
  eventIx("pump.json", "TradeEvent", { mint, user, is_buy: true, token_amount: new BN(tokens), quote_amount: new BN(500), fee: new BN(30), creator_fee: new BN(9), virtual_quote_reserves: new BN(31), virtual_token_reserves: new BN(41), ...more });
const sellIx = (mint: PublicKey, user: PublicKey, tokens: number) =>
  eventIx("pump.json", "TradeEvent", { mint, user, is_buy: false, token_amount: new BN(tokens), quote_amount: new BN(500), fee: new BN(30), creator_fee: new BN(9), virtual_quote_reserves: new BN(2), virtual_token_reserves: new BN(4) });
const createIx = (mint: PublicKey, more: Record<string, unknown> = {}) =>
  eventIx("pump.json", "CreateEvent", { name: "brick", symbol: "BRK", uri: "https://example.invalid/brick.json", mint, bonding_curve: bondingCurvePda(mint), token_program: TOKEN_2022_PROGRAM_ID, ...more });

test("the scanner's event definitions in src/pump-events.ts are the vendored IDLs', byte for byte", () => {
  const pump = readIdl("pump.json");
  const amm = readIdl("pump_amm.json");
  const names = (list: { name: string }[]) => list.map((x) => x.name).sort();
  assert.deepEqual(names(PUMP_SCAN_EVENT_IDL.events as unknown as { name: string }[]), ["CompleteEvent", "CompletePumpAmmMigrationEvent", "CreateEvent"]);
  assert.deepEqual(names(PUMP_AMM_SCAN_EVENT_IDL.events as unknown as { name: string }[]), ["CreatePoolEvent"]);
  for (const [part, idl] of [
    [PUMP_SCAN_EVENT_IDL, pump],
    [PUMP_AMM_SCAN_EVENT_IDL, amm],
  ] as const) {
    for (const event of part.events as unknown as { name: string }[]) {
      assert.deepEqual(event, idl.events.find((e: { name: string }) => e.name === event.name), `${event.name} event entry`);
    }
    for (const type of part.types as unknown as { name: string }[]) {
      assert.deepEqual(type, idl.types.find((t: { name: string }) => t.name === type.name), `${type.name} type definition`);
    }
    assert.equal(part.types.length, part.events.length, "one type per event, none of them refers to another type");
  }
  // one create event shape in the vendored IDL: a second one would need its own definition here
  assert.deepEqual(names(pump.events).filter((n: string) => /^Create/.test(n)), ["CreateEvent"]);
  assert.deepEqual(names(amm.events).filter((n: string) => /^CreatePool/.test(n)), ["CreatePoolEvent"]);
  // a discriminator of another event is not one of these
  assert.equal(decodePumpScanEvent(Buffer.alloc(64, 1)), null);
  assert.equal(decodePumpAmmScanEvent(Buffer.alloc(64, 1)), null);
});

test("parsePumpTransaction reads a creation with every field the event gives", () => {
  const mint = pk();
  const creator = pk();
  const user = pk();
  const tx = fakeTx([
    createIx(mint, { creator, user, quote_mint: USDC_MINT, token_total_supply: new BN("1000000000000000"), virtual_token_reserves: new BN(1_073), virtual_sol_reserves: new BN(30), virtual_quote_reserves: new BN(44), real_token_reserves: new BN(793) }),
  ]);
  const out = parsePumpTransaction(tx, "sigC");
  assert.deepEqual([out.signature, out.slot, out.blockTime, out.eventCount], ["sigC", 7, 1_764_000_000, 1]);
  assert.equal(out.creations.length, 1);
  const c = out.creations[0]!;
  assert.deepEqual([c.signature, c.eventIndex, c.slot, c.blockTime, c.name, c.symbol, c.uri], ["sigC", 0, 7, 1_764_000_000, "brick", "BRK", "https://example.invalid/brick.json"]);
  assert.ok(c.mint.equals(mint) && c.creator.equals(creator) && c.user.equals(user) && c.bondingCurve.equals(bondingCurvePda(mint)));
  assert.ok(c.tokenProgram?.equals(TOKEN_2022_PROGRAM_ID) && c.quoteMint.equals(USDC_MINT));
  assert.deepEqual([c.tokenTotalSupply, c.virtualTokenReserves, c.virtualQuoteReserves, c.realTokenReserves], [1_000_000_000_000_000n, 1_073n, 44n, 793n]);
  assert.deepEqual([out.trades, out.completions, out.migrations, out.poolCreations, out.poolTrades, out.undecoded], [[], [], [], [], [], []]);

  // a SOL coin: the event carries the zero key for the quote mint and no quote reserves of its own
  const sol = parsePumpTransaction(fakeTx([createIx(mint, { token_program: PublicKey.default, virtual_sol_reserves: new BN(30) })], { blockTime: null }), "sigS").creations[0]!;
  assert.ok(sol.quoteMint.equals(WSOL_MINT));
  assert.equal(sol.tokenProgram, null, "the zero key is not a token program");
  assert.equal(sol.virtualQuoteReserves, 30n);
  assert.equal(sol.blockTime, null);
});

test("parsePumpTransaction reads a completion, a move to a pool and a pool creation", () => {
  const mint = pk();
  const user = pk();
  const curve = bondingCurvePda(mint);
  const pool = canonicalPoolPda(mint, WSOL_MINT);
  const lp = pk();
  const coinCreator = pk();
  const out = parsePumpTransaction(
    fakeTx([
      eventIx("pump.json", "CompleteEvent", { user, mint, bonding_curve: curve }),
      eventIx("pump_amm.json", "CreatePoolEvent", { index: 0, creator: pumpPoolAuthorityPda(mint), base_mint: mint, quote_mint: WSOL_MINT, pool, lp_mint: lp, coin_creator: coinCreator, pool_base_amount: new BN(206), pool_quote_amount: new BN(85) }),
      eventIx("pump.json", "CompletePumpAmmMigrationEvent", { user, mint, mint_amount: new BN(206), sol_amount: new BN(85), pool_migration_fee: new BN(3), bonding_curve: curve, pool, quote_mint: USDC_MINT }),
    ]),
    "sigM",
  );
  assert.equal(out.eventCount, 3);
  const done = out.completions[0]!;
  assert.ok(done.mint.equals(mint) && done.user.equals(user) && done.bondingCurve.equals(curve) && done.quoteMint.equals(WSOL_MINT));
  assert.equal(done.eventIndex, 0);
  const made = out.poolCreations[0]!;
  assert.ok(made.pool.equals(pool) && made.baseMint.equals(mint) && made.quoteMint.equals(WSOL_MINT) && made.lpMint.equals(lp) && made.coinCreator.equals(coinCreator));
  assert.ok(made.creator.equals(pumpPoolAuthorityPda(mint)));
  assert.deepEqual([made.eventIndex, made.index, made.baseAmount, made.quoteAmount, made.canonical], [1, 0, 206n, 85n, true]);
  const moved = out.migrations[0]!;
  assert.ok(moved.mint.equals(mint) && moved.user.equals(user) && moved.bondingCurve.equals(curve) && moved.pool.equals(pool) && moved.quoteMint.equals(USDC_MINT));
  assert.deepEqual([moved.eventIndex, moved.tokenAmount, moved.quoteAmount, moved.poolMigrationFee, moved.slot], [2, 206n, 85n, 3n, 7]);

  // a PumpSwap pool that is not the coin's canonical pool says so
  const other = pk();
  const stray = parsePumpTransaction(fakeTx([eventIx("pump_amm.json", "CreatePoolEvent", { index: 4, base_mint: mint, quote_mint: WSOL_MINT, pool: other })]), "sigP").poolCreations[0]!;
  assert.deepEqual([stray.canonical, stray.index], [false, 4]);
});

test("parsePumpTransaction returns curve trades with their mint and pool trades with their pool", () => {
  const mint = pk();
  const trader = pk();
  const pool = canonicalPoolPda(mint, WSOL_MINT);
  const ixs = [
    buyIx(mint, trader, 77, { buyback_fee: new BN(11), block0_fee: new BN(16) }),
    eventIx("pump.json", "PostCompleteBuyEvent", { mint, user: trader, base_out: new BN(12), quote_in: new BN(34), fee: new BN(10), creator_fee: new BN(2), pool_quote_reserves_after: new BN(90), pool_base_reserves_after: new BN(30) }),
    sellIx(mint, trader, 5),
    eventIx("pump_amm.json", "BuyEvent", { pool, user: trader, base_amount_out: new BN(10), user_quote_amount_in: new BN(20), protocol_fee: new BN(2), coin_creator_fee: new BN(3), lp_fee: new BN(1), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_in_with_lp_fee: new BN(19) }),
    eventIx("pump_amm.json", "SellEvent", { pool, user: trader, base_amount_in: new BN(10), user_quote_amount_out: new BN(18), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_out_without_lp_fee: new BN(19) }),
    eventIx("pump_amm.json", "BoostBuyAndBurnEvent", { pool, mint, base_amount_burned: new BN(5), quote_amount_in_used: new BN(90), real_quote_reserves_after: new BN(1_000), base_reserves_after: new BN(2_000) }),
  ];
  const tx = fakeTx(ixs);
  const out = parsePumpTransaction(tx, "sigT");
  assert.equal(out.eventCount, 6);
  assert.deepEqual(out.trades.map((r) => [r.eventIndex, r.venue, r.side, r.tokenAmount, r.quoteAmount]), [
    [0, "curve", "buy", 77n, 539n],
    [1, "curve-completion", "buy", 12n, 34n],
    [2, "curve", "sell", 5n, 461n],
  ]);
  assert.ok(out.trades.every((r) => r.mint.equals(mint) && r.trader?.equals(trader)));
  assert.deepEqual([out.trades[0]!.feeBlock0, out.trades[0]!.feeBuyback], [16n, 11n]);
  assert.deepEqual(out.poolTrades.map((r) => [r.eventIndex, r.venue, r.side, r.tokenAmount, r.quoteAmount]), [
    [3, "pool", "buy", 10n, 20n],
    [4, "pool", "sell", 10n, 18n],
    [5, "pool", "boost", 5n, 90n],
  ]);
  assert.ok(out.poolTrades.every((r) => r.pool.equals(pool)));
  assert.ok(!("mint" in out.poolTrades[0]!) && !("quoteMint" in out.poolTrades[0]!), "a pool event names no coin, so the row carries none");
  assert.equal(out.poolTrades[2]!.trader, null);
  assert.deepEqual(out.undecoded, []);

  // the rows are the ones parseTradeEvents builds for the coin, field for field and index for index
  const keeper = parseTradeEvents(tx, "sigT", { mint, pool });
  assert.deepEqual(out.trades, keeper.filter((r) => r.venue !== "pool"));
  assert.deepEqual(out.poolTrades.map((r) => poolTradeRecord(r, mint)), keeper.filter((r) => r.venue === "pool"));
  const usdc = poolTradeRecord(out.poolTrades[0]!, mint, USDC_MINT);
  assert.ok(usdc.mint.equals(mint) && usdc.quoteMint.equals(USDC_MINT) && !("pool" in usdc));
});

test("a creation and several buys by different wallets in one transaction (the bundled case)", () => {
  const mint = pk();
  const wallets = [pk(), pk(), pk()];
  const late = pk();
  const tx = fakeTx([createIx(mint), buyIx(mint, wallets[0]!, 300), buyIx(mint, wallets[1]!, 200), buyIx(mint, wallets[2]!, 100)], { slot: 500 });
  const out = parsePumpTransaction(tx, "sigBundle");
  assert.equal(out.creations.length, 1);
  assert.equal(out.creations[0]!.slot, 500);
  assert.deepEqual(out.trades.map((r) => [r.eventIndex, r.trader?.toBase58(), r.tokenAmount, r.slot, r.signature]), [
    [1, wallets[0]!.toBase58(), 300n, 500, "sigBundle"],
    [2, wallets[1]!.toBase58(), 200n, 500, "sigBundle"],
    [3, wallets[2]!.toBase58(), 100n, 500, "sigBundle"],
  ]);
  // the figures a coin page would print from these rows
  const alone = parsePumpTransaction(fakeTx([buyIx(mint, late, 50)], { slot: 500 }), "sigAlone");
  const sniper = parsePumpTransaction(fakeTx([buyIx(mint, pk(), 40)], { slot: 503 }), "sigSniper");
  const totals = applyTradesToWallets([...out.trades, ...alone.trades, ...sniper.trades], new Map([[mint.toBase58(), out.creations[0]!.slot]]));
  const figures = launchFigures(totals);
  assert.equal(figures.launchSlot.length, 4, "four wallets first bought in the creation slot");
  assert.equal(figures.sameTransaction.length, 1);
  assert.equal(figures.sameTransaction[0]!.signature, "sigBundle");
  assert.deepEqual(figures.sameTransaction[0]!.wallets.map((w) => w.wallet), wallets.map((w) => w.toBase58()).sort());
  assert.deepEqual(figures.snipers.map((w) => [w.firstBuySlotOffset, w.firstBuySignature]), [[3, "sigSniper"]]);
  assert.deepEqual(topBuyers(totals, 2).map((w) => [w.wallet, w.tokensBought]), [
    [wallets[0]!.toBase58(), 300n],
    [wallets[1]!.toBase58(), 200n],
  ]);
});

test("a transaction with events of two coins and two pools returns each under its own key", () => {
  const [a, b] = [pk(), pk()];
  const [poolA, poolB, poolC] = [canonicalPoolPda(a, WSOL_MINT), canonicalPoolPda(b, WSOL_MINT), pk()];
  const trader = pk();
  const amm = (pool: PublicKey, out: number) => eventIx("pump_amm.json", "BuyEvent", { pool, user: trader, base_amount_out: new BN(out), user_quote_amount_in: new BN(20), pool_base_token_reserves: new BN(500) });
  const tx = fakeTx([buyIx(a, trader, 1), amm(poolB, 6), buyIx(b, trader, 2), createIx(b), amm(poolA, 7), sellIx(a, trader, 3), amm(poolC, 8), amm(poolB, 9)]);
  const out = parsePumpTransaction(tx, "sigTwo");
  assert.equal(out.eventCount, 8);
  assert.deepEqual(out.trades.map((r) => [r.eventIndex, r.mint.toBase58(), r.side, r.tokenAmount]), [
    [0, a.toBase58(), "buy", 1n],
    [2, b.toBase58(), "buy", 2n],
    [5, a.toBase58(), "sell", 3n],
  ]);
  assert.deepEqual(out.poolTrades.map((r) => [r.eventIndex, r.pool.toBase58(), r.tokenAmount]), [
    [1, poolB.toBase58(), 6n],
    [4, poolA.toBase58(), 7n],
    [6, poolC.toBase58(), 8n],
    [7, poolB.toBase58(), 9n],
  ]);
  assert.deepEqual(out.creations.map((c) => [c.eventIndex, c.mint.toBase58()]), [[3, b.toBase58()]]);
  assert.deepEqual(out.undecoded, []);
  // each coin's rows are what the keeper's reader gives for that coin alone
  assert.deepEqual(out.trades.filter((r) => r.mint.equals(a)), parseTradeEvents(tx, "sigTwo", { mint: a }));
  assert.deepEqual(out.trades.filter((r) => r.mint.equals(b)), parseTradeEvents(tx, "sigTwo", { mint: b }));

  // more pools than coins, and pools with no coin at all: nothing is dropped and nothing is doubled
  const poolsOnly = parsePumpTransaction(fakeTx([amm(poolA, 1), amm(poolB, 2), buyIx(a, trader, 3)]), "sigPools");
  assert.deepEqual(poolsOnly.poolTrades.map((r) => r.eventIndex), [0, 1]);
  assert.deepEqual(poolsOnly.trades.map((r) => r.eventIndex), [2]);
  // a trade event whose mint is the zero key is read once, not once per call
  const zero = parsePumpTransaction(fakeTx([buyIx(PublicKey.default, trader, 4), amm(poolA, 1), amm(poolB, 2)]), "sigZero");
  assert.deepEqual(zero.trades.map((r) => r.eventIndex), [0]);
  assert.deepEqual(zero.poolTrades.map((r) => r.eventIndex), [1, 2]);
});

test("a failed transaction, or none, returns nothing", () => {
  const mint = pk();
  const failed = parsePumpTransaction(fakeTx([createIx(mint), buyIx(mint, pk(), 9)], { err: { InstructionError: [0, "Custom"] } }), "sigF");
  assert.deepEqual([failed.eventCount, failed.creations, failed.trades, failed.completions, failed.migrations, failed.poolCreations, failed.poolTrades, failed.undecoded], [0, [], [], [], [], [], [], []]);
  assert.equal(failed.slot, 7);
  const none = parsePumpTransaction(null, "sigN");
  assert.deepEqual([none.signature, none.slot, none.blockTime, none.eventCount, none.trades, none.creations], ["sigN", null, null, 0, [], []]);
  const noMeta = parsePumpTransaction({ slot: 3, blockTime: 1, meta: null, transaction: { message: {} } } as never, "sigX");
  assert.deepEqual([noMeta.eventCount, noMeta.trades], [0, []]);
});

test("event indexes are stable across re-reads and count the events this file does not read", () => {
  const mint = pk();
  const trader = pk();
  const ixs = [
    { programIdIndex: 2, data: base58(Buffer.concat([Buffer.from(EVENT_IX_TAG), Buffer.alloc(40, 9)])) }, // another program: not counted
    eventIx("pump.json", "SetCreatorEvent", {}), // a pump.fun event the scanner does not read: counted, as parseTradeEvents counts it
    createIx(mint),
    { programIdIndex: 0, data: base58(Buffer.alloc(40, 3)) }, // pump.fun's own instruction, not an event: not counted
    { programIdIndex: 0, data: "not base58 ~~~" },
    buyIx(mint, trader, 77),
    eventIx("pump_amm.json", "DepositEvent", {}),
    sellIx(mint, trader, 5),
  ];
  const tx = fakeTx(ixs);
  const first = parsePumpTransaction(tx, "sigR");
  const second = parsePumpTransaction(tx, "sigR");
  assert.deepEqual(second, first, "reading the same transaction twice gives the same events");
  assert.equal(first.eventCount, 5);
  assert.deepEqual(first.creations.map((c) => c.eventIndex), [1]);
  assert.deepEqual(first.trades.map((r) => r.eventIndex), [2, 4]);
  assert.deepEqual(first.trades.map((r) => r.eventIndex), parseTradeEvents(tx, "sigR", { mint }).map((r) => r.eventIndex));
  assert.deepEqual(first.undecoded, [], "an event that is not read is not an undecoded one");
  // (signature, eventIndex) is unique over everything returned
  const ids = [...first.creations, ...first.trades, ...first.completions, ...first.migrations, ...first.poolCreations, ...first.poolTrades].map((e) => `${e.signature}:${e.eventIndex}`);
  assert.equal(new Set(ids).size, ids.length);
});

test("an event shorter than the vendored layout is reported, and a short trade still reads through the older decoder", () => {
  const mint = pk();
  const trader = pk();
  const shortCreate = parsePumpTransaction(fakeTx([eventIx("pump.json", "CreateEvent", { mint, name: "brick" }, 20), buyIx(mint, trader, 1)]), "sigU");
  assert.deepEqual(shortCreate.creations, [], "a creation is never built from a body that did not decode");
  assert.deepEqual(shortCreate.undecoded, [{ eventIndex: 0, program: "pump", event: "CreateEvent" }]);
  assert.deepEqual(shortCreate.trades.map((r) => r.eventIndex), [1]);

  const shortPool = parsePumpTransaction(fakeTx([eventIx("pump_amm.json", "CreatePoolEvent", { pool: pk() }, 4)]), "sigV");
  assert.deepEqual([shortPool.poolCreations, shortPool.undecoded], [[], [{ eventIndex: 0, program: "pumpAmm", event: "CreatePoolEvent" }]]);

  // one field short: parseTradeEvents falls back to pump.fun's older decoder, and the scanner finds the coin all the same
  const fallback = parsePumpTransaction(fakeTx([buyIx(mint, trader, 77, {}), eventIx("pump.json", "TradeEvent", { mint, user: trader, is_buy: true, token_amount: new BN(78), quote_amount: new BN(500), fee: new BN(30), creator_fee: new BN(9) }, 8)]), "sigW");
  assert.deepEqual(fallback.trades.map((r) => [r.eventIndex, r.tokenAmount]), [[0, 77n], [1, 78n]]);
  assert.deepEqual(fallback.undecoded, []);

  // a trade event cut down to its discriminator and a few bytes: no decoder reads it, and it is said so
  const stub = { programIdIndex: 0, data: base58(Buffer.concat([Buffer.from(EVENT_IX_TAG), Buffer.from(readIdl("pump.json").events.find((e: { name: string }) => e.name === "TradeEvent").discriminator), Buffer.alloc(10, 1)])) };
  const cut = parsePumpTransaction(fakeTx([stub, buyIx(mint, trader, 3)]), "sigY");
  assert.deepEqual(cut.undecoded, [{ eventIndex: 0, program: "pump", event: "TradeEvent" }]);
  assert.deepEqual(cut.trades.map((r) => r.eventIndex), [1]);
});

// ---- the recorded mainnet transaction ----------------------------------------------------------
const fixture = JSON.parse(fs.readFileSync(path.join(here, "fixtures/mainnet-v1-transaction.json"), "utf8")) as { signature: string; result: { version: number; slot: number; blockTime: number } };
/** A Connection whose node holds exactly the fixture transaction. No network is used. */
function fixtureConnection(): Connection {
  const fetchFn = async (_url: unknown, init?: { body?: unknown }) => {
    const req = JSON.parse(String(init?.body)) as { id: unknown; method: string };
    const body = req.method === "getTransaction" ? { result: fixture.result } : { error: { code: -32601, message: `the fixture node does not serve ${req.method}` } };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, ...body }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return new Connection("http://fixture.invalid", { commitment: "confirmed", fetch: fetchFn as unknown as typeof fetch, disableRetryOnRateLimit: true });
}

test("the recorded version 1 mainnet transaction reads through parsePumpTransaction without its mint being given", async () => {
  const tx = await fixtureConnection().getTransaction(fixture.signature, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION });
  assert.ok(tx);
  assert.equal(tx.version, 1);
  const out = parsePumpTransaction(tx, fixture.signature);
  assert.deepEqual([out.slot, out.blockTime], [fixture.result.slot, fixture.result.blockTime]);
  assert.deepEqual(
    out.trades.map((r) => [r.mint.toBase58(), r.venue, r.side, r.trader?.toBase58(), r.tokenAmount, r.quoteAmount, r.feeCreator, r.feeProtocol, r.slot]),
    [
      ["DVL7pEkHDqon45Kp7UrQEgCEkzZHkKBzHZSTqrRAksan", "curve", "sell", "B7Ykvn3GvkDtkSJQktdVue1TzcjyCWe7JwTcXW4pjBdS", 15_359_056_301_872n, 449_171_737n, 1_364_573n, 4_321_146n, 476_523_328],
      ["DVL7pEkHDqon45Kp7UrQEgCEkzZHkKBzHZSTqrRAksan", "curve", "sell", "EZYaea9mDeniGSyU5ooGq6FzdeMQA1qofy8rotLMvzZh", 21_826_406_703_324n, 616_168_342n, 1_871_904n, 5_927_696n, 476_523_328],
    ],
  );
  assert.deepEqual(out.trades, parseTradeEvents(tx, fixture.signature, { mint: new PublicKey("DVL7pEkHDqon45Kp7UrQEgCEkzZHkKBzHZSTqrRAksan") }));
  assert.deepEqual([out.creations, out.completions, out.migrations, out.poolCreations, out.poolTrades, out.undecoded], [[], [], [], [], [], []]);
  assert.ok(out.eventCount >= 2);
  assert.deepEqual(parsePumpTransaction(tx, fixture.signature), out, "a second read is the same");
  // the transaction's own facts: who paid its fee, that it moved nothing to a tip account in Jito's documentation
  // (a measured zero), and no position in its block, because a getTransaction answer is not asked for one
  assert.deepEqual([out.feePayer?.toBase58(), out.tip, out.txIndex], ["B7Ykvn3GvkDtkSJQktdVue1TzcjyCWe7JwTcXW4pjBdS", 0n, null]);
  assert.equal(tipPaid(tx), 0n);
  // two sells and no buy: the wallets have totals and no first buy
  const totals = applyTradesToWallets(out.trades);
  assert.deepEqual(totals.map((t) => [t.tokensBought, t.tokensSold, t.buyCount, t.sellCount, t.firstBuySlot, t.firstBuySignature, t.firstBuySlotOffset]), [
    [0n, 15_359_056_301_872n, 0, 1, null, null, null],
    [0n, 21_826_406_703_324n, 0, 1, null, null, null],
  ]);
  assert.deepEqual(topBuyers(totals), []);
});

// ---- the figures -------------------------------------------------------------------------------
const row = (mint: string, trader: string | null, side: "buy" | "sell" | "boost", tokenAmount: bigint | string, slot: number, signature: string, venue: "curve" | "curve-completion" | "pool" = "curve") => ({ mint, trader, side, venue, tokenAmount, slot, signature });

test("applyTradesToWallets folds rows into totals per coin and wallet", () => {
  assert.deepEqual(applyTradesToWallets([]), []);
  const rows = [
    row("M1", "wB", "buy", 100n, 12, "s1"),
    row("M1", "wA", "buy", "250", 10, "s2"), // a decimal string, as a NUMERIC column gives it back
    row("M1", "wA", "sell", 40n, 11, "s3"),
    row("M1", "wA", "buy", 50n, 10, "s4"), // same slot as s2, given later: s2 stays the first buy
    row("M1", "wB", "buy", 7n, 9, "s5"), // an earlier slot given later: it becomes the first buy
    row("M1", "wC", "sell", 9n, 20, "s6"), // only ever sold
    row("M2", "wA", "buy", 1n, 30, "s7"),
    row("M1", null, "boost", 999n, 13, "s8", "pool"), // no trader
    row("M1", "wD", "buy", 60n, 14, "s9"),
    row("M1", "wD", "buy", 5n, 14, "s9", "curve-completion"), // the second row of one curve-filling buy
  ];
  const totals = applyTradesToWallets(rows, new Map<string, number | bigint>([["M1", 10], ["M2", 30n]]));
  // these rows carry no position in the block, no fee payer and no tip: those three are not measured (null, never 0).
  // The first buy's amount and the sale slots come from the rows themselves, so they are measured.
  const unmeasured = { firstBuyTxIndex: null, firstBuyFeePayer: null, firstBuyTip: null };
  assert.deepEqual(totals, [
    { mint: "M1", wallet: "wA", tokensBought: 300n, tokensSold: 40n, buyCount: 2, sellCount: 1, firstBuySlot: 10, firstBuySignature: "s2", firstBuySlotOffset: 0, ...unmeasured, firstBuyAmount: 250n, firstSellSlot: 11, lastSellSlot: 11 },
    { mint: "M1", wallet: "wB", tokensBought: 107n, tokensSold: 0n, buyCount: 2, sellCount: 0, firstBuySlot: 9, firstBuySignature: "s5", firstBuySlotOffset: -1, ...unmeasured, firstBuyAmount: 7n, firstSellSlot: null, lastSellSlot: null },
    { mint: "M1", wallet: "wC", tokensBought: 0n, tokensSold: 9n, buyCount: 0, sellCount: 1, firstBuySlot: null, firstBuySignature: null, firstBuySlotOffset: null, ...unmeasured, firstBuyAmount: null, firstSellSlot: 20, lastSellSlot: 20 },
    // both rows of the one curve-filling buy are its first buy
    { mint: "M1", wallet: "wD", tokensBought: 65n, tokensSold: 0n, buyCount: 1, sellCount: 0, firstBuySlot: 14, firstBuySignature: "s9", firstBuySlotOffset: 4, ...unmeasured, firstBuyAmount: 65n, firstSellSlot: null, lastSellSlot: null },
    { mint: "M2", wallet: "wA", tokensBought: 1n, tokensSold: 0n, buyCount: 1, sellCount: 0, firstBuySlot: 30, firstBuySignature: "s7", firstBuySlotOffset: 0, ...unmeasured, firstBuyAmount: 1n, firstSellSlot: null, lastSellSlot: null },
  ] satisfies ScanWalletTotals[]);

  // a coin whose creation was not read has no slot offset
  assert.equal(applyTradesToWallets([row("M9", "wA", "buy", 1n, 5, "s")])[0]!.firstBuySlotOffset, null);

  // folding in two parts gives what folding in one gives, and does not change what was passed in
  const head = applyTradesToWallets(rows.slice(0, 4), new Map([["M1", 10]]));
  const copy = structuredClone(head);
  const both = applyTradesToWallets(rows.slice(4), new Map<string, number | bigint>([["M1", 10], ["M2", 30n]]), head);
  assert.deepEqual(both, totals);
  assert.deepEqual(head, copy);
  // a creation slot that is not given again: every prior total keeps the offset it came with (wA), an earlier first
  // buy found now moves it (wB: slot 12, offset 2, then slot 9), and a wallet first seen now has none to go by (wD)
  assert.deepEqual(applyTradesToWallets(rows.slice(4), new Map([["M2", 30n]]), head), totals.map((t) => (t.wallet === "wD" ? { ...t, firstBuySlotOffset: null } : t)));
  const kept = applyTradesToWallets([row("M1", "wZ", "sell", 1n, 40, "s10")], new Map(), totals);
  assert.deepEqual(kept.filter((t) => t.wallet !== "wZ"), totals, "an empty map wipes no offset");
  assert.deepEqual(launchFigures(kept.filter((t) => t.mint === "M1")).launchSlot.map((t) => t.wallet), ["wA"]);
  // with nothing to go by there is still no offset: a prior total without one, and a wallet first seen now
  const bare = applyTradesToWallets([row("M9", "wB", "buy", 1n, 6, "t")], new Map(), applyTradesToWallets([row("M9", "wA", "buy", 1n, 5, "s")]));
  assert.deepEqual(bare.map((t) => [t.wallet, t.firstBuySlot, t.firstBuySlotOffset]), [["wA", 5, null], ["wB", 6, null]]);

  // PublicKey rows (what parsePumpTransaction returns) and string rows land in the same total
  const mint = pk();
  const wallet = pk();
  const mixed = applyTradesToWallets([
    { mint, trader: wallet, side: "buy", tokenAmount: 2n, slot: 1, signature: "a" },
    { mint: mint.toBase58(), trader: wallet.toBase58(), side: "buy", tokenAmount: 3n, slot: 2n, signature: "b" },
  ]);
  assert.deepEqual(mixed.map((t) => [t.mint, t.wallet, t.tokensBought, t.buyCount, t.firstBuySlot]), [[mint.toBase58(), wallet.toBase58(), 5n, 2, 1]]);
});

test("applyTradesToWallets: the first buy by slot, then position in the block, then event; its fee payer, tip and amount; the sale slots", () => {
  const buy = (wallet: string, tokens: bigint, slot: number, signature: string, more: Partial<ScanTradeInput> = {}): ScanTradeInput => ({ mint: "M", trader: wallet, side: "buy", venue: "curve", tokenAmount: tokens, slot, signature, ...more });
  const sell = (wallet: string, tokens: bigint, slot: number, signature: string): ScanTradeInput => ({ mint: "M", trader: wallet, side: "sell", venue: "curve", tokenAmount: tokens, slot, signature });
  const payer = pk();
  const one = (rows: ScanTradeInput[], prior: ScanWalletPrior[] = []) => {
    const t = applyTradesToWallets(rows, new Map([["M", 100]]), prior);
    assert.equal(t.length, 1);
    return t[0]!;
  };
  const facts = (t: ScanWalletTotals) => [t.firstBuySignature, t.firstBuyTxIndex, t.firstBuyFeePayer, t.firstBuyAmount, t.firstBuyTip];

  // one slot, given in the wrong order: the lower position in the block is the first buy, and it brings its own facts
  const a = one([
    buy("w", 10n, 100, "late", { txIndex: 9, eventIndex: 0, feePayer: "w", tip: 0n }),
    buy("w", 20n, 100, "early", { txIndex: 4, eventIndex: 2, feePayer: payer, tip: "150000" }),
    buy("w", 30n, 100, "middle", { txIndex: 6, eventIndex: 0, feePayer: "w", tip: 7n }),
  ]);
  assert.deepEqual(facts(a), ["early", 4, payer.toBase58(), 20n, 150_000n]);
  assert.deepEqual([a.tokensBought, a.buyCount, a.firstBuySlot, a.firstBuySlotOffset], [60n, 3, 100, 0]);
  // a lower slot always wins, whatever the positions
  assert.deepEqual(facts(one([buy("w", 1n, 101, "x", { txIndex: 0 }), buy("w", 2n, 100, "y", { txIndex: 900 })])), ["y", 900, null, 2n, null]);
  // a position that is not known decides nothing: the one given first stays (the rule before the position existed)
  assert.deepEqual(facts(one([buy("w", 1n, 100, "first"), buy("w", 2n, 100, "second", { txIndex: 0 })])), ["first", null, null, 1n, null]);
  assert.deepEqual(facts(one([buy("w", 1n, 100, "first", { txIndex: 5 }), buy("w", 2n, 100, "second")])), ["first", 5, null, 1n, null]);
  for (const bad of [-1, 1.5, Number.NaN]) assert.equal(one([buy("w", 1n, 100, "s", { txIndex: bad })]).firstBuyTxIndex, null, "a position that is not a whole number from 0 is not a position");
  // a tip of 0 is a measurement; a tip that was not given is not one
  assert.equal(one([buy("w", 1n, 100, "s", { tip: 0n })]).firstBuyTip, 0n);
  assert.equal(one([buy("w", 1n, 100, "s", { tip: null })]).firstBuyTip, null);
  assert.equal(one([buy("w", 1n, 100, "s")]).firstBuyTip, null);

  // every buy row of the first-buy transaction adds to its amount, wherever in the list it comes; other transactions do not
  const b = one([
    buy("w", 60n, 100, "fill", { txIndex: 3, eventIndex: 0 }),
    buy("w", 9n, 101, "other", { txIndex: 0 }),
    { ...buy("w", 5n, 100, "fill", { txIndex: 3, eventIndex: 1 }), venue: "curve-completion" },
  ]);
  assert.deepEqual([b.firstBuySignature, b.firstBuyAmount, b.tokensBought, b.buyCount], ["fill", 65n, 74n, 2]);

  // sales: the lowest and the highest slot, in any order; a wallet that never sold has neither
  const c = one([buy("w", 10n, 100, "b"), sell("w", 1n, 130, "s1"), sell("w", 1n, 110, "s2"), sell("w", 1n, 120, "s3")]);
  assert.deepEqual([c.sellCount, c.firstSellSlot, c.lastSellSlot], [3, 110, 130]);
  assert.deepEqual([one([buy("w", 10n, 100, "b")]).firstSellSlot, one([buy("w", 10n, 100, "b")]).lastSellSlot], [null, null]);

  // folding in two parts gives what folding in one gives
  const rows = [
    buy("w", 10n, 100, "late", { txIndex: 9, eventIndex: 0, feePayer: "w", tip: 0n }),
    sell("w", 3n, 105, "s1"),
    buy("w", 20n, 100, "early", { txIndex: 4, eventIndex: 2, feePayer: payer, tip: 5n }),
    sell("w", 3n, 103, "s2"),
    sell("w", 3n, 109, "s3"),
  ];
  assert.deepEqual(one(rows.slice(2), [one(rows.slice(0, 2))]), one(rows));

  // a total built before these fields existed (the shape a row written before migration 0008 reads as): what was
  // not measured stays not measured, and is never filled in from a later row that is not the first
  const old: ScanWalletPrior = { mint: "M", wallet: "w", tokensBought: 50n, tokensSold: 5n, buyCount: 1, sellCount: 1, firstBuySlot: 100, firstBuySignature: "old", firstBuySlotOffset: 0 };
  const d = one([buy("w", 7n, 100, "newer", { txIndex: 0, feePayer: "w", tip: 0n }), buy("w", 1n, 100, "old", { txIndex: 2 }), sell("w", 2n, 140, "s")], [old]);
  assert.deepEqual(facts(d), ["old", null, null, null, null], "the stored first buy stays, with nothing measured about it");
  assert.deepEqual([d.sellCount, d.firstSellSlot, d.lastSellSlot], [2, null, 140], "it sold before the field existed: a later sale is not its first, but it is its newest");
  // ... while a buy in a lower slot is the first buy, and is measured
  assert.deepEqual(facts(one([buy("w", 7n, 99, "before", { txIndex: 1, feePayer: "w", tip: 0n })], [old])), ["before", 1, "w", 7n, 0n]);
  // a prior total that never sold gets its first sale measured
  const e = one([sell("w", 2n, 140, "s")], [{ ...old, tokensSold: 0n, sellCount: 0 }]);
  assert.deepEqual([e.firstSellSlot, e.lastSellSlot], [140, 140]);
});

test("JITO_TIP_ACCOUNTS and tipPaid: the rise of a listed account's balance, 0 for none, null for not measured", () => {
  assert.equal(JITO_TIP_ACCOUNTS.length, 8);
  assert.equal(new Set(JITO_TIP_ACCOUNTS).size, 8);
  for (const a of JITO_TIP_ACCOUNTS) assert.equal(new PublicKey(a).toBase58(), a, "each is a 32-byte address");
  // the list as Jito's documentation prints it in the answer of getTipAccounts (https://docs.jito.wtf/lowlatencytxnsend/)
  assert.deepEqual(JITO_TIP_ACCOUNTS, [
    "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
    "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
    "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
    "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
    "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
    "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
    "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
    "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
  ]);

  const [payer, other] = [pk(), pk()];
  const tipA = new PublicKey(JITO_TIP_ACCOUNTS[0]!);
  const tipB = new PublicKey(JITO_TIP_ACCOUNTS[7]!);
  /** A transaction with these keys (the last `loaded` of them from a lookup table) and these balances before and after. */
  const withBalances = (keys: PublicKey[], pre: unknown, post: unknown, over: { err?: unknown; loaded?: number } = {}) => {
    const loaded = over.loaded ?? 0;
    const staticKeys = keys.slice(0, keys.length - loaded);
    const fromTables = keys.slice(keys.length - loaded);
    return {
      slot: 7,
      meta: { err: over.err ?? null, preBalances: pre, postBalances: post, innerInstructions: [], loadedAddresses: loaded ? { writable: fromTables, readonly: [] } : undefined },
      transaction: {
        message: {
          // as web3.js: the static keys, then the ones the lookup tables loaded, and it throws when a table was not resolved
          getAccountKeys: (args?: { accountKeysFromLookups?: { writable: PublicKey[]; readonly: PublicKey[] } }) => {
            if (loaded && !args?.accountKeysFromLookups) throw new Error("address table lookups were not resolved");
            const list = [...staticKeys, ...(args?.accountKeysFromLookups?.writable ?? []), ...(args?.accountKeysFromLookups?.readonly ?? [])];
            return { get: (i: number) => list[i] };
          },
        },
      },
    } as unknown as ScanTransaction;
  };
  assert.equal(tipPaid(withBalances([payer, other], [5_000_000, 10], [4_990_000, 10])), 0n, "no listed account: a measured zero");
  assert.equal(tipPaid(withBalances([payer, tipA, other], [5_000_000, 700, 10], [4_800_000, 150_700, 10])), 150_000n);
  assert.equal(tipPaid(withBalances([payer, tipA, tipB], [5_000_000, 700, 0], [4_000_000, 1_700, 2_000])), 3_000n, "two listed accounts are added up");
  assert.equal(tipPaid(withBalances([payer, tipA], [5_000_000, 900], [4_990_000, 400])), 0n, "a balance that fell is not a tip");
  assert.equal(tipPaid(withBalances([payer, other, tipB], [5_000_000, 10, 1], [4_000_000, 10, 1_001], { loaded: 1 })), 1_000n, "a listed account loaded from a lookup table counts");
  assert.equal(tipPaid(withBalances([payer, other], [5_000_000, 10], [4_990_000, 500_010])), 0n, "a transfer to any other account is not a tip");
  // not measured
  assert.equal(tipPaid(null), null);
  assert.equal(tipPaid({ slot: 1, meta: null, transaction: { message: {} } } as never), null);
  assert.equal(tipPaid(withBalances([payer, tipA], [5_000_000, 0], [4_000_000, 1_000], { err: { InstructionError: [0, "Custom"] } })), null, "a failed transaction");
  assert.equal(tipPaid(withBalances([payer, tipA], undefined, undefined)), null, "no balance lists");
  assert.equal(tipPaid(withBalances([payer, tipA], [], [])), null);
  assert.equal(tipPaid(withBalances([payer, tipA], [5_000_000, 0], [4_000_000])), null, "lists of two lengths");
  assert.equal(tipPaid(withBalances([payer], [5_000_000, 0], [4_000_000, 1_000])), null, "a balance with no key");
  assert.equal(tipPaid(withBalances([payer, tipA], [5_000_000, "0"], [4_000_000, "1000"])), null, "a balance that is not a number");
  assert.equal(tipPaid(withBalances([payer, tipA], [5_000_000, 0], [4_000_000, 1.5])), null);

  // parsePumpTransaction carries the three facts of the transaction beside its events
  const mint = pk();
  const tx = withBalances([PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, tipA], [9_000_000, 1, 100], [8_000_000, 1, 25_100]) as ScanTransaction & { meta: { innerInstructions: unknown } };
  (tx.meta as unknown as { innerInstructions: unknown }).innerInstructions = [{ index: 0, instructions: [createIx(mint), buyIx(mint, payer, 5)] }];
  const read = parsePumpTransaction({ ...tx, txIndex: 41 }, "sigT");
  assert.deepEqual([read.txIndex, read.feePayer?.toBase58(), read.tip], [41, PUMP_PROGRAM_ID.toBase58(), 25_000n], "the fee payer is the first account key");
  assert.deepEqual([read.creations[0]!.txIndex, read.creations[0]!.eventIndex, read.trades.length], [41, 0, 1]);
  assert.ok(!("txIndex" in read.trades[0]!) && !("tip" in read.trades[0]!), "a trade row stays what parseTradeEvents builds");
  // the position is the caller's to give: not given, or not a whole number from 0, it is null and never 0
  for (const bad of [undefined, null, -1, 2.5, Number.NaN]) {
    const r = parsePumpTransaction({ ...tx, txIndex: bad as never }, "sigT");
    assert.deepEqual([r.txIndex, r.creations[0]!.txIndex], [null, null]);
  }
  assert.equal(parsePumpTransaction({ ...tx, txIndex: 0 }, "sigT").txIndex, 0, "position 0 is a position");
  // a failed transaction keeps the position it was given and measures nothing else; none has nothing
  const failed = parsePumpTransaction({ ...withBalances([payer, tipA], [5, 0], [4, 1], { err: "x" }), txIndex: 3 }, "sigF");
  assert.deepEqual([failed.txIndex, failed.feePayer, failed.tip], [3, null, null]);
  const none = parsePumpTransaction(null, "sigN");
  assert.deepEqual([none.txIndex, none.feePayer, none.tip], [null, null, null]);
});

test("topBuyers: largest by coins bought, ties by address, never a wallet that bought nothing", () => {
  assert.deepEqual(topBuyers([]), []);
  const rows = [
    { wallet: "wC", tokensBought: 50n },
    { wallet: "wB", tokensBought: "90000000000000000000" }, // past 2^64 and as a string: compared as an integer, never a float
    { wallet: "wE", tokensBought: 0n },
    { wallet: "wA", tokensBought: 50n },
    { wallet: "wD", tokensBought: "90000000000000000001" },
  ];
  assert.deepEqual(topBuyers(rows).map((r) => r.wallet), ["wD", "wB", "wA", "wC"]);
  assert.deepEqual(topBuyers(rows, 3).map((r) => r.wallet), ["wD", "wB", "wA"], "the tie at the cut goes to the lower address");
  assert.deepEqual(topBuyers(rows, 0), []);
  assert.equal(topBuyers(rows)[1], rows[1], "the caller's own rows come back");
  const many = Array.from({ length: 150 }, (_, i) => ({ wallet: `w${String(i).padStart(3, "0")}`, tokensBought: BigInt(1 + (i % 7)) }));
  const top = topBuyers(many);
  assert.equal(top.length, 100, "100 unless asked otherwise");
  for (let i = 1; i < top.length; i++) {
    const [a, b] = [top[i - 1]!, top[i]!];
    assert.ok(a.tokensBought > b.tokensBought || (a.tokensBought === b.tokensBought && a.wallet < b.wallet));
  }
});

test("launchFigures: the creation slot, every group that shares a first-buy transaction, and the slots after it", () => {
  assert.deepEqual(launchFigures([]), { launchSlot: [], sameTransaction: [], snipers: [] });
  assert.equal(LAUNCH_SLOT_SPAN, 1);
  assert.equal(SNIPER_DISPLAY_SLOTS, 10);
  const w = (wallet: string, firstBuySlotOffset: number | null, firstBuySignature: string | null) => ({ wallet, firstBuySlotOffset, firstBuySignature });
  const rows = [
    w("w09", 0, "sigB"),
    w("w02", 0, "sigA"),
    w("w05", 0, "sigB"),
    w("w01", 0, "sigA"),
    w("w03", 0, "sigA"),
    w("w04", 0, "sigAlone"),
    w("w08", 0, "sigC"),
    w("w07", 0, "sigC"),
    w("w06", 0, null), // a first buy with no signature is in the slot and in no group
    w("w20", 9, "s"), // the last slot of the window
    w("w21", 1, "s"), // the first slot after the creation slot
    w("w19", 1, "s"),
    w("w22", 10, "s"), // past the window
    w("w23", null, null), // never bought, or the creation slot is not known
    w("w24", -1, "s"), // before the creation slot that was read: in no list
  ];
  const f = launchFigures(rows);
  assert.deepEqual(f.launchSlot.map((r) => r.wallet), ["w01", "w02", "w03", "w04", "w05", "w06", "w07", "w08", "w09"]);
  assert.deepEqual(f.sameTransaction.map((g) => [g.signature, g.wallets.map((r) => r.wallet)]), [
    ["sigA", ["w01", "w02", "w03"]],
    ["sigB", ["w05", "w09"]],
    ["sigC", ["w07", "w08"]],
  ], "all groups of two or more, largest first, ties by signature");
  assert.deepEqual(f.snipers.map((r) => r.wallet), ["w19", "w21", "w20"]);
  assert.equal(f.launchSlot[0], rows[3], "the caller's own rows come back");

  // one wallet alone in each transaction: no group
  assert.deepEqual(launchFigures([w("a", 0, "s1"), w("b", 0, "s2")]).sameTransaction, []);
  // an excluded owner is in no list, and a group it leaves with one wallet is no group
  const ex = launchFigures(rows, new Set(["w05", "w21"]));
  assert.deepEqual(ex.sameTransaction.map((g) => g.signature), ["sigA", "sigC"]);
  assert.deepEqual(ex.snipers.map((r) => r.wallet), ["w19", "w20"]);
  assert.ok(!ex.launchSlot.some((r) => r.wallet === "w05"));
});

test("holdersTop: owners above zero, the largest first, ties by address", () => {
  assert.deepEqual(holdersTop([]), { holders: 0, top: [] });
  assert.deepEqual(holdersTop(new Map(), new Set()), { holders: 0, top: [] });
  const balances = new Map<string, bigint | string>([
    ["wC", 50n],
    ["wA", 50n],
    ["curve", 900n],
    ["wZero", 0n],
    ["wB", "70"],
    ["wD", 1n],
  ]);
  const out = holdersTop(balances, ["curve"]);
  assert.equal(out.holders, 4, "the curve and an empty wallet are not holders");
  assert.deepEqual(out.top, [
    { wallet: "wB", tokens: 70n },
    { wallet: "wA", tokens: 50n },
    { wallet: "wC", tokens: 50n },
    { wallet: "wD", tokens: 1n },
  ]);
  const cut = holdersTop(balances, new Set(["curve"]), 2);
  assert.deepEqual([cut.holders, cut.top.map((t) => t.wallet)], [4, ["wB", "wA"]], "the count is of all holders, the list is cut");
  // an owner listed once per token account is added up
  assert.deepEqual(holdersTop([["wA", 3n], ["wB", 4n], ["wA", 2n]]), { holders: 2, top: [{ wallet: "wA", tokens: 5n }, { wallet: "wB", tokens: 4n }] });
  const many = holdersTop(Array.from({ length: 130 }, (_, i) => [`w${String(i).padStart(3, "0")}`, 5n] as const));
  assert.deepEqual([many.holders, many.top.length, many.top[0]!.wallet, many.top[99]!.wallet], [130, 100, "w000", "w099"]);
});

test("scanExcludedOwners: the curve, the pool and its authorities, the burn addresses", () => {
  const mint = pk();
  const pool = canonicalPoolPda(mint, WSOL_MINT);
  const owners = scanExcludedOwners(mint);
  assert.deepEqual(new Set(owners), new Set([bondingCurvePda(mint).toBase58(), pumpPoolAuthorityPda(mint).toBase58(), pool.toBase58(), boostVaultAuthorityPda(pool).toBase58(), ...BURN_ADDRESSES]));
  assert.equal(owners.length, 4 + BURN_ADDRESSES.length);
  assert.deepEqual(owners, [...owners].sort(), "sorted, so two reads compare equal");
  assert.deepEqual(scanExcludedOwners(mint.toBase58(), pool.toBase58()), owners, "addresses as text give the same list");
  // a coin with another quote mint: its own pool, not the wrapped SOL one
  const usdcPool = canonicalPoolPda(mint, USDC_MINT);
  const usdc = scanExcludedOwners(mint, usdcPool);
  assert.ok(usdc.includes(usdcPool.toBase58()) && usdc.includes(boostVaultAuthorityPda(usdcPool).toBase58()) && !usdc.includes(pool.toBase58()));
  // the list plugs into the holders figure
  assert.deepEqual(holdersTop([[bondingCurvePda(mint).toBase58(), 900n], [BURN_ADDRESSES[0]!, 5n], ["wA", 1n]], owners), { holders: 1, top: [{ wallet: "wA", tokens: 1n }] });
});
