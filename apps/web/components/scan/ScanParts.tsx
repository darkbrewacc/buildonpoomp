import type { ReactNode } from "react";
import { explorerAddress, explorerName, explorerTx } from "@/components/coin-dialog/format";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK, statusSentence } from "@/lib/network";
import { FIRST_ROWS, shortKey, type SectionHead } from "@/lib/scan";
import { ScrollBox } from "./ScrollBox";
import c from "./scan.module.css";

// The pieces both scanner views are made of. Server components: nothing here needs the browser.

const OUT = { target: "_blank", rel: "noopener noreferrer" } as const;

/** An address, shortened, linking to the explorer the rest of the site uses. `full` prints the whole address (the coin's own facts). */
export function KeyLink({ address, full = false }: { address: string; full?: boolean }) {
  return <a className={c.key} href={explorerAddress(address)} {...OUT}>{full ? address : shortKey(address)}<span className="sr-only">{SCAN.opens(explorerName)}</span></a>;
}
/** A transaction on the same explorer. */
export function TxLink({ signature, children }: { signature: string; children?: ReactNode }) {
  return <a className={c.key} href={explorerTx(signature)} {...OUT}>{children ?? shortKey(signature)}<span className="sr-only">{SCAN.opens(explorerName)}</span></a>;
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

export type Cell = { text: string; num?: boolean; name?: boolean } | { address: string } | { tx: string | null } | { source: { text: string; url: string; host: string } };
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
export function Table({ caption, columns, rows, head = 0 }: { caption: string; columns: Column[]; rows: Cell[][]; head?: number }) {
  const cell = (value: Cell) => {
    if ("address" in value) return <KeyLink address={value.address} />;
    if ("tx" in value) return value.tx ? <TxLink signature={value.tx} /> : SCAN.notMeasured;
    if ("source" in value) return <>{value.source.text}: <a className={c.textLink} href={value.source.url} target="_blank" rel="noopener noreferrer nofollow">{value.source.host}<span className="sr-only">{SCAN.newTab}</span></a></>;
    return value.text;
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
                  const className = "text" in value ? (value.num ? c.num : value.name ? c.name : undefined) : undefined;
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

/** The network this build is on and that it is not pump.fun's, for the dialog's lede: the part that never scrolls away. */
export function LedeWithStatus({ lede }: { lede: string }) {
  return <>{lede} <strong className={c.status} data-status="">{statusSentence(NETWORK)}</strong></>;
}

/** The foot of a view: what its caller gives it, and the status line unless the lede already holds it. */
export function ViewFoot({ children, inLede }: { children?: ReactNode; inLede?: boolean }) {
  // inLede: the dialog's lede already carries the status line (LedeWithStatus), so it is not said twice
  if (inLede && !children) return null;
  return (
    <div className={c.foot}>
      {children}
      {inLede ? null : <p className={c.status}>{statusSentence(NETWORK)}</p>}
    </div>
  );
}
