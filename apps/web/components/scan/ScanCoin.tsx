import { FreshOnShow } from "@/components/coin-dialog/FreshOnShow";
import { pumpCoinUrl } from "@/components/coin-dialog/format";
import { Button } from "@/components/ui/Button";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { ExternalIcon } from "@/components/ui/icons";
import { CONFIG } from "@/lib/config";
import { SCAN, WALLETS_LINE } from "@/lib/copy/scan";
import { NETWORK } from "@/lib/network";
import { HOME_LIST_PATH, bundledSection, buyersSection, coinFactRows, coinHeading, holderShares, holdersSection, kolSection, linksSection, noPumpLine, notMeasuredHere, scanAddressUrl, scanLinks, snipersSection, type FunderLine, type ScanCoinFacts, type ScanLinks } from "@/lib/scan";
import { readScanCoin } from "@/lib/scan-read";
import { SCORING } from "@/lib/scan-score";
import { SIGNALS } from "@/lib/scan-signals";
import { Fold, Head, KeyLink, LedeWithStatus, PageLink, Status, Table, TxLink, ViewFoot, type Cell } from "./ScanParts";
import { ScanPicture } from "./ScanPicture";
import { ScanPulse } from "./ScanPulse";
import { coinMark, scoreSection } from "./score-view";
import d from "@/components/coin-dialog/dialog.module.css";
import c from "./scan.module.css";

/** The button that closes the view as its close button does (a form of method "dialog"), which leads back to the list. */
const Back = () => <form method="dialog"><Button type="submit" tone="soft" size="s">{SCAN.back}</Button></form>;

/**
 * What /scan/[mint] puts on top of the one page: one pump.fun coin as the scanner stored it, in a dialog that is a
 * route. Closing it leads to the list (HOME_LIST_PATH: home, or /scan while the builder index has home), back to the page it was opened from. An address the scanner holds no creation row for, and records that did not
 * answer, each get their own small dialog and no figure. Rendered here, not thrown with notFound(): this part streams
 * in after the page, as the coin dialog's does.
 * Nothing here is fetched from the coin's own uri: its picture is the site's own small copy (ScanPicture, from the
 * site's route), and its name and ticker are text, never this view's heading or first sentence. The heading is the site's own words and the shortened mint;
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
        <RouteDialog size="s" closeHref={HOME_LIST_PATH} title={missing ? SCAN.missingTitle : SCAN.downTitle} footer={<Back />}>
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
        closeHref={HOME_LIST_PATH}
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

/** One group of wallets with the same first funder: the funder, what the provider says of it, how many wallets are on file with it, and the wallets. */
function FunderGroups({ groups, links }: { groups: FunderLine[]; links: ScanLinks }) {
  return (
    <Fold
      className={c.groups}
      itemClassName={c.group}
      items={groups.map((g) => ({
        key: g.funder,
        node: (
          <>
            <p className={`${c.groupLine} nums`}>{g.line} <KeyLink address={g.funder} links={links} /></p>
            {g.words.map((w) => <p key={w.label} className={c.faint}>{w.label}: {w.value}</p>)}
            {g.held ? <p className={c.faint}>{g.held}</p> : null}
            {g.onFile ? <p className={`${c.faint} nums`}>{g.onFile}</p> : null}
            <Fold className={c.keys} items={g.wallets.map((w) => ({ key: w, node: <KeyLink address={w} links={links} /> }))} />
          </>
        ),
      }))}
    />
  );
}

/** The sections, in the order of docs/SCANNER.md section 4. Each prints only what lib/scan.ts made of a stored row. */
function ScanCoinView({ facts, links }: { facts: ScanCoinFacts; links: ScanLinks }) {
  const { coin } = facts;
  const id = (name: string) => `scan-${name}`;
  const holders = holdersSection(facts.holders);
  const shares = holderShares(facts, SIGNALS);
  const linked = linksSection(facts, SIGNALS);
  const buyers = buyersSection(facts);
  const bundled = bundledSection(facts, SIGNALS);
  const snipers = snipersSection(facts, SIGNALS);
  const kols = kolSection(facts, SIGNALS);
  const noPump = noPumpLine(links);
  const mark = coinMark(facts);
  const score = scoreSection(facts, SCORING);
  return (
    <div className={c.view} data-scan="coin" data-state="ok">
      {/* the coin's picture (the site's own copy, or its letters) and its market cap, as the list on home shows them */}
      <div className={c.coinHead} data-coin-head="">
        <ScanPicture mint={mark.mint} picture={mark.picture} letters={mark.letters} tone={mark.tone} size={56} />
        {mark.mc ? (
          <div className={c.coinMc}>
            <p className={`${c.fact} nums`}><span aria-hidden="true">{mark.mcLabel} </span><span className="sr-only">{mark.mcSpoken} </span>{mark.mc.text}</p>
            {mark.mcRule ? <p className={c.rule}>{mark.mcRule}</p> : null}
          </div>
        ) : null}
      </div>

      <section className={c.section} aria-labelledby={id("facts")}>
        <h3 id={id("facts")} className={c.heading}>{SCAN.factsTitle}</h3>
        <dl className={`${d.kv} ${c.facts}`}>
          {coinFactRows(coin, facts).map((row) => (
            <div key={row.key} className={`${d.kvRow} ${c.factRow}`} data-row={row.key}>
              <dt>{row.label}</dt>
              <dd>{row.address ? <KeyLink address={row.address} links={links} full /> : row.value}{row.tx ? <> <TxLink signature={row.tx} links={links}>{SCAN.groupTx}</TxLink></> : null}</dd>
            </div>
          ))}
        </dl>
        {/* the facts carry one wallet's buys, sales and balance (the creator address, the sending wallet): wallets, not people, here as under every list */}
        <p className={c.faint} data-wallets="">{WALLETS_LINE}</p>
        {/* pump.fun's own page, where that site lists the coin (links.pump): a link under the facts, so the dialog's foot keeps to two buttons and one row on a phone */}
        {links.pump ? (
          <p><a className={c.textLink} href={pumpCoinUrl(coin.mint)} target="_blank" rel="noopener noreferrer" data-pump="">{SCAN.pumpLink}<span className="sr-only">{SCAN.newTab}</span></a></p>
        ) : noPump ? <p className={c.faint}>{noPump}</p> : null}
      </section>

      {/* the safety score (the owner's decision of 2026-12-09): every check with its rule, what it found and its points */}
      <section className={c.section} aria-labelledby={id("score")} data-section="score" data-measured={score.view.state}>
        <h3 id={id("score")} className={c.heading}>{score.view.title}</h3>
        <p className={c.rule}>{score.view.state === "scored" ? score.view.rule : score.view.line}</p>
        <p className={c.faint}>{score.view.disclaimer}</p>
        {score.view.state === "scored" ? (
          <p className={`${c.fact} nums`} data-low={score.view.low ? "" : undefined}>{score.view.badge}</p>
        ) : null}
        <ul className={c.checks}>
          {score.checks.map((check) => (
            <li key={check.id} className={c.check} data-check={check.id} data-points={check.points ?? undefined}>
              <p className={c.fact}>{check.name}</p>
              <p className={c.rule}>{check.rule}</p>
              {check.points ? <p className={`${c.fact} nums`}>{check.points}{check.reason ? <>: {check.reason}</> : null}</p> : <p className={c.faint}>{check.reason}</p>}
            </li>
          ))}
        </ul>
        {score.view.state === "scored" && score.view.none ? <p className={c.faint}>{score.view.none}</p> : null}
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
            {shares ? (
              <>
                <h4 className={c.sub}>{shares.title}</h4>
                <p className={c.rule}>{shares.rule}</p>
                <dl className={`${d.kv} ${c.facts}`} data-shares="">
                  {shares.rows.map((row) => (
                    <div key={row.key} className={`${d.kvRow} ${c.factRow}`} data-row={row.key}><dt>{row.label}</dt><dd className="nums">{row.value}</dd></div>
                  ))}
                </dl>
                {shares.noBuy ? (
                  <>
                    <p className={`${c.fact} nums`} data-no-buy="">{shares.noBuy.line}</p>
                    {shares.noBuy.rows.length > 0 ? (
                      <Fold className={c.keys} items={shares.noBuy.rows.map((r) => ({ key: r.wallet, node: <KeyLink address={r.wallet} links={links} /> }))} />
                    ) : null}
                    <p className={c.faint}>{shares.noBuy.note}</p>
                  </>
                ) : null}
              </>
            ) : null}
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
              columns={[
                { label: SCAN.colWallet }, { label: SCAN.colPlace, num: true, long: true }, { label: SCAN.colFirstBuyCoins, num: true, long: true }, { label: SCAN.colBoughtSince, num: true, long: true },
                { label: SCAN.colSoldShare, num: true }, { label: SCAN.colToSale, num: true, long: true }, { label: SCAN.colHeldSnap, num: true, long: true }, { label: SCAN.colFirstBuy },
              ]}
              rows={bundled.rows.map((r) => [
                { address: r.wallet }, { text: r.place, num: true }, { text: r.firstBuy, num: true }, { text: r.bought, num: true },
                { text: r.soldShare, num: true }, { text: r.toSale, num: true }, { text: r.held, num: true }, { tx: r.tx },
              ])}
            />
            <p className={c.faint}>{SCAN.sinceNote}</p>
            {bundled.heldNote ? <p className={`${c.faint} nums`}>{bundled.heldNote}</p> : null}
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
                      <p className={c.faint}>{SCAN.groupSigned}</p>
                      <Fold className={c.keys} items={g.wallets.map((w) => ({ key: w, node: <KeyLink address={w} links={links} /> }))} />
                      {g.note ? <p className={`${c.faint} nums`}>{g.note}</p> : null}
                    </>
                  ),
                }))}
              />
            )}
            {bundled.groupsNote ? <p className={`${c.faint} nums`}>{bundled.groupsNote}</p> : null}
            {bundled.signals ? (
              <>
                {bundled.signals.cut ? <p className={`${c.faint} nums`}>{bundled.signals.cut}</p> : null}
                <h4 className={c.sub}>{bundled.signals.runs.title}</h4>
                <p className={c.rule}>{bundled.signals.runs.rule}</p>
                <p className={`${c.fact} nums`} data-signal="runs" data-measured={bundled.signals.runs.state}>{bundled.signals.runs.line}</p>
                {bundled.signals.runs.state === "measured" ? (
                  <>
                    {bundled.signals.runs.positions.length > 0 ? (
                      <Fold
                        className={c.groups}
                        itemClassName={c.group}
                        items={bundled.signals.runs.positions.map((p) => ({
                          key: p.tx,
                          node: (
                            <>
                              <p className={`${c.groupLine} nums`}>{p.place} <TxLink signature={p.tx} links={links}>{SCAN.groupTx}</TxLink></p>
                              <p className={`${c.faint} nums`}>{SCAN.tipLabel}: {p.tip}</p>
                              <Fold className={c.keys} items={p.wallets.map((w) => ({ key: w, node: <KeyLink address={w} links={links} /> }))} />
                            </>
                          ),
                        }))}
                      />
                    ) : null}
                    <p className={c.faint}>{bundled.signals.runs.note}</p>
                  </>
                ) : null}
                <h4 className={c.sub}>{bundled.signals.payers.title}</h4>
                <p className={c.rule}>{bundled.signals.payers.rule}</p>
                {bundled.signals.payers.state === "measured" ? (
                  <>
                    {bundled.signals.payers.line ? <p className={c.fact} data-signal="payers" data-measured="measured">{bundled.signals.payers.line}</p> : (
                      <Fold
                        className={c.groups}
                        itemClassName={c.group}
                        items={bundled.signals.payers.groups.map((g) => ({
                          key: g.payer,
                          node: (
                            <>
                              <p className={`${c.groupLine} nums`}>{g.line} <KeyLink address={g.payer} links={links} /></p>
                              <Fold className={c.keys} items={g.wallets.map((w) => ({ key: w, node: <KeyLink address={w} links={links} /> }))} />
                            </>
                          ),
                        }))}
                      />
                    )}
                    {bundled.signals.payers.partial ? <p className={`${c.faint} nums`}>{bundled.signals.payers.partial}</p> : null}
                    <p className={c.faint}>{bundled.signals.payers.note}</p>
                  </>
                ) : <p className={c.fact} data-signal="payers" data-measured="unmeasured">{bundled.signals.payers.line}</p>}
                <h4 className={c.sub}>{bundled.signals.funders.title}</h4>
                <p className={c.rule}>{bundled.signals.funders.rule}</p>
                {bundled.signals.funders.state === "measured" ? (
                  <>
                    <p className={`${c.faint} nums`} data-signal="funders" data-measured="measured">{bundled.signals.funders.line}</p>
                    <h5 className={c.sub}>{SCAN.unnamedTitle}</h5>
                    {bundled.signals.funders.unnamedNone ? <p>{bundled.signals.funders.unnamedNone}</p> : <FunderGroups groups={bundled.signals.funders.unnamed} links={links} />}
                    <p className={c.faint}>{SCAN.unnamedNote}</p>
                    <h5 className={c.sub}>{SCAN.namedTitle}</h5>
                    {bundled.signals.funders.namedNone ? <p>{bundled.signals.funders.namedNone}</p> : <FunderGroups groups={bundled.signals.funders.named} links={links} />}
                    <p className={c.faint}>{SCAN.namedNote}</p>
                    <p className={c.faint}>{SCAN.fundersNote}</p>
                  </>
                ) : <p className={c.fact} data-signal="funders" data-measured="unmeasured">{bundled.signals.funders.line}</p>}
                <PageLink text={SCAN.lookupPage} url={bundled.signals.funders.sourceUrl} host={bundled.signals.funders.sourceHost} />
              </>
            ) : null}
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
              columns={[
                { label: SCAN.colWallet }, { label: SCAN.colOffset, num: true, long: true }, { label: SCAN.colBoughtSince, num: true, long: true },
                { label: SCAN.colSoldShare, num: true }, { label: SCAN.colToSale, num: true, long: true }, { label: SCAN.colHeldSnap, num: true, long: true }, { label: SCAN.colFirstBuy },
              ]}
              rows={snipers.rows.map((r) => [
                { address: r.wallet }, { text: r.offset, num: true }, { text: r.bought, num: true },
                { text: r.soldShare, num: true }, { text: r.toSale, num: true }, { text: r.held, num: true }, { tx: r.tx },
              ])}
            />
            <p className={c.faint}>{SCAN.sinceNote}</p>
            {snipers.heldNote ? <p className={`${c.faint} nums`}>{snipers.heldNote}</p> : null}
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
                {kols.held.rest ? <p className={`${c.faint} nums`} data-held="rest">{kols.held.rest}</p> : null}
                {kols.held.rows.length > 0 ? (
                  <Table
                    links={links}
                    caption={SCAN.heldCaption}
                    columns={[{ label: SCAN.colLabelMark }, { label: SCAN.colWallet }, { label: SCAN.colHeld, num: true }, { label: SCAN.colShare, num: true, long: true }, { label: SCAN.colValued, long: true }, { label: SCAN.colSource }]}
                    rows={kols.held.rows.map((r): Cell[] => [
                      { text: r.label ? r.label.name : SCAN.noLabel, name: true, mark: r.mark }, { address: r.wallet }, { text: r.held, num: true }, { text: r.share, num: true }, { text: r.valued, wraps: true },
                      r.label ? { source: { text: r.label.source, url: r.label.sourceUrl, host: r.label.sourceHost } } : { text: SCAN.whaleSource, wraps: true },
                    ])}
                    head={1}
                  />
                ) : null}
                {kols.held.noBuy ? (
                  <>
                    <p className={`${c.fact} nums`} data-held="no-buy">{kols.held.noBuy.line}</p>
                    <Fold className={c.keys} items={kols.held.noBuy.wallets.map((w) => ({ key: w, node: <KeyLink address={w} links={links} /> }))} />
                  </>
                ) : null}
                {kols.held.notes.map((note) => <p key={note} className={`${c.faint} nums`}>{note}</p>)}
                <PageLink text={SCAN.lookupPage} url={kols.held.sourceUrl} host={kols.held.sourceHost} />
              </>
            ) : <p className={c.fact} data-held="unmeasured">{kols.held.line}</p>}
            {kols.slot ? null : <p className={c.faint}>{kols.note}</p>}
            {kols.bought.state === "slot" ? null : (
              <>
                <h4 className={c.sub}>{kols.bought.title}</h4>
                <p className={c.rule}>{kols.bought.rule}</p>
                <p className={`${c.faint} nums`}>{kols.bought.read}</p>
                {kols.bought.state === "listed" ? (
                  <>
                    <Table
                      links={links}
                      caption={SCAN.kolCaption}
                      columns={[{ label: SCAN.colLabel }, { label: SCAN.colWallet }, { label: SCAN.colSource }]}
                      rows={kols.bought.rows.map((r) => [{ text: r.name, name: true, mark: r.mark }, { address: r.wallet }, { source: { text: r.source, url: r.sourceUrl, host: r.sourceHost } }])}
                    />
                    <h4 className={c.sub}>{kols.bought.trades.title}</h4>
                    <p className={c.rule}>{kols.bought.trades.rule}</p>
                    {kols.bought.trades.state === "measured" ? (
                      <>
                        <Table
                          links={links}
                          caption={SCAN.kolTradesCaption}
                          columns={[
                            { label: SCAN.colLabel }, { label: SCAN.colWallet }, { label: SCAN.colFirstBuySlot, num: true, long: true }, { label: SCAN.colBoughtSince, num: true, long: true }, { label: SCAN.colSoldShare, num: true },
                            { label: SCAN.colFirstSale, num: true, long: true }, { label: SCAN.colLastSale, num: true, long: true }, { label: SCAN.colHeldSnap, num: true, long: true },
                            { label: SCAN.colBeforeSale, num: true, long: true }, { label: SCAN.colDuringSales, num: true, long: true },
                          ]}
                          rows={kols.bought.trades.rows.map((r): Cell[] => [
                            { text: r.name, name: true, mark: r.mark }, { address: r.wallet }, { text: r.firstBuy, num: true }, { text: r.bought, num: true }, { text: r.soldShare, num: true },
                            { text: r.firstSale, num: true }, { text: r.lastSale, num: true }, { text: r.held, num: true }, { text: r.before, num: true }, { text: r.during, num: true },
                          ])}
                          head={1}
                        />
                        <p className={c.faint}>{SCAN.kolTradesNote}</p>
                        {kols.bought.trades.heldNote ? <p className={`${c.faint} nums`}>{kols.bought.trades.heldNote}</p> : null}
                      </>
                    ) : <p className={c.fact} data-trades="unmeasured">{kols.bought.trades.line}</p>}
                  </>
                ) : <p className={c.fact}>{kols.bought.line}</p>}
              </>
            )}
          </>
        ) : <p className={c.fact}>{kols.line}</p>}
      </section>

      <section className={c.section} aria-labelledby={id("links")} data-section="links" data-measured={linked.state}>
        <Head head={linked.head} id={id("links")} />
        <p className={`${c.faint} nums`}>{linked.read}</p>
        <p className={`${c.fact} nums`}>{linked.line}</p>
        {linked.state === "measured" ? (
          <>
            {linked.rows.length > 0 ? (
              <Table
                links={links}
                caption={SCAN.linksCaption}
                columns={[{ label: SCAN.colWallet }, { label: SCAN.colLabelled }, { label: SCAN.colLabel }, { label: SCAN.colSource }, { label: SCAN.colFact }, { label: SCAN.colEvidence }]}
                rows={linked.rows.map((r): Cell[] => [{ address: r.wallet }, { address: r.labelled }, { text: r.name, name: true, mark: r.mark }, { source: { text: r.source, url: r.sourceUrl, host: r.sourceHost } }, { text: r.fact, wraps: true }, { evidence: { tx: r.tx, address: r.address } }])}
              />
            ) : null}
            {linked.note ? <p className={`${c.faint} nums`}>{linked.note}</p> : null}
            {linked.caveats.map((line) => <p key={line} className={c.faint} data-caveat="">{line}</p>)}
            <p className={c.faint}>{linked.limits}</p>
          </>
        ) : null}
      </section>

      <section className={c.section} aria-labelledby={id("not")} data-section="not-measured">
        <h3 id={id("not")} className={c.heading}>{SCAN.notMeasuredTitle}</h3>
        <ul className={c.groups}>
          {notMeasuredHere().map((item) => (
            <li key={item.what} className={c.group}><p className={c.groupLine}>{item.what}</p><p className={c.faint}>{item.why}</p></li>
          ))}
        </ul>
      </section>

      <ViewFoot inLede />
    </div>
  );
}
