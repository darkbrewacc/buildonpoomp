// The coin scanner's address and the two words of the platform's coin board's one link to it. This file imports
// nothing, on purpose: the coin board is a client component, and all it may carry of the scanner is this (never
// lib/scan.ts or the scanner's copy deck, which stay with the scanner's own pages). lib/copy/scan.ts takes the label
// from here, so the house wording test still reads it, and test/scan.test.ts holds this file to having no import.
// By the owner's decision of 2026-12-09 the scanner's list is home itself (spec S1.4): the board's link leads to the
// home panel ("#top", which the shell turns into a panel switch), and the scanner's own address is a coin's view.

export const SCAN_PATH = "/scan";
export const SCAN_HOME_LABEL = "coin scanner";
/** The home panel, where the scanner's list is while the switch is on. */
export const SCAN_HOME_HREF = "#top";

/** The coin board's one link to the list, or null while the switch is off: then nothing on the site names it. */
export const scanHomeLink = (enabled: boolean): { href: string; label: string } | null => (enabled ? { href: SCAN_HOME_HREF, label: SCAN_HOME_LABEL } : null);
