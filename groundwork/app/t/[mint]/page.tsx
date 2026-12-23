import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { Avatar, PulseChart, TopBar, VerdictPill } from "@/components/ui";
import { counts, ensureToken, getToken, rankOf, setFields } from "@/lib/db";
import { ago, host, int, isMint, money } from "@/lib/format";
import { grade, VERDICT_LABEL } from "@/lib/score";
import type { Criterion } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps<"/t/[mint]">): Promise<Metadata> {
  const { mint } = await params;
  const t = isMint(mint) ? getToken(mint) : null;
  if (!t || !t.symbol) return { title: "Token report", robots: { index: false } };
  const g = t.grades;
  return {
    title: `${t.symbol} (${t.name}): ${VERDICT_LABEL[t.verdict].toLowerCase()}`,
    description: g?.score != null ? `${t.name} scores ${g.score} of 100 on Groundwork. ${g.finding}` : `${t.name} is being scanned by Groundwork.`,
  };
}

function CriterionCard({ c }: { c: Criterion }) {
  return (
    <section className="card" aria-labelledby={`c-${c.key}`}>
      <div className="ev-head">
        <h2 className="card-title" id={`c-${c.key}`}>
          {c.name}
        </h2>
        <span className="ev-grade num">
          <small>{c.score === null ? "Queued" : `${c.score} of 100`}</small>
          {c.grade}
        </span>
      </div>
      <ul className="checks">
        {c.checks.map((k) => (
          <li key={k.label}>
            <span className={`mark ${k.tone}`} aria-hidden="true" />
            <span className="l">{k.label}</span>
            <span className="v num">
              {k.href ? (
                <a className="link" href={k.href} target="_blank" rel="noreferrer noopener">
                  {k.value}
                </a>
              ) : (
                k.value
              )}
              <span className="sr-only">{k.tone === "good" ? " (counts in favour)" : k.tone === "bad" ? " (counts against)" : ""}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function ReportPage({ params }: PageProps<"/t/[mint]">) {
  const { mint } = await params;
  if (!isMint(mint)) notFound();

  let t = getToken(mint);
  if (!t) {
    ensureToken(mint, 10); // someone asked for it: scan it next
    t = getToken(mint);
  } else if (!t.complete && t.priority < 10) {
    setFields(mint, { priority: 10 });
  }

  if (!t || !t.symbol) {
    return (
      <>
        <TopBar />
        <main id="main">
          <div className="column">
            <Link href="/" className="crumb">
              ← Index
            </Link>
            <h1 className="title">Looking up this address</h1>
            <p className="subline">
              It is not in the index yet, so it has been put at the front of the scanner&apos;s queue. This page
              updates by itself, usually within a few seconds. If nothing appears, the address is not a token that
              Jupiter lists.
            </p>
            <p className="addr mono" style={{ marginTop: 12 }}>
              {mint}
            </p>
          </div>
        </main>
        <AutoRefresh seconds={4} />
      </>
    );
  }

  const g = t.grades ?? grade(t);
  const m = t.market;
  const c = counts();
  const scanning = g.score === null;
  // Two columns of equal row counts when code was found: 4 + 4 + 5 and 5 + 5 + 3.
  const col1 = g.criteria.filter((x) => x.key === "dev" || x.key === "upkeep" || x.key === "safety");
  const col2 = g.criteria.filter((x) => x.key === "tech" || x.key === "site");
  const site = m?.website || t.links?.cgHomepage || null;

  return (
    <>
      <TopBar />
      <main id="main">
        <div className="column">
          <Link href="/" className="crumb">
            ← Index
          </Link>
          <div className="title-row">
            <div className="who">
              <Avatar icon={m?.icon ?? null} symbol={t.symbol} large />
              <div>
                <h1 className="title">
                  {t.name}
                  <span>{t.symbol}</span>
                </h1>
                <p className="addr mono">{t.mint}</p>
              </div>
            </div>
            <div className="actions">
              {site ? (
                <a className="btn btn-quiet" href={site} target="_blank" rel="noreferrer noopener">
                  {host(site)}
                </a>
              ) : null}
              {t.dev ? (
                <a className="btn btn-quiet" href={t.dev.url} target="_blank" rel="noreferrer noopener">
                  Code on GitHub
                </a>
              ) : null}
            </div>
          </div>

          <div className="top">
            <section className="card verdict" aria-label="Verdict">
              <p className="big num">
                {g.score === null ? "–" : g.score}
                <small>of 100</small>
              </p>
              <div className="verdict-line">
                <VerdictPill verdict={g.verdict} />
                {g.score !== null && c.graded > 0 ? (
                  <span className="muted num">
                    Rank {int(rankOf(g.score))} of {int(c.graded)} graded
                  </span>
                ) : null}
              </div>
              <p style={{ marginTop: 12 }}>{g.finding}</p>
              <ul className="crit">
                {g.criteria.map((x) => (
                  <li key={x.key}>
                    <span>
                      {x.name}
                      <span className="w num">{x.weight}%</span>
                    </span>
                    <span className="bar-track" aria-hidden="true">
                      <span className="bar-fill" style={{ display: "block", width: `${x.score ?? 0}%` }} />
                    </span>
                    <span className="num" style={{ textAlign: "right", fontWeight: 500 }}>
                      {x.grade}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card chart-card" aria-labelledby="pulse-h">
              <div className="card-head">
                <h2 className="card-title" id="pulse-h">
                  Commits per week
                </h2>
                <span className="card-note">
                  {t.dev ? `${t.dev.repo} · last 52 weeks` : "Last 52 weeks"}
                </span>
              </div>
              {t.dev && t.dev.weeks.length ? null : (
                <p className="chart-msg">
                  {t.dev_at === null
                    ? "Commit history is queued. It appears here once GitHub has been read."
                    : t.dev
                      ? "GitHub returned no weekly history for this repository."
                      : "No public code was found for this token, so there is no history to draw."}
                </p>
              )}
              <PulseChart weeks={t.dev?.weeks ?? []} confirmed={t.dev ? t.dev.confirmed : true} />
            </section>
          </div>

          <div className="evidence">
            <div className="ev-col">
              {col1.map((x) => (
                <CriterionCard key={x.key} c={x} />
              ))}
            </div>
            <div className="ev-col">
              {col2.map((x) => (
                <CriterionCard key={x.key} c={x} />
              ))}
              <section className="card" aria-labelledby="mk-h">
                <div className="ev-head">
                  <h2 className="card-title" id="mk-h">
                    Market, for context
                  </h2>
                  <span className="card-note">Not part of the score</span>
                </div>
                <ul className="checks">
                  <li>
                    <span className="mark" aria-hidden="true" />
                    <span className="l">Market cap</span>
                    <span className="v num">{money(m?.mcap)}</span>
                  </li>
                  <li>
                    <span className="mark" aria-hidden="true" />
                    <span className="l">First trading pool</span>
                    <span className="v num">{m?.firstPoolAt ? ago(Date.parse(m.firstPoolAt)) : "–"}</span>
                  </li>
                  <li>
                    <span className="mark" aria-hidden="true" />
                    <span className="l">On Jupiter&apos;s verified list</span>
                    <span className="v">{m?.verified ? "Yes" : "No"}</span>
                  </li>
                </ul>
              </section>
            </div>
          </div>

          <p className="note">
            The link between this token and its code comes from CoinGecko or the project&apos;s own website and is not
            confirmed by the team. A token can point at code it does not own, so open the repository and check that
            it names this token before relying on the grades.
          </p>
          <p className="foot">
            Market data read {ago(t.market_at)}; website {ago(t.site_at)}; code {ago(t.dev_at)}. A score is evidence
            that work is happening, not a prediction of price and not advice to buy.
          </p>
        </div>
      </main>
      {scanning ? <AutoRefresh seconds={5} /> : null}
    </>
  );
}
