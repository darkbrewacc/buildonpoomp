import type { MetadataRoute } from "next";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const site = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export default function sitemap(): MetadataRoute.Sitemap {
  const rows = db()
    .prepare("SELECT mint, scored_at FROM tokens WHERE complete = 1 ORDER BY score DESC LIMIT 5000")
    .all() as { mint: string; scored_at: number | null }[];
  return [
    { url: `${site}/`, changeFrequency: "hourly", priority: 1 },
    ...rows.map((r) => ({
      url: `${site}/t/${r.mint}`,
      lastModified: r.scored_at ? new Date(r.scored_at) : undefined,
      changeFrequency: "daily" as const,
    })),
  ];
}
