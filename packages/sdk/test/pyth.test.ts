// Pyth's SOL/USD price (src/pyth.ts) against two real reads of the sponsored
// mainnet-beta accounts (test/fixtures/pyth-sol-usd.json). Nothing here reads
// a node: the bytes are the fixture's, and every refused buffer is made from
// them here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import {
  PRICE_UPDATE_V2_DISCRIMINATOR,
  PRICE_UPDATE_V2_SIZE,
  PYTH_MAX_CONF_BPS,
  PYTH_PRICE_MAX_AGE_SECS,
  PYTH_REFUSALS,
  PYTH_SOL_USD_ACCOUNTS,
  PYTH_SOL_USD_FEED_ID,
  decodePriceUpdate,
  isPythRefusal,
  pickNewest,
  type PythPrice,
  type PythRefusal,
} from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
interface FixtureAccount { address: string; owner: string; lamports: number; space: number; executable: boolean; data: string }
const fixture = JSON.parse(fs.readFileSync(path.join(here, "fixtures/pyth-sol-usd.json"), "utf8")) as { reads: { method: string; contextSlot: number; accounts: FixtureAccount[] }[] };
const [read1, read2] = fixture.reads as [(typeof fixture.reads)[0], (typeof fixture.reads)[0]];
const bytes = (a: FixtureAccount) => new Uint8Array(Buffer.from(a.data, "base64"));
const [PRIMARY, COMPATIBLE] = PYTH_SOL_USD_ACCOUNTS as [(typeof PYTH_SOL_USD_ACCOUNTS)[0], (typeof PYTH_SOL_USD_ACCOUNTS)[0]];
const expectedOf = (a: FixtureAccount) => {
  const entry = PYTH_SOL_USD_ACCOUNTS.find((e) => e.account === a.address);
  assert.ok(entry, `${a.address} is one of the two accounts`);
  return { owner: entry.owner, feedId: PYTH_SOL_USD_FEED_ID };
};
const decode = (a: FixtureAccount) => decodePriceUpdate(bytes(a), a.owner, expectedOf(a));
/** The primary account's bytes of the first read, changed by `edit`. */
const edited = (edit: (d: Uint8Array, v: DataView) => void): Uint8Array => {
  const d = bytes(read1.accounts[0]!);
  edit(d, new DataView(d.buffer, d.byteOffset, d.byteLength));
  return d;
};
const primary = { owner: PRIMARY.owner, feedId: PYTH_SOL_USD_FEED_ID };

test("both live reads decode to the integers Pyth stored in them", () => {
  assert.equal(read1.contextSlot, 479069004);
  assert.deepEqual(decode(read1.accounts[0]!), { price: 5900000100n, conf: 1770800n, expo: -8, publishTime: 1796749362n, postedSlot: 479068872n } satisfies PythPrice);
  assert.equal(new Date(Number(1796749362n) * 1000).toISOString(), "2026-12-08T17:02:42.000Z", "the first read's publish time");
  assert.equal(read2.contextSlot, 479069087);
  assert.deepEqual(decode(read2.accounts[0]!), { price: 5897137740n, conf: 2002670n, expo: -8, publishTime: 1796749392n, postedSlot: 479069011n });
  assert.deepEqual(decode(read2.accounts[1]!), { price: 5893878076n, conf: 1891024n, expo: -8, publishTime: 1796749405n, postedSlot: 479069067n });
  // the same integers read straight off the bytes with Node's own readers, at the offsets of the layout
  for (const a of [...read1.accounts, ...read2.accounts]) {
    const d = Buffer.from(a.data, "base64");
    const r = decode(a) as PythPrice;
    assert.deepEqual([r.price, r.conf, r.expo, r.publishTime, r.postedSlot], [d.readBigInt64LE(73), d.readBigUInt64LE(81), d.readInt32LE(89), d.readBigInt64LE(93), d.readBigUInt64LE(125)]);
    assert.equal(d[133], 0, "the last byte of a Full update is spare");
  }
});

test("the constants are the ones in the captured accounts", () => {
  const all = [...read1.accounts, ...read2.accounts];
  for (const a of all) {
    const d = bytes(a);
    assert.equal(d.length, PRICE_UPDATE_V2_SIZE);
    assert.equal(a.space, PRICE_UPDATE_V2_SIZE);
    assert.deepEqual([...d.subarray(0, 8)], [...PRICE_UPDATE_V2_DISCRIMINATOR]);
    assert.equal(Buffer.from(d.subarray(41, 73)).toString("hex"), PYTH_SOL_USD_FEED_ID);
    assert.equal(d[40], 1, "Full");
    // the write authority of a sponsored feed account is the account itself: it says which account the bytes are
    assert.equal(new PublicKey(d.subarray(8, 40)).toBase58(), a.address);
  }
  assert.deepEqual([...PRICE_UPDATE_V2_DISCRIMINATOR], [...createHash("sha256").update("account:PriceUpdateV2").digest().subarray(0, 8)], "Anchor's account discriminator");
  assert.deepEqual(read2.accounts.map((a) => [a.address, a.owner]), PYTH_SOL_USD_ACCOUNTS.map((e) => [e.account, e.owner]), "the order of the list is the order of the read");
  for (const e of PYTH_SOL_USD_ACCOUNTS) for (const k of [e.account, e.owner]) assert.equal(new PublicKey(k).toBase58(), k, "a 32-byte address written the one way");
  assert.match(PYTH_SOL_USD_FEED_ID, /^[0-9a-f]{64}$/);
  // the legacy account Pyth stopped updating in November 2024, and its owner, are nowhere in the list
  const legacy = ["H6ARHf6YXhGYeQfUzQNGk6rDNnLBQKrenN712K4AQJEG", "FsJ3A3u2vn5cTVofAjvy6y5kwABJAqYWpe4975bi2epH"];
  for (const e of PYTH_SOL_USD_ACCOUNTS) assert.ok(!legacy.includes(e.account) && !legacy.includes(e.owner));
  assert.equal(PYTH_MAX_CONF_BPS, 200, "conf up to 2% of the price");
  assert.equal(PYTH_PRICE_MAX_AGE_SECS, 300, "the site's display rule");
  assert.ok(Object.isFrozen(PYTH_SOL_USD_ACCOUNTS) && PYTH_SOL_USD_ACCOUNTS.every((e) => Object.isFrozen(e)) && Object.isFrozen(PRICE_UPDATE_V2_DISCRIMINATOR));
});

test("pickNewest keeps the read with the newest publish time, the first on a tie, and leaves refusals out", () => {
  const reads = read2.accounts.map((a) => {
    const r = decode(a);
    return isPythRefusal(r) ? r : { ...r, account: a.address };
  });
  // in the second read the Core Compatible account was 13 seconds newer
  assert.deepEqual(pickNewest(reads), { price: 5893878076n, conf: 1891024n, expo: -8, publishTime: 1796749405n, postedSlot: 479069067n, account: COMPATIBLE.account });
  const first = { ...(decode(read1.accounts[0]!) as PythPrice), account: "first" };
  const second = { ...(decode(read2.accounts[0]!) as PythPrice), account: "second" };
  assert.equal(pickNewest([second, first])?.account, "second");
  assert.equal(pickNewest([first, { ...first, account: "tie" }])?.account, "first", "a tie keeps the one given first");
  const refused: PythRefusal = { refused: "wrong-owner" };
  assert.equal(pickNewest([refused, null, undefined, first, refused])?.account, "first");
  assert.equal(pickNewest([refused, null, undefined]), null, "nothing taken: no new price");
  assert.equal(pickNewest([]), null);
});

test("refused: an owner that is not the expected receiver", () => {
  const d = bytes(read1.accounts[0]!);
  assert.deepEqual(decodePriceUpdate(d, COMPATIBLE.owner, primary), { refused: "wrong-owner" });
  assert.deepEqual(decodePriceUpdate(d, "FsJ3A3u2vn5cTVofAjvy6y5kwABJAqYWpe4975bi2epH", primary), { refused: "wrong-owner" }, "the legacy program's account");
  assert.deepEqual(decodePriceUpdate(d, "11111111111111111111111111111111", primary), { refused: "wrong-owner" });
  // the Core Compatible account checked against the primary's owner is refused too: each account has its own receiver
  const c = read2.accounts[1]!;
  assert.deepEqual(decodePriceUpdate(bytes(c), c.owner, primary), { refused: "wrong-owner" });
});

test("refused: data that is not 134 bytes, a short buffer first", () => {
  const d = bytes(read1.accounts[0]!);
  for (const wrong of [d.subarray(0, 133), d.subarray(0, 125), new Uint8Array(0), Uint8Array.from([...d, 0])]) {
    assert.deepEqual(decodePriceUpdate(wrong, PRIMARY.owner, primary), { refused: "wrong-length" }, `${wrong.length} bytes`);
  }
});

test("refused: another account type (a wrong discriminator)", () => {
  for (const i of [0, 7]) assert.deepEqual(decodePriceUpdate(edited((d) => { d[i] ^= 0xff; }), PRIMARY.owner, primary), { refused: "wrong-discriminator" });
});

test("refused: a Partial verification level, which moves every later field by one byte", () => {
  // a real Partial account: tag 0, the number of signatures, then the same message one byte later
  const full = bytes(read1.accounts[0]!);
  const partial = new Uint8Array(PRICE_UPDATE_V2_SIZE);
  partial.set(full.subarray(0, 40), 0);
  partial[40] = 0;
  partial[41] = 5;
  partial.set(full.subarray(41, 133), 42);
  assert.equal(partial.length, full.length, "both are 134 bytes: only byte 40 tells them apart");
  assert.deepEqual(decodePriceUpdate(partial, PRIMARY.owner, primary), { refused: "not-full" });
  assert.deepEqual(decodePriceUpdate(edited((d) => { d[40] = 0; }), PRIMARY.owner, primary), { refused: "not-full" }, "byte 40 = 0 alone");
  assert.deepEqual(decodePriceUpdate(edited((d) => { d[40] = 2; }), PRIMARY.owner, primary), { refused: "not-full" }, "a level that does not exist");
});

test("refused: another feed", () => {
  assert.deepEqual(decodePriceUpdate(edited((d) => { d[41] ^= 1; }), PRIMARY.owner, primary), { refused: "wrong-feed" });
  assert.deepEqual(decodePriceUpdate(edited((d) => { d[72] ^= 1; }), PRIMARY.owner, primary), { refused: "wrong-feed" });
  // the right bytes against another expected feed id (a made-up one)
  assert.deepEqual(decodePriceUpdate(bytes(read1.accounts[0]!), PRIMARY.owner, { owner: PRIMARY.owner, feedId: "ab".repeat(32) }), { refused: "wrong-feed" });
});

test("refused: conf above 2% of the price; exactly 2% is taken", () => {
  const price = 5900000100n;
  const at2 = (price * 200n) / 10_000n; // 118000002
  assert.equal(at2 * 10_000n, price * 200n, "this price has an exact 2%");
  const taken = decodePriceUpdate(edited((_, v) => v.setBigUint64(81, at2, true)), PRIMARY.owner, primary);
  assert.deepEqual(taken, { price, conf: at2, expo: -8, publishTime: 1796749362n, postedSlot: 479068872n });
  assert.deepEqual(decodePriceUpdate(edited((_, v) => v.setBigUint64(81, at2 + 1n, true)), PRIMARY.owner, primary), { refused: "conf-too-wide" });
  assert.deepEqual(decodePriceUpdate(edited((_, v) => v.setBigUint64(81, 18_446_744_073_709_551_615n, true)), PRIMARY.owner, primary), { refused: "conf-too-wide" }, "a full u64");
});

test("refused: a price that is not above 0", () => {
  for (const p of [0n, -1n, -9_223_372_036_854_775_808n]) {
    assert.deepEqual(decodePriceUpdate(edited((_, v) => v.setBigInt64(73, p, true)), PRIMARY.owner, primary), { refused: "price-not-above-zero" }, `price ${p}`);
  }
  // with conf 0 too: the price check comes first, so the reason is the price
  assert.deepEqual(decodePriceUpdate(edited((_, v) => { v.setBigInt64(73, 0n, true); v.setBigUint64(81, 0n, true); }), PRIMARY.owner, primary), { refused: "price-not-above-zero" });
  // the largest i64 is a price, read exactly
  const top = decodePriceUpdate(edited((_, v) => v.setBigInt64(73, 9_223_372_036_854_775_807n, true)), PRIMARY.owner, primary) as PythPrice;
  assert.equal(top.price, 9_223_372_036_854_775_807n);
});

test("the checks run in a fixed order, and a refusal carries the reason only", () => {
  // wrong owner and short: the owner is named
  assert.deepEqual(decodePriceUpdate(new Uint8Array(3), "x", primary), { refused: "wrong-owner" });
  // wrong discriminator and Partial: the discriminator is named
  assert.deepEqual(decodePriceUpdate(edited((d) => { d[0] = 0; d[40] = 0; }), PRIMARY.owner, primary), { refused: "wrong-discriminator" });
  // Partial and another feed: Partial is named
  assert.deepEqual(decodePriceUpdate(edited((d) => { d[40] = 0; d[50] ^= 1; }), PRIMARY.owner, primary), { refused: "not-full" });
  assert.deepEqual([...PYTH_REFUSALS], ["wrong-owner", "wrong-length", "wrong-discriminator", "not-full", "wrong-feed", "price-not-above-zero", "conf-too-wide"]);
  assert.equal(isPythRefusal({ refused: "wrong-feed" }), true);
  assert.equal(isPythRefusal(decode(read1.accounts[0]!)), false);
  assert.equal(isPythRefusal(null), false);
  assert.equal(isPythRefusal(undefined), false);
});

test("the bytes may be any view: a Buffer, a slice at an offset, a plain Uint8Array", () => {
  const a = read1.accounts[0]!;
  const want = decode(a);
  const padded = new Uint8Array(200);
  padded.set(bytes(a), 33);
  assert.deepEqual(decodePriceUpdate(padded.subarray(33, 33 + 134), a.owner, primary), want, "a view that starts at byte 33 of its buffer");
  assert.deepEqual(decodePriceUpdate(Buffer.from(a.data, "base64"), a.owner, primary), want);
  // the feed id may be given with a prefix or in upper case; anything that is not 64 hex digits is the caller's mistake
  assert.deepEqual(decodePriceUpdate(bytes(a), a.owner, { owner: PRIMARY.owner, feedId: `0x${PYTH_SOL_USD_FEED_ID.toUpperCase()}` }), want);
  for (const bad of ["", "ef0d", `${PYTH_SOL_USD_FEED_ID}00`, `zz${PYTH_SOL_USD_FEED_ID.slice(2)}`]) {
    assert.throws(() => decodePriceUpdate(bytes(a), a.owner, { owner: PRIMARY.owner, feedId: bad }), TypeError);
  }
});

test("pyth.ts is pure, names no endpoint, and keeps every figure an integer", () => {
  const code = fs.readFileSync(path.resolve(here, "../src/pyth.ts"), "utf8");
  const statements = code.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const banned of [/\bfetch\s*\(/, /XMLHttpRequest/, /node:/, /process\.env/, /https?:\/\//, /Date\.now|new Date/, /Math\.random/, /parseFloat|Math\.pow|\*\*/, /\bBuffer\b/]) {
    assert.equal(banned.test(statements), false, `pyth.ts must not hold ${banned}`);
  }
  assert.ok(!/H6ARHf6Y|FsJ3A3u2/.test(code), "the legacy account is not named, not even in a comment");
  const dashes = [0x2013, 0x2014].map((n) => String.fromCharCode(n));
  assert.ok(!dashes.some((d) => code.includes(d)), "no em or en dash");
});
