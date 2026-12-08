import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ScanCoinDialog } from "@/components/scan/ScanCoin";
import { CONFIG } from "@/lib/config";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK } from "@/lib/network";
import { coinPageTitle, scanStatus } from "@/lib/scan";
import { readScanCoin } from "@/lib/scan-read";

type Props = { params: Promise<{ mint: string }> };

// Never indexed: this is somebody else's coin. Only a title, a description and robots are named. Next fills the share
// card's headline (og:title, twitter:title) from this title, beside the site's own share picture, so the title is
// made of the site's words and the shortened mint only: never the name or ticker a stranger chose for the coin.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (!CONFIG.scanner) return {};
  const { mint } = await params;
  const read = await readScanCoin(mint);
  const robots = { index: false, follow: false };
  if (read.state === "missing") return { title: SCAN.missingTitle, robots };
  if (read.state === "down") return { title: SCAN.downTitle, robots };
  return { title: coinPageTitle(read.facts.coin.mint), description: `${SCAN.coinDescription} ${scanStatus(NETWORK, read.facts.network, "coin")}`, robots };
}

// One pump.fun coin as the scanner stored it (docs/SCANNER.md). It exists only while NEXT_PUBLIC_SCANNER_ENABLED is
// exactly "true": with the switch off this address is the not-found page, checked before anything is read.
// The mint is read inside <Suspense>, as on /coins/[mint]: the page behind never waits for it.
async function Coin({ params }: Props) {
  const { mint } = await params;
  return <ScanCoinDialog mint={mint} />;
}

export default function ScanCoinPage({ params }: Props) {
  if (!CONFIG.scanner) notFound();
  return <Suspense fallback={null}><Coin params={params} /></Suspense>;
}
