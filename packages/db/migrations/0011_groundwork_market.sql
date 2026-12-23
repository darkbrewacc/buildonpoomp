-- The pulse index's market and launch data (code name: groundwork;
-- apps/web/lib/groundwork/types.ts), by the owner's decision of 2026-12-23:
-- the index shows a coin's price and market figures, what the chain says of
-- its launch, and what a list of known wallets bought. None of it enters the
-- score.
--
-- Additive and re-runnable. It needs 0010_groundwork.sql: it adds four columns
-- to gw_tokens, all nullable with no default, so no row is rewritten and every
-- stored row stays valid, and makes one new table. It inserts no row, drops
-- nothing and references no other table.
--
-- The newest price, market cap and the like are inside gw_tokens.market, as
-- Jupiter's list gives them, with the rest of what that list says. (The
-- comments of 0010 say no such figure is stored: true until this file.)
--
-- NULL means not read, never zero and never "none". No column holds a wallet
-- address or anybody's name.

-- ---- one read of a launch, one count of known wallets ------------------------------
--   launch     what the first ten slots of the coin say, read from the chain
--              once (apps/web/lib/groundwork/launch-rules.ts, LaunchFacts):
--              counts and shares, or that the read failed and why. NULL: not
--              read yet
--   launch_at  when it was read, or last tried
--   kols       how many wallets of Solana Tracker's KOL list bought it, in the
--              trades it returned (types.ts, Kols). NULL: not read yet
--   kols_at    when it was read
ALTER TABLE gw_tokens ADD COLUMN IF NOT EXISTS launch    JSONB;
ALTER TABLE gw_tokens ADD COLUMN IF NOT EXISTS launch_at TIMESTAMPTZ;
ALTER TABLE gw_tokens ADD COLUMN IF NOT EXISTS kols      JSONB;
ALTER TABLE gw_tokens ADD COLUMN IF NOT EXISTS kols_at   TIMESTAMPTZ;

-- ---- the points of a coin's line ---------------------------------------------------
-- One row per listed coin and hour, from the first read of the list in that
-- hour. The reader thins them: hourly for 8 days, then the first of each UTC
-- day, for 400 days. So a coin has at most about 610 rows. Measured with 600
-- coins: 26 MB with the index once 9 days are full, and 79 MB (365,000 rows)
-- after 400 days. A point is a figure as the list gave it at that hour; an hour
-- nobody read has no row, and none is ever made up.
--   at         the hour the point stands for (UTC, on the hour)
--   price_usd  the price in US dollars, to about seven digits. NULL: not given
--   holders    how many wallets held it. NULL: not given
CREATE TABLE IF NOT EXISTS gw_points (
  at         TIMESTAMPTZ NOT NULL,
  price_usd  REAL CHECK (price_usd > 0),
  holders    INTEGER CHECK (holders >= 0),
  mint       TEXT NOT NULL,
  PRIMARY KEY (mint, at)
);
