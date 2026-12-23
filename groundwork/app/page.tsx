import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Avatar, Pulse, TopBar, VerdictPill } from "@/components/ui";
import { counts, listTokens, rankOf, type IndexFilter } from "@/lib/db";
import { ago, int, money } from "@/lib/format";
import { scannerStatus } from "@/lib/scanner";
import { VERDICT_LABEL } from "@/lib/score";
import type { Criterion } from "@/lib/types";

export const dynamic = "force-dynamic";

const PER_PAGE = 50;
const FILTERS: IndexFilter[] = ["all", "active", "some", "thin", "nocode", "scanning"];
const GRADE_COLS: { key: Criterion["key"]; short: string; long: string }[] = [
  { key: "dev", short: "Dev", long: "Active development" },
  { key: "upkeep", short: "Upkeep", long: "Continually improved" },
  { key: "tech", short: "Tech", long: "Real tech" },
  { key: "site", short: "Site", long: "Real website" },
  { key: "safety", short: "Safety", long: "Token safety" },
];

function href(filter: IndexFilter, q: string, page = 1) {
  const p = new URLSearchParams();
  if (filter !== "all") p.set("show", filter);
  if (q) p.set("q", q);
  if (page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `/?${s}` : "/";
}

export default async function IndexPage({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || "";
  const filter = (FILTERS.includes(one(sp.show) as IndexFilter) ? one(sp.show) : "all") as IndexFilter;
  const q = one(sp.q).trim().slice(0, 60);
  const page = Math.max(1, Math.min(10_000, Number.parseInt(one(sp.page), 10) || 1));

  const c = counts();
  const { total, rows } = listTokens({ filter, q, page, perPage: PER_PAGE });
  const status = scannerStatus();
  const first = total === 0 ? 0 : (page - 1) * PER_PAGE + 1;
  const last = Math.min(total, page * PER_PAGE);
  const tabCount = (f: IndexFilter) => (f === "all" ? c.tracked : c.by[f]);

  const finding =
    c.tracked === 0
      ? "The scanner is fetching its first list of tokens. This page fills in by itself."
      : c.graded === 0
        ? `${int(c.tracked)} Solana tokens are queued. The first grades arrive within a minute or two.`
        : `${int(c.by.active)} of the ${int(c.graded)} tokens graded so far ${c.by.active === 1 ? "shows" : "show"} active development. ${int(c.by.nocode)} ${c.by.nocode === 1 ? "has" : "have"} no public code at all.`;

  return (
    <>
      <TopBar q={q} />
      <main id="main">
        <div className="column">
          <div className="title-row">
            <div>
              <h1 className="title">Solana project index</h1>
              <p className="subline">{finding}</p>
            </div>
            <p className="stamp">
              <span className={`dot${status.running ? "" : " off"}`} />
              {status.running
                ? status.lastEvent
                  ? `Scanning now · ${status.lastEvent.msg}, ${ago(status.lastEvent.at)}`
                  : "Scanning now"
                : `Scanner is not running · last active ${ago(status.heartbeat)}`}
            </p>
          </div>

          <dl className="card kpis">
            <div className="kpi">
              <dt>Tokens tracked</dt>
              <dd className="num">{int(c.tracked)}</dd>
            </div>
            <div className="kpi">
              <dt>Graded so far</dt>
              <dd className="num">
                {int(c.graded)}
                <small>{c.tracked ? `${((c.graded / c.tracked) * 100).toFixed(1)}%` : ""}</small>
              </dd>
            </div>
            <div className="kpi">
              <dt>Actively built</dt>
              <dd className="num">{int(c.by.active)}</dd>
            </div>
            <div className="kpi">
              <dt>No code found</dt>
              <dd className="num">{int(c.by.nocode)}</dd>
            </div>
          </dl>

          <nav className="tabs" aria-label="Filter the index">
            {FILTERS.map((f) => (
              <Link key={f} href={href(f, q)} className="tab" aria-current={f === filter ? "true" : undefined}>
                {f === "all" ? "All" : VERDICT_LABEL[f]}
                <span className="num muted">{int(tabCount(f))}</span>
              </Link>
            ))}
          </nav>

          <section className="card table-card" aria-label="Tokens">
            {rows.length === 0 ? (
              <p className="empty">
                {q
                  ? `Nothing in the index matches “${q}”. Paste a token's full address to have it scanned.`
                  : c.tracked === 0
                    ? "No tokens yet. The first list arrives within a minute of the scanner starting."
                    : "No tokens in this group yet."}
              </p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th className="rank num">#</th>
                    <th>Token</th>
                    <th className="num">Score</th>
                    <th className="col-verdict">Verdict</th>
                    {GRADE_COLS.map((g) => (
                      <th key={g.key} className="center col-grade" title={g.long}>
                        {g.short}
                      </th>
                    ))}
                    <th className="col-pulse">Commits, 26 weeks</th>
                    <th className="num col-commits">Last 90 days</th>
                    <th className="num col-mcap">Market cap</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => {
                    const g = t.grades;
                    const by = (k: Criterion["key"]) => g?.criteria.find((x) => x.key === k)?.grade ?? "–";
                    return (
                      <tr key={t.mint}>
                        <td className="rank num">{t.complete && t.score !== null ? int(rankOf(t.score)) : "–"}</td>
                        <td>
                          <div className="token">
                            <Avatar icon={t.market?.icon ?? null} symbol={t.symbol} />
                            <div className="token-name">
                              <Link href={`/t/${t.mint}`} className="token-link">
                                <b>{t.symbol}</b>
                                <span>{t.name}</span>
                              </Link>
                              <div className="token-sub">
                                {VERDICT_LABEL[t.verdict]}
                                {g?.commits90 != null ? ` · ${int(g.commits90)} commits in 90 days` : ""}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="num score">
                          {t.score === null ? <span className="muted">–</span> : <b>{t.score}</b>}
                        </td>
                        <td className="col-verdict">
                          <VerdictPill verdict={t.verdict} />
                        </td>
                        {GRADE_COLS.map((gc) => {
                          const v = by(gc.key);
                          return (
                            <td key={gc.key} className="center col-grade">
                              <span className={`grade${v === "–" || v === "F" ? " low" : ""}`}>{v}</span>
                            </td>
                          );
                        })}
                        <td className="col-pulse">
                          <Pulse weeks={t.dev?.weeks?.length ? t.dev.weeks : null} confirmed={!!t.dev?.confirmed} />
                        </td>
                        <td className="num col-commits">{g?.commits90 == null ? <span className="muted">–</span> : int(g.commits90)}</td>
                        <td className="num col-mcap">{money(t.mcap)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {total > 0 ? (
              <div className="pager">
                <span className="num">
                  {int(first)}–{int(last)} of {int(total)}
                </span>
                <div>
                  {page > 1 ? (
                    <Link className="btn btn-quiet" href={href(filter, q, page - 1)}>
                      Previous
                    </Link>
                  ) : null}
                  {last < total ? (
                    <Link className="btn btn-quiet" href={href(filter, q, page + 1)}>
                      Next
                    </Link>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          <p className="foot">
            Groundwork reads public sources only: Jupiter for token and safety data, CoinGecko and each project&apos;s
            website for the link to its code, and GitHub for commit history. Tokenised stocks, stablecoins and staking tokens are left out of the list. A score is evidence that work is
            happening, not a prediction of price and not advice to buy. Links between a token and a code repository
            are not confirmed by the project&apos;s team. A blue commit strip means the project&apos;s site and its code
            point at each other; a grey one means only one side makes the link.
          </p>
        </div>
      </main>
      <AutoRefresh seconds={20} />
    </>
  );
}
