import type { CSSProperties, ReactNode } from "react";
import { CopyButton } from "@/components/coin-dialog/CopyButton";
import { CheckIcon, CloseIcon, PlusIcon } from "@/components/ui/icons";
import { CRITERIA_COPY, NOT_LISTED, NOT_READ, SCORE, VERDICT_LABELS, checkLine, finding } from "@/lib/copy/groundwork";
import { PARTS, REPORT, SOURCES } from "@/lib/copy/groundwork-screens-report";
import { ago, int } from "@/lib/groundwork/format";
import type { Check, Criterion, IndexReport } from "@/lib/groundwork/types";
import { TokenPic } from "./parts";
import { YearChart } from "./YearChart";
import c from "./report.module.css";

export type FullReport = Extract<IndexReport, { state: "ok" }>;
/** What stands for each source's link, as it may be printed. Null: its host holds a word this site does not print. */
export type SourceNames = { website: string | null; repository: string | null; coingecko: string | null };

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

/** One source: what it is, the link to it, and when it was read. */
function Source({ label, href, name, fixed, at, now }: { label: string; href?: string | null; name?: string | null; fixed?: string; at: string | null; now: number }) {
  const when = ago(at, now);
  return (
    <div className={c.source}>
      <dt>{label}</dt>
      <dd className={c.sourceLink}>{href ? <Out href={href}>{name ?? SOURCES.unnamed}</Out> : fixed ?? (when ? SOURCES.none : null)}</dd>
      <dd className={c.when}>{when ? SOURCES.read(when) : SOURCES.notRead}</dd>
    </div>
  );
}

/**
 * A token's report, from one stored read: the verdict and what was found, the year of commits, the five parts of the
 * score with their checks, and where each fact was read and when. No clock is read here: every length of time counts
 * to the moment of the read. Where no public code was read there is no chart, and the finding says so in words.
 */
export function ReportView({ report, names }: { report: FullReport; names: SourceNames }) {
  const { tile, grades, sources, times } = report;
  const now = Date.parse(report.readAt);
  const code = tile.weeks === null ? null : { pushedAt: tile.pushedAt ?? "", contributors: tile.contributors, confirmed: tile.confirmed !== false };
  return (
    <div className={c.report} data-groundwork="report" data-state={tile.verdict}>
      <div className={c.top}>
        <p className={c.verdict} data-verdict={tile.verdict}>{VERDICT_LABELS[tile.verdict]}</p>
        <p className={c.finding}>{finding({ verdict: tile.verdict, commits90: tile.commits90 }, code, now)}{tile.listed === false ? ` ${NOT_LISTED}` : null}</p>
        {tile.score === null ? null : (
          <p className={c.score}>
            <span className="sr-only">{SCORE.spoken(tile.score)}</span>
            <span className={c.scoreFigure} aria-hidden="true">{int(tile.score)}</span>
            <span className={c.scoreOf} aria-hidden="true">{REPORT.outOf}</span>
          </p>
        )}
      </div>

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
          <Source label={SOURCES.website} href={sources.website} name={names.website} at={times.site} now={now} />
          <Source label={SOURCES.repository} href={sources.repository} name={names.repository} at={times.dev} now={now} />
          <Source label={SOURCES.coingecko} href={sources.coingecko} name={names.coingecko} at={times.links} now={now} />
          <Source label={SOURCES.settings} fixed={SOURCES.jupiter} at={times.market} now={now} />
        </dl>
      </section>
    </div>
  );
}
