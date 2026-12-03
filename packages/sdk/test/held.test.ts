// F7: claim keys and claim links. The properties this file exists to hold on
// to are that a claim key is RANDOM (never derived from a wallet signature,
// review issue S9), that the secret lives only in the URL fragment, so it
// never reaches a server, and that only the key's hash goes on chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { utils } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as sdk from "../src/index.js";

const SITE = "example.test";
const bs58 = utils.bytes.bs58;

test("newClaimKey: a fresh random key every time, and nothing derived from a wallet", () => {
  const keys = Array.from({ length: 64 }, () => sdk.newClaimKey());
  const seen = new Set(keys.map((k) => k.publicKey.toBase58()));
  assert.equal(seen.size, keys.length, "every claim key is distinct");
  assert.equal(new Set(keys.map((k) => sdk.claimSecret(k))).size, keys.length, "so is every secret");
  for (const k of keys) {
    assert.equal(k.secretKey.length, 64);
    assert.notEqual(k.publicKey.toBase58(), PublicKey.default.toBase58());
  }
  // S9: the same inputs twice must NOT give the same key. A derived key would.
  assert.notEqual(sdk.claimSecret(sdk.newClaimKey()), sdk.claimSecret(sdk.newClaimKey()));
  // the seed really is 32 bytes of the key, so the link carries the whole key
  const one = sdk.newClaimKey();
  assert.equal(sdk.claimKeyFromSecret(sdk.claimSecret(one)).publicKey.toBase58(), one.publicKey.toBase58());
});

test("claimSecret / claimKeyFromSecret: a round trip, and nothing else is a secret", () => {
  const k = sdk.newClaimKey();
  const secret = sdk.claimSecret(k);
  const back = sdk.claimKeyFromSecret(secret);
  assert.deepEqual(Array.from(back.secretKey), Array.from(k.secretKey));
  assert.equal(sdk.claimKeyFromSecret(` ${secret}\n`).publicKey.toBase58(), k.publicKey.toBase58(), "surrounding space is trimmed");
  assert.throws(() => sdk.claimKeyFromSecret("not base58 0OIl"), /not base58/);
  assert.throws(() => sdk.claimKeyFromSecret(""), /expected 32/);
  // a 64-byte secret key in base58 (what some wallets export) is not a claim secret
  const long = sdk.claimSecret(k) + sdk.claimSecret(k);
  assert.throws(() => sdk.claimKeyFromSecret(long), /expected 32/);
});

test("claimLink and parseClaimFragment round trip for every slot", () => {
  const mint = Keypair.generate().publicKey;
  for (let slot = 0; slot < sdk.MAX_TEAM; slot++) {
    const key = sdk.newClaimKey();
    const secret = sdk.claimSecret(key);
    const link = sdk.claimLink(SITE, mint, slot, key);
    assert.equal(link, `${SITE}/coins/${mint.toBase58()}#claim-${slot}-${secret}`);
    // the secret is in the fragment and nowhere else: a server sees only the path
    const [path, fragment] = link.split("#");
    assert.ok(!path!.includes(secret), "the secret is never in the part a server receives");
    const parsed = sdk.parseClaimFragment(fragment!);
    assert.deepEqual(parsed, { slot, secret });
    assert.equal(sdk.claimKeyFromSecret(parsed!.secret).publicKey.toBase58(), key.publicKey.toBase58());
    // the whole link, with or without the hash, reads the same
    assert.deepEqual(sdk.parseClaimFragment(link), { slot, secret });
    assert.deepEqual(sdk.parseClaimFragment(`#${fragment}`), { slot, secret });
  }
  // a secret as text works as well as the keypair, and a trailing slash on the site is dropped
  const key = sdk.newClaimKey();
  assert.equal(sdk.claimLink(`${SITE}/`, mint, 3, sdk.claimSecret(key)), sdk.claimLink(SITE, mint, 3, key));
  assert.equal(sdk.claimLink(SITE, mint.toBase58(), 3, key), sdk.claimLink(SITE, mint, 3, key));
});

test("claimLink refuses a slot or a secret that is not one", () => {
  const mint = Keypair.generate().publicKey;
  const key = sdk.newClaimKey();
  for (const slot of [-1, 8, 1.5, Number.NaN]) assert.throws(() => sdk.claimLink(SITE, mint, slot, key), /held team slot/, `slot ${slot}`);
  assert.throws(() => sdk.claimLink(SITE, mint, 0, "nope"), /expected 32/);
});

test("parseClaimFragment: anything that is not a claim link is null", () => {
  const secret = sdk.claimSecret(sdk.newClaimKey());
  // one byte short of a seed and one byte over, made from fixed bytes so each reads back at exactly that length on
  // every run; at 41 and 44 characters both fit the pattern, so the byte count is what refuses them (a character
  // added to a random secret does not always read back one byte longer: see the next test)
  const short = bs58.encode(Uint8Array.from({ length: 31 }, (_, i) => i + 1));
  const over = bs58.encode(Uint8Array.from({ length: 33 }, (_, i) => i + 1));
  assert.deepEqual([bs58.decode(short).length, bs58.decode(over).length], [31, 33]);
  const no = [
    "",
    "#",
    "trade",
    "#trade",
    "claim",
    `claim-${secret}`, // no slot
    `claim--${secret}`,
    `claim-0-`,
    "claim-0-notbase58-0OIl",
    `claim-8-${secret}`, // slot 8 does not exist
    `claim-99-${secret}`,
    `claim-0-${short}`, // 31 bytes once decoded
    `claim-0-${over}`, // 33 bytes once decoded
    `CLAIM-0-${secret}`,
    `claim-0-${secret} `.replace(" ", "-extra"),
    `claimed-0-${secret}`,
  ];
  for (const h of no) assert.equal(sdk.parseClaimFragment(h), null, JSON.stringify(h));
  // a slot with a leading zero is still that slot: the link is generated, not typed
  assert.deepEqual(sdk.parseClaimFragment(`claim-00-${secret}`), { slot: 0, secret });
});

test("parseClaimFragment reads the text only: a mistyped secret that still reads as 32 bytes parses, and the share's hash refuses its key", () => {
  // A character added to a secret multiplies its number by 58, so the result can still read as 32 bytes: it does for
  // about 1 random secret in 75. The seed 01 00 ... 00 is one of them.
  const key = Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 1 : 0)));
  const parsed = sdk.parseClaimFragment(`claim-0-${sdk.claimSecret(key)}x`);
  assert.ok(parsed, "the parser takes it for a link");
  const other = sdk.claimKeyFromSecret(parsed.secret).publicKey;
  assert.ok(!other.equals(key.publicKey), "to another key");
  assert.ok(!sdk.claimKeyMatches(sdk.claimKeyHash(key.publicKey), other), "which the share's hash does not match");
});

test("claimKeyHash: keccak256 of the tag and the key, the same vector the program's unit test holds", () => {
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  // programs/vault/src/h_held.rs, claim_key_hash_matches_the_sdk_vector
  assert.equal(sdk.HELD_CLAIM_KEY_TAG, "bop_vault:held_claim_key:v1");
  const vector = new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
  assert.equal(hex(sdk.claimKeyHash(vector)), "95430a8012892bd95527f60ae338d0259c38988942d7719fdf5d29469ac429a4");
  assert.equal(hex(sdk.claimKeyHash(PublicKey.default)), "08ed05e80f555820de1de46d8f68933de4efc0ac6ddb36010016b692427d7452");

  const key = sdk.newClaimKey().publicKey;
  const hash = sdk.claimKeyHash(key);
  assert.equal(hash.length, 32);
  assert.notEqual(hex(hash), hex(key.toBytes()), "the hash is not the key");
  assert.ok(sdk.claimKeyMatches(hash, key));
  assert.ok(sdk.claimKeyMatches(Array.from(hash), key), "a number array from an IDL decode works too");
  assert.ok(!sdk.claimKeyMatches(hash, sdk.newClaimKey().publicKey), "another key does not match");
  assert.ok(!sdk.claimKeyMatches(key.toBytes(), key), "the key's own bytes are not its hash");
  assert.ok(!sdk.claimKeyMatches(hash.subarray(0, 31), key), "a short hash never matches");
});

test("validateHeldShare: the checks register_held_share makes, before anything is signed", () => {
  const now = 1_700_000_000;
  const claimKey = sdk.newClaimKey().publicKey;
  const ok = { slot: 0, claimKey, deadline: now + sdk.MIN_HELD_DEADLINE_SECS };
  assert.deepEqual(sdk.validateHeldShare(ok, now), []);
  assert.deepEqual(sdk.validateHeldShare({ ...ok, deadline: now + sdk.MAX_HELD_DEADLINE_SECS }, now), []);
  assert.deepEqual(sdk.validateHeldShare({ ...ok, slot: 7 }, now), []);

  const problem = (o: Partial<sdk.HeldShareInput>) => sdk.validateHeldShare({ ...ok, ...o }, now);
  assert.match(problem({ slot: 8 })[0]!, /held team slot is 0 to 7/);
  assert.match(problem({ slot: -1 })[0]!, /held team slot/);
  assert.match(problem({ claimKey: PublicKey.default })[0]!, /needs a claim key/);
  assert.match(problem({ deadline: now + sdk.MIN_HELD_DEADLINE_SECS - 1 })[0]!, /seconds from now/);
  assert.match(problem({ deadline: now + sdk.MAX_HELD_DEADLINE_SECS + 1 })[0]!, /seconds from now/);
  assert.match(problem({ deadline: now })[0]!, /seconds from now/);
  assert.match(problem({ deadline: 1.5 })[0]!, /whole unix seconds/);
  // the limits are the ones the site prints: 30 to 730 days
  assert.deepEqual([sdk.MIN_HELD_DEADLINE_SECS / 86_400, sdk.MAX_HELD_DEADLINE_SECS / 86_400], [30, 730]);
});

test("heldSharePda: the address a held slot waits on, one per slot and per coin", () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const other = Keypair.generate().publicKey;
  const all = Array.from({ length: sdk.MAX_TEAM }, (_, slot) => sdk.heldSharePda(programId, mint, slot).toBase58());
  assert.equal(new Set(all).size, sdk.MAX_TEAM, "eight distinct addresses");
  assert.notEqual(all[0], sdk.heldSharePda(programId, other, 0).toBase58(), "the mint is part of the address");
  assert.ok(!all.includes(sdk.milestonesPda(programId, mint).toBase58()));
  assert.ok(!all.includes(sdk.devLockPda(programId, mint).toBase58()));
  assert.ok(!all.includes(sdk.vaultPda(programId, mint).toBase58()));
  for (const slot of [-1, 8, 1.5]) assert.throws(() => sdk.heldSharePda(programId, mint, slot), /held team slot/);
  const [addr, bump] = sdk.heldSharePdaWithBump(programId, mint, 2);
  assert.equal(addr.toBase58(), all[2]);
  assert.ok(bump >= 0 && bump <= 255);
});
