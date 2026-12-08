"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BoardShown } from "@/components/coin-showcase/board-shown";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { HomeViews } from "@/components/panels/home/HomeViews";
import { HOW_VIEWS, PITCH_VIEWS } from "@/components/panels/home/copy";
import h from "@/components/panels/home/home.module.css";
import { HowViewContext, type HowView } from "./how-view";
import s from "./how.module.css";

type HowViewsProps = {
  /** The panel's title (its PanelTitle). Drawn once, in the view on screen, with the switch beside it. */
  title: ReactNode;
  /** The story's lede and poomp's note. */
  intro: ReactNode;
  /** The story itself (LazyStory). Stays mounted while the pitch shows, so it keeps its place and its pictures. */
  story: ReactNode;
  /** What home had before the coin scanner took it: the pitch, the platform's own coins, the credit. */
  pitch: ReactNode;
  coins: ReactNode;
  foot?: ReactNode;
};

/**
 * The how panel while the coin scanner is switched on (by the owner's decision of 2026-12-09): two views behind a
 * small round switch beside the title, "the story" (the four pictures, as before) and "wat is this" (home's old pitch
 * and the coin board, laid out as home laid them out). One shows at a time; the story is the default. Without
 * scripts both are there, one under the other, and the panel scrolls inside its card, as it does then.
 * The wrapper is `display: contents`, so the story stays a grid item of the panel's own grid (how.module.css, subgrid).
 * The coin board's refresh runs while the pitch view is the one on screen (BoardShown).
 */
export function HowViews({ title, intro, story, pitch, coins, foot }: HowViewsProps) {
  const [view, setView] = useState<HowView>("story");
  const { current } = usePanel();
  // The switch is drawn inside the view on screen, so pressing it unmounts the button that had focus: the same
  // button in the view that just mounted takes the focus back (a keyboard or screen-reader user keeps their place).
  const views = useRef<HTMLDivElement>(null);
  const refocus = useRef<HowView | null>(null);
  useEffect(() => {
    const id = refocus.current;
    refocus.current = null;
    if (id) views.current?.querySelector<HTMLButtonElement>(`button[data-how-view="${id}"]`)?.focus();
  }, [view]);
  const head = (
    <div className={s.titleRow}>
      {title}
      <div className={s.switch} role="group" aria-label="Show">
        {(Object.keys(HOW_VIEWS) as HowView[]).map((id) => (
          <button key={id} type="button" className={`${h.toggleOption} ${s.switchOption}`} aria-pressed={view === id} data-how-view={id} onClick={() => { if (id !== view) { refocus.current = id; setView(id); } }}>
            {HOW_VIEWS[id]}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <HowViewContext value={view}>
      <BoardShown value={current === "how" && view === "pitch"}>
        <div ref={views} className={s.views} data-view={view}>
          {view === "story" ? <div className={s.intro}>{head}{intro}</div> : null}
          <div className={s.storyView}>{story}</div>
          <div className={s.pitchView}>
            <HomeViews head={view === "pitch" ? head : undefined} pitch={pitch} coins={coins} foot={foot} labels={PITCH_VIEWS} />
          </div>
        </div>
      </BoardShown>
    </HowViewContext>
  );
}
