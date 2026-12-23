import type { ReactNode } from "react";
import { HelpDot } from "@/components/ui/HelpDot";
import { NOT_READ } from "@/lib/copy/groundwork";
import { FIGURES, KOL, LAUNCH, share } from "@/lib/copy/groundwork-screens-report";
import { ago, change, day, int, usd, usdFull, usdShort } from "@/lib/groundwork/format";
import type { FullReport } from "./ReportView";
import { Move } from "./parts";
import c from "./report.module.css";

// The two groups of figures a report opens with, beside the score and never in it: the market now, and what the chain
// says of the launch, with what known wallets bought. Drawn on the server from one stored read. A figure that was not
// given or not measured says so in words and is never drawn as 0; each group keeps its rules behind one "?".

/** The rules of a group, each under the name of its figure. Phrasing content: the "?" may sit in a heading's row. */
const Rules = ({ label, rules }: { label: string; rules: string[][] }) => (
  <HelpDot label={label}>{rules.map(([name, rule]) => <span key={name} className={c.rule}><strong>{name}</strong>: {rule}</span>)}</HelpDot>
);

function Head({ id, title, help, rules, children }: { id: string; title: string; help: string; rules: string[][]; children?: ReactNode }) {
  return <div className={c.groupHead}><h3 id={id} className={c.capTitle}>{title}</h3><Rules label={help} rules={rules} />{children ? <p>{children}</p> : null}</div>;
}

/** One figure: its name, the figure, and one short line under it. `value` null: it was not given, or not read yet. */
function Cell({ label, value, missing, children }: { label: string; value: ReactNode; missing: string; children?: ReactNode }) {
  return (
    <div className={c.cell}>
      <dt>{label}</dt>
      <dd className={c.value} data-missing={value === null ? "" : undefined}>{value ?? missing}</dd>
      {children ? <dd className={c.sub}>{children}</dd> : null}
    </div>
  );
}

/** The coin's price and market figures, its holders, and who holds much of it. */
export function MarketFigures({ report: { figures: f, times }, now }: { report: FullReport; now: number }) {
  const missing = times.market === null ? NOT_READ : FIGURES.notGiven;
  const priced = ago(f.priceAt, now);
  const count = (n: number | null) => (n === null ? FIGURES.notGiven : int(n));
  const price = usd(f.priceUsd);
  const read = ago(times.market, now);
  return (
    <section className={c.group} aria-labelledby="report-market">
      <Head id="report-market" title={FIGURES.title} help={FIGURES.help} rules={FIGURES.rules}>{read ? FIGURES.read(read) : null}</Head>
      <dl className={c.cells}>
        <Cell label={FIGURES.price} missing={missing} value={price === null ? null : <><span aria-hidden="true">{price}</span><span className="sr-only">{usdFull(f.priceUsd)}</span></>}>
          {price === null || priced === null ? null : <span data-old={f.priceOld ? "" : undefined}>{FIGURES.priced(priced)}</span>}
        </Cell>
        <Cell label={FIGURES.change24h} missing={times.market === null ? NOT_READ : FIGURES.no24h} value={f.change24h === null ? null : <Move value={f.change24h} words={FIGURES.moved(f.change24h)} />}>
          {f.change1h === null ? null : FIGURES.change1h(change(f.change1h) as string)}
        </Cell>
        <Cell label={FIGURES.cap} missing={missing} value={usdShort(f.marketCapUsd)} />
        <Cell label={FIGURES.liquidity} missing={missing} value={usdShort(f.liquidityUsd)} />
        <Cell label={FIGURES.holders} missing={missing} value={f.holders === null ? null : int(f.holders)}>
          {f.holderChange24h === null ? null : <><Move value={f.holderChange24h} words={FIGURES.moved(f.holderChange24h)} /> {FIGURES.in24h}</>}
        </Cell>
        <Cell label={FIGURES.trades} missing={missing} value={f.buys24h === null && f.sells24h === null ? null : `${count(f.buys24h)} / ${count(f.sells24h)}`} />
        <Cell label={FIGURES.creator} missing={missing} value={f.creatorPct === null ? null : share(f.creatorPct)} />
        <Cell label={FIGURES.top10} missing={missing} value={f.topHoldersPct === null ? null : share(f.topHoldersPct)} />
      </dl>
    </section>
  );
}

/** The first ten slots of the coin, dated to them, and beside them what the wallets of a known list bought. */
export function LaunchFigures({ report: { launch, kols }, now }: { report: FullReport; now: number }) {
  const on = day(launch?.createdAt);
  const newest = ago(kols?.newestAt, now);
  const read = ago(kols?.readAt, now);
  return (
    <div className={c.beside} data-short={launch?.state === "measured" ? undefined : ""}>
      <section className={c.group} aria-labelledby="report-launch">
        <Head id="report-launch" title={LAUNCH.title} help={LAUNCH.help} rules={LAUNCH.rules}>{on ? LAUNCH.on(on) : null}</Head>
        {launch === null ? <p className={c.said}>{LAUNCH.notMeasured}</p> : launch.state === "wholeCurve" ? <p className={c.said}>{LAUNCH.wholeCurve(launch.soldOutAfter)}</p> : (
          <dl className={c.cells}>
            <Cell label={LAUNCH.bundled} missing="" value={LAUNCH.wallets(launch.bundled.wallets)}>
              {launch.bundled.wallets === 0 ? null : <>{LAUNCH.ofSupply(launch.bundled.pct)}{launch.bundled.together === 0 ? null : <span className={c.more}>{LAUNCH.together(launch.bundled.together)}</span>}</>}
            </Cell>
            <Cell label={LAUNCH.snipers} missing="" value={LAUNCH.wallets(launch.snipers.wallets)}>{launch.snipers.wallets === 0 ? null : LAUNCH.ofSupply(launch.snipers.pct)}</Cell>
            <Cell label={LAUNCH.creator} missing="" value={share(launch.creatorBuyPct)}>{launch.creatorBuyPct === 0 ? null : LAUNCH.supply}</Cell>
          </dl>
        )}
        {launch?.state === "measured" ? <p className={c.sub}>{LAUNCH.caveat}</p> : null}
      </section>
      <section className={c.group} aria-labelledby="report-kols">
        <Head id="report-kols" title={KOL.title} help={KOL.title} rules={KOL.rules}>{read ? KOL.read(read) : null}</Head>
        {kols === null ? <p className={c.said}>{LAUNCH.notMeasured}</p> : (
          <dl className={c.cells}>
            <Cell label={KOL.bought} missing="" value={LAUNCH.wallets(kols.buyers)}>
              {KOL.source}{kols.truncated ? `; ${KOL.older}` : null}{newest ? <span className={c.more}>{KOL.newest(newest)}</span> : null}
            </Cell>
          </dl>
        )}
      </section>
    </div>
  );
}
