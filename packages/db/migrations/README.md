Later schema changes go here as `NNNN_short_name.sql` (four digits, lower case,
starting at `0001`). `schema.sql` is version `0000_schema`. Never edit a file
that has been applied anywhere: the runner compares checksums and refuses.

| File | What it adds |
|---|---|
| `0001_coin_metadata.sql`, `0002_metadata_limits.sql` | metadata hosted by the web app |
| `0003_vault_v2.sql` | version 2 of the vault: quote token and both fee splits on `coins`, `team_members`, `milestones`, fee and dev-token epochs told apart by `asset` (the primary keys of `reward_epochs` and `reward_claims` gain it), `sample_periods`, `samples`, `epoch_files`, more `vault_events.kind` values. Columns named `*_lamports` now hold the coin's quote units. |
| `0004_trades.sql` | `trades` (one row per pump.fun trade event of a platform coin), `trade_cursors`, and the `candles_1m` view |
| `0005_growth_v3.sql` | version 3 of the vault (growth build), one file for every feature. P0: `coins.pending_creator_fee`, `trades.fee_block0` and `trades.fee_buyback`, `upstream_programs`. Public cranks and the fine print: `vault_events.fee_payer`, `keeper_heartbeat`, `platform_state`, `platform_key_changes`, `reward_epochs.reset_signature`. Rules on `coins`: stall (`rewards_stall_secs`, `rewards_due_since`, `stall_anchor`), early window (`created_slot`, `created_slot_source`, `sniper_window_slots`, `early_collected_at`), fee hold (`trial_secs`, `trial_state`, `trial_end`, `trial_escrow_lamports`), `dev_vest_start`, `held_expired`. Tables `early_buyers`, `early_files`, `holder_stats`, `held_shares`. Five more `vault_events.kind` values: `stalled_release`, `dev_stall_burn`, `dev_release`, `trial`, `held_share`. |
| `0006_scanner.sql` | the coin scanner (`docs/SCANNER.md`): `scan_coins` (one row per pump.fun coin the scanner saw created), `scan_trades` (the columns of `trades` without `is_vault`), `scan_wallets` (one running total per coin and wallet, with the wallet's first buy), `scan_holders` (one holders picture per coin, the 100 largest in `top`), `scan_cursors` (the last slot each data source fully read, and the slot it started after), `wallet_labels` (a name for an address with its public source; ships empty). |

| `0007_scanner_labels.sql` | the scanner's labelled wallets and its network (`docs/SCANNER.md` section 8): `scan_holders.labelled` (the labelled wallets that held the coin in the same read, at most 500), `scan_cursors.cluster` (the network a source reads), `'provider'` as a third `wallet_labels.source_kind`, and `scan_identity_checks` (which addresses the identity lookup was asked about, when, and yes or no). |

Notes on `0005_growth_v3.sql`:

- Everything is additive with a default or nullable, so rows written before it stay valid and a version 2 coin reads as every new rule off.
- `early_buyers` has no `in_list` column: there is no posted list. A row is inside a coin's own rule when `slot_offset < coins.sniper_window_slots`.
- Not created, on purpose: `partners` or any partner column, any table of clicks, visits or referrers, `carry_events`, `carry_cursors`, `early_list_*` columns. Claim keys and claim links are never stored; `held_shares.address` is the HeldShare account, not a key.
- `trades` already had the four columns the counted buys query needs (`trader`, `side`, `token_amount`, `slot`), so none was added. `trader` is NULL only on `boost` rows.
- `schema.sql` gained a header comment that lists the migrations. Its statements did not change, but its checksum did: a database that applied `0000_schema` before this change is refused by the runner. None is known to exist (the Render blueprint was never applied; the dev stack and the tests make a new database each run). If one turns up, set its `schema_migrations.checksum` for `0000_schema` to the new value by hand.

Notes on `0006_scanner.sql`:

- New tables only. It changes no table that existed and inserts no row.
- No table in it references `coins` or any other table: a pump.fun coin needs no vault. `scan_trades.mint` is still never NULL, because the scanner looks a pool trade's coin up in `scan_coins.pool` before the insert.
- `scan_wallets.bought` and `sold` are `NUMERIC(30,0)`, wider than the `NUMERIC(20,0)` of one amount: they are sums of u64 amounts, and a sum must never fail to store.
- `scan_wallets.first_buy_slot`, `first_buy_offset` and `first_buy_signature` are NULL together for a wallet that has only sold.
- `scan_holders.top` is an array of at most 100 `{"wallet", "amount"}` entries; `amount` is a decimal string (a u64 does not fit a JSON number). The check counts the entries; it does not read inside them.
- A removed label keeps its row (`removed_at`, `removed_why`) and is left out by `removed_at IS NULL` in the join.
- `schema.sql`'s header comment still lists the migrations up to `0005` only. It was left alone on purpose: editing it changes the checksum of `0000_schema`, and the runner then refuses every database that has it applied.

Notes on `0007_scanner_labels.sql`:

- It needs `0006`: it adds columns to `scan_holders`, `scan_cursors` and `wallet_labels`. Both new columns are `ADD COLUMN IF NOT EXISTS`, one with a default and one nullable, so no row that was there is rewritten by hand and none becomes invalid. It inserts no row.
- `scan_holders.labelled` has the shape of `top`: an array of `{"wallet", "amount"}`, `amount` a decimal string, largest first, ties by address. A row written before the column reads as `[]`: no labelled wallet was looked for.
- `scan_cursors.cluster` is one of `mainnet-beta`, `devnet`, `testnet`, `localnet`, or NULL on a row written before the column. Every row is meant to be one network; the scanner enforces that (it refuses to start beside a row of another network or a NULL one), the table does not.
- The `wallet_labels_source_kind_check` CHECK is replaced inside one `DO` block, and only while it does not name `'provider'`, so piping the file in again changes nothing. This is the one constraint the file drops, and it puts it back in the same block.
- `scan_identity_checks` holds an address, a time and a boolean. Nothing of a provider's answer is kept there, and no column anywhere holds a key.
- "Whale" is not stored: it is a rule on `scan_holders.top` and `supply` (`WHALE_SHARE_BPS` in the SDK). `wallet_labels.kind` still refuses `'whale'`.

Queries the website needs:

```sql
-- recent trades of a coin
SELECT * FROM trades WHERE mint = $1 ORDER BY slot DESC, event_index DESC LIMIT 50;
-- one-minute candles since a time (coarser: group this view again)
SELECT * FROM candles_1m WHERE mint = $1 AND bucket_start >= $2 ORDER BY bucket_start;
-- what a wallet can claim (asset 0: the coin's quote token; asset 1: dev tokens of the coin)
SELECT c.*, e.claim_start, e.expires_at, e.epoch_address FROM reward_claims c JOIN reward_epochs e USING (mint, asset, epoch_id)
 WHERE c.holder = $1 AND NOT c.claimed AND e.status = 'posted';
-- counted buys on a coin with the early rule: what each wallet bought and sold after the window
-- ($2 = the window's last slot = coins.created_slot + coins.sniper_window_slots - 1)
SELECT trader,
       sum(token_amount) FILTER (WHERE side = 'buy')  AS bought,
       sum(token_amount) FILTER (WHERE side = 'sell') AS sold
  FROM trades WHERE mint = $1 AND slot > $2 AND side IN ('buy', 'sell') AND trader IS NOT NULL GROUP BY trader;
-- team slots held for a claim link, joined onto the team by idx
SELECT t.idx, t.bps, h.status, h.deadline, h.wallet FROM team_members t LEFT JOIN held_shares h USING (mint, idx) WHERE t.mint = $1 ORDER BY t.idx;
-- scanner: the newest coins
SELECT * FROM scan_coins ORDER BY created_slot DESC, mint LIMIT 50;
-- scanner: the 100 wallets that bought the most of a coin, each with its live label of one kind ($2) or NULLs
SELECT w.*, l.display_name, l.source_url, l.source_kind
  FROM scan_wallets w LEFT JOIN wallet_labels l ON l.address = w.wallet AND l.kind = $2 AND l.removed_at IS NULL
 WHERE w.mint = $1 AND w.buys > 0 ORDER BY w.bought DESC, w.wallet LIMIT 100;
-- scanner: wallets whose first buy was in the coin's creation slot (1 to 9 slots after it: first_buy_offset BETWEEN 1 AND 9)
SELECT wallet, bought, first_buy_signature FROM scan_wallets WHERE mint = $1 AND first_buy_offset = 0;
-- scanner: the network the scan tables hold (no row: no source has run; one row: that network)
SELECT DISTINCT cluster FROM scan_cursors;
-- scanner: the labelled wallets that hold a coin, at any rank, in the stored order, each with its live label
SELECT h.slot, h.taken_at, e.value ->> 'wallet' AS wallet, e.value ->> 'amount' AS amount, l.kind, l.display_name, l.source_url, l.source_kind
  FROM scan_holders h CROSS JOIN LATERAL jsonb_array_elements(h.labelled) WITH ORDINALITY AS e(value, at)
  JOIN wallet_labels l ON l.address = e.value ->> 'wallet' AND l.removed_at IS NULL
 WHERE h.mint = $1 ORDER BY e.at;
-- scanner: whales are the entries of scan_holders.top with amount * 10000 >= supply * WHALE_SHARE_BPS (the SDK's isWhale)
SELECT slot, taken_at, supply, top FROM scan_holders WHERE mint = $1;
```

