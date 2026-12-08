"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import c from "./scan.module.css";

/**
 * The box a scanner table sits in. On a narrow screen the table is wider than the box, and the box scrolls sideways
 * so the page never does. Nothing on a phone shows that a box scrolls (a column can end exactly at its edge, and a
 * figure cut in half reads as another figure), so the box is measured here: only while its table really is wider
 * does it say so in one line under the table, and only then is it a stop for the Tab key (so the arrow keys can
 * scroll it) and a named region for a screen reader. A table that fits is only a table with its caption: no extra
 * stop, and no region that would say the caption a second time. Before the script runs, and without scripts, every
 * box is such a stop and no line shows. While columns are hidden past the right edge, the frame around the box carries
 * data-cut and that edge fades (scan.module.css), so a figure cut there reads as cut.
 */
export function ScrollBox({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState<boolean | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Columns are hidden past the right edge until the box is scrolled to its end (a pixel of rounding allowed).
    const edge = () => setMore(el.scrollWidth > el.clientWidth + 1 && Math.abs(el.scrollLeft) + el.clientWidth < el.scrollWidth - 1);
    // The observer reports once when it starts and again whenever the box or its table changes size.
    const watch = new ResizeObserver(() => { setWide(el.scrollWidth > el.clientWidth + 1); edge(); });
    watch.observe(el);
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    el.addEventListener("scroll", edge, { passive: true });
    return () => { watch.disconnect(); el.removeEventListener("scroll", edge); };
  }, []);
  const scrolls = wide !== false;
  return (
    <div className={c.scroll}>
      <div className={c.frame} data-cut={more ? "" : undefined}>
        <div ref={box} className={c.box} role={scrolls ? "region" : undefined} aria-label={scrolls ? label : undefined} tabIndex={scrolls ? 0 : undefined}>{children}</div>
      </div>
      {wide ? <p className={c.faint} data-scan-wide="">{hint}</p> : null}
    </div>
  );
}
