"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type MouseEvent, type ReactNode } from "react";
import { rememberOrigin } from "@/components/ui/dialog-origin";

/** Where the address of the report last opened from the list is kept, for this tab only, until the list shows again. */
const OPENED = "groundwork:opened";

/**
 * A tile of the index: one link to the token's report. The report is a dialog that is a route: it reads where it was
 * opened from, so closing it goes back here instead of adding a step to the history. It also notes which token was
 * opened, so focus can return to its tile (ReturnFocus). A press that opens another tab leaves this one alone.
 */
export function OpenTile({ href, mint, className, children, "aria-label": label }: { href: string; mint: string; className?: string; children: ReactNode; "aria-label"?: string }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    rememberOrigin(event.currentTarget);
    try { window.sessionStorage.setItem(OPENED, href); } catch { /* storage is off: focus goes to the panel's title */ }
  };
  return <Link href={href} scroll={false} prefetch={false} className={className} aria-label={label} data-open-tile={mint} onClick={onClick}>{children}</Link>;
}

/**
 * Closing a report shows the list again, which stayed mounted under it, and the dialog's close may leave focus on the
 * panel's title. This gives focus back to the tile the report was opened from, once, when that tile is still shown.
 * While the report's own address is showing it leaves the note alone. Print it once, inside the list. The coin
 * scanner's list does the same (components/scan/ScanLinks.tsx).
 */
export function ReturnFocus() {
  const pathname = usePathname();
  useEffect(() => {
    let href: string | null = null;
    try { href = window.sessionStorage.getItem(OPENED); } catch { href = null; }
    if (!href || window.location.pathname === href) return;
    try { window.sessionStorage.removeItem(OPENED); } catch { /* storage is off */ }
    const tile = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[data-open-tile]")).find((a) => a.getAttribute("href") === href);
    // After this commit's effects and the dialog's own close (which may give the panel's title focus first).
    if (tile) window.setTimeout(() => { if (tile.isConnected && tile.getClientRects().length > 0) tile.focus(); }, 0);
  }, [pathname]);
  return null;
}
