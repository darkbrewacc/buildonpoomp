import { Suspense } from "react";
import { HomeListBody, HomeListWaiting } from "@/components/scan/HomeList";
import { scannerListHref } from "@/lib/scan-link";
import ListDefault from "../default";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// The list slot at /scan: the coin scanner's list, in the home panel, while the builder index has home (both switches
// on, lib/scan-link.ts). It is the same list with the same pager, pin and refresh; its pages are addresses of /scan.
// In every other case this address has no list of its own (it sends to home, or is the not-found page), and the slot
// shows what it shows at any address without one. Never notFound() here, as in the slot's own page (../page.tsx).
export default function ScanListSlot({ searchParams }: Props) {
  if (scannerListHref() === null) return <ListDefault />;
  return <Suspense fallback={<HomeListWaiting />}><HomeListBody query={searchParams} live /></Suspense>;
}
