import Link from "next/link";
import { connection } from "next/server";
import { useId } from "react";
import { ABOUT, LIST, SCORE } from "@/lib/copy/groundwork";
import { CloseIcon } from "@/components/ui/icons";
import { INDEX } from "@/lib/copy/groundwork-screens-home";
import { REPORT, SOURCES } from "@/lib/copy/groundwork-screens-report";
import { INDEX_LIST_ID, parseIndexPage } from "@/lib/groundwork/list";
import { readIndexList } from "@/lib/groundwork/read";
import type { IndexList } from "@/lib/groundwork/types";
import { scannerListHref } from "@/lib/scan-link";
import { IndexView } from "./IndexView";
import { JUPITER_URL } from "./parts";
import { Row } from "./Row";
import c from "./index-list.module.css";

// The pulse index's list on home (the owner's change of 2026-12-23), on the server: the read, the rows and the
// foot's words. IndexView (in the browser) decides how many of the rows fit. The two ways in are
// app/(site)/@list/page.tsx (home) and default.tsx (under a report on a hard load).

type Query = Record<string, string | string[] | undefined>;

// With scripts off the read's result stays in the page, hidden, where the server streamed it: only a script moves it
// into place. These rules show it there instead, whole, at the end of the page, and put the "reading" line away; the
// sheet at the top says where the list is and links to it.
const NO_SCRIPT = '[data-index="waiting"]>[role="status"]{display:none}div[hidden]:has(>[data-index="list"]){display:block;padding:1rem}';

/** What stands in the sheet until the rows have been read: the title and one line, on the same paper. */
export function IndexListWaiting() {
  return (
    <section className={c.sheet} data-field="paper" data-ui="" data-index="waiting" aria-label={INDEX.title}>
      <div className={c.bar}><h2 className={c.title}>{INDEX.title}</h2></div>
      <p className={c.message} role="status">{INDEX.reading}</p>
      <noscript><p className={c.message}><a href={`#${INDEX_LIST_ID}`}>{INDEX.noScript}</a></p></noscript>
      <noscript><style dangerouslySetInnerHTML={{ __html: NO_SCRIPT }} /></noscript>
    </section>
  );
}

/**
 * One page of the index. `query`: the address's query (the filter, the search words, the first row), read here inside
 * the caller's Suspense; none, the first page. `live`: the list may refresh itself (false under a report).
 */
export async function IndexListBody({ query, live }: { query?: Promise<Query>; live: boolean }) {
  if (!query) await connection();
  const list = await readIndexList(parseIndexPage(query ? await query : {}));
  // Every length of time on the page counts to the moment of the read, so the server and the browser print the same words.
  const now = Date.parse(list.readAt);
  return (
    <IndexView
      state={list.state} page={list.page} total={list.total} counts={list.counts} readAt={list.readAt}
      unread={list.readerSeenAt === null} unknownMint={list.unknownMint} live={live}
      rows={list.tiles.map((tile) => ({ key: tile.mint, row: <Row tile={tile} now={now} /> }))}
      foot={<Foot list={list} />}
    />
  );
}

/** What the score is and that it is not advice, always; the key to a tile's figures and the sources on a wide screen, and in the box the button opens on every screen. */
function Foot({ list }: { list: IndexList }) {
  const id = useId();
  const scanner = scannerListHref();
  const unread = list.state === "ok" && list.readerSeenAt === null;
  return (
    <>
      <p>
        {SCORE.line}{" "}
        <span className={c.footLinks}>
          <button type="button" className={c.footLink} popoverTarget={id} aria-label={scanner ? INDEX.about : undefined}>{scanner ? INDEX.aboutShort : INDEX.about}</button>
          <a className={c.footLink} href={JUPITER_URL} target="_blank" rel="noopener noreferrer">{SOURCES.jupiter}<span className="sr-only">{REPORT.newTab}</span></a>
          {scanner ? <Link href={scanner} scroll={false} prefetch={false} className={c.footLink}>{INDEX.scanner}</Link> : null}
        </span>
      </p>
      <p className={c.wide}>{INDEX.key} {SCORE.sources}</p>
      <div id={id} popover="auto" className={c.about} role="group" aria-labelledby={`${id}-title`}>
        <div className={c.aboutHead}>
          <h3 id={`${id}-title`} className={c.aboutTitle}>{ABOUT.title}</h3>
          <button type="button" className={c.aboutClose} popoverTarget={id} popoverTargetAction="hide" aria-label={INDEX.aboutClose}><CloseIcon className={c.clearIcon} /></button>
        </div>
        <ul className={c.rules}>
          <li>{INDEX.key}</li>
          {ABOUT.rules.map((rule) => <li key={rule}>{rule}</li>)}
          <li>{SCORE.sources}</li>
          {unread ? <li>{LIST.readerNever}</li> : null}
        </ul>
      </div>
    </>
  );
}
