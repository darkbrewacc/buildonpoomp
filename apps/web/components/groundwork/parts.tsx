import type { ReactNode } from "react";
import { SCORE } from "@/lib/copy/groundwork";
import { change, int, way } from "@/lib/groundwork/format";
import { iconPath } from "@/lib/groundwork/list";
import type { IndexTile, Verdict } from "@/lib/groundwork/types";
import c from "./index-list.module.css";

// The small pieces the index's list and a token's report share. No hooks and no state: they draw on the server.

/** The link Jupiter's licence asks for, wherever its figures are printed. */
export const JUPITER_URL = "https://jup.ag";

/**
 * A change in percent: a small arrow, the sign and the figure, so its colour never carries the meaning alone. A flat one
 * has no arrow. `words`: the same for a screen reader; without them the figure is read as it stands (a tile's link has
 * its own name).
 */
export function Move({ value, words }: { value: number; words?: string }): ReactNode {
  const to = way(value);
  return (
    <span className={`${c.move} nums`} data-way={to}>
      {to === "flat" ? null : <svg className={c.arrow} viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M5 1.5 9 8.5H1z" /></svg>}
      <span aria-hidden={words ? "true" : undefined}>{change(value)}</span>
      {words ? <span className="sr-only">{words}</span> : null}
    </span>
  );
}

/**
 * A token's picture: the small copy the reader stored, from this site's own address, over its two letters on their
 * tone. The letters are always there, so the box never jumps and a picture that does not come leaves them. Decorative:
 * the name stands beside it.
 */
export function TokenPic({ tile, size }: { tile: Pick<IndexTile, "mint" | "letters" | "tone" | "icon">; size: "row" | "report" }): ReactNode {
  const px = size === "report" ? 56 : 40;
  return (
    <span className={c.pic} data-tone={tile.tone} data-size={size} aria-hidden="true">
      <span className={c.letters}>{tile.letters}</span>
      {tile.icon ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className={c.picImg} src={iconPath(tile.mint)} alt="" width={px} height={px} loading="lazy" decoding="async" draggable={false} />
      ) : null}
    </span>
  );
}

/** The score, on the fill of its verdict. The verdict itself is always in words beside it. Nothing while it is not scored. */
export function ScoreBadge({ verdict, score }: { verdict: Verdict; score: number | null }): ReactNode {
  if (verdict === "scanning" || score === null) return null;
  return (
    <span className={c.badge} data-verdict={verdict}>
      <span aria-hidden="true" className="nums">{int(score)}</span>
      <span className="sr-only">{SCORE.spoken(score)}</span>
    </span>
  );
}
