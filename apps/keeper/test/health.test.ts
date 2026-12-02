// /healthz (SR-18, SR-16, SR-06): what the public route says, as a pure function, and what it never says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ERROR_CODES, errorCodeOf, healthSnapshot, publicTasks, startHealthServer, type TaskReport } from "../src/health.js";

const ran = (lastError: string | null): TaskReport => ({ runs: 3, lastStartedAt: "2026-12-03T00:00:00.000Z", lastFinishedAt: "2026-12-03T00:00:01.000Z", lastOkAt: lastError ? null : "2026-12-03T00:00:01.000Z", lastError, lastDurationMs: 1000 });
const base = { stopping: false, staleMs: 500, longestIntervalMs: 60_000, dryRun: false, startedAt: "2026-12-03T00:00:00.000Z", keeper: "KEEPER", programId: "PROGRAM", coins: 2, upstream: null, overruns: {}, alerts: [], tasks: { index: ran(null) } };

test("SR-18: /healthz carries a fixed word for a failed task and never the error's text", () => {
  const secretish = 'failed to get transaction: 401 Unauthorized https://rpc.example/?api-key=abc123 connect ECONNREFUSED 10.0.0.7:5432 password authentication failed for user "bop"';
  const snap = healthSnapshot({ ...base, tasks: { index: ran(secretish), rewards: ran("AnchorError occurred. Error Code: EpochTooSoon. Error Number: 6031."), claims: ran(null) } });
  const text = JSON.stringify(snap.body);
  for (const leak of ["api-key", "abc123", "10.0.0.7", "password", "rpc.example", "EpochTooSoon", "Unauthorized"]) assert.equal(text.includes(leak), false, `the body must not carry "${leak}"`);
  const tasks = snap.body.tasks as Record<string, { failing: boolean; errorCode: string | null; runs: number }>;
  assert.deepEqual([tasks.index!.failing, tasks.index!.errorCode], [true, "rpc"]);
  assert.deepEqual([tasks.rewards!.failing, tasks.rewards!.errorCode], [true, "program"]);
  assert.deepEqual([tasks.claims!.failing, tasks.claims!.errorCode, tasks.claims!.runs], [false, null, 3]);
  assert.equal("lastError" in tasks.index!, false);
  // every code is one of the fixed words, whatever the text
  for (const m of ["", "x", "transaction version 2 is not supported (-32015)", "timed out", "relation \"coins\" does not exist", secretish]) assert.ok((ERROR_CODES as readonly string[]).includes(errorCodeOf(m)!));
  assert.equal(errorCodeOf(null), null);
  assert.equal(errorCodeOf("the node refused: Transaction version (1) is not supported"), "transaction_version");
  assert.deepEqual(Object.keys(publicTasks({ a: ran("boom") }).a).sort(), ["errorCode", "failing", "lastDurationMs", "lastFinishedAt", "lastOkAt", "lastStartedAt", "runs"]);
});

test("/healthz: the status code is liveness only; alerts and overruns set `attention` and never fail it", () => {
  const fine = healthSnapshot(base);
  assert.deepEqual([fine.ok, fine.body.status, fine.body.attention], [true, "ok", false]);
  const alert = { code: "foreign_round", mint: "MINT", asset: 0, epochId: "4", at: "2026-12-03T00:00:00.000Z" };
  const withAlert = healthSnapshot({ ...base, alerts: [alert] });
  assert.deepEqual([withAlert.ok, withAlert.body.status, withAlert.body.attention, withAlert.body.alerts], [true, "ok", true, [alert]], "a restart would not un-post a round: the keeper stays up and says a person must look");
  const overrun = healthSnapshot({ ...base, overruns: { index: { count: 1, lastAt: "x", coinsLeft: 3 } } });
  assert.deepEqual([overrun.ok, overrun.body.attention], [true, true]);
  // liveness: a loop silent for longer than ten minutes and three of its longest intervals, or one that is stopping
  assert.deepEqual([healthSnapshot({ ...base, staleMs: 11 * 60_000 }).ok, healthSnapshot({ ...base, staleMs: 11 * 60_000 }).body.status], [false, "stalled"]);
  assert.equal(healthSnapshot({ ...base, staleMs: 11 * 60_000, longestIntervalMs: 3_600_000 }).ok, true, "an hourly task may hold the loop for a while");
  assert.deepEqual([healthSnapshot({ ...base, stopping: true }).ok, healthSnapshot({ ...base, stopping: true }).body.status], [false, "stopping"]);
});

test("/healthz over HTTP: 200 with the body, 503 when not live, and nothing but GET and HEAD", async () => {
  let live = true;
  const server = await startHealthServer(0, () => healthSnapshot({ ...base, stopping: !live, tasks: { index: ran("connect ECONNREFUSED 127.0.0.1:5432") } }));
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  try {
    const r = await fetch(`${url}/healthz`);
    const text = await r.text();
    assert.equal(r.status, 200);
    assert.equal(text.includes("ECONNREFUSED"), false);
    assert.equal(JSON.parse(text).tasks.index.errorCode, "rpc");
    live = false;
    assert.equal((await fetch(`${url}/healthz`)).status, 503);
    assert.equal((await fetch(`${url}/healthz`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${url}/samples/x/y.bin`)).status, 404, "no file lookup was given, so no file route");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
