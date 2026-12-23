import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ToHome } from "@/components/scan/HomeList";
import { CONFIG } from "@/lib/config";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK } from "@/lib/network";
import { scanStatus } from "@/lib/scan";
import { scannerListHref } from "@/lib/scan-link";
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
// With the switch on the list is home itself (the owner's decision of 2026-12-09): this address sends a visitor to
// the same page of the list there (lib/scan.ts listPath), so an old link keeps its filter and its page. The query is
// read inside <Suspense>, so the redirect is streamed (a refresh line in the page) and works without scripts.
// With the builder index on too (the owner's change of 2026-12-23) home is the index and the list lives here: the list's
// slot (@list/scan/page.tsx) draws it in the home panel, and this page adds nothing on top.
export default function ScanPage({ searchParams }: Props) {
  if (!CONFIG.scanner) notFound();
  if (scannerListHref() !== null) return null;
  return <Suspense fallback={null}><ToHome query={searchParams} /></Suspense>;
}
