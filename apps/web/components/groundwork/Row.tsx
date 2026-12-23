"use client";
import { VERDICT_LABELS } from "@/lib/copy/groundwork";
import { INDEX, pushedShort, rowFacts } from "@/lib/copy/groundwork-screens-home";
import { agoShort } from "@/lib/groundwork/format";
import type { IndexTile } from "@/lib/groundwork/types";
import { OpenTile } from "./links";
import { Pulse, ScoreBadge, TokenPic } from "./parts";
import c from "./index-list.module.css";

/**
 * One token: the whole tile is one link to its report. Line 1 is the name, the ticker and the score; line 2 the
 * verdict in words, the newest push (or that the link to the code is not confirmed) and the year's commits as bars.
 * Drawn from its facts in the browser too, so the page carries each tile once as HTML and once as a line of facts,
 * not as a second copy of the markup. The link's name says all of it in words, with the whole name where the tile cuts it.
 */
export function Row({ tile, now }: { tile: IndexTile; now: number }) {
  const short = agoShort(tile.pushedAt, now);
  const fact = tile.confirmed === false ? INDEX.unconfirmed : short === null ? null : pushedShort(short);
  return (
    <OpenTile href={tile.href} mint={tile.mint} className={c.tile} aria-label={`${tile.ticker ? `${tile.name}, ${tile.ticker}` : tile.name}. ${rowFacts(tile, now)}`}>
      <TokenPic tile={tile} size="row" />
      <span className={c.line1}>
        <span className={c.name}>{tile.name}</span>
        {tile.ticker ? <span className={c.ticker}>{tile.ticker}</span> : null}
        <ScoreBadge verdict={tile.verdict} score={tile.score} />
      </span>
      <span className={c.line2}>
        <span className={c.verdict} data-verdict={tile.verdict}>{VERDICT_LABELS[tile.verdict]}</span>
        {fact ? <><span className={c.dot} /><span className={c.fact}>{fact}</span></> : null}
        <Pulse weeks={tile.weeks} className={c.rowPulse} />
      </span>
    </OpenTile>
  );
}
