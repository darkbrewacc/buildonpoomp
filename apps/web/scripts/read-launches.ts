// Fills data/groundwork-launches.json: each coin's launch facts (lib/groundwork/launch-rules.ts), read once from the
// chain with lib/groundwork/launch.ts. Read only: it signs and sends nothing. Run by hand, from apps/web:
//
//   npx tsx scripts/read-launches.ts --list <file> [--only <mint,mint>] [--retry-failed] [--limit <n>] [--keep <folder>] [--transactions <n>]
//
//   --list          Jupiter's answer for its verified list, saved to a file. Its pump.fun coins are read, largest first
//   --retry-failed  also reads again the coins that came back `failed`
//   --transactions  how many successful transactions a launch's ten slots may hold (400 unless set): for the few busiest ones
//   --keep          saves what the facts were made from, one file a coin, outside the repository: those files hold wallet
//                   addresses. The facts file holds none
//
// It can be stopped at any time and started again: the file is rewritten after every coin and a coin in it is skipped.
// At most two calls a second go out. A node that refuses (too many requests, or an address or a key it turns away) makes it
// wait, longer each time in a row, and ask the same coin again; after seven waits it stops. LAUNCH_RPC_URL sets another node; it is never printed.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LAUNCH_LIMITS, LaunchRateLimited, readLaunch } from "../lib/groundwork/launch";
import { LAUNCH_RULES_VERSION, parseLaunchFacts, type LaunchFacts, type LaunchTx } from "../lib/groundwork/launch-rules";
import { PUMP_FUN } from "../lib/groundwork/types";

const FILE = path.resolve("data/groundwork-launches.json");
const GAP_MS = 550;
const WAITS_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000];

const arg = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? (process.argv[at + 1] ?? null) : null;
};
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

type Listed = { id: string; launchpad?: string; mcap?: number; liquidity?: number; firstPool?: { createdAt?: string } };

function load(): Record<string, LaunchFacts> {
  let text: string;
  try {
    text = readFileSync(FILE, "utf8");
  } catch {
    return {};
  }
  const out: Record<string, LaunchFacts> = {};
  for (const [mint, value] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
    const facts = parseLaunchFacts(value);
    if (facts && facts.rules === LAUNCH_RULES_VERSION) out[mint] = facts;
  }
  return out;
}

/** One coin a line, in the order of the address, so that a later run changes few lines. */
function save(facts: Record<string, LaunchFacts>): void {
  const lines = Object.keys(facts).sort().map((mint) => `${JSON.stringify(mint)}: ${JSON.stringify(facts[mint])}`);
  writeFileSync(`${FILE}.part`, `{\n${lines.join(",\n")}\n}\n`);
  renameSync(`${FILE}.part`, FILE);
}

async function main(): Promise<void> {
  const from = arg("list");
  if (!from) throw new Error("--list <file> is needed: Jupiter's verified list, saved to a file");
  const only = arg("only")?.split(",");
  const retry = process.argv.includes("--retry-failed");
  const keep = arg("keep");
  const limit = Number(arg("limit") ?? Infinity);
  const maxTransactions = Number(arg("transactions") ?? LAUNCH_LIMITS.transactions);
  const rpcUrl = process.env.LAUNCH_RPC_URL || undefined;
  if (keep) mkdirSync(keep, { recursive: true });
  mkdirSync(path.dirname(FILE), { recursive: true });

  const size = (t: Listed) => t.mcap ?? t.liquidity ?? 0;
  const coins = (JSON.parse(readFileSync(from, "utf8")) as Listed[]).filter((t) => t.launchpad === PUMP_FUN).sort((a, b) => size(b) - size(a));
  const facts = load();
  const todo = coins.filter((t) => (only ? only.includes(t.id) : !facts[t.id] || (retry && facts[t.id].state === "failed"))).slice(0, limit);
  console.log(`${coins.length} coins, ${todo.length} to read`);

  let calls = 0;
  let refused = 0;
  let last = 0;
  // Every call goes through here: spaced, and asked again after a wait when the node says it is asked too often.
  const counted: typeof fetch = async (input, init) => {
    for (let tries = 0; ; tries++) {
      const wait = last + GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      calls++;
      const res = await fetch(input, { ...init, signal: AbortSignal.timeout(LAUNCH_LIMITS.timeoutMs) });
      if (res.status !== 429 || tries >= WAITS_MS.length) return res;
      refused++;
      await res.body?.cancel().catch(() => {});
      await sleep(WAITS_MS[tries]);
    }
  };

  let limited = 0;
  for (const [i, coin] of todo.entries()) {
    for (;;) {
      const before = calls;
      let txs: readonly LaunchTx[] = [];
      try {
        const read = await readLaunch(coin.id, coin.firstPool?.createdAt ?? null, { fetch: counted, rpcUrl, gapMs: 0, maxTransactions, onTransactions: (t) => { txs = t; } });
        limited = 0;
        facts[coin.id] = read;
        save(facts);
        if (keep && txs.length > 0) {
          const plain = (_: string, v: unknown) => (typeof v === "bigint" ? String(v) : v instanceof Map ? Object.fromEntries(v) : v);
          writeFileSync(path.join(keep, `${coin.id}.json`), JSON.stringify(txs, plain));
        }
        console.log(`${i + 1}/${todo.length} ${coin.id} ${read.state}${read.state === "failed" ? ` ${read.reason}` : ""} ${calls - before} calls, ${calls} in all, ${refused} refused`);
        break;
      } catch (error) {
        if (!(error instanceof LaunchRateLimited)) throw error;
        const wait = WAITS_MS[limited++];
        if (wait === undefined) throw new Error("the node keeps refusing: stopped, run it again later");
        console.log(`${i + 1}/${todo.length} refused (${error.code}) after ${calls - before} calls: waiting ${wait / 1000} s`);
        await sleep(wait);
      }
    }
  }
  console.log(`done, ${calls} calls, ${refused} of them refused as too many`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
