// Copy for the frame of the coin scanner's list on home (spec S1, by the owner's decision of 2026-12-09): the few words
// the list's own parts say that the scanner's deck (lib/copy/scan.ts) and the score's deck (lib/copy/score.ts) do not
// already hold. One file per package under lib/copy/. It exports its strings and `ALL`; test/copy-rules.test.ts holds
// each line to the house rules. No line here is a figure, a judgement of a coin or wallet, or advice.

export const HOME_LIST = {
  /** The fold that holds the market cap rule, the read point and the start note where they do not fit (a phone). */
  about: "About these figures",
};

export const ALL: string[] = [HOME_LIST.about];
