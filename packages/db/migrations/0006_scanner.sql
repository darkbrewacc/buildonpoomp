-- The coin scanner (docs/SCANNER.md): every pump.fun coin the scanner has seen
-- created, its trades for a retention period, one running total per coin and
-- wallet, a holders picture per coin, where each data source stands, and
-- labels for wallets.
--
-- Everything here is new and additive, and re-runnable (IF NOT EXISTS), like
-- the files before it. No table here references coins: a pump.fun coin needs
-- no vault, so a row here needs no coins row. The vault keeper's own tables
-- (trades, early_buyers, holder_stats) are not touched and not read.
--
-- This file inserts no row. wallet_labels ships empty: a label is the owner's
-- decision, added with its public source (docs/SCANNER.md section 7).
--
-- Conventions as in schema.sql: addresses and signatures are base58 text, a
-- u64 amount is NUMERIC(20,0), times are TIMESTAMPTZ.

-- ---- coins -----------------------------------------------------------------------
-- One row per pump.fun coin, written when the scanner reads the coin's
-- creation. A coin created before the scanner started has no row.
CREATE TABLE IF NOT EXISTS scan_coins (
  mint                    TEXT PRIMARY KEY,
  -- as the creator typed them (they may be empty text, never NULL)
  name                    TEXT NOT NULL,
  symbol                  TEXT NOT NULL,
  uri                     TEXT NOT NULL,
  creator                 TEXT NOT NULL,
  bonding_curve           TEXT NOT NULL,
  token_program           TEXT NOT NULL,
  quote_mint              TEXT NOT NULL,
  created_slot            BIGINT NOT NULL,
  -- the creation event's own time
  created_at              TIMESTAMPTZ NOT NULL,
  created_signature       TEXT NOT NULL,
  -- slot the bonding curve completed in; NULL = no completion read
  complete_slot           BIGINT,
  -- the PumpSwap pool; NULL = no pool creation read. Pool trades carry no mint
  -- and are mapped to their coin through this column.
  pool                    TEXT,
  -- slot of the newest trade read; NULL = no trade read yet
  last_trade_slot         BIGINT,
  -- the bonding curve's reserves as the newest curve event read printed them
  -- (the creation event, then each curve trade), and that event's slot.
  -- NULL = that event did not carry the figure. Coin base units and quote units.
  virtual_token_reserves  NUMERIC(20,0),
  virtual_quote_reserves  NUMERIC(20,0),
  real_token_reserves     NUMERIC(20,0),
  real_quote_reserves     NUMERIC(20,0),
  reserves_slot           BIGINT,
  inserted_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- the list of coins, newest first
CREATE INDEX IF NOT EXISTS scan_coins_created_idx ON scan_coins (created_slot DESC, mint);
-- coins by their newest trade (the list)
CREATE INDEX IF NOT EXISTS scan_coins_last_trade_idx ON scan_coins (last_trade_slot DESC, mint) WHERE last_trade_slot IS NOT NULL;
-- pool to coin; a pool belongs to one coin
CREATE UNIQUE INDEX IF NOT EXISTS scan_coins_pool_idx ON scan_coins (pool) WHERE pool IS NOT NULL;

-- ---- trades ----------------------------------------------------------------------
-- One row per pump.fun trade event of any coin: the columns of trades
-- (0004_trades.sql, 0005_growth_v3.sql) without is_vault. Reading a
-- transaction twice changes nothing (primary key). Rows older than the
-- retention period are deleted by the scanner; the totals in scan_wallets stay.
CREATE TABLE IF NOT EXISTS scan_trades (
  -- never NULL: a pool trade's coin is looked up (scan_coins.pool) before the insert
  mint              TEXT NOT NULL,
  signature         TEXT NOT NULL,
  -- position of the event among pump.fun's events in the transaction
  event_index       INTEGER NOT NULL,
  slot              BIGINT NOT NULL,
  block_time        TIMESTAMPTZ NOT NULL,
  -- 'curve-completion': the part of a curve-completing buy filled at the future pool's price
  venue             TEXT NOT NULL CHECK (venue IN ('curve', 'curve-completion', 'pool')),
  -- 'boost': pump.fun bought and burned with the pool's boost vault (no trader)
  side              TEXT NOT NULL CHECK (side IN ('buy', 'sell', 'boost')),
  -- NULL only on 'boost' rows
  trader            TEXT,
  -- coin base units (6 decimals)
  token_amount      NUMERIC(20,0) NOT NULL,
  -- quote units the trader paid or received, fees included
  quote_amount      NUMERIC(20,0) NOT NULL,
  -- quote units per whole coin after the trade
  price             NUMERIC(40,12) NOT NULL,
  -- price x 1,000,000,000 coins, in quote units
  market_cap_after  NUMERIC(30,0) NOT NULL,
  -- copied from the event, never computed. fee_block0 and fee_buyback are parts of fee_protocol.
  fee_protocol      NUMERIC(20,0) NOT NULL DEFAULT 0,
  fee_creator       NUMERIC(20,0) NOT NULL DEFAULT 0,
  fee_lp            NUMERIC(20,0) NOT NULL DEFAULT 0,
  fee_block0        NUMERIC(20,0) NOT NULL DEFAULT 0,
  fee_buyback       NUMERIC(20,0) NOT NULL DEFAULT 0,
  inserted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (signature, event_index)
);
-- a coin's trades, newest first
CREATE INDEX IF NOT EXISTS scan_trades_mint_slot_idx ON scan_trades (mint, slot DESC, event_index DESC);
-- pruning: the rows older than the retention period
CREATE INDEX IF NOT EXISTS scan_trades_time_idx ON scan_trades (block_time);

-- ---- one running total per coin and wallet ---------------------------------------
-- Updated in the transaction that inserts the scan_trades rows, and only for
-- rows that were actually inserted. Never pruned. 'boost' rows have no trader
-- and add nothing here.
CREATE TABLE IF NOT EXISTS scan_wallets (
  mint                 TEXT NOT NULL,
  wallet               TEXT NOT NULL,
  -- coin base units bought and sold since the coin's creation. These are sums
  -- of u64 amounts, so they are wider than one: a sum must never fail to store.
  bought               NUMERIC(30,0) NOT NULL DEFAULT 0 CHECK (bought >= 0),
  sold                 NUMERIC(30,0) NOT NULL DEFAULT 0 CHECK (sold >= 0),
  buys                 INTEGER NOT NULL DEFAULT 0 CHECK (buys >= 0),
  sells                INTEGER NOT NULL DEFAULT 0 CHECK (sells >= 0),
  -- the wallet's first buy of this coin. All three are NULL for a wallet that
  -- has only sold (it got its coins some other way), and set together otherwise.
  first_buy_slot       BIGINT,
  -- first_buy_slot minus scan_coins.created_slot: 0 = the coin's creation slot
  first_buy_offset     BIGINT CHECK (first_buy_offset >= 0),
  first_buy_signature  TEXT,
  PRIMARY KEY (mint, wallet),
  CONSTRAINT scan_wallets_first_buy_check CHECK (
    (first_buy_slot IS NULL AND first_buy_offset IS NULL AND first_buy_signature IS NULL)
    OR (first_buy_slot IS NOT NULL AND first_buy_offset IS NOT NULL AND first_buy_signature IS NOT NULL))
);
-- the 100 wallets that bought the most of a coin, ties by address
CREATE INDEX IF NOT EXISTS scan_wallets_bought_idx ON scan_wallets (mint, bought DESC, wallet);
-- first buys in the creation slot and in the slots after it
CREATE INDEX IF NOT EXISTS scan_wallets_first_buy_idx ON scan_wallets (mint, first_buy_offset) WHERE first_buy_offset IS NOT NULL;

-- ---- holders ---------------------------------------------------------------------
-- One row per coin, overwritten by each read. No row = not measured yet.
CREATE TABLE IF NOT EXISTS scan_holders (
  mint      TEXT PRIMARY KEY,
  -- the slot and time the figures were read at
  slot      BIGINT NOT NULL,
  taken_at  TIMESTAMPTZ NOT NULL,
  supply    NUMERIC(20,0) NOT NULL,
  -- wallets holding more than zero (the bonding curve, the pool and burn addresses are left out)
  holders   INTEGER NOT NULL CHECK (holders >= 0),
  -- the largest holders, largest first, ties by address: an array of at most
  -- 100 {"wallet": address, "amount": coin base units as a decimal string}
  top       JSONB NOT NULL,
  CONSTRAINT scan_holders_top_check CHECK (CASE WHEN jsonb_typeof(top) = 'array' THEN jsonb_array_length(top) <= 100 ELSE false END)
);

-- ---- where each data source stands -----------------------------------------------
-- One row per source (the block follower, a stream): the last slot fully read,
-- and the slot the source started after. A source has read every slot above
-- start_slot up to slot. A slot inside another source's range is not stored a
-- second time: after its scan_trades rows were pruned, nothing else would say
-- that its trades are already in scan_wallets.
CREATE TABLE IF NOT EXISTS scan_cursors (
  source      TEXT PRIMARY KEY,
  slot        BIGINT NOT NULL,
  start_slot  BIGINT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT scan_cursors_start_check CHECK (start_slot <= slot)
);

-- ---- labels ----------------------------------------------------------------------
-- A name for an address, printed only with its public source. One row per
-- address and kind. Ships empty. A removed label keeps its row as the record
-- of the removal and is never printed.
CREATE TABLE IF NOT EXISTS wallet_labels (
  address       TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('kol', 'trader')),
  -- never empty: a label with no name is not printed, so it is not stored
  display_name  TEXT NOT NULL CHECK (display_name ~ '[^[:space:]]'),
  -- the public page the label comes from
  source_url    TEXT NOT NULL CHECK (source_url ~ '^https://[^[:space:]]+$'),
  -- 'self': the address was published by the named person or team itself;
  -- 'list': it comes from somebody else's published list
  source_kind   TEXT NOT NULL CHECK (source_kind IN ('self', 'list')),
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- who added the row (an operator's name, never a key)
  added_by      TEXT NOT NULL,
  -- NULL = the label is live
  removed_at    TIMESTAMPTZ,
  -- why it was removed; NULL on a live label
  removed_why   TEXT,
  PRIMARY KEY (address, kind),
  CONSTRAINT wallet_labels_removed_check CHECK (removed_why IS NULL OR removed_at IS NOT NULL)
);
