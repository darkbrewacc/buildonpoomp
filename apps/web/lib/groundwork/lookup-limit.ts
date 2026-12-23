// How often visitors may ask the index to read a token it does not hold: 5 asks an hour for one visitor, 60 an hour
// for everybody together, over a window that slides. The first line in front of the store's own caps (store.ts,
// requestRead). It is held in this process's memory only and is empty again after a restart.
//
// A visitor is named by the keys the caller hands in: the keyed hashes of lib/server/metadata.ts (callerAddress), for
// today and for yesterday since the key changes at midnight UTC. An address itself never comes here, and nothing here
// is stored or logged. A visitor this deployment cannot tell apart has no key and counts toward the shared limit only:
// one key for all of them would let one visitor lock out the rest.
//
// Pure: no import, no clock of its own. The map is bounded by the shared limit: an ask that is refused leaves nothing
// behind, and an ask older than the window is forgotten, so it never holds more keys than asks allowed in one window.
export const LOOKUP_LIMITS = { perVisitor: 5, all: 60, windowMs: 3_600_000 } as const;
export type LookupLimits = { perVisitor: number; all: number; windowMs: number };

/** Which limit an ask ran into, or null when it may go ahead (and was counted). */
export type OverLimit = "visitor" | "all" | null;

export function makeLookupLimit(limits: LookupLimits = LOOKUP_LIMITS) {
  /** When each visitor's allowed asks were made, by key. */
  const byVisitor = new Map<string, number[]>();
  /** When every allowed ask was made, oldest first. */
  let all: number[] = [];
  return {
    /** One ask. `keys` are one visitor's: the first is the one it is counted under, and asks under any of them count. */
    take(keys: readonly string[], now: number): OverLimit {
      const inWindow = (at: number) => at > now - limits.windowMs;
      all = all.filter(inWindow);
      for (const [key, times] of byVisitor) {
        const kept = times.filter(inWindow);
        if (kept.length === 0) byVisitor.delete(key);
        else byVisitor.set(key, kept);
      }
      const mine = [...new Set(keys)].reduce((n, key) => n + (byVisitor.get(key)?.length ?? 0), 0);
      if (mine >= limits.perVisitor) return "visitor";
      if (all.length >= limits.all) return "all";
      all.push(now);
      if (keys.length > 0) byVisitor.set(keys[0], [...(byVisitor.get(keys[0]) ?? []), now]);
      return null;
    },
    /** How many visitors are held in memory just now. */
    size: () => byVisitor.size,
  };
}

/** The one limiter of this process. */
export const lookupLimit = makeLookupLimit();
