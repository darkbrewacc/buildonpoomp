// The SDK's pure functions the scanner's coin view is made with (packages/sdk/src/signals.ts and labels.ts), for the
// server: components/scan/ScanCoin.tsx hands them to the section builders of lib/scan.ts. Kept apart from lib/scan.ts
// because the SDK is ESM only and that file is also loaded by this package's tests, which run as CommonJS and load
// the same functions with import(). No function is copied into the site.
import "server-only";
import { blockRuns, funderGroups, heldByGroup, labelLinks, sharedFeePayers, soldShareBps, unexplainedHolders, whaleReading } from "@bop/sdk";
import type { Signals } from "./scan";

export const SIGNALS: Signals = { blockRuns, funderGroups, heldByGroup, labelLinks, sharedFeePayers, soldShareBps, unexplainedHolders, whaleReading };
