// The lookup limit of the builder index (lib/groundwork/lookup-limit.ts): 5 asks an hour for one visitor and 60 for
// all, over a sliding window, in a map that stays small. Then that the server action asks it before the store, with the
// site's own hashed address and never the address. No database, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL, LOOKUP_LIMITED } from "../lib/copy/groundwork";
import { LOOKUP_LIMITS, makeLookupLimit } from "../lib/groundwork/lookup-limit";

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;

test("one visitor has 5 asks in any hour, and the window slides", () => {
  assert.deepEqual(LOOKUP_LIMITS, { perVisitor: 5, all: 60, windowMs: HOUR });
  const limit = makeLookupLimit();
  for (let i = 0; i < 5; i += 1) assert.equal(limit.take(["a"], T0 + i * 1_000), null);
  assert.equal(limit.take(["a"], T0 + 5_000), "visitor");
  assert.equal(limit.take(["b"], T0 + 5_000), null, "another visitor is not held up");
  assert.equal(limit.take(["a"], T0 + HOUR - 1), "visitor");
  assert.equal(limit.take(["a"], T0 + HOUR), null, "the first ask is an hour old");
  assert.equal(limit.take(["a"], T0 + HOUR), "visitor", "the second is not");
});

test("midnight gives nobody a fresh hour: asks under yesterday's key count with today's", () => {
  const limit = makeLookupLimit();
  for (let i = 0; i < 5; i += 1) assert.equal(limit.take(["day1", "day0"], T0), null);
  assert.equal(limit.take(["day2", "day1"], T0 + 1_000), "visitor");
  assert.equal(limit.take(["day2"], T0 + 1_000), null);
});

test("everybody together has 60, and a visitor who cannot be told apart counts toward that one only", () => {
  const limit = makeLookupLimit();
  for (let i = 0; i < 30; i += 1) assert.equal(limit.take([], T0), null, "no shared key that one visitor could use up");
  for (let i = 0; i < 30; i += 1) assert.equal(limit.take([`v${i}`], T0), null);
  assert.equal(limit.take(["new"], T0 + 1), "all");
  assert.equal(limit.take([], T0 + 1), "all");
  assert.equal(limit.take(["new"], T0 + HOUR), null);
});

test("the map stays small: a refused ask leaves nothing, and old visitors are forgotten", () => {
  const limit = makeLookupLimit();
  for (let i = 0; i < 10_000; i += 1) limit.take([`v${i}`], T0 + i);
  assert.equal(limit.size(), 60);
  limit.take([], T0 + 2 * HOUR);
  assert.equal(limit.size(), 0);
});

test("the server action asks the limit before the store, with hashes and never the address, and its answers are in the deck", () => {
  const text = readFileSync("components/groundwork/actions.ts", "utf8");
  assert.match(text, /callerAddress\(await headers\(\)\)/);
  assert.match(text, /lookupLimit\.take\(who\.ok \? who\.caller\.hashes : \[\], now\)/);
  assert.ok(text.indexOf("lookupLimit.take(") < text.indexOf("await requestRead("));
  assert.doesNotMatch(text, /caller\.bucket|x-forwarded-for/i);
  for (const line of Object.values(LOOKUP_LIMITED)) assert.ok(ALL.includes(line), line);
});
