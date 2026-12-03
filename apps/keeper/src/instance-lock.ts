// KF9: only one keeper may run with a given pair of keys.
//
// The lock is a PostgreSQL session advisory lock, held on a connection of its
// own for as long as the process lives. PostgreSQL releases it by itself when
// that connection ends, so a keeper that crashes or is killed never leaves a
// stale lock behind, and a second copy started against the same database is
// refused at once.
//
// What it does not cover: a second keeper pointed at a DIFFERENT database
// with the same keys. Nothing in a database can see that one. Keep the
// mainnet keys in exactly one service (docs/DEPLOY.md), and treat a
// transaction signed by the keeper key that the keeper did not send as an
// incident. It also needs a direct connection: a pooler in transaction mode
// (pgbouncer) hands the session to somebody else and the lock with it.
import pg from "pg";
import { advisoryLockKeys } from "./guards.js";

export interface InstanceLock {
  /** Gives the lock back. Always returns, also on a connection that no longer answers. */
  release(): Promise<void>;
  /** Why the lock was lost, or null while it is held. For a caller whose own handler was not in place yet when the loss came. */
  lostWhy(): string | null;
}

export interface LockClient {
  connect(): Promise<unknown>;
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
  on(event: "error" | "end", listener: (e?: unknown) => void): unknown;
}

/**
 * Takes the lock, or returns null when another session holds it. `onLost` is
 * called once if the connection that holds the lock ends or stops answering
 * while the keeper runs: the lock is gone with it, another copy may start,
 * and this one must stop.
 */
export async function takeInstanceLock(client: LockClient, lockName: string, onLost: (why: string) => void, opts: { probeMs?: number; releaseMs?: number } = {}): Promise<InstanceLock | null> {
  const [a, b] = advisoryLockKeys(lockName);
  let released = false;
  let lost: string | null = null;
  const lose = (why: string) => {
    if (released || lost !== null) return;
    lost = why;
    onLost(why);
  };
  await client.connect();
  const r = await client.query("SELECT pg_try_advisory_lock($1, $2) AS held", [a, b]);
  if (r.rows[0]?.held !== true) {
    released = true;
    await client.end().catch(() => {});
    return null;
  }
  client.on("error", (e) => lose(`the lock's database connection failed: ${e instanceof Error ? e.message : String(e)}`));
  client.on("end", () => lose("the lock's database connection ended"));
  // a connection can die without an event (a dropped route): ask it something now and then
  // (and a dead connection may never answer at all, so an answer that takes longer than one interval is a loss too)
  const probeMs = opts.probeMs ?? 30_000;
  const probe = setInterval(() => {
    const late = setTimeout(() => lose("the lock's database connection did not answer in time"), probeMs);
    late.unref();
    client
      .query("SELECT 1")
      .catch((e) => lose(`the lock's database connection stopped answering: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => clearTimeout(late));
  }, probeMs);
  probe.unref();
  return {
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(probe);
      // On a connection that stopped answering, the unlock would queue behind the unanswered probe and never
      // return, and the keeper's shutdown would never reach its exit. So the goodbye has a time limit; the
      // database frees a session lock by itself when the session goes.
      const goodbye = (async () => {
        if (lost === null) await client.query("SELECT pg_advisory_unlock($1, $2)", [a, b]).catch(() => {});
        await client.end().catch(() => {});
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([goodbye, new Promise<void>((r) => { timer = setTimeout(r, opts.releaseMs ?? 5_000); })]);
      clearTimeout(timer);
    },
    lostWhy: () => lost,
  };
}

/** A dedicated connection for the lock: never one from the pool, which hands its sessions around. */
export function lockClient(databaseUrl: string, ssl: false | { rejectUnauthorized: boolean }): LockClient {
  return new pg.Client({ connectionString: databaseUrl, ssl: ssl === false ? undefined : ssl, keepAlive: true, application_name: "bop-keeper-instance-lock" }) as unknown as LockClient;
}
