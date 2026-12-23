import type { CSSProperties } from "react";
import { YEAR } from "@/lib/copy/groundwork-screens-report";
import { int } from "@/lib/groundwork/format";
import type { Verdict } from "@/lib/groundwork/types";
import c from "./report.module.css";

/** The weeks the verdict reads: the last 90 days (lib/groundwork/score.ts, commits90). */
const RECENT = 13;
/** A year whose busiest week had fewer commits than this is drawn against this many, so a quiet year looks quiet. */
const LEAST_TOP = 10;

/**
 * One chart, one question: was this still being built over the last year? One bar a week, oldest first, on a scale
 * from 0 to the busiest week, whose figure is printed. The last 90 days stand on a band of the verdict's own colour.
 * A week with no commit is a dot on the line. The caption says the same facts in words; the drawing is hidden from
 * screen readers.
 */
export function YearChart({ weeks, verdict }: { weeks: number[]; verdict: Verdict }) {
  if (weeks.length === 0) return null;
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const max = Math.max(...weeks);
  const peak = weeks.lastIndexOf(max);
  const top = Math.max(max, LEAST_TOP);
  const firstRecent = Math.max(0, weeks.length - RECENT);
  return (
    <figure className={c.year} data-verdict={verdict}>
      <figcaption className={c.cap}>
        <span className={c.capTitle}>{YEAR.title}</span> <span>{YEAR.caption}</span>
        <span className="sr-only">
          {YEAR.spoken({ total: sum(weeks), recent: sum(weeks.slice(firstRecent)), active: weeks.filter((w) => w > 0).length, weeks: weeks.length, max, before: weeks.length - 1 - peak })}
        </span>
      </figcaption>
      <div className={c.chart} aria-hidden="true" style={{ "--weeks": weeks.length, "--recent": firstRecent + 1 } as CSSProperties}>
        <span className={c.band} />
        {weeks.map((n, i) => (
          <span key={i} className={c.bar} data-recent={i >= firstRecent ? "" : undefined} data-zero={n === 0 ? "" : undefined} style={{ gridColumn: i + 1, "--v": (n / top).toFixed(3) } as CSSProperties}>
            {i === peak && max > 0 ? <span className={c.peak}>{int(n)}</span> : null}
          </span>
        ))}
        <span className={c.axis} data-at="start">{YEAR.start}</span>
        <span className={c.axis} data-at="recent">{YEAR.recent}</span>
      </div>
    </figure>
  );
}
