"use client";
import { useEffect, useRef, useState } from "react";
import { scanPicturePath, type Tone } from "@/lib/scan";
import c from "./home-list.module.css";

/**
 * A coin's picture in the list (spec S1.2, S2.4): the one place on the site that shows a picture of a stranger's
 * coin. Its source is only ever this site's own route (scanPicturePath), which fetches the picture once from one
 * IPFS gateway, shrinks it to a small still copy and serves it from this site: the visitor's browser never contacts
 * the picture's host. Under it, always, the coin's two letters on its tone, so the box never jumps and a picture
 * that does not come (the route answers "not found") leaves the letters. `picture` false: the coin names no picture
 * the route can fetch, and no <img> is drawn at all. Decorative: the coin's name stands beside it.
 */
export function ScanPicture({ mint, picture, letters, tone, size = 40 }: { mint: string; picture: boolean; letters: string; tone: Tone; size?: number }) {
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  // A picture that failed before the page's script started fired its error event to nobody: look once.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0 && el.currentSrc) setFailed(true);
  }, []);
  return (
    <span className={c.pic} data-tone={tone} data-size={size > 40 ? "l" : undefined} aria-hidden="true">
      <span className={c.letters}>{letters}</span>
      {picture && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img ref={img} className={c.picImg} src={scanPicturePath(mint)} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
      ) : null}
    </span>
  );
}
