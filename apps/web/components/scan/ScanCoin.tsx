import { FreshOnShow } from "@/components/coin-dialog/FreshOnShow";
import { CLUSTER_NAME, PUMP_SITE_HAS_COIN, explorerAddress, explorerName, pumpCoinUrl } from "@/components/coin-dialog/format";
import { Button } from "@/components/ui/Button";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { ExternalIcon } from "@/components/ui/icons";
import { SCAN } from "@/lib/copy/scan";
import { SCAN_PATH, bundledSection, buyersSection, coinFactRows, coinHeading, holdersSection, kolSection, snipersSection, type ScanCoinFacts } from "@/lib/scan";
import { readScanCoin } from "@/lib/scan-read";
import { Fold, Head, KeyLink, LedeWithStatus, Table, TxLink, ViewFoot } from "./ScanParts";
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
  return (
    <FreshOnShow>
      <RouteDialog
        size="l"
        screen
        closeHref={SCAN_PATH}
        title={coinHeading(coin.mint)}
        lede={<LedeWithStatus lede={SCAN.coinLede} />}
        footer={
          <>
            <Back />
            {PUMP_SITE_HAS_COIN ? (
              <Button tone="soft" size="s" href={pumpCoinUrl(coin.mint)} target="_blank" rel="noopener noreferrer" iconEnd={<ExternalIcon />}>{SCAN.pumpLink}<span className="sr-only">{SCAN.newTab}</span></Button>
            ) : null}
            <Button tone="soft" size="s" href={explorerAddress(coin.mint)} target="_blank" rel="noopener noreferrer" iconEnd={<ExternalIcon />}>{SCAN.explorerLink}<span className="sr-only">{SCAN.opens(explorerName)}</span></Button>
          </>
        }
      >
        <ScanCoinView facts={read.facts} />
        <ScanPulse />
      </RouteDialog>
    </FreshOnShow>
  );
}

/** The sections, in the order of docs/SCANNER.md section 4. Each prints only what lib/scan.ts made of a stored row. */
function ScanCoinView({ facts }: { facts: ScanCoinFacts }) {
  const { coin } = facts;
  const id = (name: string) => `scan-${name}`;
  const holders = holdersSection(facts.holders);
  const buyers = buyersSection(facts);
  const bundled = bundledSection(facts);
  const snipers = snipersSection(facts);
  const kols = kolSection(facts);
  return (
    <div className={c.view} data-scan="coin" data-state="ok">
      <section className={c.section} aria-labelledby={id("facts")}>
        <h3 id={id("facts")} className={c.heading}>{SCAN.factsTitle}</h3>
        <dl className={`${d.kv} ${c.facts}`}>
          {coinFactRows(coin).map((row) => (
            <div key={row.key} className={`${d.kvRow} ${c.factRow}`} data-row={row.key}>
              <dt>{row.label}</dt>
              <dd>{row.address ? <KeyLink address={row.address} full /> : row.value}{row.tx ? <> <TxLink signature={row.tx}>{SCAN.groupTx}</TxLink></> : null}</dd>
            </div>
          ))}
        </dl>
        {PUMP_SITE_HAS_COIN ? null : <p className={c.faint}>{SCAN.noPumpPage(CLUSTER_NAME)}</p>}
      </section>

      <section className={c.section} aria-labelledby={id("holders")} data-section="holders" data-measured={holders.state}>
        <Head head={holders.head} id={id("holders")} />
        {holders.state === "measured" ? (
          <>
            <p className={`${c.faint} nums`}>{holders.line}</p>
            <p className={`${c.fact} nums`}>{holders.count}</p>
            {holders.none ? <p>{holders.none}</p> : (
              <Table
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
                      <p className={`${c.groupLine} nums`}>{g.line} <TxLink signature={g.tx}>{SCAN.groupTx}</TxLink></p>
                      <Fold className={c.keys} items={g.wallets.map((w) => ({ key: w, node: <KeyLink address={w} /> }))} />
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
        {kols.state === "listed" ? (
          <Table
            caption={SCAN.kolCaption}
            columns={[{ label: SCAN.colLabel }, { label: SCAN.colWallet }, { label: SCAN.colSource }]}
            rows={kols.rows.map((r) => [{ text: r.name, name: true }, { address: r.wallet }, { source: { text: r.source, url: r.sourceUrl, host: r.sourceHost } }])}
          />
        ) : <p className={kols.state === "slot" ? c.slot : c.fact} data-slot={kols.state === "slot" ? "" : undefined}>{kols.line}</p>}
        {kols.state === "listed" || kols.state === "none" ? <p className={`${c.faint} nums`}>{kols.read}</p> : null}
      </section>

      <section className={c.section} aria-labelledby={id("not")}>
        <h3 id={id("not")} className={c.heading}>{SCAN.notMeasuredTitle}</h3>
        <p>{SCAN.notMeasuredBody}</p>
      </section>

      <ViewFoot inLede />
    </div>
  );
}
