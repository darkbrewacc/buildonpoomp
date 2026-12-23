import type { ReactNode } from "react";
import { PlusIcon } from "@/components/ui/icons";
import { TREND } from "@/lib/copy/groundwork-screens-report";
import { ago, day, int, lineOf, usd } from "@/lib/groundwork/format";
import type { IndexHistory } from "@/lib/groundwork/types";
import c from "./report.module.css";

type Line = { at: number; value: number }[];
const DAY = 86_400_000;
/** Readings further apart than this are not joined: the line has a gap where nothing was read. */
const GAP = 3 * DAY;

/** The line as one path in a box of 100 by 100, time from left to right, from its lowest value to its highest. */
export function pathOf(line: Line): string {
  const values = line.map((p) => p.value);
  const [low, high, first, last] = [Math.min(...values), Math.max(...values), line[0].at, line[line.length - 1].at];
  const x = (at: number) => (last === first ? 50 : ((at - first) / (last - first)) * 100);
  const y = (v: number) => (high === low ? 50 : 100 - ((v - low) / (high - low)) * 100);
  const xy = (p: Line[number]) => `${+x(p.at).toFixed(2)} ${+y(p.value).toFixed(1)}`;
  // a reading alone between two gaps is a dot: a line of no length with round ends
  return line.map((p, i) => (i > 0 && p.at - line[i - 1].at <= GAP ? `L${xy(p)}` : `M${xy(p)}h0`)).join("");
}
const Drawing = ({ line, className }: { line: Line; className: string }) => (
  <svg className={className} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d={pathOf(line)} vectorEffect="non-scaling-stroke" /></svg>
);

function Chart({ title, line, print, now }: { title: string; line: Line; print: (v: number) => string; now: number }) {
  const values = line.map((p) => p.value);
  const [first, last] = [line[0], line[line.length - 1]];
  const at = (t: number) => new Date(t).toISOString();
  const [from, to] = [day(at(first.at)) as string, ago(at(last.at), now) as string];
  return (
    <figure className={c.lineChart}>
      <figcaption className={c.lineHead}>
        <span className={c.capTitle}>{title}</span>
        <span className="sr-only">{TREND.spoken({ from, to, first: print(first.value), last: print(last.value) })}</span>
        <span className="nums">{TREND.high(print(Math.max(...values)))}</span>
      </figcaption>
      <Drawing line={line} className={c.line} />
      <p className={`${c.lineFoot} nums`}><span aria-hidden="true">{from}</span><span>{TREND.low(print(Math.min(...values)))}</span><span aria-hidden="true">{to}</span></p>
    </figure>
  );
}

/**
 * The stored readings of price and holders. Closed, one row with the price's line in small; open, one chart for each. A
 * coin with too few readings has no line and says when the first was made: a point is never made up.
 */
export function Trend({ history, now }: { history: IndexHistory; now: number }): ReactNode {
  const price = lineOf(history.points, "priceUsd");
  const holders = lineOf(history.points, "holders");
  const small = price ?? holders;
  if (small === null) return <p className={c.noLine}><span className={c.partName}>{TREND.title}</span> <span>{TREND.waiting(history.points.length, day(history.since))}</span></p>;
  return (
    <details className={c.part} data-part="trend">
      <summary className={c.summary}>
        <span className={c.partName}>{TREND.of(price ? "price" : "holders")}</span>{" "}
        <span className={c.weight}>{TREND.days((small[small.length - 1].at - small[0].at) / DAY)}</span>{" "}
        <Drawing line={small} className={c.spark} />
        <span className={c.chevron} aria-hidden="true"><PlusIcon /></span>
      </summary>
      <div className={c.partBody}>
        <div className={c.lines}>
          {price ? <Chart title={TREND.price} line={price} print={(v) => usd(v) ?? ""} now={now} /> : null}
          {holders ? <Chart title={TREND.holders} line={holders} print={int} now={now} /> : null}
        </div>
        <p className={c.counts}>{TREND.caption}</p>
      </div>
    </details>
  );
}
