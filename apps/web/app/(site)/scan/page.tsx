import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ScanListBody, ScanListDialog, ScanListWaiting } from "@/components/scan/ScanList";
import { CONFIG } from "@/lib/config";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK, statusSentence } from "@/lib/network";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// Only a title, a description and robots, all the site's own words (Next fills the share card's headline from the
// title). Not indexed: the list prints names strangers chose for their coins.
export function generateMetadata(): Metadata {
  if (!CONFIG.scanner) return {};
  return { title: SCAN.listTitle, description: `${SCAN.listDescription} ${statusSentence(NETWORK)}`, robots: { index: false } };
}

// The coin scanner's list (docs/SCANNER.md). It exists only while NEXT_PUBLIC_SCANNER_ENABLED is exactly "true":
// with the switch off this address is the not-found page, and nothing on the site links to it.
// The one page (the layout above) stays on screen; this route adds the list's dialog on top of it. The address's
// query (the filter, the page key) is read inside <Suspense>, so the frame never waits for it or for the database.
export default function ScanPage({ searchParams }: Props) {
  if (!CONFIG.scanner) notFound();
  return (
    <ScanListDialog>
      <Suspense fallback={<ScanListWaiting />}><ScanListBody query={searchParams} /></Suspense>
    </ScanListDialog>
  );
}
