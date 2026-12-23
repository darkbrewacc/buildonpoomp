import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { NotAddressDialog, ReportDialog } from "@/components/groundwork/Report";
import { CONFIG } from "@/lib/config";
import { NO_REPORT, REPORT } from "@/lib/copy/groundwork-screens-report";
import { shortMint } from "@/lib/groundwork/format";
import { readIndexReport } from "@/lib/groundwork/read";
import { searchWords } from "@/lib/groundwork/rows";

type Props = { params: Promise<{ mint: string }> };

/** True when the text is one whole token address, exactly as it stands: the same test the read makes. */
const isMint = (text: string) => searchWords(text).mint === text;

// Never indexed: this is somebody else's token. Only a title, a description and robots are named. Next fills the
// share card's headline from this title, so it is made of the site's words and the shortened address only: never the
// name or ticker a stranger chose for the token (as on /scan/[mint]).
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (!CONFIG.groundwork) return {};
  const { mint } = await params;
  const robots = { index: false, follow: false };
  if (!isMint(mint)) return { title: NO_REPORT.notAddressTitle, robots };
  const read = await readIndexReport(mint);
  if (read.state === "missing") return { title: NO_REPORT.missingTitle, robots };
  if (read.state !== "ok") return { title: read.state === "off" ? NO_REPORT.offTitle : NO_REPORT.downTitle, robots };
  return { title: REPORT.pageTitle(shortMint(mint)), description: REPORT.description, robots };
}

// One token's report from the builder index. It exists only while NEXT_PUBLIC_GROUNDWORK_ENABLED is exactly "true":
// with the switch off this address is the not-found page, checked before anything is read. The address is read inside
// <Suspense>, as on /scan/[mint], so the page behind never waits for it; text that is not an address gets a dialog that says so.
async function Token({ params }: Props) {
  const { mint } = await params;
  if (!isMint(mint)) return <NotAddressDialog />;
  return <ReportDialog mint={mint} />;
}

export default function CheckPage({ params }: Props) {
  if (!CONFIG.groundwork) notFound();
  return <Suspense fallback={null}><Token params={params} /></Suspense>;
}
