"use client";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import { freshenScan } from "./actions";

const SETTLE_MS = 1500;   // after the view has opened, ask once
const QUIET_MS = 8000;    // never ask twice within this
const EVERY_MS = 20_000;  // while the view is open

/**
 * Keeps an open scanner view true without a reload, on the pattern of the coin board (useBoardPulse): it asks the
 * server to drop the cached reads (the server throttles that for everyone together), then re-reads the page. Once
 * after the view opens, every 20 seconds while it is open, and when the visitor comes back to the tab. Nothing runs
 * while the tab is hidden. No socket, and no chain read: the server only asks its database again.
 * It renders nothing. Mounted inside the view, so it stops when the view closes.
 *
 * `pin` (the list only, lib/scan.ts pinOf): the address that holds the open page to the coins it was opened with.
 * While one is given, the first thing this does is go there, and it asks for nothing before that: a fresh read of
 * the newest page would put every coin created since on top and move the rows under the visitor's pointer. The
 * pinned page is a read of its own, so it is fresh, and from then on the page is refreshed in place.
 */
export function ScanPulse({ pin }: { pin?: string }) {
  const router = useRouter();
  const lastAt = useRef(0);

  useEffect(() => {
    let live = true;
    let again = 0;
    let pinned = false;
    const ask = (retry = false) => {
      if (!live || document.hidden) return;
      if (pin) {
        if (!pinned) {
          pinned = true;
          startTransition(() => router.replace(pin, { scroll: false }));
        }
        return;
      }
      const now = performance.now();
      if (!retry && lastAt.current && now - lastAt.current < QUIET_MS) return;
      lastAt.current = now;
      startTransition(async () => {
        const wait = await freshenScan().catch(() => -1);
        if (!live || wait === 0) return;
        router.refresh();
        if (wait > 0 && !retry) again = window.setTimeout(() => ask(true), wait + 250);
      });
    };
    const first = window.setTimeout(() => ask(), SETTLE_MS);
    const every = window.setInterval(() => ask(), EVERY_MS);
    const onShow = () => { if (!document.hidden) ask(); };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      live = false;
      window.clearTimeout(first);
      window.clearTimeout(again);
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [router, pin]);
  return null;
}
