/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { VERDICT_LABEL } from "@/lib/score";
import type { Verdict } from "@/lib/types";

export function Mark({ size = 22 }: { size?: number }) {
  // Three courses of a foundation, widest at the bottom.
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden="true">
      <rect x="7" y="3" width="8" height="4" fill="currentColor" />
      <rect x="4" y="9" width="14" height="4" fill="currentColor" />
      <rect x="1" y="15" width="20" height="4" fill="currentColor" />
    </svg>
  );
}

export function TopBar({ q = "" }: { q?: string }) {
  return (
    <header className="bar">
      <div className="column bar-in">
        <Link href="/" className="brand" aria-label="Groundwork, back to the index">
          <Mark />
          Groundwork
        </Link>
        <form className="search" action="/search" role="search">
          <label className="sr-only" htmlFor="q">
            Token name, symbol or address
          </label>
          <input id="q" name="q" defaultValue={q} placeholder="Token name, symbol or address" autoComplete="off" spellCheck={false} />
          <button className="btn" type="submit">
            Look up
          </button>
        </form>
      </div>
    </header>
  );
}

export function Avatar({ icon, symbol, large }: { icon: string | null; symbol: string; large?: boolean }) {
  const px = large ? 40 : 24;
  return (
    <span className={`avatar${large ? " lg" : ""}`} style={{ position: "relative" }} aria-hidden="true">
      {symbol.slice(0, 1).toUpperCase()}
      {icon && icon.startsWith("https://") ? (
        <img
          src={icon}
          alt=""
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : null}
    </span>
  );
}

export function VerdictPill({ verdict }: { verdict: Verdict }) {
  return <span className={`pill ${verdict}`}>{VERDICT_LABEL[verdict]}</span>;
}

function level(n: number, confirmed: boolean) {
  const i = n === 0 ? 0 : n < 5 ? 1 : n < 20 ? 2 : 3;
  return confirmed
    ? ["var(--pulse-none)", "var(--pulse-low)", "var(--pulse-mid)", "var(--pulse)"][i]
    : ["var(--pulse-none)", "var(--grey-low)", "var(--grey-mid)", "var(--grey-high)"][i];
}

/** The build pulse: one cell per week for the last 26 weeks, darker for more commits. */
export function Pulse({ weeks, confirmed }: { weeks: [number, number][] | null; confirmed: boolean }) {
  if (!weeks) return <span className="muted">–</span>;
  const last = weeks.slice(-26);
  const total = last.reduce((a, w) => a + w[1], 0);
  return (
    <svg className="pulse" width={129} height={16} viewBox="0 0 129 16" role="img" aria-label={`${total} commits in the last 26 weeks${confirmed ? "" : ", from code the project\u2019s site does not confirm"}`}>
      {last.map((w, i) => (
        <rect key={w[0]} x={i * 5} y={0} width={4} height={16} rx={1} fill={level(w[1], confirmed)} />
      ))}
    </svg>
  );
}

function niceStep(max: number) {
  const raw = Math.max(1, max) / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) || 10 * pow;
  return Math.max(1, Math.round(step));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Commits per week over the last 52 weeks, on a real time axis. Drawn in HTML
 * so the plot fills whatever height its card has. With no history it draws
 * the empty axes: a zero line and no bars.
 */
export function PulseChart({ weeks, confirmed }: { weeks: [number, number][]; confirmed: boolean }) {
  const empty = weeks.length === 0;
  const WEEK = 7 * 86400;
  const data: [number, number][] = empty
    ? Array.from({ length: 52 }, (_, i) => [Math.floor(Date.now() / 1000) - (51 - i) * WEEK, 0] as [number, number])
    : weeks;
  const max = Math.max(...data.map((w) => w[1]), 0);
  const step = niceStep(Math.max(max, 4));
  const yMax = step * Math.max(2, Math.ceil((max + 0.0001) / step));
  const ticks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, i) => i * step);
  const total = data.reduce((a, w) => a + w[1], 0);

  const labels: { left: number; text: string }[] = [];
  let lastMonth = -1;
  data.forEach((w, i) => {
    const d = new Date(w[0] * 1000);
    const m = d.getUTCMonth();
    if (m !== lastMonth) {
      if (lastMonth !== -1 && m % 2 === 0 && i < data.length - 3) {
        labels.push({ left: (i / data.length) * 100, text: m === 0 ? `Jan ${d.getUTCFullYear()}` : MONTHS[m] });
      }
      lastMonth = m;
    }
  });

  return (
    <div
      className="chart"
      role="img"
      aria-label={
        empty
          ? "Commits per week over the last 52 weeks: no history to show"
          : `Commits per week over the last 52 weeks: ${total} in total, ${max} in the busiest week`
      }
    >
      <div className="chart-y" aria-hidden="true">
        {ticks.map((v) => (
          <span key={v} className="num" style={{ bottom: `${(v / yMax) * 100}%` }}>
            {v}
          </span>
        ))}
      </div>
      <div className="chart-plot" aria-hidden="true">
        {ticks.map((v) => (
          <i key={v} className={v === 0 ? "base" : undefined} style={{ bottom: `${(v / yMax) * 100}%` }} />
        ))}
        <div className={`chart-bars${confirmed ? "" : " unconfirmed"}`}>
          {data.map((w) => (
            <span key={w[0]} style={{ height: `${(w[1] / yMax) * 100}%` }} />
          ))}
        </div>
      </div>
      <div className="chart-x" aria-hidden="true">
        {labels.map((l) => (
          <span key={l.left} style={{ left: `${l.left}%` }}>
            {l.text}
          </span>
        ))}
      </div>
    </div>
  );
}
