import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { WIRING } from "@/lib/copy/groundwork-screens-wiring";
import { HOME_LIST } from "@/lib/copy/home-list";
import { SCAN } from "@/lib/copy/scan";
import { SCORE } from "@/lib/copy/score";
import { homePastEnd, listPath, mcRuleLine, parsePage, readAtLine, type HomeList, type ScanListRead, type ScanPage } from "@/lib/scan";
import { scannerListHref } from "@/lib/scan-link";
import { readScanList } from "@/lib/scan-read";
import { HomeListView } from "./HomeListView";
import { Status } from "./ScanParts";
import c from "./home-list.module.css";

// The coin scanner's list on home (spec S1.1 to S1.4, the owner's decision of 2026-12-09). Server components: the
// read, the foot's words, and the two ways in (app/(site)/@list/page.tsx and default.tsx). The tiles are drawn in the
// browser by HomeListView, which measures how many fit. This file lives under components/scan on purpose: nothing
// outside a directory named scan may name the scanner's paths (test/scan.test.ts, the switch test).

type Query = Record<string, string | string[] | undefined>;

/** What stands in the sheet until the batch has been read: the title and one line, on the same paper. */
export function HomeListWaiting() {
  return (
    <section className={c.sheet} data-field="paper" data-ui="" aria-labelledby="scan-list-title">
      <div className={c.bar}><h2 id="scan-list-title" className={c.title}>{SCAN.listTitle}</h2></div>
      <p className={c.message} role="status">{SCAN.reading}</p>
    </section>
  );
}

/** The fields of a read the list on home uses: the dialog's six rows are not sent to the browser. */
const homeOf = (read: ScanListRead): HomeList => ({
  state: read.state, tiles: read.tiles, page: read.page, newerExists: read.newerExists, olderExists: read.olderExists,
  readAt: read.readAt, network: read.network, priceAt: read.priceAt, listedAt: read.listedAt,
});

/**
 * One page of the list on home. `query`: the address's query (the filter, the page key), read here inside the
 * caller's Suspense; none, the newest page. `live`: the list may pin and refresh itself (false under a coin's view on
 * a hard load). A hand-made key past either end of the list shows the newest page, as a key that does not read does.
 */
export async function HomeListBody({ query, live }: { query?: Promise<Query>; live: boolean }) {
  if (!query) await connection();
  let page: ScanPage = query ? parsePage(await query) : { filter: "all", dir: "first" };
  let list = await readScanList(page);
  if (homePastEnd(list)) {
    page = { filter: page.filter, dir: "first" };
    list = await readScanList(page);
  }
  const home = homeOf(list);
  const rules = home.state === "ok" ? <>{mcRuleLine(home.priceAt)} {readAtLine(home.readAt)} {SCAN.startNote}</> : null;
  const foot = (
    <>
      <p>{SCORE.disclaimer}</p>
      {/* With the builder index on too the list is not home (lib/scan-link.ts): one link leads back to it. */}
      {scannerListHref() ? (
        <p><Status scan={home.network} view="list" />{" "}<Link href="/" scroll={false} prefetch={false} className={c.toIndex}>{WIRING.toIndex}</Link></p>
      ) : (
        <p><Status scan={home.network} view="list" /></p>
      )}
      {rules ? (
        <>
          <p className={`${c.wide} nums`}>{rules}</p>
          <details className={c.details}>
            <summary>{HOME_LIST.about}</summary>
            <p className="nums">{rules}</p>
          </details>
        </>
      ) : null}
    </>
  );
  return <HomeListView list={home} live={live} foot={foot} />;
}

/** /scan's old addresses while the list is home: the same page of the list there (spec S1.4). Read inside the page's Suspense. */
export async function ToHome({ query }: { query: Promise<Query> }): Promise<null> {
  return redirect(listPath(parsePage(await query)));
}
