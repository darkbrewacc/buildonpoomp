import { Suspense, type ReactNode } from "react";
import { CoinShowcase } from "@/components/coin-showcase/CoinShowcase";
import { Panel, PanelTitle } from "@/components/shell/Panel";
import { SiteCredit } from "@/components/shell/Status";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { IndexSearch } from "@/components/groundwork/IndexSearch";
import { Poomp } from "@/components/Logo";
import { Button } from "@/components/ui/Button";
import { STRIP } from "@/lib/copy/groundwork-screens-home";
import { CoinShowcaseSlot } from "./CoinShowcaseSlot";
import { HomeViews } from "./HomeViews";
import { Pitch } from "./Pitch";
import { ACTION, STRIP_LINE, TITLE } from "./copy";
import g from "@/components/groundwork/index-list.module.css";
import s from "./home.module.css";

const TONES = ["butter", "peach", "blush", "cream"] as const;

/**
 * Home (#top): poomp's handmade pitch beside the coin grid. See HomeViews for the layout at each width.
 * The coin grid is another builder's <CoinShowcase />; while it reads the board, <CoinShowcaseSlot /> holds its place.
 *
 * `list` (only while the coin scanner's switch is on, the owner's decision of 2026-12-09): home is a slim strip (the
 * title, one line from poomp, the launch button, a small poomp) over the scanner's list, and the pitch and the coin
 * board move to the how panel. Without it, home is exactly as it was.
 *
 * `index` (only while the builder index's switch is on, the owner's change of 2026-12-23): the strip speaks of the
 * index and holds its search, and `index` is the sheet under it: the index's list at "/", or the coin scanner's list
 * at its own address. Launching is one tap away in the rail.
 */
export function HomePanel({ list, index }: { list?: ReactNode; index?: ReactNode } = {}) {
  const decor = (
    <>
      {/* Confetti only in the card's own margins (top, right, bottom), never behind the words. Not on phones,
          where the margins are too thin to hold it. */}
      <ConfettiField density={7} seed={5} tones={TONES} className={s.confettiTop} />
      <ConfettiField density={4} seed={11} tones={TONES} className={s.confettiSide} />
      <ConfettiField density={7} seed={23} tones={TONES} className={s.confettiFoot} />
      <PanelEdge kind="bricks" tone="var(--mint-pale)" />
    </>
  );
  if (index !== undefined) {
    // No confetti along the top: the strip's words and its search reach into that margin here.
    const quiet = (
      <>
        <ConfettiField density={4} seed={11} tones={TONES} className={s.confettiSide} />
        <ConfettiField density={7} seed={23} tones={TONES} className={s.confettiFoot} />
        <PanelEdge kind="bricks" tone="var(--mint-pale)" />
      </>
    );
    return (
      <Panel id="top" className={`${s.body} ${s.listBody}`} decor={quiet}>
        <div className={g.strip}>
          <Poomp pose="happy" className={g.mark} />
          <PanelTitle panel="top" as="h1" className={g.stripTitle}>{STRIP.title}</PanelTitle>
          <p className={`hand ${g.stripLine}`}>{STRIP.line}</p>
          <IndexSearch />
        </div>
        {index}
      </Panel>
    );
  }
  if (list !== undefined) {
    return (
      <Panel id="top" className={`${s.body} ${s.listBody}`} decor={decor}>
        <div className={s.strip}>
          <Poomp pose="happy" className={s.stripMark} />
          <div className={s.stripWords}>
            <PanelTitle panel="top" as="h1" className={s.stripTitle}>{TITLE}</PanelTitle>
            <p className={`hand ${s.stripLine}`}>{STRIP_LINE}</p>
          </div>
          <Button href="#launch" size="m" className={s.stripGo}>{ACTION}</Button>
        </div>
        {list}
      </Panel>
    );
  }
  return (
    <Panel id="top" className={s.body} decor={decor}>
      <HomeViews
        head={<PanelTitle panel="top" as="h1" className={s.title}>{TITLE}</PanelTitle>}
        pitch={<Pitch />}
        coins={<Suspense fallback={<CoinShowcaseSlot />}><CoinShowcase /></Suspense>}
        foot={<SiteCredit className={s.credit} />}
      />
    </Panel>
  );
}
