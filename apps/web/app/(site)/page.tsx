import type { Metadata, ResolvingMetadata } from "next";
import { CONFIG } from "@/lib/config";
import { META } from "@/lib/copy/groundwork-screens-home";
import { NETWORK, statusSentence } from "@/lib/network";

// While the builder index is home (its switch, the owner's change of 2026-12-23) the page says what the index is.
const title = CONFIG.groundwork ? META.title : "build on poomp: launch on pump.fun, on your own terms";
const description = CONFIG.groundwork ? `${META.description} ${statusSentence(NETWORK)}` : `Write your own fee rules on an independent launcher. Your coin lives on pump.fun; its creator fees go to a vault that buys back, burns and pays holders by rules you lock at launch. ${statusSentence(NETWORK)}`;

// Home names its own openGraph and twitter, and Next.js replaces a parent's object whole instead of merging into it,
// so the share picture the root takes from app/opengraph-image.tsx would be dropped here (it was, on every link to
// home, /launch and /coins). The picture is read from the parent and named again: the same absolute address (through
// metadataBase, with the build's hash), size, type and alt as every other page, all from the one file that draws it.
export async function generateMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  const images = (await parent).openGraph?.images;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: "/" },
    openGraph: { type: "website", url: "/", siteName: "build on poomp", title, description, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

// The page itself is the layout beside this file (the panels). This route adds nothing on top of it.
export default function Home() {
  return null;
}
