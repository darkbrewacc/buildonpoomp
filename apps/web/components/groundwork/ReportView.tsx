import type { CSSProperties, ReactNode } from "react";
import { CopyButton } from "@/components/coin-dialog/CopyButton";
import { CheckIcon, CloseIcon, PlusIcon } from "@/components/ui/icons";
import { CRITERIA_COPY, NOT_READ, SCORE, VERDICT_LABELS, checkLine, finding, notListed } from "@/lib/copy/groundwork";
import { PARTS, REPORT, SOURCES } from "@/lib/copy/groundwork-screens-report";
import { ago, int } from "@/lib/groundwork/format";
import type { Check, Criterion, IndexReport } from "@/lib/groundwork/types";
import { LaunchFigures, MarketFigures } from "./Figures";
import { JUPITER_URL, TokenPic } from "./parts";
import { Trend } from "./Trend";
import { YearChart } from "./YearChart";
import c from "./report.module.css";

export type FullReport = Extract<IndexReport, { state: "ok" }>;
/** What stands for each source's link, as it may be printed. Null: its host holds a word this site does not print. */
export type SourceNames = { website: string | null; repository: string | null };

// Every link out leads to a page a stranger chose, or to one about a stranger's token.
const OUT = { target: "_blank", rel: "noopener noreferrer nofollow ugc" } as const;
const Out = ({ href, children }: { href: string; children: ReactNode }) => <a className={c.out} href={href} {...OUT}>{children}<span className="sr-only">{REPORT.newTab}</span></a>;

/** The dialog's title: the picture, the token's name and its ticker, as they may be printed. */
export function ReportTitle({ tile }: { tile: FullReport["tile"] }) {
  return (
    <span className={c.who}>
      <TokenPic tile={tile} size="report" />
      <span className={c.names}>
        <span className={c.name}>{tile.name}</span>{" "}
        {tile.ticker ? <span className={c.ticker}>{tile.ticker}</span> : null}
      </span>
    </span>
  );
}

const Mark = ({ tone }: { tone: Check["tone"] }) => (
  <span className={c.mark} data-tone={tone} aria-hidden="true">{tone === "good" ? <CheckIcon /> : tone === "bad" ? <CloseIcon /> : null}</span>
);

/** One of the five parts: its bar and figure, and its checks behind it. Native details that share a name: one is open at a time. */
function Part({ part, now }: { part: Criterion; now: number }) {
  const words = CRITERIA_COPY[part.key];
  return (
    <details className={c.part} name="report-part" data-part={part.key}>
      <summary className={c.summary}>
        <span className={c.partName}>{words.name}</span>{" "}
        <span className={c.weight}>{PARTS.weight(part.weight)}</span>{" "}
        <span className={part.score === null ? undefined : c.meter} aria-hidden="true">{part.score ? <span style={{ "--v": part.score / 100 } as CSSProperties} /> : null}</span>
        <span className={c.figure} data-unread={part.score === null ? "" : undefined}>{part.score === null ? NOT_READ : int(part.score)}</span>
        <span className={c.chevron} aria-hidden="true"><PlusIcon /></span>
      </summary>
      <div className={c.partBody}>
        <p className={c.counts}>{words.counts}</p>
        <dl className={c.checks}>
          {part.checks.map((check) => {
            const line = checkLine(check, now);
            return (
              <div key={check.id} className={c.check} data-check={check.id}>
                <dt><Mark tone={check.tone} />{line.label}</dt>
                <dd>
                  {check.href ? <Out href={check.href}>{line.value}</Out> : line.value}
                  {check.tone === "neutral" ? null : <span className="sr-only">{PARTS.tones[check.tone]}</span>}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </details>
  );
}

/** One source: what it is, the link to it or its words, and when it was read. `unread`: nothing was there to read, so no time is said. */
function Source({ label, href, name, fixed, unread, at, now }: { label: string; href?: string | null; name?: string | null; fixed?: string; unread?: boolean; at: string | null; now: number }) {
  const when = ago(at, now);
  const said = href ? <Out href={href}>{name ?? SOURCES.unnamed}</Out> : fixed;
  return (
    <div className={c.source}>
      <dt>{label}</dt>
      <dd className={c.sourceLink}>{said ?? SOURCES.notRead}</dd>
      {said === undefined || unread ? null : <dd className={c.when}>{when ? SOURCES.read(when) : SOURCES.notRead}</dd>}
    </div>
  );
}

/** The coin's own pages elsewhere, as Jupiter's list names them. A single post on X is called one, by the kind its check holds. */
function Pages({ report: { sources, grades, times } }: { report: FullReport }) {
  const kind = grades.criteria.flatMap((part) => part.checks).find((check) => check.id === "xLink")?.args.kind;
  const links = [
    [sources.x, SOURCES.x[String(kind)] ?? SOURCES.x.profile], [sources.telegram, SOURCES.telegram], [sources.discord, SOURCES.discord], [sources.pumpfun, SOURCES.pumpfun],
  ].filter((link): link is [string, string] => link[0] !== null);
  return (
    <div className={c.source}>
      <dt>{SOURCES.pages}</dt>
      <dd className={c.pages}>{links.length === 0 ? <span>{times.market === null ? SOURCES.notRead : SOURCES.pagesNone}</span> : links.map(([href, name]) => <Out key={href} href={href}>{name}</Out>)}</dd>
      {links.length === 0 ? null : <dd className={c.when}>{SOURCES.pagesFrom}</dd>}
    </div>
  );
}

/**
 * A coin's report, from one stored read: the verdict and what was found, the market's figures and the
 * launch's beside it, the line of price and holders, the year of
 * commits when its site links to code that was read, the five parts of the score with their checks, and where each fact
 * was read and when. No clock is read here: every length of time counts to the moment of the read.
 */
export function ReportView({ report, names }: { report: FullReport; names: SourceNames }) {
  const { tile, grades, sources, plainSite, times } = report;
  const now = Date.parse(report.readAt);
  const unlisted = notListed(tile);
  // With no link to print: its host when it has no https address, words when it has no site, and nothing while that is not read.
  const siteWords = plainSite ? (plainSite.host ?? SOURCES.plain) : times.site === null ? undefined : SOURCES.none;
  const codeWaits = grades.criteria.some((part) => part.checks.some((check) => check.id === "queued" && check.args.what === "code"));
  return (
    <div className={c.report} data-groundwork="report" data-state={tile.verdict}>
      <div className={c.top}>
        <p className={c.verdict} data-verdict={tile.verdict}>{VERDICT_LABELS[tile.verdict]}</p>
        <p className={c.finding}>{finding(tile, now)}{unlisted ? ` ${unlisted}` : null}</p>
        {tile.score === null ? null : (
          <p className={c.score}>
            <span className="sr-only">{SCORE.spoken(tile.score)}</span>
            <span className={c.scoreFigure} aria-hidden="true">{int(tile.score)}</span>
            <span className={c.scoreOf} aria-hidden="true">{REPORT.outOf}</span>
          </p>
        )}
      </div>

      <MarketFigures report={report} now={now} />
      <LaunchFigures report={report} now={now} />

      <Trend history={report.history} now={now} />
      {tile.weeks === null ? null : <YearChart weeks={tile.weeks} verdict={tile.verdict} />}

      <section className={c.section} aria-labelledby="report-parts">
        <div className={c.cap}><h3 id="report-parts" className={c.capTitle}>{PARTS.title}</h3> <p>{PARTS.caption}</p></div>
        <div className={c.parts}>{grades.criteria.map((part) => <Part key={part.key} part={part} now={now} />)}</div>
      </section>

      <section className={c.section} aria-labelledby="report-sources">
        <div className={c.sourcesHead}>
          <h3 id="report-sources" className={c.capTitle}>{SOURCES.title}</h3>
          <dl className={c.address}>
            <dt>{SOURCES.address}</dt>
            <dd><span className={c.mint}>{tile.mint}</span><CopyButton value={tile.mint} label={SOURCES.copy} /></dd>
          </dl>
        </div>
        <dl className={c.sources}>
          <Source label={SOURCES.website} href={sources.website} name={names.website} fixed={siteWords} unread={sources.website === null && plainSite === null} at={times.site} now={now} />
          {/* Only where its site links to code: read, or waiting for GitHub's turn. Any other coin has no repository to name. */}
          {sources.repository === null && !codeWaits ? null : <Source label={SOURCES.repository} href={sources.repository} name={names.repository} fixed={SOURCES.linked} at={times.dev} now={now} />}
          <Source label={SOURCES.figures} href={times.market === null ? null : JUPITER_URL} name={SOURCES.jupiter} fixed={SOURCES.jupiter} at={times.market} now={now} />
          <Pages report={report} />
        </dl>
      </section>
    </div>
  );
}
