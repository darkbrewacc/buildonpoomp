import http from "node:http";

export interface HealthSnapshot {
  ok: boolean;
  body: Record<string, unknown>;
}

/** What a task did last, as the keeper holds it in memory (its error text included). */
export interface TaskReport {
  runs: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
}

/**
 * SR-18: what /healthz says about a task. Names, times and a fixed word for a failure, never the error's text: that
 * text is whatever a node, a database driver or a library put into an exception, and this route is public. The
 * text itself is in the keeper's log and in `keeper_heartbeat.last_error`, where only the operator reads it.
 */
export interface PublicTaskReport {
  runs: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOkAt: string | null;
  lastDurationMs: number | null;
  failing: boolean;
  /** Null while the last run passed. Otherwise one of `ERROR_CODES`. */
  errorCode: string | null;
}

export const ERROR_CODES = ["rpc", "database", "transaction_version", "program", "timeout", "other"] as const;
/** A fixed word for an error's text. Nothing of the text survives. */
export function errorCodeOf(message: string | null): (typeof ERROR_CODES)[number] | null {
  if (message === null) return null;
  if (/transaction version|-32015/i.test(message)) return "transaction_version";
  if (/timed? ?out|ETIMEDOUT|deadline/i.test(message)) return "timeout";
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|\b(429|502|503|504)\b|failed to get|JSON-RPC|jsonrpc/i.test(message)) return "rpc";
  if (/postgres|database|relation |duplicate key|syntax error at|connection terminated|deadlock|pg_/i.test(message)) return "database";
  if (/Error Code: |custom program error|AnchorError|InstructionError/i.test(message)) return "program";
  return "other";
}
export function publicTasks<T extends string>(tasks: Record<T, TaskReport>): Record<T, PublicTaskReport> {
  const out = {} as Record<T, PublicTaskReport>;
  for (const name of Object.keys(tasks) as T[]) {
    const t = tasks[name];
    out[name] = { runs: t.runs, lastStartedAt: t.lastStartedAt, lastFinishedAt: t.lastFinishedAt, lastOkAt: t.lastOkAt, lastDurationMs: t.lastDurationMs, failing: t.lastError !== null, errorCode: errorCodeOf(t.lastError) };
  }
  return out;
}

export interface HealthInput<T extends string = string> {
  stopping: boolean;
  /** Milliseconds since the loop last said it is alive. */
  staleMs: number;
  /** The longest task interval, in milliseconds. */
  longestIntervalMs: number;
  dryRun: boolean;
  startedAt: string;
  keeper: string;
  programId: string;
  coins: number;
  upstream: { changed?: unknown; configChanged?: unknown } | null;
  overruns: unknown;
  alerts: readonly { code: string; mint: string; asset: number; epochId: string; at: string }[];
  tasks: Record<T, TaskReport>;
  /** The coin scanner's own report (`Scanner.report()`); left out or null while the scanner is off. */
  scanner?: ScannerHealthInput | null;
}

/** What the coin scanner reports: slots, counts and fixed words, and its tasks as the keeper's are held in memory. */
export interface ScannerHealthInput {
  tasks: Record<string, TaskReport>;
}
/** SR-18 for the scanner: its tasks go out as `publicTasks` writes them, never with an error's text. */
export function publicScanner<S extends ScannerHealthInput>(s: S | null | undefined): (Omit<S, "tasks"> & { tasks: Record<string, PublicTaskReport> }) | null {
  return s ? { ...s, tasks: publicTasks(s.tasks) } : null;
}

/**
 * The whole /healthz answer, as a pure function so it has tests.
 *
 * `ok` (the HTTP status) is liveness and nothing else: the loop is running and not stopping. Render restarts the
 * keeper when it is false, and a restart cures none of the other things reported here.
 *
 * `attention` is the line for an outside monitor (M1): true when a person must look. It is true when there is an
 * alert (SR-16: a reward round this keeper did not post) or an overrun (SR-06: a task ran out of its time
 * budget). Point a keyword monitor at `"attention":false` as well as at the status code.
 */
export function healthSnapshot<T extends string>(i: HealthInput<T>): HealthSnapshot {
  const ok = !i.stopping && i.staleMs < Math.max(10 * 60_000, 3 * i.longestIntervalMs);
  const overrun = !!i.overruns && typeof i.overruns === "object" && Object.keys(i.overruns).length > 0;
  return {
    ok,
    body: {
      status: i.stopping ? "stopping" : ok ? "ok" : "stalled",
      attention: i.alerts.length > 0 || overrun,
      dryRun: i.dryRun,
      startedAt: i.startedAt,
      keeper: i.keeper,
      programId: i.programId,
      coins: i.coins,
      msSinceLoop: i.staleMs,
      // P0.12b: the pump.fun watch is a note, never a reason to answer 503
      upstreamChanged: i.upstream?.changed ?? null,
      upstreamConfigChanged: i.upstream?.configChanged ?? null,
      upstream: i.upstream,
      // SR-06: a task that ran out of its time budget. Reported apart from liveness: a keeper working through
      // a backlog is alive, and restarting it would only start the backlog again.
      overruns: i.overruns,
      // SR-16: rounds this keeper did not post. Fixed codes and public addresses only.
      alerts: i.alerts,
      tasks: publicTasks(i.tasks),
      // The coin scanner (docs/SCANNER.md): null while it is off. A note, like the upstream watch: it is never a
      // reason to answer 503, because restarting the keeper's cranks cures nothing a scanner can have.
      scanner: publicScanner(i.scanner),
    },
  };
}

export interface PublishedFile {
  contentType: string;
  body: string | Uint8Array;
  /** Default: immutable for a year. A list that grows (the epoch file index) or a file that is still to come sets its own. */
  cacheControl?: string;
}
/** Looks up a published file by URL path; null when there is none. */
export type FileLookup = (path: string) => Promise<PublishedFile | null>;

/**
 * GET /healthz: 200 while the loop is alive and its dependencies answer, 503 otherwise.
 * With `files`, also serves the published epoch inputs (read-only, public):
 *   /epoch-files/<mint>/<asset>/<epoch id>.json   the canonical epoch file
 *   /samples/<mint>/<sample id>.bin               one balance sample (40-byte records)
 *   /epoch-files/<mint>/index.json                every epoch file of a coin, for a mirror
 *   /early/<mint>.json                            the coin's early-window file
 * Everything else is 404.
 */
export function startHealthServer(port: number, snapshot: () => HealthSnapshot, files?: FileLookup): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (files && (req.method === "GET" || req.method === "HEAD") && (path.startsWith("/epoch-files/") || path.startsWith("/samples/") || path.startsWith("/early/"))) {
      files(path)
        .then((f) => {
          if (!f) {
            res.writeHead(404, { "content-type": "application/json" });
            res.end('{"error":"not found"}');
            return;
          }
          const body = typeof f.body === "string" ? Buffer.from(f.body, "utf8") : Buffer.from(f.body);
          // published files never change: an epoch's commitment and a sample's root are on record
          res.writeHead(200, { "content-type": f.contentType, "cache-control": f.cacheControl ?? "public, max-age=31536000, immutable", "access-control-allow-origin": "*", "content-length": body.length });
          res.end(req.method === "HEAD" ? undefined : body);
        })
        .catch(() => {
          res.writeHead(503, { "content-type": "application/json" });
          res.end('{"error":"unavailable"}');
        });
      return;
    }
    if ((req.method === "GET" || req.method === "HEAD") && (path === "/healthz" || path === "/")) {
      let snap: HealthSnapshot;
      try {
        snap = snapshot();
      } catch {
        snap = { ok: false, body: { status: "error" } };
      }
      const body = JSON.stringify(snap.body);
      res.writeHead(snap.ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store", "content-length": Buffer.byteLength(body) });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"error":"not found"}');
  });
  server.requestTimeout = 5_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => resolve(server));
  });
}
