"use client";
import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "@/components/ui/icons";
import { FILTERS, SCAN } from "@/lib/copy/scan";
import { MCAP, SCORE } from "@/lib/copy/score";
import { HOME_LIST_PATH, SCAN_FILTERS, homeLinks, homeMessage, homePageStatus, homePin, homeShortTop, listPath, visibleWindow, type HomeList, type HomeTile } from "@/lib/scan";
import { CopyAddress } from "./CopyAddress";
import { ScanAge, useListClock } from "./ScanAge";
import { OpenLink, ReturnFocus, TurnLink } from "./ScanLinks";
import { ScanPicture } from "./ScanPicture";
import { ScanPulse } from "./ScanPulse";
import c from "./home-list.module.css";

/**
 * The coin scanner's list on home (spec S1.1 to S1.3, the owner's decision of 2026-12-09), in the browser.
 * The server read a batch of up to HOME_BATCH coins; this shows the ones that fit the sheet in whole rows, measured
 * before the first paint and again whenever the sheet changes size, and builds the pager from the tiles shown
 * (lib/scan.ts visibleWindow and homeLinks). Without scripts (and on the server) every tile of the batch shows and the
 * panel scrolls inside its card, with the pager built from the whole batch.
 *
 * `live` false (the list under a coin's view on a hard load, app/(site)/@list/default.tsx): no pin, no refresh and no
 * address change; it is only the newest page, drawn under the dialog.
 */
export function HomeListView({ list, live, foot }: { list: HomeList; live: boolean; foot: ReactNode }) {
  const router = useRouter();
  const { current } = usePanel();
  const box = useRef<HTMLOListElement>(null);
  const [fit, setFit] = useState<number>(Number.POSITIVE_INFINITY);
  // what the copy button last said, and a count, so the same line twice (a second copy, a second failure) is read again
  const [said, setSaid] = useState({ line: "", n: 0 });
  const now = useListClock();
  const n = list.tiles.length;
  const dir = list.page.dir;

  // How many tiles fit in whole rows. Tiles in one grid row stretch to the row, so a row that is cut is cut for every
  // tile in it. On a page turned towards newer coins the tiles shown are the last ones, so the count is checked again
  // for those (a low score's third line makes a row taller). The DOM is left exactly as the next render draws it.
  useLayoutEffect(() => {
    const ol = box.current;
    if (!ol || n === 0) return;
    const measure = () => {
      const height = ol.clientHeight;
      if (height === 0) return; // the panel is hidden: measure when it shows (the observer fires then)
      const items = Array.from(ol.children) as HTMLElement[];
      if (items.length !== n) return;
      const show = (k: number) => {
        const w = visibleWindow(dir, n, k);
        items.forEach((li, i) => { li.hidden = i < w.start || i >= w.end; });
        return w;
      };
      const bottom = (el: HTMLElement) => el.offsetTop + el.offsetHeight;
      let k = n;
      for (let round = 0; round < 8; round++) {
        const w = show(k);
        let whole = 0;
        for (let i = w.start; i < w.end && bottom(items[i]) <= height + 0.5; i++) whole++;
        if (whole >= w.end - w.start) break;
        k = Math.max(1, whole);
        if (whole <= 1) { show(k); break; }
      }
      let room = k;
      if (k === n) {
        // Every tile fits: how many would (a short page at the newest end is then read from its first tile, homeShortTop).
        const style = getComputedStyle(ol);
        const cols = Math.max(1, style.gridTemplateColumns.split(" ").filter(Boolean).length);
        const gap = Number.parseFloat(style.rowGap) || 0;
        const rows = Math.ceil(n / cols);
        const used = bottom(items[n - 1]);
        const rowHeight = (used - items[0].offsetTop + gap) / rows;
        const extra = rowHeight > 0 ? Math.max(0, Math.floor((height - used + gap) / rowHeight)) : 0;
        room = (rows + extra) * cols;
      }
      setFit(room);
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(ol);
    let gone = false;
    document.fonts?.ready.then(() => { if (!gone) measure(); });
    return () => { gone = true; observer.disconnect(); };
  }, [list, n, dir]);

  const win = visibleWindow(dir, n, fit);
  const links = homeLinks(list, win);
  const pin = live ? homePin(list, win) : null;
  const message = homeMessage(list);
  const caption = SCAN.caption(FILTERS[list.page.filter]);
  const say = useCallback((line: string) => setSaid((was) => ({ line, n: was.n + 1 })), []);

  // A page turned back to the newest end that holds fewer coins than fit: shown from its first tile at once, so it fills.
  useEffect(() => {
    if (!live || current !== "top" || !Number.isFinite(fit)) return;
    const top = homeShortTop(list, fit);
    if (!top || window.location.pathname !== HOME_LIST_PATH) return;
    const to = `${listPath(top)}${window.location.hash}`;
    startTransition(() => router.replace(to, { scroll: false }));
  }, [live, current, fit, list, router]);

  return (
    <section className={c.sheet} data-field="paper" data-ui="" data-scan="list" data-state={list.state} aria-labelledby="scan-list-title">
      <div className={c.bar}>
        <h2 id="scan-list-title" className={c.title}>{SCAN.listTitle}</h2>
        <nav aria-label={SCAN.filtersLabel}>
          <ul className={c.filters}>
            {SCAN_FILTERS.map((filter) => (
              <li key={filter}><TurnLink href={listPath({ filter, dir: "first" })} className={c.pill} current={filter === list.page.filter}>{FILTERS[filter]}</TurnLink></li>
            ))}
          </ul>
        </nav>
        <nav className={c.pager} aria-label={SCAN.pagerLabel}>
          {/* On a phone each link is its icon, its words read to a screen reader; wider, the words show. */}
          <TurnLink href={links.newer.href} off={links.newer.off} className={c.pill}><ChevronLeftIcon className={c.turnIcon} /><span className={c.turnWords}>{SCAN.newer}</span></TurnLink>
          <TurnLink href={links.older.href} off={links.older.off} className={c.pill}><ChevronRightIcon className={c.turnIcon} /><span className={c.turnWords}>{SCAN.older}</span></TurnLink>
          <TurnLink href={links.newest.href} off={links.newest.off} className={c.pill}><ArrowLeftIcon className={c.turnIcon} /><span className={c.turnWords}>{SCAN.newest}</span></TurnLink>
        </nav>
      </div>
      <p className="sr-only" role="status">{homePageStatus(list, win)}</p>
      {message ? (
        <p className={c.message} role="status">{message}</p>
      ) : (
        <ol ref={box} className={c.tiles} aria-label={caption}>
          {list.tiles.map((tile, i) => (
            <li key={tile.key} hidden={i < win.start || i >= win.end}>
              <Tile tile={tile} now={now} say={say} />
            </li>
          ))}
        </ol>
      )}
      <div className={c.foot}>{foot}</div>
      <p className="sr-only" role="status"><span key={said.n}>{said.line}</span></p>
      <ReturnFocus />
      {live ? <ScanPulse home pin={pin ? listPath(pin) : undefined} /> : null}
    </section>
  );
}

/** One coin: two lines, a third for a low score. The name's link covers the tile; the copy button sits above it. */
function Tile({ tile, now, say }: { tile: HomeTile; now: number | null; say: (line: string) => void }) {
  const { score } = tile;
  const low = score.kind === "scored" && score.low;
  return (
    <div className={c.tile} data-low={low ? "" : undefined}>
      <ScanPicture mint={tile.mint} picture={tile.picture !== null} letters={tile.letters} tone={tile.tone} />
      <div className={c.line1}>
        <OpenLink href={tile.href} className={c.open}>{tile.name}</OpenLink>
        {tile.ticker ? <span className={c.ticker}>{tile.ticker}</span> : null}
        {score.kind === "scored" ? (
          <span className={c.badge} data-low={score.low ? "" : undefined}>
            <span aria-hidden="true" className="nums">{score.value}</span>
            <span className="sr-only">{score.low ? SCORE.badgeLow(String(score.value)) : SCORE.badge(String(score.value))}</span>
          </span>
        ) : (
          <span className={c.unscored}>
            <span aria-hidden="true">{SCORE.notScored}</span>
            <span className="sr-only">{SCORE.notScoredSpoken}</span>
          </span>
        )}
      </div>
      <p className={c.line2}>
        <span className={`${c.mc} nums`}>
          <span className={c.mcLabel} aria-hidden="true">{MCAP.label}</span>
          <span className="sr-only">{MCAP.spoken} </span>
          {tile.mc.text}
        </span>
        <ScanAge createdAt={tile.createdAt} age={tile.age} spoken={tile.ageSpoken} now={now} />
        <span className={c.addr}>{tile.shortMint}</span>
      </p>
      {low && score.kind === "scored" && score.reason ? (
        <p className={c.reason}>
          <span className={c.reasonText}>{score.reason}</span>
          {score.more > 0 ? (
            <span className={c.more}>
              <span aria-hidden="true">{SCORE.more(String(score.more))}</span>
              <span className="sr-only">{SCORE.moreSpoken(score.more)}</span>
            </span>
          ) : null}
        </p>
      ) : null}
      <CopyAddress address={tile.mint} coin={tile.name} say={say} />
    </div>
  );
}
