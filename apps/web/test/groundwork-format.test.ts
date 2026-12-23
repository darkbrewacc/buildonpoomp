// How the pulse index prints money, changes and the points of a line (lib/groundwork/format.ts). Pure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { change, day, lineOf, usd, usdFull, usdShort, way } from "../lib/groundwork/format";
import { HISTORY_MIN_POINTS, type HistoryPoint } from "../lib/groundwork/types";

test("a price: three digits that count under a dollar, cents above, never an exponent and never $0", () => {
  for (const [v, short, full] of [
    [0.02267392422928215, "$0.0227", "$0.02267392423"], [0.00000165, "$0.00000165", "$0.00000165"], [1.234e-10, "$0.000000000123", "$0.0000000001234"], [0.5, "$0.5", "$0.5"],
    [0.9994, "$0.999", "$0.9994"], [0.9996, "$1.00", "$0.9996"], [0.09996, "$0.1", "$0.09996"], [1, "$1.00", "$1"], [58.7303, "$58.73", "$58.7303"], [1234.5, "$1,234.50", "$1234.5"],
  ] as const) assert.deepEqual([usd(v), usdFull(v)], [short, full], String(v));
  for (const bad of [0, -1, Number.NaN, Infinity, null, undefined]) assert.deepEqual([usd(bad), usdFull(bad)], [null, null], String(bad));
});

test("an amount in short", () => {
  assert.deepEqual([560, 999.7, 8_654, 145_200, 999_600, 26_700_000, 999_950_000, 1_240_000_000, 0].map(usdShort), ["$560", "$1K", "$8.7K", "$145K", "$1M", "$26.7M", "$1B", "$1.2B", "$0"]);
  for (const bad of [-1, Number.NaN, null]) assert.equal(usdShort(bad), null);
});

test("a change: signed, one place, 0.0% when that is how it reads, and its way goes by the printed figure", () => {
  assert.deepEqual([2.25, -12.14, 0, 0.04, -0.04, 640.5, 1204.4, -100].map(change), ["+2.3%", "-12.1%", "0.0%", "0.0%", "0.0%", "+640.5%", "+1,204%", "-100.0%"]);
  assert.deepEqual([2.25, -12.14, 0, 0.04, -0.04].map(way), ["up", "down", "flat", "flat", "flat"]);
  assert.equal(change(null), null);
});

test("a line needs six points that hold its figure; a point without one is left out and never filled in", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 23, h)).toISOString();
  const points: HistoryPoint[] = Array.from({ length: 7 }, (_, h) => ({ at: at(h), priceUsd: h === 3 ? null : 0.01 * (h + 1), holders: h < 3 ? null : 100 + h }));
  assert.equal(HISTORY_MIN_POINTS, 6);
  const price = lineOf(points, "priceUsd");
  assert.deepEqual([price?.length, price?.[3]], [6, { at: Date.parse(at(4)), value: 0.05 }]);
  assert.equal(lineOf(points, "holders"), null);
  assert.equal(lineOf([], "priceUsd"), null);
});

test("a day is the one in Greenwich, whatever the server's own clock", () => {
  assert.deepEqual([day("2026-06-16T23:59:59Z"), day("2026-12-01T00:00:00Z"), day("x"), day(null)], ["16 Jun 2026", "1 Dec 2026", null, null]);
});
