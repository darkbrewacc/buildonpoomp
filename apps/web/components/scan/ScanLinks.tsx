"use client";
import Link from "next/link";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { rememberOrigin } from "@/components/ui/dialog-origin";

/** Where the address of the coin last opened from the list is kept, for this tab only, until the list shows again. */
const OPENED = "scan:opened";

/**
 * A link that opens one of the scanner's views from inside the site. The view is a dialog that is a route: it reads
 * where it was opened from, so closing it goes back here instead of adding a step to the history. It also notes
 * which coin was opened, so the list can give focus back to that row when it shows again (ReturnFocus).
 */
export function OpenLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    rememberOrigin(event.currentTarget);
    try { window.sessionStorage.setItem(OPENED, href); } catch { /* storage is off: focus goes to the list's title, as before */ }
  };
  return <Link href={href} scroll={false} prefetch={false} className={className} data-open="" onClick={onClick}>{children}</Link>;
}

/**
 * Closing a coin's view shows the list again, mounted fresh, and the dialog puts focus on its title: the row that
 * was opened is a new element and would never get focus back, so a keyboard user would walk the filters and the
 * pager again for every coin. This gives focus to that coin's link once, after the dialog has opened, when the coin
 * is still on the page. It renders only a hidden mark to find the list by.
 */
export function ReturnFocus() {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let href: string | null = null;
    try {
      href = window.sessionStorage.getItem(OPENED);
      window.sessionStorage.removeItem(OPENED);
    } catch { href = null; }
    const list = mark.current?.closest("[data-scan='list']");
    if (!href || !list) return;
    const link = Array.from(list.querySelectorAll<HTMLAnchorElement>("a[data-open]")).find((a) => a.getAttribute("href") === href);
    // After this commit's effects, the dialog's own among them (it opens and focuses its title in one).
    if (link) window.setTimeout(() => { if (link.isConnected) link.focus(); }, 0);
  }, []);
  return <span ref={mark} hidden />;
}

/**
 * A link that changes what the open list shows (a filter, a page). It replaces the address instead of adding to the
 * history, so closing the list still goes back to where the visitor was before they opened it.
 * `off`: there is nowhere to turn to that way. The link stays where it is, marked unavailable, and does nothing:
 * removing it would drop the keyboard's focus to the page's body the moment the last page is reached.
 */
export function TurnLink({ href, className, current, off, children }: { href: string; className?: string; current?: boolean; off?: boolean; children: ReactNode }) {
  return (
    <Link href={href} replace scroll={false} prefetch={false} className={className} aria-current={current ? "true" : undefined} aria-disabled={off ? "true" : undefined}
      onClick={off ? (event: MouseEvent<HTMLAnchorElement>) => event.preventDefault() : undefined}>
      {children}
    </Link>
  );
}
