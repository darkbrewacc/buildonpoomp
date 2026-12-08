import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ScanListBody, ScanListDialog, ScanListWaiting } from "@/components/scan/ScanList";
import { CONFIG } from "@/lib/config";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK } from "@/lib/network";
import { scanStatus } from "@/lib/scan";
import { readScanList } from "@/lib/scan-read";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// Only a title, a description and robots, all the site's own words (Next fills the share card's headline from the
// title). Not indexed: the list prints names strangers chose for their coins. The description ends on the view's
// status line, which names the network the scanner read (the newest page's read, the one the list opens on).
export async function generateMetadata(): Promise<Metadata> {
  if (!CONFIG.scanner) return {};
  const list = await readScanList({ filter: "all", dir: "first" });
  return { title: SCAN.listTitle, description: `${SCAN.listDescription} ${scanStatus(NETWORK, list.network, "list")}`, robots: { index: false } };
}

// The coin scanner's list (docs/SCANNER.md). It exists only while NEXT_PUBLIC_SCANNER_ENABLED is exactly "true":
// with the switch off this address is the not-found page, and nothing on the site links to it.
// The one page (the layout above) stays on screen; this route adds the list's dialog on top of it. The address's
// query (the filter, the page key) is read inside <Suspense>, so the frame never waits for it or for the database.
export default function ScanPage({ searchParams }: Props) {
  if (!CONFIG.scanner) notFound();
  return (
    <ScanListDialog query={searchParams}>
      <Suspense fallback={<ScanListWaiting />}><ScanListBody query={searchParams} /></Suspense>
    </ScanListDialog>
  );
}
