-- The coin scanner, second part (docs/SCANNER.md): labelled holders in the
-- holders picture, the network each data source reads, labels that come from
-- a provider's documented identity lookup, and the record of which wallets
-- were asked of that provider and when.
--
-- Additive and re-runnable, like 0006_scanner.sql, which it builds on (it
-- adds columns to three of that file's tables). Every new column is nullable
-- or has a default, so a row written before it stays valid. It inserts no
-- row, references no other table, and rewrites no row.
--
-- wallet_labels still ships empty. This file adds no label.

-- ---- holders: the labelled wallets that hold the coin ----------------------------
-- Every wallet with a live wallet_labels row that held more than zero in the
-- same read as the rest of the row (the same slot), at any rank: an array of
-- at most 500 {"wallet": address, "amount": coin base units as a decimal
-- string}, largest first, ties by address. The bonding curve, the pool and
-- burn addresses are left out as they are from holders. A row written before
-- this column reads as an empty array: no labelled wallet was looked for.
ALTER TABLE scan_holders ADD COLUMN IF NOT EXISTS labelled JSONB NOT NULL DEFAULT '[]'::jsonb
  CONSTRAINT scan_holders_labelled_check CHECK (CASE WHEN jsonb_typeof(labelled) = 'array' THEN jsonb_array_length(labelled) <= 500 ELSE false END);

-- ---- the network a source reads --------------------------------------------------
-- Written by the scanner from the genesis hash of the node it checked at
-- start. Every row of this table is one and the same network: a scanner that
-- finds a row of another one does not start, because the coins of two
-- networks would be listed as one. NULL = the row was written before this
-- column and nothing says which network it read.
ALTER TABLE scan_cursors ADD COLUMN IF NOT EXISTS cluster TEXT
  CONSTRAINT scan_cursors_cluster_check CHECK (cluster IN ('mainnet-beta', 'devnet', 'testnet', 'localnet'));

-- ---- labels from a provider ------------------------------------------------------
-- 'provider': the label is what a data provider's documented identity lookup
-- answered for the address (source_url is the provider's public page about
-- that lookup). 'self' and 'list' are what they were.
-- The CHECK is replaced only when it does not name 'provider' yet, inside one
-- block, so piping this file in again changes nothing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'wallet_labels'::regclass AND conname = 'wallet_labels_source_kind_check' AND pg_get_constraintdef(oid) LIKE '%provider%'
  ) THEN
    ALTER TABLE wallet_labels DROP CONSTRAINT IF EXISTS wallet_labels_source_kind_check;
    ALTER TABLE wallet_labels ADD CONSTRAINT wallet_labels_source_kind_check CHECK (source_kind IN ('self', 'list', 'provider'));
  END IF;
END $$;

-- ---- which wallets were asked of the provider ------------------------------------
-- One row per address the identity lookup was asked about, overwritten by each
-- answer. An address is asked again only after the recheck period. Only an
-- address, a time and yes or no: nothing of the provider's answer is kept
-- here, and never the key the request was made with.
CREATE TABLE IF NOT EXISTS scan_identity_checks (
  address     TEXT PRIMARY KEY,
  -- when the provider last answered for this address
  checked_at  TIMESTAMPTZ NOT NULL,
  -- true: that answer listed the address under the provider's "Key Opinion
  -- Leader" category or tag; false: it did not, or the provider has no entry
  found       BOOLEAN NOT NULL
);
