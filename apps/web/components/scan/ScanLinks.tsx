"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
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
 * Closing a coin's view shows the list again. The list on home stays mounted under the coin's view (a parallel
 * route), and the dialog's close gives focus to the panel's title when it fell to the body, so a keyboard user would
 * walk the filters and the pager again for every coin. This gives focus to that coin's link once, each time the
 * address comes back from the coin's view, when the coin is still on the page; while the coin's own address is
 * showing it leaves the note alone. It renders only a hidden mark to find the list by.
 */
export function ReturnFocus() {
  const mark = useRef<HTMLSpanElement>(null);
  const pathname = usePathname();
  useEffect(() => {
    let href: string | null = null;
    try { href = window.sessionStorage.getItem(OPENED); } catch { href = null; }
    // still on the coin's own view (or nothing was opened): nothing to give back yet
    if (!href || window.location.pathname === href) return;
    try { window.sessionStorage.removeItem(OPENED); } catch { /* storage is off */ }
    const list = mark.current?.closest("[data-scan='list']");
    if (!list) return;
    const link = Array.from(list.querySelectorAll<HTMLAnchorElement>("a[data-open]")).find((a) => a.getAttribute("href") === href);
    // After this commit's effects and the dialog's own close (which may give the panel's title focus first).
    if (link) window.setTimeout(() => { if (link.isConnected && !link.closest("[hidden]")) link.focus(); }, 0);
  }, [pathname]);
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
