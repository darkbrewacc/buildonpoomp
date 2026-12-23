import { Suspense } from "react";
import { IndexListBody, IndexListWaiting } from "@/components/groundwork/IndexList";
import { HomeListBody, HomeListWaiting } from "@/components/scan/HomeList";
import { CONFIG } from "@/lib/config";

// What the list slot shows on a hard load of any other address of the site (a coin's view, /launch's dialog): the
// newest page under the dialog, with no pin and no refresh, so it never changes that address. Closing the dialog goes
// to home, where the slot's own page takes over and reads again.
// With the builder index's switch on it is the index's first page, on the same terms (a token's report on a hard load).
export default function ListDefault() {
  if (CONFIG.groundwork) return <Suspense fallback={<IndexListWaiting />}><IndexListBody live={false} /></Suspense>;
  if (!CONFIG.scanner) return null;
  return <Suspense fallback={<HomeListWaiting />}><HomeListBody live={false} /></Suspense>;
}
