import { Suspense } from "react";
import { CoinShowcase } from "@/components/coin-showcase/CoinShowcase";
import { Panel, PanelTitle } from "@/components/shell/Panel";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { Doodle } from "@/components/decor/Doodle";
import { CoinShowcaseSlot } from "@/components/panels/home/CoinShowcaseSlot";
import { Pitch } from "@/components/panels/home/Pitch";
import { reveal } from "@/components/ui/Reveal";
import { CONFIG } from "@/lib/config";
import { HowViews } from "./HowViews";
import { LazyStory } from "./LazyStory";
import s from "./how.module.css";

/**
 * How it works: the page's showpiece. One picture that plays the story of a coin's creator fees, in four beats.
 * With the coin scanner switched on (NEXT_PUBLIC_SCANNER_ENABLED, by the owner's decision of 2026-12-09) home is the
 * scanner's list, and the pitch home had (the note, the launch button, poomp, the twelve feature coins and the board
 * of coins launched here) moves here, unchanged, as a second view beside the story (HowViews). The same holds while the
 * builder index is home (NEXT_PUBLIC_GROUNDWORK_ENABLED, 2026-12-23). With both switches off this panel is exactly
 * what it was.
 */
export function HowPanel() {
  // Home is a list (the coin scanner's or the builder index): the pitch and this site's own coin board live here then.
  const withPitch = CONFIG.scanner || CONFIG.groundwork;
  const title = <PanelTitle panel="how" as="h2">how it works</PanelTitle>;
  const intro = (
    <>
      <p className={s.lede} {...reveal("rise", 1)}>where a coin&rsquo;s creator fees go, and who they pay, in four pictures.</p>
      <p className={`hand ${s.note}`} aria-hidden="true">
        <span>fees go on trip. heer is map.</span>
        <Doodle kind="arrow" i={2} className={s.noteArrow} />
      </p>
    </>
  );
  return (
    <Panel
      id="how"
      className={withPitch ? `${s.how} ${s.withViews}` : s.how}
      decor={<>
        <ConfettiField density="low" seed={7} edgesOnly tones={["butter", "peach", "blush", "cream"]} className={s.confetti} />
        <PanelEdge kind="scallops" tone="var(--mint-soft)" />
      </>}
    >
      {withPitch ? (
        <HowViews
          title={title}
          intro={intro}
          story={<LazyStory />}
          pitch={<Pitch />}
          coins={<Suspense fallback={<CoinShowcaseSlot />}><CoinShowcase /></Suspense>}
        />
      ) : (
        <>
          <div className={s.intro}>
            {title}
            {intro}
          </div>
          <LazyStory />
        </>
      )}
    </Panel>
  );
}
