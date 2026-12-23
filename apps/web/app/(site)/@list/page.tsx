import { Suspense } from "react";
import { IndexListBody, IndexListWaiting } from "@/components/groundwork/IndexList";
import { HomeListBody, HomeListWaiting } from "@/components/scan/HomeList";
import { CONFIG } from "@/lib/config";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// The coin scanner's list on home (spec S1.4, the owner's decision of 2026-12-09): this slot matches "/" only, and
// the site layout hands it to the home panel. With the switch off it is nothing, and the layout does not pass it on.
// Never notFound() here: a slot that is not found makes home itself the not-found page. The address's query is read
// inside <Suspense>, so the page's frame never waits for it or for the database.
// The builder index comes first when its switch is on (the owner's change of 2026-12-23): "/" is then its list.
export default function ListSlot({ searchParams }: Props) {
  if (CONFIG.groundwork) return <Suspense fallback={<IndexListWaiting />}><IndexListBody query={searchParams} live /></Suspense>;
  if (!CONFIG.scanner) return null;
  return <Suspense fallback={<HomeListWaiting />}><HomeListBody query={searchParams} live /></Suspense>;
}
