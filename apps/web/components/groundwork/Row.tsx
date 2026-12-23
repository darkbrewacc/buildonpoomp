"use client";
import { holdersShort, oldPrice, rowFacts, verdictWords } from "@/lib/copy/groundwork-screens-home";
import { agoShort, usd } from "@/lib/groundwork/format";
import type { IndexTile } from "@/lib/groundwork/types";
import { OpenTile } from "./links";
import { Move, ScoreBadge, TokenPic } from "./parts";
import c from "./index-list.module.css";

/**
 * One coin: the whole tile is one link to its report. Line 1 is the name, the ticker and the price; line 2 the verdict in
 * words, its holders, and under the price how far it moved in 24 hours, or the price's age when it is an old one. The
 * score stands at the tile's end, or in front of its verdict where the tile is narrow (the stylesheet decides).
 * Drawn from its facts in the browser too, so the page carries each tile once as HTML and once as a line of facts,
 * not as a second copy of the markup. The link's name says all of it in words, with the whole name where the tile cuts it.
 */
export function Row({ tile, now }: { tile: IndexTile; now: number }) {
  const price = usd(tile.priceUsd);
  const [verdict, signs] = verdictWords(tile.verdict);
  const old = tile.priceOld ? agoShort(tile.priceAt, now) : null;
  return (
    <OpenTile href={tile.href} mint={tile.mint} className={c.tile} aria-label={`${tile.ticker ? `${tile.name}, ${tile.ticker}` : tile.name}. ${rowFacts(tile, now)}`}>
      <TokenPic tile={tile} size="row" />
      <span className={c.row1}>
        <span className={c.line1}>
          <span className={c.name}>{tile.name}</span>
          {tile.ticker ? <span className={c.ticker}>{tile.ticker}</span> : null}
        </span>
        {price === null ? null : <span className={`${c.price} nums`} data-old={old === null ? undefined : ""}>{price}</span>}
      </span>
      <span className={c.row2}>
        <ScoreBadge verdict={tile.verdict} score={tile.score} />
        <span className={c.line2}>
          <span className={c.verdict} data-verdict={tile.verdict}>{verdict}<span className={c.signs}>{signs}</span></span>
          {tile.holders === null ? null : <><span className={c.dot} /><span className={c.fact}>{holdersShort(tile.holders)}</span></>}
        </span>
        {old !== null ? <span className={c.under}><span className={c.oldWide}>{oldPrice.wide(old)}</span><span className={c.oldNarrow}>{oldPrice.narrow(old)}</span></span> : tile.change24h === null || price === null ? null : <span className={c.under}><Move value={tile.change24h} /></span>}
      </span>
    </OpenTile>
  );
}
