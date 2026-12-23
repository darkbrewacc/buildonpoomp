-- The builder index (code name: groundwork; apps/web/lib/groundwork/types.ts):
-- an index of Solana tokens that says, from public signals, how much public
-- evidence there is that a project is still being built behind each one. A
-- background reader inside the web service reads Jupiter's verified token
-- list, CoinGecko's links, each project's own website and GitHub, and the
-- site prints what it stored. This file is its storage.
--
-- Additive and re-runnable, like 0006_scanner.sql to 0009_scanner_prices.sql.
-- It makes two new tables and their indexes, all IF NOT EXISTS. It needs no
-- earlier migration, changes no table that exists, inserts no row, drops
-- nothing and references no other table.
--
-- No market figure is stored: no price, market cap, volume or liquidity, in a
-- column or inside the JSON (the site's copy rules allow no price talk, and
-- the index is not about a price). Nothing here holds a key, and nothing says
-- anything about a wallet.
--
-- NULL means not read, never zero and never "none".

-- ---- one row per token -------------------------------------------------------------
-- A token enters from Jupiter's verified list (source 'list'), or because a
-- visitor asked the index to read an address it did not hold (source
-- 'lookup'). The reader drops a lookup again when Jupiter does not know the
-- address, and when nobody has asked for it in 30 days; at most 25 lookups
-- wait unread at once and at most 5,000 exist, the one asked for longest ago
-- making room for a new one (apps/web/lib/groundwork/store.ts, requestRead).
-- The site's list and its counts hold only the tokens on the verified list:
-- source 'list', and not marked as gone from it (market "verified" false,
-- which the reader sets when a token leaves the list). Any other row is found
-- by its whole address only.
--   symbol, name  the ticker and the name as Jupiter gives them, cut at 100
--                 letters. A stranger's text: the site prints either only
--                 through its house word rule, else a shortened address.
--                 '' until the list was read for the token
--   priority      the reading order, larger first. The reader ranks the
--                 listed tokens into it; a visitor's lookup gets 1,000,000
--                 until it was read, and 0 after that; a token that left the
--                 list gets 0. Never printed, and not a market figure
--   score         0 to 100, the weighted mean of the five criteria
--                 (apps/web/lib/groundwork/score.ts). NULL until every source
--                 was read
--   verdict       what the index found, in one word: 'active', 'some',
--                 'thin', 'nocode', or 'scanning' while a source is unread
--   commits90     commits in the last 13 weeks of the repositories read.
--                 NULL: no public code was read
--   pushed_at     the newest push to the first repository read
--   confirmed     true when the other side vouches for the link to the code:
--                 for a link found on the project's site, the repository names
--                 that site; for a link from CoinGecko, either the site links
--                 to the repository's owner or the repository names the site.
--                 NULL: no public code was read
--   weeks         commits per week, oldest first, exactly 52 entries.
--                 NULL: no public code was read
--   contributors  GitHub's count for the first repository. NULL: not read
--   market        what Jupiter's list said (types.ts, Market): the name, the
--                 ticker, the picture's address, the links, whether anybody
--                 can still mint or freeze, the wallets that hold it and the
--                 share of the ten largest. No price and no market figure
--   links         what CoinGecko's page for the address said (types.ts, Links)
--   site          what the project's own website said, read once without
--                 scripts (types.ts, Site). A failure is a code, never the
--                 error's own text. NULL with site_at set: no website named
--   dev           what GitHub said (types.ts, Dev). NULL with dev_at set: no
--                 public code was found
--   market_at, links_at, site_at, dev_at   when each source was last read.
--                 NULL: not read yet
--   scored_at     when score and verdict were last worked out
--   icon          the reader's own small copy of the token's picture: a
--                 96 px still WebP made on this server, at most 64 KiB. The
--                 picture's own address is never sent to a browser.
--                 NULL with icon_at set: tried, and there is none
--   icon_at       when the picture was last tried
--   added_at      when the row was made
--   asked_at      when a visitor last asked for a lookup. NULL: a listed token
CREATE TABLE IF NOT EXISTS gw_tokens (
  mint          TEXT PRIMARY KEY,
  symbol        TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',
  source        TEXT NOT NULL DEFAULT 'list' CHECK (source IN ('list', 'lookup')),
  priority      INTEGER NOT NULL DEFAULT 0,
  score         SMALLINT CHECK (score BETWEEN 0 AND 100),
  verdict       TEXT NOT NULL DEFAULT 'scanning' CHECK (verdict IN ('active', 'some', 'thin', 'nocode', 'scanning')),
  commits90     INTEGER CHECK (commits90 >= 0),
  pushed_at     TIMESTAMPTZ,
  confirmed     BOOLEAN,
  weeks         INTEGER[] CHECK (weeks IS NULL OR (array_ndims(weeks) = 1 AND cardinality(weeks) = 52)),
  contributors  INTEGER CHECK (contributors >= 0),
  market        JSONB,
  links         JSONB,
  site          JSONB,
  dev           JSONB,
  market_at     TIMESTAMPTZ,
  links_at      TIMESTAMPTZ,
  site_at       TIMESTAMPTZ,
  dev_at        TIMESTAMPTZ,
  scored_at     TIMESTAMPTZ,
  icon          BYTEA CHECK (octet_length(icon) <= 65536),
  icon_at       TIMESTAMPTZ,
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  asked_at      TIMESTAMPTZ
);

-- ---- the list's order --------------------------------------------------------------
-- The site lists tokens by score, highest first, an unscored token last, ties
-- by the reading order and then the address, so two reads of one page agree.
-- The second index is the same order under one verdict (the list's filter).
CREATE INDEX IF NOT EXISTS gw_tokens_rank_idx ON gw_tokens (score DESC NULLS LAST, priority DESC, mint);
CREATE INDEX IF NOT EXISTS gw_tokens_verdict_rank_idx ON gw_tokens (verdict, score DESC NULLS LAST, priority DESC, mint);

-- ---- the reader's queues -----------------------------------------------------------
-- The reader asks for the next token of each source. Links and pictures: the
-- highest priority first, then one never read, then the one read longest ago,
-- ties by address. Sites and code: every token never read before any that was,
-- so the index fills even at GitHub's 60 requests an hour, and then the same.
CREATE INDEX IF NOT EXISTS gw_tokens_links_queue_idx ON gw_tokens (priority DESC, links_at ASC NULLS FIRST, mint);
CREATE INDEX IF NOT EXISTS gw_tokens_site_queue_idx ON gw_tokens ((site_at IS NULL) DESC, priority DESC, site_at, mint);
CREATE INDEX IF NOT EXISTS gw_tokens_dev_queue_idx ON gw_tokens ((dev_at IS NULL) DESC, priority DESC, dev_at, mint);
CREATE INDEX IF NOT EXISTS gw_tokens_icon_queue_idx ON gw_tokens (priority DESC, icon_at ASC NULLS FIRST, mint);
-- The lookups of visitors: the ones Jupiter was not asked about yet, oldest
-- first, and the count of them all (the two caps above).
CREATE INDEX IF NOT EXISTS gw_tokens_lookup_idx ON gw_tokens (added_at, mint) WHERE source = 'lookup';

-- ---- what the reader keeps for itself ----------------------------------------------
-- A few named values: the version of the scoring rules the stored scores were
-- made with ('rules_version'; the reader scores every row again once when it
-- differs), the reader's lease ('reader_lease': which process reads, and until
-- when, so only one does; its updated_at is when a reader last worked here),
-- and whatever marks of its own rounds the reader keeps. A value is short
-- text, never a key or a secret.
CREATE TABLE IF NOT EXISTS gw_meta (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
