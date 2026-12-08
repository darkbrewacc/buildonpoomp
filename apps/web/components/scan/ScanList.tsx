import { Suspense, type ReactNode } from "react";
import { FreshOnShow } from "@/components/coin-dialog/FreshOnShow";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { FILTERS, SCAN } from "@/lib/copy/scan";
import { SCAN_FILTERS, listMessage, listPath, listRowView, pageStatus, parsePage, pastEnd, pinOf, readAtLine, shortTop, type ScanPage } from "@/lib/scan";
import { readScanList } from "@/lib/scan-read";
import { OpenLink, ReturnFocus, TurnLink } from "./ScanLinks";
import { LedeWithStatus, Status, ViewFoot } from "./ScanParts";
import { ScanPulse } from "./ScanPulse";
import { ScrollBox } from "./ScrollBox";
import c from "./scan.module.css";

/**
 * What /scan puts on top of the one page: the list's frame. A dialog that is a route, like a coin's, so the address
 * can be shared and Escape and the close button go back. The frame never waits for the database: the rows stream
 * into it (ScanListBody), and so does the network the scanner read, into the status line of the lede. Until then
 * that line is the site's own status, which is true of the site whatever the scanner reads.
 */
export function ScanListDialog({ query, children }: { query: Promise<Query>; children: ReactNode }) {
  return (
    <FreshOnShow>
      <RouteDialog size="l" screen title={SCAN.listTitle} lede={<LedeWithStatus lede={SCAN.listLede}><Suspense fallback={<Status scan={null} view="list" />}><ListStatus query={query} /></Suspense></LedeWithStatus>}>
        {children}
      </RouteDialog>
    </FreshOnShow>
  );
}

/** What stands in the frame until the rows have been read. */
export function ScanListWaiting() {
  return <div className={c.view}><p className={c.faint} role="status">{SCAN.reading}</p><ViewFoot inLede /></div>;
}

type Query = Record<string, string | string[] | undefined>;

/** The status line once the list's read has answered: the same cached read the rows come from, so one snapshot says both. */
async function ListStatus({ query }: { query: Promise<Query> }) {
  const list = await readScanList(parsePage(await query));
  return <Status scan={list.network} view="list" />;
}

/**
 * The list: coins the scanner read being created, newest first, one page at a time. The filters and the pager are
 * links, so the page works without scripts and every state has an address. Nothing here sorts by a trade's size.
 * An open page stays on its rows: it is pinned to the coin it started at (pinOf, ScanPulse), and coins created since
 * are offered by the "newer coins" link. The pager's three links are always there, the ones with nowhere to go marked
 * unavailable, so a page turn never removes the link that has the keyboard's focus; the turn is said in a status line.
 */
export async function ScanListBody({ query }: { query: Promise<Query> }) {
  let page: ScanPage = parsePage(await query);
  let list = await readScanList(page);
  // A hand-made key past either end of the list: the newest page, as for a key that does not read.
  if (pastEnd(list, page)) {
    page = { filter: page.filter, dir: "first" };
    list = await readScanList(page);
  }
  // A page turned back to the newest end that came back short is read as its pinned page at once (lib/scan.ts,
  // shortTop), so its rows are all there from the start and the address follows them (ScanPulse).
  const top = shortTop(list, page);
  if (top) {
    page = top;
    list = await readScanList(top);
  }
  const message = listMessage(list, page);
  const caption = SCAN.caption(FILTERS[page.filter]);
  // The newest page, however it was reached, offers no way back to itself.
  const atNewest = page.dir === "first" || ((page.dir === "before" || page.dir === "from") && !list.newer);
  // The pager is there whenever there are rows, even with nowhere to turn yet: a coin created later then switches its
  // "newer coins" link on in place, instead of a row of links appearing above the table and pushing it down.
  const turns = list.rows.length > 0 || !atNewest;
  const here = listPath(page);
  const pin = top ?? pinOf(list, page);
  return (
    <div className={`${c.view} ${c.list}`} data-scan="list" data-state={list.state}>
      <div className={c.tools}>
        <nav aria-label={SCAN.filtersLabel}>
          <ul className={c.filters}>
            {SCAN_FILTERS.map((filter) => (
              <li key={filter}><TurnLink href={listPath({ filter, dir: "first" })} className={c.pill} current={filter === page.filter}>{FILTERS[filter]}</TurnLink></li>
            ))}
          </ul>
        </nav>
        {turns ? (
          <nav className={c.pager} aria-label={SCAN.pagerLabel}>
            <TurnLink href={list.newer ? listPath({ filter: page.filter, dir: "before", cursor: list.newer }) : here} off={!list.newer} className={c.pill}>{SCAN.newer}</TurnLink>
            <TurnLink href={list.older ? listPath({ filter: page.filter, dir: "after", cursor: list.older }) : here} off={!list.older} className={c.pill}>{SCAN.older}</TurnLink>
            <TurnLink href={atNewest ? here : listPath({ filter: page.filter, dir: "first" })} off={atNewest} className={c.pill}>{SCAN.newest}</TurnLink>
          </nav>
        ) : null}
      </div>
      <p className="sr-only" role="status">{pageStatus(list)}</p>
      {message ? (
        <p className={c.message} role="status">{message}</p>
      ) : (
        <ScrollBox label={caption} hint={SCAN.wide}>
          <table className={c.table}>
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr>
                <th scope="col">{SCAN.colCoin}</th>
                <th scope="col">{SCAN.colCreated}</th>
                <th scope="col" className={c.num}>{SCAN.colHolders}</th>
                <th scope="col" className={c.num}>{SCAN.colBuyers}</th>
                <th scope="col">{SCAN.colState}</th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map(listRowView).map((row) => (
                <tr key={row.mint}>
                  <th scope="row" className={`${c.name} ${c.coin}`}>
                    <OpenLink href={row.href} className={c.open}>{row.label}</OpenLink>
                    {row.symbol ? <span className={c.ticker}>{row.symbol}</span> : null}
                  </th>
                  <td className={c.time}>{row.createdIso ? <time dateTime={row.createdIso}>{row.created}</time> : row.created}</td>
                  <td className={`${c.num} ${c.two}`}>{row.holders}{row.holdersAt ? <span className={c.at}>{row.holdersAt}</span> : null}</td>
                  <td className={c.num}>{row.buyers}</td>
                  <td className={c.wrap}>{row.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollBox>
      )}
      <ViewFoot inLede>{list.state === "ok" ? <p className={`${c.faint} nums`}>{readAtLine(list.readAt)} {SCAN.startNote}</p> : null}</ViewFoot>
      <ReturnFocus />
      <ScanPulse pin={pin ? listPath(pin) : undefined} />
    </div>
  );
}
