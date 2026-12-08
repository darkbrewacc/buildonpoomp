// The coin scanner's address and the two words of home's one link to it. This file imports nothing, on purpose:
// home's coin grid is a client component, and all it may carry of the scanner is this (never lib/scan.ts or the
// scanner's copy deck, which stay with the scanner's own pages). lib/copy/scan.ts takes the label from here, so the
// house wording test still reads it, and test/scan.test.ts holds this file to having no import.

export const SCAN_PATH = "/scan";
export const SCAN_HOME_LABEL = "coin scanner";

/** Home's one link to the list, or null while the switch is off: then nothing on the site names these pages. */
export const scanHomeLink = (enabled: boolean): { href: string; label: string } | null => (enabled ? { href: SCAN_PATH, label: SCAN_HOME_LABEL } : null);
