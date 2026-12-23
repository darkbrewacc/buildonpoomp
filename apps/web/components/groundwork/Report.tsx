import { cacheLife } from "next/cache";
import { FreshOnShow } from "@/components/coin-dialog/FreshOnShow";
import { Button } from "@/components/ui/Button";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { LIST, SCORE } from "@/lib/copy/groundwork";
import { NO_REPORT, REPORT } from "@/lib/copy/groundwork-screens-report";
import { host } from "@/lib/groundwork/format";
import { INDEX_PATH } from "@/lib/groundwork/list";
import { readIndexReport } from "@/lib/groundwork/read";
import { hasHouseWord } from "@/lib/scan";
import { houseWords } from "@/lib/scan-read";
import { LookupButton } from "./LookupButton";
import { ReportTitle, ReportView, type FullReport, type SourceNames } from "./ReportView";
import c from "./report.module.css";

/** The button that closes the report as its close button does (a form of method "dialog"), which leads back to the list. */
const Back = () => <form method="dialog"><Button type="submit" tone="soft" size="s">{REPORT.back}</Button></form>;

/**
 * What each source's link says: its host, and the repository's own name when the read let that name through. A site's
 * host is a stranger's text: it is printed only when it passes the house word list, and never when the list was not read.
 * Cached like the read it follows (lib/groundwork/read.ts, FRESH): houseWords() looks at the clock, which a page may
 * not do outside a cached read while Cache Components is on.
 */
async function sourceNames({ sources, repos }: Pick<FullReport, "sources" | "repos">): Promise<SourceNames> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 20, expire: 3600 });
  const words = houseWords();
  const site = sources.website === null ? null : host(sources.website);
  const repo = sources.repository === null ? undefined : repos.find((r) => new URL(sources.repository as string).pathname.toLowerCase() === `/${r}`.toLowerCase());
  return {
    website: site !== null && words && !hasHouseWord(site, words) ? site : null,
    repository: sources.repository === null ? null : repo ? `${host(sources.repository)}/${repo}` : host(sources.repository),
    coingecko: sources.coingecko === null ? null : host(sources.coingecko),
  };
}

/** An address that cannot be a token's: it says so, over the index, and asks for nothing. The text is not printed back. */
export const NotAddressDialog = () => (
  <FreshOnShow>
    <RouteDialog size="s" closeHref={INDEX_PATH} title={NO_REPORT.notAddressTitle} footer={<Back />}>
      <p data-groundwork="report" data-state="refused">{NO_REPORT.notAddress}</p>
    </RouteDialog>
  </FreshOnShow>
);

/**
 * What /check/[mint] puts on top of the one page: one token's report, in a dialog that is a route (as the coin
 * scanner's view is, components/scan/ScanCoin.tsx). Closing it leads to the index on home. An address the index does
 * not hold offers to have it read; records that did not answer say so and show no figure. Each state is its own
 * dialog (the key), so a report that arrives after a lookup opens with its title in focus. The line that says a score
 * is not advice stands in the dialog's foot, which never scrolls away.
 */
export async function ReportDialog({ mint }: { mint: string }) {
  const read = await readIndexReport(mint);
  if (read.state === "missing") {
    return (
      <FreshOnShow>
        <RouteDialog key="missing" size="s" closeHref={INDEX_PATH} title={NO_REPORT.missingTitle} footer={<Back />}>
          <div className={c.small} data-groundwork="report" data-state="missing">
            <p>{NO_REPORT.missing}</p>
            <p className={c.mint}>{mint}</p>
            <LookupButton mint={mint} />
          </div>
        </RouteDialog>
      </FreshOnShow>
    );
  }
  if (read.state !== "ok") {
    const off = read.state === "off";
    return (
      <FreshOnShow>
        <RouteDialog key="down" size="s" closeHref={INDEX_PATH} title={off ? NO_REPORT.offTitle : NO_REPORT.downTitle} footer={<Back />}>
          <p data-groundwork="report" data-state={read.state}>{off ? LIST.off : NO_REPORT.down}</p>
        </RouteDialog>
      </FreshOnShow>
    );
  }
  const names = await sourceNames({ sources: read.sources, repos: read.repos });
  return (
    <FreshOnShow>
      <RouteDialog key="report" size="l" screen closeHref={INDEX_PATH} title={<ReportTitle tile={read.tile} />} footer={<p className={c.advice}>{SCORE.line}</p>}>
        <ReportView report={read} names={names} />
      </RouteDialog>
    </FreshOnShow>
  );
}
