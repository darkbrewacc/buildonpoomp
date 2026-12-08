import { FreshOnShow } from "@/components/coin-dialog/FreshOnShow";
import { pumpCoinUrl } from "@/components/coin-dialog/format";
import { Button } from "@/components/ui/Button";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { ExternalIcon } from "@/components/ui/icons";
import { CONFIG } from "@/lib/config";
import { SCAN } from "@/lib/copy/scan";
import { NETWORK } from "@/lib/network";
import { SCAN_PATH, bundledSection, buyersSection, coinFactRows, coinHeading, holdersSection, kolSection, noPumpLine, scanAddressUrl, scanLinks, snipersSection, type ScanCoinFacts, type ScanLinks } from "@/lib/scan";
import { readScanCoin } from "@/lib/scan-read";
import { Fold, Head, KeyLink, LedeWithStatus, Status, Table, TxLink, ViewFoot, type Cell } from "./ScanParts";
import { ScanPulse } from "./ScanPulse";
import d from "@/components/coin-dialog/dialog.module.css";
import c from "./scan.module.css";

/** The button that closes the view as its close button does (a form of method "dialog"), which leads back to the list. */
const Back = () => <form method="dialog"><Button type="submit" tone="soft" size="s">{SCAN.back}</Button></form>;

/**
 * What /scan/[mint] puts on top of the one page: one pump.fun coin as the scanner stored it, in a dialog that is a
 * route. Closing it leads to the list. An address the scanner holds no creation row for, and records that did not
 * answer, each get their own small dialog and no figure. Rendered here, not thrown with notFound(): this part streams
 * in after the page, as the coin dialog's does.
 * Nothing here is fetched from the coin's own uri and no picture of it is shown: its name and ticker are text, and
 * they are never this view's heading or first sentence. The heading is the site's own words and the shortened mint;
 * the two texts are rows of the facts, under labels that say the creator wrote them (lib/scan.ts, coinFactRows).
 * Every state of the view keeps asking (ScanPulse): a read that failed once heals on its own within seconds.
 * The status line and every link out follow the network the scanner read (facts.network), which may not be the one
 * this site launches on: the explorer's pages, and pump.fun's own page (a link under the coin's facts), offered only
 * where that site lists the coin.
 */
export async function ScanCoinDialog({ mint }: { mint: string }) {
  const read = await readScanCoin(mint);
  if (read.state !== "ok") {
    const missing = read.state === "missing";
    return (
      <FreshOnShow>
        <RouteDialog size="s" closeHref={SCAN_PATH} title={missing ? SCAN.missingTitle : SCAN.downTitle} footer={<Back />}>
          <div className={c.view} data-scan="coin" data-state={read.state}>
            <p>{missing ? SCAN.missing : SCAN.downBody}</p>
            <ViewFoot />
          </div>
          <ScanPulse />
        </RouteDialog>
      </FreshOnShow>
    );
  }
  const { coin } = read.facts;
  const links = scanLinks(read.facts.network, NETWORK, CONFIG.rpcUrl);
  const explorer = scanAddressUrl(links, coin.mint);
  return (
    <FreshOnShow>
      <RouteDialog
        size="l"
        screen
        closeHref={SCAN_PATH}
        title={coinHeading(coin.mint)}
        lede={<LedeWithStatus lede={SCAN.coinLede}><Status scan={read.facts.network} view="coin" /></LedeWithStatus>}
        footer={
          <>
            <Back />
            {explorer ? (
              <Button tone="soft" size="s" href={explorer} target="_blank" rel="noopener noreferrer" iconEnd={<ExternalIcon />}>{SCAN.explorerLink}<span className="sr-only">{SCAN.opens(links.explorer)}</span></Button>
            ) : null}
          </>
        }
      >
        <ScanCoinView facts={read.facts} links={links} />
        <ScanPulse />
      </RouteDialog>
    </FreshOnShow>
  );
}

/** The sections, in the order of docs/SCANNER.md section 4. Each prints only what lib/scan.ts made of a stored row. */
function ScanCoinView({ facts, links }: { facts: ScanCoinFacts; links: ScanLinks }) {
  const { coin } = facts;
  const id = (name: string) => `scan-${name}`;
  const holders = holdersSection(facts.holders);
  const buyers = buyersSection(facts);
  const bundled = bundledSection(facts);
  const snipers = snipersSection(facts);
  const kols = kolSection(facts);
  const noPump = noPumpLine(links);
  return (
    <div className={c.view} data-scan="coin" data-state="ok">
      <section className={c.section} aria-labelledby={id("facts")}>
        <h3 id={id("facts")} className={c.heading}>{SCAN.factsTitle}</h3>
        <dl className={`${d.kv} ${c.facts}`}>
          {coinFactRows(coin).map((row) => (
            <div key={row.key} className={`${d.kvRow} ${c.factRow}`} data-row={row.key}>
              <dt>{row.label}</dt>
              <dd>{row.address ? <KeyLink address={row.address} links={links} full /> : row.value}{row.tx ? <> <TxLink signature={row.tx} links={links}>{SCAN.groupTx}</TxLink></> : null}</dd>
            </div>
          ))}
        </dl>
        {/* pump.fun's own page, where that site lists the coin (links.pump): a link under the facts, so the dialog's foot keeps to two buttons and one row on a phone */}
        {links.pump ? (
          <p><a className={c.textLink} href={pumpCoinUrl(coin.mint)} target="_blank" rel="noopener noreferrer" data-pump="">{SCAN.pumpLink}<span className="sr-only">{SCAN.newTab}</span></a></p>
        ) : noPump ? <p className={c.faint}>{noPump}</p> : null}
      </section>

      <section className={c.section} aria-labelledby={id("holders")} data-section="holders" data-measured={holders.state}>
        <Head head={holders.head} id={id("holders")} />
        {holders.state === "measured" ? (
          <>
            <p className={`${c.faint} nums`}>{holders.line}</p>
            <p className={`${c.fact} nums`}>{holders.count}</p>
            {holders.none ? <p>{holders.none}</p> : (
              <Table
                links={links}
                caption={SCAN.holdersCaption}
                columns={[{ label: SCAN.colRank }, { label: SCAN.colWallet }, { label: SCAN.colHeld, num: true }, { label: SCAN.colShare, num: true }]}
                rows={holders.rows.map((r) => [{ text: String(r.place) }, { address: r.wallet }, { text: r.held, num: true }, { text: r.share, num: true }])}
                head={1}
              />
            )}
          </>
        ) : <p className={c.fact}>{holders.line}</p>}
      </section>

      <section className={c.section} aria-labelledby={id("buyers")} data-section="buyers" data-measured={buyers.state}>
        <Head head={buyers.head} id={id("buyers")} />
        <p className={`${c.faint} nums`}>{buyers.read}</p>
        <p className={`${c.fact} nums`}>{buyers.line}</p>
        {buyers.state === "measured" && buyers.rows.length > 0 ? (
          <>
            <Table
              links={links}
              caption={SCAN.buyersCaption}
              columns={[{ label: SCAN.colWallet }, { label: SCAN.colBought, num: true }, { label: SCAN.colSold, num: true }, { label: SCAN.colBuys, num: true }, { label: SCAN.colSells, num: true }]}
              rows={buyers.rows.map((r) => [{ address: r.wallet }, { text: r.bought, num: true }, { text: r.sold, num: true }, { text: r.buys, num: true }, { text: r.sells, num: true }])}
            />
            {buyers.note ? <p className={`${c.faint} nums`}>{buyers.note}</p> : null}
          </>
        ) : null}
      </section>

      <section className={c.section} aria-labelledby={id("bundled")} data-section="bundled" data-measured={bundled.state}>
        <Head head={bundled.head} id={id("bundled")} />
        <p className={`${c.faint} nums`}>{bundled.read}</p>
        <p className={`${c.fact} nums`}>{bundled.line}</p>
        {bundled.state === "measured" && bundled.rows.length > 0 ? (
          <>
            <Table
              links={links}
              caption={SCAN.bundledCaption}
              columns={[{ label: SCAN.colWallet }, { label: SCAN.colBoughtSince, num: true, long: true }, { label: SCAN.colSoldSince, num: true, long: true }, { label: SCAN.colFirstBuy }]}
              rows={bundled.rows.map((r) => [{ address: r.wallet }, { text: r.bought, num: true }, { text: r.sold, num: true }, { tx: r.tx }])}
            />
            <p className={c.faint}>{SCAN.sinceNote}</p>
            {bundled.note ? <p className={`${c.faint} nums`}>{bundled.note}</p> : null}
            <h4 className={c.sub}>{bundled.groupsTitle}</h4>
            {bundled.groupsNone ? <p>{bundled.groupsNone}</p> : (
              <Fold
                className={c.groups}
                itemClassName={c.group}
                items={bundled.groups.map((g) => ({
                  key: g.tx,
                  node: (
                    <>
                      <p className={`${c.groupLine} nums`}>{g.line} <TxLink signature={g.tx} links={links}>{SCAN.groupTx}</TxLink></p>
                      <Fold className={c.keys} items={g.wallets.map((w) => ({ key: w, node: <KeyLink address={w} links={links} /> }))} />
                      {g.note ? <p className={`${c.faint} nums`}>{g.note}</p> : null}
                    </>
                  ),
                }))}
              />
            )}
            {bundled.groupsNote ? <p className={`${c.faint} nums`}>{bundled.groupsNote}</p> : null}
          </>
        ) : null}
      </section>

      <section className={c.section} aria-labelledby={id("snipers")} data-section="snipers" data-measured={snipers.state}>
        <Head head={snipers.head} id={id("snipers")} />
        <p className={`${c.faint} nums`}>{snipers.read}</p>
        <p className={`${c.fact} nums`}>{snipers.line}</p>
        {snipers.state === "measured" && snipers.rows.length > 0 ? (
          <>
            <Table
              links={links}
              caption={SCAN.snipersCaption}
              columns={[{ label: SCAN.colWallet }, { label: SCAN.colOffset, num: true, long: true }, { label: SCAN.colBoughtSince, num: true, long: true }, { label: SCAN.colFirstBuy }]}
              rows={snipers.rows.map((r) => [{ address: r.wallet }, { text: r.offset, num: true }, { text: r.bought, num: true }, { tx: r.tx }])}
            />
            <p className={c.faint}>{SCAN.sinceNote}</p>
            {snipers.note ? <p className={`${c.faint} nums`}>{snipers.note}</p> : null}
          </>
        ) : null}
      </section>

      <section className={c.section} aria-labelledby={id("kols")} data-section="kols" data-measured={kols.state}>
        <Head head={kols.head} id={id("kols")} />
        {kols.state === "read" ? (
          <>
            {kols.slot ? <p className={c.slot} data-slot="">{kols.slot}</p> : null}
            {kols.held.state === "measured" ? (
              <>
                <p className={`${c.faint} nums`}>{kols.held.line}</p>
                {kols.held.labelled ? <p className={`${c.fact} nums`} data-held="labelled">{kols.held.labelled}</p> : null}
                <p className={`${c.fact} nums`} data-held="whales">{kols.held.whales}</p>
                {kols.held.rows.length > 0 ? (
                  <Table
                    links={links}
                    caption={SCAN.heldCaption}
                    columns={[{ label: SCAN.colLabelMark }, { label: SCAN.colWallet }, { label: SCAN.colHeld, num: true }, { label: SCAN.colShare, num: true, long: true }, { label: SCAN.colSource }]}
                    rows={kols.held.rows.map((r): Cell[] => [
                      { text: r.label ? r.label.name : SCAN.noLabel, name: true, mark: r.mark }, { address: r.wallet }, { text: r.held, num: true }, { text: r.share, num: true },
                      r.label ? { source: { text: r.label.source, url: r.label.sourceUrl, host: r.label.sourceHost } } : { text: SCAN.whaleSource, wraps: true },
                    ])}
                    head={1}
                  />
                ) : null}
                {kols.held.notes.map((note) => <p key={note} className={`${c.faint} nums`}>{note}</p>)}
              </>
            ) : <p className={c.fact} data-held="unmeasured">{kols.held.line}</p>}
            {kols.slot ? null : <p className={c.faint}>{kols.note}</p>}
            {kols.bought.state === "slot" ? null : (
              <>
                <h4 className={c.sub}>{kols.bought.title}</h4>
                <p className={c.rule}>{kols.bought.rule}</p>
                <p className={`${c.faint} nums`}>{kols.bought.read}</p>
                {kols.bought.state === "listed" ? (
                  <Table
                    links={links}
                    caption={SCAN.kolCaption}
                    columns={[{ label: SCAN.colLabel }, { label: SCAN.colWallet }, { label: SCAN.colSource }]}
                    rows={kols.bought.rows.map((r) => [{ text: r.name, name: true, mark: r.mark }, { address: r.wallet }, { source: { text: r.source, url: r.sourceUrl, host: r.sourceHost } }])}
                  />
                ) : <p className={c.fact}>{kols.bought.line}</p>}
              </>
            )}
          </>
        ) : <p className={c.fact}>{kols.line}</p>}
      </section>

      <section className={c.section} aria-labelledby={id("not")}>
        <h3 id={id("not")} className={c.heading}>{SCAN.notMeasuredTitle}</h3>
        <p>{SCAN.notMeasuredBody}</p>
      </section>

      <ViewFoot inLede />
    </div>
  );
}
