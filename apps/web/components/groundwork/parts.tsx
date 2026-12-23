import type { ReactNode } from "react";
import { SCORE } from "@/lib/copy/groundwork";
import { int } from "@/lib/groundwork/format";
import { iconPath } from "@/lib/groundwork/list";
import type { IndexTile, Verdict } from "@/lib/groundwork/types";
import c from "./index-list.module.css";

// The three small pieces the index's list and a token's report share. No hooks and no state: they draw on the server.

const BARS = 26;          // two weeks to a bar
const HEIGHT = 14;        // the strip's height, in pixels
const FULL = 60;          // this many commits in two weeks, or more, is a full bar: one scale for every row
const LEAST = 3;          // the shortest bar that holds a commit, so it never reads as an empty fortnight (1px)

/** The year's commits, oldest first, as 26 two-week sums counted back from the newest week. */
const fortnights = (weeks: number[]): number[] =>
  Array.from({ length: BARS }, (_, i) => {
    const end = weeks.length - (BARS - 1 - i) * 2;
    return Math.max(0, weeks[end - 1] ?? 0) + Math.max(0, weeks[end - 2] ?? 0);
  });
const barHeight = (commits: number): number => (commits > 0 ? Math.max(LEAST, Math.round(HEIGHT * Math.sqrt(Math.min(commits, FULL) / FULL))) : 1);

/**
 * The last year's commits as a strip of 26 bars, on the one scale every row shares (the square root of the commits).
 * One path of upright strokes: the bar's width and the gap are the stylesheet's (a stroke that does not scale over a
 * viewBox that does), so a narrow tile gets thinner bars and never fewer. Decorative: whatever draws it says the
 * commits in words. Null: no public code was read, and nothing is drawn.
 */
export function Pulse({ weeks, className }: { weeks: number[] | null; className?: string }): ReactNode {
  if (weeks === null) return null;
  const d = fortnights(weeks).map((n, i) => `M${i + 0.5} ${HEIGHT}v-${barHeight(n)}`).join("");
  return (
    <svg className={className ? `${c.pulse} ${className}` : c.pulse} viewBox={`0 0 ${BARS} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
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
