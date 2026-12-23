"use server";
import { updateTag } from "next/cache";
import { headers } from "next/headers";
import { CONFIG } from "@/lib/config";
import { LOOKUP, LOOKUP_LIMITED } from "@/lib/copy/groundwork";
import { LOOKUP_ASK } from "@/lib/copy/groundwork-screens-report";
import { lookupLimit } from "@/lib/groundwork/lookup-limit";
import { GROUNDWORK_TAG } from "@/lib/groundwork/read";
import { searchWords } from "@/lib/groundwork/rows";
import { requestRead } from "@/lib/groundwork/store";
import { callerAddress } from "@/lib/server/metadata";

// A visitor asks the index to read a token it does not hold. It is public and it writes one row, so it is held four
// ways: the text must be one whole token address, this process passes on at most ASKS_PER_WINDOW asks a minute, one
// visitor has 5 asks an hour and all of them together 60 (lib/groundwork/lookup-limit.ts), and
// the store has its own caps on how many asks may wait and how many may exist (lib/groundwork/store.ts, requestRead).
// Nothing a visitor sent is echoed back or logged.
const WINDOW_MS = 60_000;
const ASKS_PER_WINDOW = 30;
let windowStart = 0;
let asks = 0;

export type LookupAnswer = { state: "queued" | "known" | "busy" | "full" | "refused" | "failed"; line: string };

export async function askForRead(asked: unknown): Promise<LookupAnswer> {
  if (!CONFIG.groundwork) return { state: "full", line: LOOKUP.full };
  const { mint } = searchWords(asked);
  if (mint === null || mint !== asked) return { state: "refused", line: LOOKUP_ASK.notAnAddress };
  const now = Date.now();
  if (now - windowStart >= WINDOW_MS) {
    windowStart = now;
    asks = 0;
  }
  if (asks >= ASKS_PER_WINDOW) return { state: "busy", line: LOOKUP.busy };
  asks += 1;
  // The visitor is a keyed hash of their address that changes every day, kept in memory only; none when it is not known.
  const who = callerAddress(await headers());
  const over = lookupLimit.take(who.ok ? who.caller.hashes : [], now);
  if (over !== null) return { state: "busy", line: LOOKUP_LIMITED[over] };
  try {
    const state = await requestRead(mint);
    // The page the visitor stands on was cached before this ask: the next read must be a true one.
    if (state === "queued" || state === "known") updateTag(GROUNDWORK_TAG);
    return { state, line: LOOKUP[state] };
  } catch (error) {
    console.error("groundwork lookup failed:", error instanceof Error ? error.message : "unknown");
    return { state: "failed", line: LOOKUP_ASK.failed };
  }
}
