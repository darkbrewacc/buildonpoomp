"use client";
import { useEffect, useState } from "react";
import { ageShort, ageSpoken } from "@/lib/scan";
import c from "./home-list.module.css";

const TICK_MS = 10_000;

/**
 * One clock for a whole list (spec S1.2): null on the server and on the first render in the browser, so the page
 * hydrates with the ages the server counted; after that the browser's time, every 10 seconds. One timer, however
 * many tiles there are.
 */
export function useListClock(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const every = window.setInterval(tick, TICK_MS);
    return () => { window.clearTimeout(first); window.clearInterval(every); };
  }, []);
  return now;
}

/**
 * A coin's age: "5m" to the eye, "created 5 minutes ago" to a screen reader, and the creation time itself in the
 * <time> element. `age` and `spoken` are the server's, counted at its read; `now` (useListClock) moves them on.
 */
export function ScanAge({ createdAt, age, spoken, now }: { createdAt: string; age: string | null; spoken: string | null; now: number | null }) {
  const short = now === null ? age : ageShort(createdAt, now) ?? age;
  const said = now === null ? spoken : ageSpoken(createdAt, now) ?? spoken;
  if (!short) return null;
  return (
    <time className={`${c.age} nums`} dateTime={createdAt}>
      <span aria-hidden="true">{short}</span>
      {said ? <span className="sr-only">{said}</span> : null}
    </time>
  );
}
