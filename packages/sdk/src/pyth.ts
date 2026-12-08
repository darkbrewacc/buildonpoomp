// Pyth's SOL/USD price on Solana, read from the raw bytes of its sponsored
// price feed accounts (docs/SCANNER.md): what lets the coin scanner print a
// market cap in US dollars.
//
// Pure: no network, no clock. The keeper reads the accounts with one
// getMultipleAccounts call through the scanner's own node and hands the bytes
// here. Nothing here makes a request, and Pyth's HTTP service is never used.
//
// The accounts are Pyth's sponsored push feeds of the SOL/USD feed, shard 0,
// one per receiver program. Pyth posts to both on mainnet on a 60 second
// heartbeat or a 0.5% move, as a best effort. Each holds one PriceUpdateV2,
// Borsh encoded, little endian, 134 bytes:
//
//   0..8      discriminator: the first 8 bytes of sha256("account:PriceUpdateV2")
//   8..40     write authority (for these accounts, the account itself)
//   40        verification level: 1 = Full. 0 = Partial, which is followed by
//             one more byte and moves every later field by one: refused here
//   41..73    feed id
//   73..81    price, i64
//   81..89    conf, u64
//   89..93    exponent, i32
//   93..101   publish time, i64, unix seconds
//   101..125  previous publish time, EMA price and EMA conf (not read)
//   125..133  posted slot, u64
//
// Every figure stays the integer Pyth stores: price and conf are in units of
// 10^exponent US dollars. Never a float: turning the price into a JavaScript
// number and scaling it is already off in the last digits.

/** Pyth's SOL/USD feed id (Pyth Core): 32 bytes as 64 lower case hex digits, no prefix. Its exponent is -8. */
export const PYTH_SOL_USD_FEED_ID = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

/** One price feed account and the program that must own it. */
export interface PythPriceAccount {
  /** The account's address. */
  readonly account: string;
  /** The Pyth receiver program that owns it. An account owned by any other program is not Pyth's price. */
  readonly owner: string;
}

/**
 * The two sponsored SOL/USD accounts (shard 0) on Solana: first the one of
 * Pyth's receiver, then the one of its "Core Compatible" receiver. Both get
 * Pyth's sponsored updates on mainnet, and each has the same address on
 * every network. Not the legacy price account Pyth stopped updating in
 * November 2024: its owner is neither receiver, so its bytes are refused.
 */
export const PYTH_SOL_USD_ACCOUNTS: readonly PythPriceAccount[] = Object.freeze([
  Object.freeze({ account: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", owner: "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ" }),
  Object.freeze({ account: "7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE", owner: "rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp" }),
]);

/** Bytes of a PriceUpdateV2 account, Full or Partial. */
export const PRICE_UPDATE_V2_SIZE = 134;
/** The first 8 bytes of every PriceUpdateV2 account. */
export const PRICE_UPDATE_V2_DISCRIMINATOR: readonly number[] = Object.freeze([34, 241, 35, 99, 157, 126, 244, 205]);
/** The widest confidence interval taken: conf up to 2% of the price, in basis points (Pyth's own example threshold). A wider one is refused. */
export const PYTH_MAX_CONF_BPS = 200;
/**
 * The site prints a US dollar figure only from a price whose publish time is
 * at most this many seconds before the site's read (Pyth: 300 seconds or more
 * is reasonable for display). Older, and the site prints the figure in SOL.
 */
export const PYTH_PRICE_MAX_AGE_SECS = 300;

const VERIFICATION_AT = 40;
const FULL = 1;
const FEED_AT = 41;
const PRICE_AT = 73;
const CONF_AT = 81;
const EXPO_AT = 89;
const PUBLISH_TIME_AT = 93;
const POSTED_SLOT_AT = 125;

/** A price as Pyth stored it: every figure an integer. */
export interface PythPrice {
  /** US dollars per SOL in units of 10^`expo`; always above 0. */
  price: bigint;
  /** Pyth's confidence interval in the same units; at most `PYTH_MAX_CONF_BPS` of `price`. */
  conf: bigint;
  /** The exponent of `price` and `conf` (SOL/USD: -8). */
  expo: number;
  /** When Pyth priced it, unix seconds. */
  publishTime: bigint;
  /** The slot the update was posted to the account in. */
  postedSlot: bigint;
}

/** Why a read is not taken, in the order the checks run. */
export const PYTH_REFUSALS = ["wrong-owner", "wrong-length", "wrong-discriminator", "not-full", "wrong-feed", "price-not-above-zero", "conf-too-wide"] as const;
export type PythRefusalReason = (typeof PYTH_REFUSALS)[number];
/** A read that is not taken, and why. It never carries a figure of the read. */
export interface PythRefusal {
  refused: PythRefusalReason;
}

const refuse = (refused: PythRefusalReason): PythRefusal => ({ refused });
const isRefusal = (r: object): r is PythRefusal => "refused" in r;

/** True when `r` is a refusal (and not a price, null or undefined). */
export function isPythRefusal(r: PythPrice | PythRefusal | null | undefined): r is PythRefusal {
  return r !== null && r !== undefined && isRefusal(r);
}

/** The 32 bytes of a feed id given as 64 hex digits (an "0x" prefix and upper case are fine). Throws on anything else: that is the caller's mistake, not a read to refuse. */
function feedIdBytes(feedId: string): Uint8Array {
  const hex = feedId.startsWith("0x") || feedId.startsWith("0X") ? feedId.slice(2) : feedId;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new TypeError("the expected feed id must be 64 hex digits");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Pure: one price feed account's bytes as Pyth's price, or why they are not
 * taken. `owner` is the program that owns the account, as the node answered
 * it (base58); `expected` is the owner and feed id the account must have (an
 * entry of `PYTH_SOL_USD_ACCOUNTS` and `PYTH_SOL_USD_FEED_ID`).
 *
 * Taken only when every check passes, in this order: the owner is the
 * expected one, the data is 134 bytes, it starts with the PriceUpdateV2
 * discriminator, its verification level is Full (byte 40 is 1), its feed id
 * is the expected one, the price is above 0, and conf is at most 2% of the
 * price. Then price, conf, exponent, publish time and posted slot are read as
 * the integers they are.
 *
 * Age is not judged here: the caller keeps the newest read (`pickNewest`), and
 * the site decides whether it is recent enough to print
 * (`PYTH_PRICE_MAX_AGE_SECS`).
 */
export function decodePriceUpdate(data: Uint8Array, owner: string, expected: { owner: string; feedId: string }): PythPrice | PythRefusal {
  const feed = feedIdBytes(expected.feedId);
  if (owner !== expected.owner) return refuse("wrong-owner");
  if (data.length !== PRICE_UPDATE_V2_SIZE) return refuse("wrong-length");
  for (let i = 0; i < PRICE_UPDATE_V2_DISCRIMINATOR.length; i++) if (data[i] !== PRICE_UPDATE_V2_DISCRIMINATOR[i]) return refuse("wrong-discriminator");
  if (data[VERIFICATION_AT] !== FULL) return refuse("not-full");
  for (let i = 0; i < feed.length; i++) if (data[FEED_AT + i] !== feed[i]) return refuse("wrong-feed");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const price = view.getBigInt64(PRICE_AT, true);
  const conf = view.getBigUint64(CONF_AT, true);
  if (price <= 0n) return refuse("price-not-above-zero");
  if (conf * 10_000n > price * BigInt(PYTH_MAX_CONF_BPS)) return refuse("conf-too-wide");
  return {
    price,
    conf,
    expo: view.getInt32(EXPO_AT, true),
    publishTime: view.getBigInt64(PUBLISH_TIME_AT, true),
    postedSlot: view.getBigUint64(POSTED_SLOT_AT, true),
  };
}

/**
 * Pure: of several reads, the one taken with the newest publish time; on a
 * tie, the one given first. Refusals and missing reads (null, undefined) are
 * left out. null when none was taken: then there is no new price, and
 * nothing new is stored.
 *
 * The reads may carry more than a `PythPrice` (the account they came from,
 * for one), and the one picked is returned as it was given.
 */
export function pickNewest<T extends { publishTime: bigint }>(reads: Iterable<T | PythRefusal | null | undefined>): T | null {
  let best: T | null = null;
  for (const r of reads) {
    if (r === null || r === undefined || isRefusal(r)) continue;
    if (best === null || r.publishTime > best.publishTime) best = r;
  }
  return best;
}
