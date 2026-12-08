-- The coin scanner, fourth part (docs/SCANNER.md; the owner's decision of
-- 2026-12-09): the price of a coin's quote token in US dollars, so the scanner
-- can print the market cap of a SOL coin in dollars, and an index for the
-- other coins one wallet sent the creation of.
--
-- Additive and re-runnable, like 0006_scanner.sql, 0007_scanner_labels.sql and
-- 0008_scanner_signals.sql. It makes one new table and one new index. The
-- index is on scan_coins (0006) over scan_coins.creator_sender (0008), so the
-- file needs both. It inserts no row, references no other table, drops
-- nothing, changes no column that exists and rewrites no row.
--
-- Every figure of a price is the integer its source stores: never a float.
-- Nothing here holds a key or says anything about a wallet.

-- ---- the price of a quote token ----------------------------------------------------
-- One row per quote mint (for now the wrapped SOL mint,
-- So11111111111111111111111111111111111111112). The keeper reads Pyth's
-- SOL/USD price from the raw bytes of a Pyth price feed account, through the
-- scanner's own node, and stores a read only after the SDK's decodePriceUpdate
-- took it: the owner, the size, the account type, Full verification, the feed
-- id, a price above 0 and a confidence interval of at most 2% of the price
-- were checked. A row is replaced only by a read with a newer publish_time.
--   price         US dollars per whole quote token, in units of 10^expo, as
--                 Pyth stores it (an i64). Always above 0
--   conf          Pyth's confidence interval in the same units (a u64)
--   expo          the exponent of price and conf (SOL/USD: -8)
--   publish_time  when Pyth priced it
--   posted_slot   the slot the update was posted to the account in.
--                 NULL = the read did not give it
--   read_slot     the slot of the node's answer the price was read from
--   read_at       when the keeper read it
--   account       the price feed account it was read from
--   feed_id       the feed id that account carried, as 64 hex digits
--   cluster       the network it was read on
--   source        where the price comes from: only 'pyth'
-- A SOL coin's market cap in US dollars is then exact in NUMERIC: its market
-- cap in lamports (9 decimals) * price / 10^(9 - expo).
-- The site prints it only from a mainnet-beta row whose publish_time is at
-- most 300 seconds before its own read; otherwise the figure stays in SOL.
CREATE TABLE IF NOT EXISTS scan_quote_prices (
  quote_mint    TEXT PRIMARY KEY,
  price         NUMERIC(20,0) NOT NULL CHECK (price > 0),
  conf          NUMERIC(20,0) NOT NULL CHECK (conf >= 0),
  expo          INTEGER NOT NULL,
  publish_time  TIMESTAMPTZ NOT NULL,
  posted_slot   BIGINT CHECK (posted_slot >= 0),
  read_slot     BIGINT NOT NULL CHECK (read_slot >= 0),
  read_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  account       TEXT NOT NULL,
  feed_id       TEXT NOT NULL,
  cluster       TEXT NOT NULL CHECK (cluster IN ('mainnet-beta', 'devnet', 'testnet', 'localnet')),
  source        TEXT NOT NULL CHECK (source = 'pyth')
);

-- ---- the other coins one wallet sent the creation of --------------------------------
-- scan_coins.creator_sender is the wallet that sent a coin's creation (0008).
-- The coin view counts the other coins of the same sender, up to 21, and
-- lists them newest first. A coin stored before 0008 has no sender on file
-- and is not in this index; the count by creator uses scan_coins_creator_idx.
CREATE INDEX IF NOT EXISTS scan_coins_sender_idx ON scan_coins (creator_sender, created_slot DESC, mint) WHERE creator_sender IS NOT NULL;
