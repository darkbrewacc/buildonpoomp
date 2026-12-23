import { ViewTransition, type ReactNode } from "react";
import { PanelSwitcher } from "@/components/shell/PanelSwitcher";
import { Rail } from "@/components/shell/Rail";
import { SiteCredit, StatusLine } from "@/components/shell/Status";
import { HomePanel } from "@/components/panels/home/HomePanel";
import { LaunchPanel } from "@/components/panels/launch/LaunchPanel";
import { HowPanel } from "@/components/panels/how/HowPanel";
import { QuestionsPanel } from "@/components/panels/questions/QuestionsPanel";
import { CONFIG } from "@/lib/config";
import s from "@/components/shell/shell.module.css";

// The one page. It is a layout so that it stays mounted (the open panel, a half-filled launch form) while the URL
// moves between / and /coins/[mint]: `children` is only what a route adds on top (nothing at /, the coin dialog at
// /coins/[mint]). Each panel is one file owned by one builder; this file only names them.
// `list` (the @list slot): the coin scanner's list, which home shows under a slim strip while the scanner's switch is
// on (the owner's decision of 2026-12-09). With the switch off home is drawn exactly as before, without it.
// With the builder index's switch on (the owner's change of 2026-12-23) the slot holds the index's list instead, and
// home's strip speaks of the index; the scanner's list then fills the slot at its own address.
export default function SiteLayout({ children, list }: { children: ReactNode; list: ReactNode }) {
  return (
    <PanelSwitcher>
      {/* Page to page (the 404 and back): the whole shell fades in or out. Inside the one page nothing is a view
          transition: panels and dialogs move by their own CSS, so an update here animates nothing. */}
      <ViewTransition enter="page-in" exit="page-out" default="none">
      <div className={s.shell}>
        <Rail foot={<SiteCredit compact />} />
        <main id="main" className={s.stage} tabIndex={-1}>
          {CONFIG.groundwork ? <HomePanel index={list} /> : CONFIG.scanner ? <HomePanel list={list} /> : <HomePanel />}
          <LaunchPanel />
          <HowPanel />
          <QuestionsPanel />
        </main>
        <StatusLine />
      </div>
      </ViewTransition>
      {children}
    </PanelSwitcher>
  );
}
