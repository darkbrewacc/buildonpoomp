import type { ReactNode } from "react";
import { SCORE } from "@/lib/copy/groundwork";
import { int } from "@/lib/groundwork/format";
import { iconPath } from "@/lib/groundwork/list";
import type { IndexTile, Verdict } from "@/lib/groundwork/types";
import c from "./index-list.module.css";

// The three small pieces the index's list and a token's report share. No hooks and no state: they draw on the server.

const HEIGHT = 14;        // a bar's full height, in pixels
const LEAST = 3;          // the shortest bar of a part that scored, so it never reads as a part with nothing (1px)
const barHeight = (score: number): number => (score > 0 ? Math.max(LEAST, Math.round((HEIGHT * Math.min(score, 100)) / 100)) : 1);

/**
 * The five parts of a coin's score as five bars, in the order the report lists them, each from 0 to 100. One path of
 * upright strokes, one unit apart: the bar's width and the gap are the stylesheet's. Decorative: whatever draws it
 * says the five figures in words. Nothing until every part has a score.
 */
export function PartBars({ criteria, className }: { criteria: IndexTile["criteria"]; className?: string }): ReactNode {
  if (criteria.length === 0 || criteria.some((part) => part.score === null)) return null;
  const d = criteria.map((part, i) => `M${i + 0.5} ${HEIGHT}v-${barHeight(part.score ?? 0)}`).join("");
  return (
    <svg className={className ? `${c.partBars} ${className}` : c.partBars} viewBox={`0 0 ${criteria.length} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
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
