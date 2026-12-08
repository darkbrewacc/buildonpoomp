import type { ReactNode } from "react";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK } from "@/lib/network";
import { FIRST_ROWS, scanAddressUrl, scanStatus, scanStatusParts, scanTxUrl, shortKey, type ScanLinks, type ScanNetwork, type SectionHead } from "@/lib/scan";
import { ScrollBox } from "./ScrollBox";
import c from "./scan.module.css";

// The pieces both scanner views are made of. Server components: nothing here needs the browser.

const OUT = { target: "_blank", rel: "noopener noreferrer" } as const;

/**
 * An address, shortened, linking to the explorer of the network the scanner read (`links`, from lib/scan.ts scanLinks:
 * never the network this site launches on). `full` prints the whole address (the coin's own facts). With no network
 * on record, or a local validator this site is not on, the address is plain text: a link would have to guess.
 */
export function KeyLink({ address, links, full = false }: { address: string; links: ScanLinks; full?: boolean }) {
  const href = scanAddressUrl(links, address);
  const text = full ? address : shortKey(address);
  if (!href) return <span className={c.plain}>{text}</span>;
  return <a className={c.key} href={href} {...OUT}>{text}<span className="sr-only">{SCAN.opens(links.explorer)}</span></a>;
}
/**
 * A transaction on the same explorer. With nowhere to link to, its shortened signature as text: a stored fact stays
 * on the page. Where the link had words of its own ("the transaction"), the text says what the letters are.
 */
export function TxLink({ signature, links, children }: { signature: string; links: ScanLinks; children?: ReactNode }) {
  const href = scanTxUrl(links, signature);
  if (!href) return <span className={c.plain}>{children ? SCAN.txPlain(shortKey(signature)) : shortKey(signature)}</span>;
  return <a className={c.key} href={href} {...OUT}>{children ?? shortKey(signature)}<span className="sr-only">{SCAN.opens(links.explorer)}</span></a>;
}

/** A section's heading with its measuring rule and the wallets line. They are one thing: a heading is never printed without the other two. */
export function Head({ head, id }: { head: SectionHead; id: string }) {
  return (
    <>
      <h3 id={id} className={c.heading}>{head.title}</h3>
      <p className={c.rule}>{head.rule}</p>
      <p className={c.faint}>{head.wallets}</p>
    </>
  );
}

/** `evidence`: where a fact can be checked, a transaction, an address (said to be one: "the address"), or both. `mark`: a short word under a name, on a line of its own (label, whale, or both; a label whose name is not printed). `wraps`: text that stands in a source's column and wraps as a source does. */
export type Cell = { text: string; num?: boolean; name?: boolean; wraps?: boolean; mark?: string | null } | { address: string } | { tx: string | null } | { source: { text: string; url: string; host: string } } | { evidence: { tx: string | null; address: string | null } };
/** `long`: a heading of several words, which keeps a least width so it breaks into two lines on a phone, not four. */
export type Column = { label: string; num?: boolean; long?: boolean };

/** The checkbox that shows the rest of a folded list, as the vault activity table does it: no script needed. */
function More({ count }: { count: number }) {
  return (
    <label className={c.moreLabel}>
      <input type="checkbox" className={c.moreInput} />
      <span className={c.moreOff}>{SCAN.showAll(count)}</span>
      <span className={c.moreOn}>{SCAN.showFirst(FIRST_ROWS)}</span>
    </label>
  );
}

/**
 * A real table in a box of its own (ScrollBox): on a narrow screen the box scrolls sideways and the page does not,
 * says so under the table, and can take focus, so the keyboard can scroll it. One cell of each row is its header:
 * the first, or the one `head` names (the wallet, where the first column is only a place in the list). With more
 * than a few rows the first ones show, and a checkbox (no script needed) shows the rest, as the vault activity table does.
 */
export function Table({ caption, columns, rows, links, head = 0 }: { caption: string; columns: Column[]; rows: Cell[][]; links: ScanLinks; head?: number }) {
  const cell = (value: Cell) => {
    if ("address" in value) return <KeyLink address={value.address} links={links} />;
    if ("tx" in value) return value.tx ? <TxLink signature={value.tx} links={links} /> : SCAN.notMeasured;
    if ("evidence" in value) return <span className={c.keys}>{value.evidence.tx ? <TxLink signature={value.evidence.tx} links={links}>{SCAN.groupTx}</TxLink> : null}{value.evidence.address ? <span>{SCAN.evidenceAddress} <KeyLink address={value.evidence.address} links={links} /></span> : null}{value.evidence.tx || value.evidence.address ? null : SCAN.notMeasured}</span>;
    if ("source" in value) return <>{value.source.text}: <a className={c.textLink} href={value.source.url} target="_blank" rel="noopener noreferrer nofollow">{value.source.host}<span className="sr-only">{SCAN.newTab}</span></a></>;
    // the mark is drawn on a line of its own; the hidden comma keeps the two apart where no line is drawn (a screen reader, a copy)
    return value.mark ? <>{value.text}<span className="sr-only">, </span><span className={c.mark}>{value.mark}</span></> : value.text;
  };
  return (
    <div className={c.more}>
      <ScrollBox label={caption} hint={SCAN.wide}>
        <table className={c.table}>
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>{columns.map((col) => <th key={col.label} scope="col" className={[col.num ? c.num : "", col.long ? c.long : ""].filter(Boolean).join(" ") || undefined}>{col.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} data-more={i >= FIRST_ROWS ? "" : undefined}>
                {row.map((value, j) => {
                  const className = "text" in value ? (value.num ? c.num : value.name ? c.name : value.wraps ? c.source : undefined) : "source" in value ? c.source : undefined;
                  return j === head ? <th key={j} scope="row" className={className}>{cell(value)}</th> : <td key={j} className={className}>{cell(value)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
      {rows.length > FIRST_ROWS ? <More count={rows.length} /> : null}
    </div>
  );
}

/**
 * A plain list that folds the same way: the first few items show and one checkbox shows the rest. A fold may sit
 * inside another (the wallets of a group, in the list of groups): each answers only to its own checkbox.
 */
export function Fold({ items, className, itemClassName }: { items: { key: string; node: ReactNode }[]; className: string; itemClassName?: string }) {
  return (
    <div className={c.fold}>
      <ul className={className}>
        {items.map((item, i) => <li key={item.key} className={itemClassName} data-more={i >= FIRST_ROWS ? "" : undefined}>{item.node}</li>)}
      </ul>
      {items.length > FIRST_ROWS ? <More count={items.length} /> : null}
    </div>
  );
}

/** A sentence that ends in a link to a public page: where a stored answer of a provider's lookup comes from. */
export function PageLink({ text, url, host }: { text: string; url: string; host: string }) {
  return <p className={c.faint}>{text}: <a className={c.textLink} href={url} target="_blank" rel="noopener noreferrer nofollow">{host}<span className="sr-only">{SCAN.newTab}</span></a></p>;
}

/**
 * A view's status line: the network the scanner read, this site's own status, and that it is not pump.fun's
 * (lib/scan.ts, scanStatus). `scan` null: nothing was read, and the line is the site's own.
 */
export function Status({ scan, view }: { scan: ScanNetwork | null; view: "list" | "coin" }) {
  const parts = view === "list" ? scanStatusParts(NETWORK, scan) : null;
  return (
    <strong className={c.status} data-status="" data-reads={scan ?? undefined}>
      {parts ? <>{parts[0]} <span className={c.statusTail}>{parts[1]}</span></> : scanStatus(NETWORK, scan, view)}
    </strong>
  );
}

/** A dialog's lede with the status line after it: the part that never scrolls away. The status is the lede's child (<Status>). */
export function LedeWithStatus({ lede, children }: { lede: string; children: ReactNode }) {
  return <>{lede} {children}</>;
}

/** The foot of a view: what its caller gives it, and the status line unless the lede already holds it. */
export function ViewFoot({ children, inLede }: { children?: ReactNode; inLede?: boolean }) {
  // inLede: the dialog's lede already carries the status line (LedeWithStatus), so it is not said twice
  if (inLede && !children) return null;
  return (
    <div className={c.foot}>
      {children}
      {inLede ? null : <p className={c.status}>{scanStatus(NETWORK, null, "coin")}</p>}
    </div>
  );
}
