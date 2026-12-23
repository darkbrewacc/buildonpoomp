// The coin scanner's address and the two words of the platform's coin board's one link to it. This file imports
// lib/config.ts and nothing else, on purpose: the coin board is a client component that reads the same switches
// already, and all it may carry of the scanner is this (never lib/scan.ts or the scanner's copy deck, which stay with
// the scanner's own pages). lib/copy/scan.ts takes the label from here, so the house wording test still reads it, and
// test/scan.test.ts holds this file to that one import.
// By the owner's decision of 2026-12-09 the scanner's list is home itself (spec S1.4): the board's link leads to the
// home panel ("#top", which the shell turns into a panel switch), and the scanner's own address is a coin's view.
// By the owner's change of 2026-12-23 the builder index takes home when its switch is on. With both switches on the
// scanner's list is at /scan, in the same home panel. Every place that asks where the list lives asks here.
import { CONFIG } from "./config";

export const SCAN_PATH = "/scan";
export const SCAN_HOME_LABEL = "coin scanner";
/** The home panel, where the scanner's list is while its switch is on and the builder index's is not. */
export const SCAN_HOME_HREF = "#top";

/** The list's own address when it has one: only while the scanner and the builder index are both on. */
export const listHrefFor = (on: { scanner: boolean; groundwork: boolean }): string | null => (on.scanner && on.groundwork ? SCAN_PATH : null);
/** The same for this build. Null: the list is home itself, or there is none. The index's foot prints a link when it is not null. */
export function scannerListHref(): string | null {
  return listHrefFor(CONFIG);
}
/** The path the list is shown at in this build: "/scan" with both switches on, else home's own. */
export const scanListPath = (): string => scannerListHref() ?? "/";

/** The coin board's one link to the list, or null while the switch is off: then nothing on the site names it. */
export const scanHomeLink = (enabled: boolean): { href: string; label: string } | null => (enabled ? { href: scannerListHref() ?? SCAN_HOME_HREF, label: SCAN_HOME_LABEL } : null);
