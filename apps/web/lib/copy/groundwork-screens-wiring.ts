// Copy for what the builder index's switch changes outside its own screens: the coin scanner's list, which moves from
// home to /scan while both are on, and the 404 page. One file per package under lib/copy/. It exports its strings and
// `ALL`; test/copy-rules.test.ts holds each line to the house rules. With the index off none of these is printed.

export const WIRING = {
  /** The link from the coin scanner's list to home, where the index is. */
  toIndex: "to the builder index",
  /** The 404's line while home is the index: the launcher's own line speaks of the rules a visitor writes at the start. */
  lost: "404. there is no page at this address. the builder index is back at the start.",
};

export const ALL: string[] = [WIRING.toIndex, WIRING.lost];
