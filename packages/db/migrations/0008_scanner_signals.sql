-- The coin scanner, third part (docs/SCANNER.md): where a transaction sat in
-- its block and who paid its network fee, what a wallet's first buy was and
-- when it first and last sold, the balances of a coin's early wallets in the
-- holders picture, and two records of what a provider's documented wallet
-- lookups answered: the first funder of a wallet, and what the provider values
-- a wallet's holdings at.
--
-- Additive and re-runnable, like 0006_scanner.sql and 0007_scanner_labels.sql,
-- which it builds on (it adds columns to four of their tables). Every new
-- column but one is nullable, and that one has a default, so a row written
-- before this file stays valid. It inserts no row, references no other table,
-- drops nothing and rewrites no row.
--
-- NULL in a column of this file means NOT MEASURED (the row was written before
-- the column, or the node or the provider did not give the figure). It never
-- means zero and it never means "none".
--
-- Everything here is a fact with its measuring rule. No column holds a
-- judgement about a wallet, and no column holds a key.

-- ---- trades: where the transaction sat, and who paid for it ----------------------
-- tx_index: position of the transaction in its block, counted from 0 over
-- every transaction as the node lists the block (votes and failed ones
-- included). fee_payer: the first account of the transaction, the one that
-- paid its network fee.
ALTER TABLE scan_trades ADD COLUMN IF NOT EXISTS tx_index INTEGER
  CONSTRAINT scan_trades_tx_index_check CHECK (tx_index >= 0);
ALTER TABLE scan_trades ADD COLUMN IF NOT EXISTS fee_payer TEXT;

-- ---- coins: the wallet that sent the creation ------------------------------------
-- creator is the address pump.fun records as the coin's creator (its creator
-- fees accrue to it). creator_sender is the wallet that sent the creation
-- (the `user` of the creation event); the two can differ.
-- created_tx_index: position of the creation transaction in its block, counted
-- as scan_trades.tx_index is.
ALTER TABLE scan_coins ADD COLUMN IF NOT EXISTS creator_sender TEXT;
ALTER TABLE scan_coins ADD COLUMN IF NOT EXISTS created_tx_index INTEGER
  CONSTRAINT scan_coins_created_tx_index_check CHECK (created_tx_index >= 0);
-- the other coins one creator address created, newest first
CREATE INDEX IF NOT EXISTS scan_coins_creator_idx ON scan_coins (creator, created_slot DESC, mint);

-- ---- wallets: the first buy in full, and the sales --------------------------------
-- The four first_buy_* columns describe the transaction named by
-- first_buy_signature. They are independent of scan_wallets_first_buy_check:
-- a row written before this file has its first buy and NULL here.
--   first_buy_tx_index   position of that transaction in its block
--   first_buy_fee_payer  the account that paid its network fee
--   first_buy_amount     coin base units the wallet bought in that transaction
--   first_buy_tip        lamports that transaction moved to one of the 8 tip
--                        accounts in Jito's documentation, measured as the rise
--                        of that account's balance over the transaction.
--                        0 = it moved none; NULL = not measured
-- With tx_index known on both sides, the first buy is the buy lowest by
-- (slot, tx_index, event_index); without it, by slot as before.
--   first_sell_slot      the slot of the wallet's first sale of this coin
--   last_sell_slot       the slot of its newest sale
-- A wallet that sold before these columns existed has sells > 0 and a NULL
-- first_sell_slot, and keeps it: its first sale was not measured, and a later
-- sale is not its first. Its last_sell_slot is set by its next sale.
ALTER TABLE scan_wallets ADD COLUMN IF NOT EXISTS first_buy_tx_index INTEGER
  CONSTRAINT scan_wallets_first_buy_tx_index_check CHECK (first_buy_tx_index >= 0);
ALTER TABLE scan_wallets ADD COLUMN IF NOT EXISTS first_buy_fee_payer TEXT;
ALTER TABLE scan_wallets ADD COLUMN IF NOT EXISTS first_buy_amount NUMERIC(30,0)
  CONSTRAINT scan_wallets_first_buy_amount_check CHECK (first_buy_amount >= 0);
ALTER TABLE scan_wallets ADD COLUMN IF NOT EXISTS first_buy_tip NUMERIC(20,0)
  CONSTRAINT scan_wallets_first_buy_tip_check CHECK (first_buy_tip >= 0)
  -- a wallet with no first buy has none of the four
  CONSTRAINT scan_wallets_first_buy_facts_check CHECK (
    first_buy_slot IS NOT NULL
    OR (first_buy_tx_index IS NULL AND first_buy_fee_payer IS NULL AND first_buy_amount IS NULL AND first_buy_tip IS NULL));
ALTER TABLE scan_wallets ADD COLUMN IF NOT EXISTS first_sell_slot BIGINT;
ALTER TABLE scan_wallets ADD COLUMN IF NOT EXISTS last_sell_slot BIGINT
  -- a first sale is never after the newest one, and never stored without it
  CONSTRAINT scan_wallets_sell_slots_check CHECK (
    first_sell_slot IS NULL OR (last_sell_slot IS NOT NULL AND first_sell_slot <= last_sell_slot));

-- ---- holders: the balances of the coin's early wallets ---------------------------
-- early: the balance, in the same read as the rest of the row (the same slot),
-- of every wallet whose first buy of the coin was in its first 10 slots
-- (scan_wallets.first_buy_offset < 10), of the coin's creator and of the wallet
-- that sent its creation, each only when it held more than zero, at any rank:
-- an array of at most 500 {"wallet": address, "amount": coin base units as a
-- decimal string}, largest first, ties by address. The bonding curve, the pool
-- and burn addresses are left out as they are from holders.
-- NULL = the snapshot was taken before this column: nothing was looked for.
-- An empty array = they were looked for and none held the coin.
ALTER TABLE scan_holders ADD COLUMN IF NOT EXISTS early JSONB
  CONSTRAINT scan_holders_early_check CHECK (early IS NULL OR CASE WHEN jsonb_typeof(early) = 'array' THEN jsonb_array_length(early) <= 500 ELSE false END);
-- true when more than 500 such wallets held the coin and the list was cut
ALTER TABLE scan_holders ADD COLUMN IF NOT EXISTS early_capped BOOLEAN NOT NULL DEFAULT false;

-- ---- the first funder of a wallet, as a provider answers it -----------------------
-- One row per address the provider's funding lookup was asked about,
-- overwritten by each answer. found = true: the provider answered with the
-- sender of the wallet's first incoming SOL transfer. found = false: the
-- provider has no funding record for the address. That is NOT "never funded":
-- the provider's own page says its records start at a date it does not give.
-- funder_name and funder_type are the provider's own words about the funder,
-- NULL when it has none. funder_words_held = true: the provider gave the
-- funder a name or a type that does not pass the rules every printed name
-- passes, so that text was NOT stored (its column is NULL) and the row says so
-- here. Such a funder is still one the provider names: it is never listed
-- among the funders "the provider does not name". The row is stored all the
-- same, so the wallet is not asked about again.
-- Nothing else of the answer is kept, and never the key the request was made
-- with.
CREATE TABLE IF NOT EXISTS scan_funders (
  address           TEXT PRIMARY KEY,
  -- when the provider last answered for this address
  checked_at        TIMESTAMPTZ NOT NULL,
  found             BOOLEAN NOT NULL,
  -- the address that sent the wallet's first incoming SOL transfer (the direct sender only)
  funder            TEXT,
  funder_name       TEXT,
  funder_type       TEXT,
  -- the provider named the funder in words that are not stored (see above)
  funder_words_held BOOLEAN NOT NULL DEFAULT false,
  -- the slot and the signature of that transfer
  funded_slot       BIGINT CHECK (funded_slot >= 0),
  funded_signature  TEXT,
  CONSTRAINT scan_funders_found_check CHECK (
    (found AND funder IS NOT NULL AND funded_slot IS NOT NULL AND funded_signature IS NOT NULL)
    OR (NOT found AND funder IS NULL AND funder_name IS NULL AND funder_type IS NULL AND funded_slot IS NULL AND funded_signature IS NULL AND NOT funder_words_held))
);
-- the wallets on file with one funder
CREATE INDEX IF NOT EXISTS scan_funders_funder_idx ON scan_funders (funder, address) WHERE funder IS NOT NULL;

-- ---- what a provider values a wallet's holdings at --------------------------------
-- One row per address the provider's balances lookup was asked about,
-- overwritten by each answer. total_usd: the sum, in US dollars, of the value
-- the provider puts on each holding it listed (SOL and tokens). The provider
-- values only the tokens it has a figure for, from its own hourly estimates; a
-- holding it does not value adds nothing.
-- complete = true: every holding the provider values is in the sum.
-- complete = false: the wallet has more valued holdings than the pages that
-- were read, so total_usd is a floor: the wallet's holdings are valued at
-- total_usd or more.
-- found = false is for an answer the provider's pages name as "no data for
-- this address"; total_usd and complete are then NULL.
-- Nothing else of the answer is kept, and never the key.
CREATE TABLE IF NOT EXISTS scan_wallet_values (
  address     TEXT PRIMARY KEY,
  -- when the provider last answered for this address
  checked_at  TIMESTAMPTZ NOT NULL,
  found       BOOLEAN NOT NULL,
  total_usd   NUMERIC(20,2) CHECK (total_usd >= 0),
  complete    BOOLEAN,
  CONSTRAINT scan_wallet_values_found_check CHECK (
    (found AND total_usd IS NOT NULL AND complete IS NOT NULL)
    OR (NOT found AND total_usd IS NULL AND complete IS NULL))
);
