"use client";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type ToggleEvent } from "react";
import { TurnLink } from "@/components/scan/ScanLinks";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/ui/icons";
import { FILTER_LABELS, LIST, LOOKUP, rangeText } from "@/lib/copy/groundwork";
import { INDEX, matches } from "@/lib/copy/groundwork-screens-home";
import { int } from "@/lib/groundwork/format";
import { INDEX_LIST_ID, INDEX_PATH, indexPath, windowOf } from "@/lib/groundwork/list";
import { INDEX_BATCH, INDEX_FILTERS, type IndexCounts, type IndexFilter, type IndexList } from "@/lib/groundwork/types";
import { sayResult } from "./IndexSearch";
import { LookupButton } from "./LookupButton";
import { ReturnFocus } from "./links";
import c from "./index-list.module.css";

/** A row may grow this many pixels past its own height, so the last row ends where the list does. */
const GROW = 8;
const FRESH_MS = 5 * 60_000;   // an open list is read again at most this often
const LOOK_MS = 30_000;        // how often it looks whether that time has come

type Props = Pick<IndexList, "state" | "page" | "total" | "counts" | "readAt" | "unknownMint"> & {
  /** True when the background reader has never worked against this database. */
  unread: boolean;
  /** The rows the server drew, in order. */
  rows: { key: string; row: ReactNode }[];
  foot: ReactNode;
  live: boolean;
};

/**
 * The builder index's list, in the browser. The server drew up to INDEX_BATCH rows; this shows the ones that fit the
 * sheet in whole rows, measured before the first paint and again whenever the sheet changes size (the coin scanner's
 * method, components/scan/HomeListView.tsx), and turns the page by the number shown. Without scripts every row shows
 * and the page scrolls. Filters and pages are links with real addresses that replace the address they leave.
 */
export function IndexView({ state, page, total, counts, readAt, unread, unknownMint, rows, foot, live }: Props) {
  const sheet = useRef<HTMLElement>(null);
  const box = useRef<HTMLOListElement>(null);
  const pills = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState<number>(Number.POSITIVE_INFINITY);
  const n = rows.length;
  const titleId = useId();

  useLayoutEffect(() => {
    const root = sheet.current;
    if (!root) return;
    const measure = () => {
      if (root.clientWidth === 0) return; // the panel is hidden: measured when it shows (the observer fires then)
      // The filters first, since they set the height of the bar: one line of pills, or the one control.
      const list = pills.current;
      if (list) {
        root.dataset.filters = "row";
        if (list.scrollWidth > list.clientWidth + 1) root.dataset.filters = "menu";
      }
      const ol = box.current;
      if (!ol || n === 0) return;
      const items = Array.from(ol.children) as HTMLElement[];
      if (items.length !== n) return;
      ol.style.gridAutoRows = "";
      for (const li of items) li.hidden = false;
      // Heights are read as laid out, in fractions of a pixel: a panel that is still scaling in reads the same.
      const laid = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).height) || 0;
      const height = laid(ol);
      const style = getComputedStyle(ol);
      const cols = Math.max(1, style.gridTemplateColumns.split(" ").filter(Boolean).length);
      const gap = Number.parseFloat(style.rowGap) || 0;
      // Every tile is two lines tall, so the tallest is the row's height for all of them.
      const tall = Math.max(...items.map(laid));
      if (height === 0 || tall === 0) return;
      const lines = Math.max(1, Math.floor((height + gap + 0.5) / (tall + gap)));
      const share = Math.floor((height - (lines - 1) * gap) / lines);
      ol.style.gridAutoRows = `${Math.max(tall, Math.min(tall + GROW, share))}px`;
      const room = lines * cols;
      items.forEach((li, i) => { li.hidden = i >= room; }); // as the next render draws it
      setFit(room);
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(root);
    if (box.current) observer.observe(box.current);
    let gone = false;
    document.fonts?.ready.then(() => { if (!gone) measure(); });
    return () => { gone = true; observer.disconnect(); };
  }, [n, rows, counts]);

  // What changed is read out by the search field's own status line, which stays mounted while lists come and go.
  // The first list a visitor lands on is not news.
  const message = messageOf({ state, page, total, unread, unknownMint });
  const news = message ?? matches(total, page.q !== "");
  const win = windowOf(page.from, total, fit, INDEX_BATCH);
  const range = rangeText(win.first, win.last, total);
  const title = useRef<HTMLHeadingElement>(null);
  const pressed = useRef(false);   // something in the message block was pressed, and may leave the page with it
  const before = useRef<{ news: string; show: IndexFilter; q: string; from: number; unknownMint: string | null } | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { news, show: page.show, q: page.q, from: page.from, unknownMint };
    if (!was) return;
    // A token asked for from here is in the list now: the button that asked is gone, so the list says what came of it.
    const queued = was.unknownMint !== null && unknownMint === null && was.q === page.q && message === null;
    if (queued) sayResult(`${LOOKUP.queued} ${news}`);
    else if (was.news !== news || was.show !== page.show || was.q !== page.q) sayResult(news);
    else if (was.from !== page.from && message === null) sayResult(range);
    // The control that was pressed left with the message: focus goes to the list's title, not to the top of the page.
    if (message === null && pressed.current) {
      if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
      pressed.current = false;
    }
  }, [news, page.show, page.q, page.from, unknownMint, message, range]);

  useFresh(live, readAt);

  const at = (from: number | null) => indexPath({ ...page, from: from ?? page.from });
  const listed = counts !== null && counts.all > 0;

  return (
    <section ref={sheet} id={INDEX_LIST_ID} className={c.sheet} data-field="paper" data-ui="" data-index="list" data-state={state} aria-labelledby={titleId}>
      <div className={c.bar}>
        <h2 ref={title} id={titleId} tabIndex={-1} className={c.title}>{INDEX.title}</h2>
        {listed ? (
          <>
            <nav className={c.pillNav} aria-label={INDEX.filters}>
              <ul ref={pills} className={c.pills}><Filters counts={counts} show={page.show} q={page.q} /></ul>
            </nav>
            <FilterMenu counts={counts} show={page.show} q={page.q} />
          </>
        ) : null}
      </div>
      {message ? (
        <div className={c.message} onClick={() => { pressed.current = true; }}>
          <p>{message}</p>
          {unknownMint ? <LookupButton mint={unknownMint} /> : state === "ok" && page.show !== "all" ? <TurnLink href={indexPath({ show: "all", q: page.q, from: 0 })} className={c.showAll}>{page.q !== "" ? INDEX.searchAll : INDEX.showAll}</TurnLink> : null}
        </div>
      ) : (
        <>
          <ol ref={box} className={c.tiles} aria-label={INDEX.caption}>
            {rows.map(({ key, row }, i) => <li key={key} hidden={i >= win.count}>{row}</li>)}
          </ol>
          <nav className={c.pager} aria-label={INDEX.pager}>
            <TurnLink href={at(win.prev)} off={win.prev === null} className={c.turn}><ChevronLeftIcon className={c.turnIcon} /><span className="sr-only">{INDEX.previous}</span></TurnLink>
            <p className={`${c.range} nums`}>{range}</p>
            <TurnLink href={at(win.next)} off={win.next === null} className={c.turn}><ChevronRightIcon className={c.turnIcon} /><span className="sr-only">{INDEX.next}</span></TurnLink>
          </nav>
        </>
      )}
      <div className={c.foot}>{foot}</div>
      <ReturnFocus />
    </section>
  );
}

/** The one line that stands where the rows would, or null when there are rows. */
function messageOf({ state, page, total, unread, unknownMint }: Pick<Props, "state" | "page" | "total" | "unread" | "unknownMint">): string | null {
  if (state === "off") return LIST.off;
  if (state === "down") return LIST.down;
  if (unknownMint) return LIST.unknownMint;
  if (state === "empty") return unread ? `${LIST.empty} ${LIST.readerNever}` : LIST.empty;
  if (total > 0) return null;
  return page.q !== "" ? LIST.noMatch : INDEX.noneHere;
}

type FilterProps = { counts: IndexCounts; show: IndexFilter; q: string };

/** The six filters as links, each with how many tokens the index holds under it. The search words stay. */
function Filters({ counts, show, q }: FilterProps) {
  return INDEX_FILTERS.map((filter) => (
    <li key={filter}>
      <TurnLink href={indexPath({ show: filter, q, from: 0 })} current={filter === show} className={c.pill}>
        <span>{FILTER_LABELS[filter]}</span>
        <span className={`${c.count} nums`}>{int(counts[filter])}<span className="sr-only"> {INDEX.tokens}</span></span>
      </TurnLink>
    </li>
  ));
}

/**
 * The same filters where the pills do not fit on one line: one control that says which filter is on, and opens them
 * as a menu. A native popover: Escape and a click outside close it and focus goes back to the control, all by the
 * browser. A choice closes it too.
 */
function FilterMenu(props: FilterProps) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const id = useId();
  // Under the control, its right edge on the control's, kept inside the screen.
  const place = (event: ToggleEvent<HTMLUListElement>) => {
    const from = button.current?.getBoundingClientRect();
    if (!from || event.newState !== "open") return;
    event.currentTarget.style.setProperty("--menu-right", `${Math.max(8, Math.round(document.documentElement.clientWidth - from.right))}px`);
    event.currentTarget.style.setProperty("--menu-top", `${Math.round(from.bottom + 4)}px`);
  };
  const onPick = (event: MouseEvent<HTMLUListElement>) => {
    if ((event.target as Element).closest("a")) menu.current?.hidePopover();
  };
  return (
    <nav className={c.menuNav} aria-label={INDEX.filters}>
      <button ref={button} type="button" className={c.menuButton} popoverTarget={id}>
        <span className="sr-only">{INDEX.filters}: </span>
        <span>{FILTER_LABELS[props.show]}</span>
        <span className={`${c.count} nums`}>{int(props.counts[props.show])}<span className="sr-only"> {INDEX.tokens}</span></span>
        <ChevronRightIcon className={c.menuIcon} />
      </button>
      <ul ref={menu} id={id} popover="auto" className={c.menu} onBeforeToggle={place} onClick={onPick}><Filters {...props} /></ul>
    </nav>
  );
}

/**
 * Keeps a tab left open true: the list is read again when it is five minutes old, only while home is the panel on
 * screen, the address is home's own (not a report's) and the tab is visible. Coming back to an old tab reads at once.
 * A page turn or a search is a fresh read too, so the five minutes start again with each.
 */
function useFresh(live: boolean, readAt: string) {
  const router = useRouter();
  const { current } = usePanel();
  const asked = useRef(0);
  useEffect(() => { asked.current = performance.now(); }, [readAt]);
  const on = live && current === "top";
  useEffect(() => {
    if (!on) return;
    const look = () => {
      if (document.hidden || window.location.pathname !== INDEX_PATH || performance.now() - asked.current < FRESH_MS) return;
      asked.current = performance.now();
      startTransition(() => router.refresh());
    };
    look();
    const every = window.setInterval(look, LOOK_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", look);
    };
  }, [on, router]);
}
