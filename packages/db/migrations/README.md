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
| `0008_scanner_signals.sql` | the scanner's facts about how a coin was bought (`docs/SCANNER.md`): `scan_trades.tx_index` and `fee_payer` (where the transaction sat in its block, who paid its fee), `scan_coins.creator_sender` and `created_tx_index` with an index on `creator`, six columns on `scan_wallets` (the first buy's position, fee payer, amount and tip, and the slots of the first and the newest sale), `scan_holders.early` and `early_capped` (what the coin's early wallets held in the same read, at most 500), and two tables of what a provider's documented wallet lookups answered: `scan_funders` (the first funder of a wallet) and `scan_wallet_values` (what the provider values a wallet's holdings at, in US dollars). |
| `0009_scanner_prices.sql` | the price of the scanner's quote token in US dollars, and one index (the owner's decision of 2026-12-09 on market caps and the safety score): `scan_quote_prices` (one row per quote mint, the newest Pyth SOL/USD read the keeper took, as the integers Pyth stores, with the account, feed, network and slots it was read at) and `scan_coins_sender_idx` on `scan_coins (creator_sender, created_slot DESC, mint)` (the other coins one wallet sent the creation of). |
| `0010_groundwork.sql` | the builder index (code name groundwork, `apps/web/lib/groundwork/`): `gw_tokens` (one row per token the index reads: what Jupiter's verified list, CoinGecko, the project's own website and GitHub said, each as JSON with the time it was read, the score from 0 to 100 and the verdict made from them, the 52 weeks of commits, and the reader's own 96 px copy of the token's picture) and `gw_meta` (a few named values the background reader keeps: the version of the scoring rules, its lease). Two indexes for the list's order, four for the reader's queues and one for visitors' lookups. It stores no market figure; `0011` does. |
| `0011_groundwork_market.sql` | the index's market and launch data (the owner's decision of 2026-12-23): four columns on `gw_tokens`, `launch` and `launch_at` (what the chain says of the coin's first ten slots, read once), `kols` and `kols_at` (how many wallets of Solana Tracker's list of known wallets bought it), and `gw_points` (the price and the number of holders of each listed coin, one point an hour for 8 days and one a day for 400). |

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
- "Whale" is not stored, and `wallet_labels.kind` still refuses `'whale'`. (When this file was written the rule was a share of a coin's supply. That rule is gone: see `0008`.)

Notes on `0008_scanner_signals.sql`:

- It needs `0006` (it adds columns to `scan_trades`, `scan_coins`, `scan_wallets` and `scan_holders`) and is written to follow `0007`. Every column is `ADD COLUMN IF NOT EXISTS`; all are nullable but `scan_holders.early_capped`, which has a default. Every CHECK rides on the `ADD COLUMN` of its own column, so piping the file in again adds none twice. It inserts no row, drops nothing, and references no other table.
- **NULL means not measured, never zero and never "none".** A row written before this file has NULL in every new column. `scan_wallets.first_buy_tip = 0` is a measured "the transaction moved nothing to a tip account"; NULL is "not measured". `scan_holders.early = []` is "looked for, none held the coin"; NULL is "the snapshot was taken before the column".
- `scan_trades.tx_index`, `scan_coins.created_tx_index` and `scan_wallets.first_buy_tx_index` are one count: the position of a transaction in its block, from 0, over every transaction as the node lists the block (votes and failed ones included).
- `scan_coins.creator` is the address pump.fun records as the creator; `creator_sender` is the wallet that sent the creation. They can differ. `scan_coins_creator_idx` is `(creator, created_slot DESC, mint)`: the other coins one creator address created, newest first.
- The four `scan_wallets.first_buy_*` columns describe the transaction named by `first_buy_signature`. They are independent of `scan_wallets_first_buy_check` (a row written before this file has its first buy and NULL in all four), and `scan_wallets_first_buy_facts_check` only says a wallet with no first buy has none of them. `first_buy_amount` is `NUMERIC(30,0)`: it adds up every buy row of that transaction. `first_buy_tip` is lamports moved to one of the 8 tip accounts in Jito's documentation (`JITO_TIP_ACCOUNTS` in the SDK), measured as the rise of that account's balance over the transaction.
- `scan_wallets.first_sell_slot` and `last_sell_slot`: the upsert keeps the lowest and the highest. **A wallet that sold before these columns existed (`sells > 0`, `first_sell_slot` NULL) must keep a NULL first sale**: its first sale was not measured, and a later sale is not its first. `LEAST` alone would get that wrong (it skips NULL), so the upsert is `CASE WHEN w.sells > 0 AND w.first_sell_slot IS NULL THEN NULL ELSE LEAST(w.first_sell_slot, EXCLUDED.first_sell_slot) END`, and `GREATEST` for the newest. That is why `scan_wallets_sell_slots_check` allows a newest sale with no first one, and never the other way round.
- `scan_holders.early` has the shape of `top` and `labelled`: `{"wallet", "amount"}`, `amount` a decimal string, largest first, ties by address, at most 500. It holds the wallets whose first buy was in the coin's first 10 slots, the creator and the creation's sender, each only when it held more than zero. `early_capped` is true when more than 500 did and the list was cut: a sum over the list is then a floor.
- `scan_funders`: `found = true` carries the funder, the slot and the signature of the wallet's first incoming SOL transfer, and the provider's own name and category for the funder when it has them. `funder_words_held = true` says the provider gave a name or a category that does not pass the rules every printed name passes: that text is not stored, the funder still counts as one the provider names, and the wallet is not asked about again. `found = false` carries nothing, and means **the provider has no funding record**, not "never funded": the provider's page says its records start at a date it does not give. The funder is the direct sender only. `scan_funders_funder_idx` is `(funder, address)` for "the wallets on file with one funder".
- `scan_wallet_values`: `total_usd` is the sum of the values the provider puts on the wallet's holdings (SOL and tokens; a holding it does not value adds nothing). The provider's answer holds **no whole-wallet total** (its own total is per page), so the sum is built from the entries, and `complete` says whether every valued holding is in it. `complete = false` means the wallet has more valued holdings than were read and `total_usd` is a floor. This column is not in the first sketch of the table; without it a floor would be printed as the wallet's figure. `found = false` is for an answer the provider's pages name as "no data for this address"; the pages name none today, so every row the scanner writes has `found = true`.
- "Whale" is still not stored. It is a rule on a `scan_wallet_values` row: holdings valued at more than `WHALE_MIN_USD` US dollars (`isWhale` and `whaleReading` in the SDK), printed with the time of that reading. A wallet with no row, or with a floor at or under the line, is not measured, and is never printed as "not a whale".
- Neither new table holds anything else of a provider's answer, and no column anywhere holds a key.

Notes on `0009_scanner_prices.sql`:

- It needs `0006` (its index is on `scan_coins`) and `0008` (the index is over `scan_coins.creator_sender`). It makes one table and one index, both `IF NOT EXISTS`, so piping the file in again changes nothing. It changes no table that exists, inserts no row, drops nothing and references no other table.
- `scan_quote_prices` holds one row per quote mint; the keeper writes the wrapped SOL row only (`So11111111111111111111111111111111111111112`). `price` and `conf` are `NUMERIC(20,0)`: the integers Pyth stores (price an i64, conf a u64), in units of 10^`expo` US dollars per whole quote token. **Never a float.** `price > 0` and `conf >= 0` are CHECKs; the rest of what the keeper checks before it stores a read (the owner of the account, its size and type, Full verification, the feed id, a conf of at most 2% of the price) is the SDK's `decodePriceUpdate`, and a read it refuses is never stored.
- The keeper's write keeps the newest: `ON CONFLICT (quote_mint) DO UPDATE SET ... WHERE scan_quote_prices.publish_time < EXCLUDED.publish_time`. A read that arrives late with an older publish time, or the same update read again from the other account, changes nothing.
- The site prints a US dollar figure only from a row with `cluster = 'mainnet-beta'` and `source = 'pyth'` whose `publish_time` is at most 300 seconds (`PYTH_PRICE_MAX_AGE_SECS` in the SDK) before its own read time; otherwise a SOL coin's market cap is printed in SOL. No row is no price, never a price of 0.
- A SOL coin's market cap in US dollars is exact in `NUMERIC`: micro US dollars = market cap in lamports * `price` * 10^6 / 10^(9 - `expo`), rounded down. 31.2 SOL at a price of 5900000100 with exponent -8 (59.000001 US dollars) is 1840800031 micro US dollars.
- `posted_slot` is NULL when a read does not give it. `read_slot` is the slot of the node's answer, `read_at` the keeper's clock, `account` the price feed account read and `feed_id` the feed id it carried (64 hex digits).
- `scan_coins_sender_idx` is partial (`WHERE creator_sender IS NOT NULL`): a coin stored before `0008` has no sender on file and is not in it. The count of a coin's other coins by its creator still uses `scan_coins_creator_idx` of `0008`.
- No column says anything about a wallet, nothing of a provider's answer is kept, and no column holds a key. The price is read from the chain through the scanner's own node, not from Pyth's web service.

Notes on `0010_groundwork.sql`:

- It needs no earlier migration: two new tables and seven indexes, all `IF NOT EXISTS`, so piping the file in again changes nothing. It changes no table that exists, inserts no row, drops nothing and references no other table (a token of the index needs no coin, no vault and no scanner row).
- **It has no column for a market figure.** Since `0011` the price, the market cap and the like are inside `gw_tokens.market` (its own notes are below). `priority` is the reading order only (the reader ranks the listed tokens into it, a visitor's lookup gets 1,000,000 until it was read and 0 after that, a token that left the list gets 0); it is never printed.
- **NULL means not read, never zero and never "none".** `market_at`, `links_at`, `site_at` and `dev_at` say when each source was last read. `site` NULL with `site_at` set is "no website named"; `dev` NULL with `dev_at` set is "no public code found"; `icon` NULL with `icon_at` set is "tried, and there is no picture". `score` is NULL until every source was read, and `verdict` is `scanning` until then.
- `market`, `links`, `site` and `dev` are JSON in the shapes of `apps/web/lib/groundwork/types.ts` (`Market`, `Links`, `Site`, `Dev`). The table does not read inside them. `score`, `verdict`, `commits90`, `pushed_at`, `confirmed`, `weeks` and `contributors` are made from them by `apps/web/lib/groundwork/score.ts` and stored beside them so the list can be ordered, filtered and printed without opening the JSON.
- `weeks` is exactly 52 entries (commits per week, oldest first) or NULL; the CHECK counts the entries. The store pads a shorter history at its old end with zeros and keeps the newest 52 of a longer one.
- `symbol` and `name` are a stranger's text, cut at 100 letters by the store. The site prints either only when it passes the house word rule (`shownName`, `shownSymbol` in `apps/web/lib/scan.ts`); a refused one reads as a shortened address.
- `source` is `list` (on Jupiter's verified list) or `lookup` (a visitor asked for the address). At most 25 lookups wait unread at once (`dev_at IS NULL`) and at most 5,000 exist; the store counts both under one advisory lock before it inserts, and at 5,000 the read lookup asked for longest ago (`asked_at`) is deleted to make room. A lookup Jupiter does not know is deleted again, so is one nobody asked for in 30 days, and one that later appears on the verified list and has been read becomes `list`.
- A listed token that leaves the verified list stays stored, with `verified` false inside `market` and priority 0. A read of the list with fewer than half as many tokens as are stored as listed marks none.
- `icon` is at most 65,536 bytes (a CHECK): the reader's own 96 px still WebP, served from this site's origin. The picture's address in `market` is never sent to a browser.
- `gw_meta.value` is short text. `reader_lease` holds `<process id> <expiry in milliseconds>`, and its `updated_at` is when a reader last took or renewed it, which the site prints as "the reader last worked here". No row: no reader has run against this database.
- The list's order is `score DESC NULLS LAST, priority DESC, mint`, which is `gw_tokens_rank_idx`; under one verdict it is `gw_tokens_verdict_rank_idx`. Only a token on the verified list is in the list, its counts and a search by name (`source = 'list' AND market_at IS NOT NULL AND (market ->> 'verified') IS DISTINCT FROM 'false'`): a lookup, or a token that left the list, is found by its whole address and has its own report.
- The site and code queues put every token never read before any re-read (`gw_tokens_site_queue_idx`, `gw_tokens_dev_queue_idx`); links and pictures go by priority first.

Notes on `0011_groundwork_market.sql`:

- It needs `0010`. Four nullable columns with no default and one table, all `IF NOT EXISTS`: no stored row is rewritten, no row is inserted, nothing is dropped and no other table is referenced. Rows written before it stay valid and read as "not measured yet".
- The newest price, its time, the market cap, the changes, the counts of buys and sells and the liquidity are inside `gw_tokens.market` (`MarketFigures` in `apps/web/lib/groundwork/types.ts`). A row written before 2026-12-23 lacks them until the list is read again. None of them, and nothing in this file, enters the score.
- `launch` is `LaunchFacts` of `apps/web/lib/groundwork/launch-rules.ts`: counts and shares of supply, or `{"state":"failed","reason":...}`, which prints as "not measured yet" and is tried again. A launch that was made out is never read again, unless the file that ships with the site was made by a newer rule. No wallet is stored.
- `kols` is `Kols` of `types.ts`: a count, a time and whether the answer was cut. No name and no address is stored. It stays NULL while no Solana Tracker key is set.
- `gw_points.at` is on the hour, UTC. The first read of the list in an hour makes the point and later ones add nothing. The reader thins the table once an hour: of every whole UTC day older than 8 days only the first point stays, and nothing older than 400 days. A lookup, or a coin that left the list, gets no new point.
- `gw_points.price_usd` is `REAL`: about seven digits, which a line needs no more than. The exact price is in `market`. It is NULL in a reading made more than a day after the price itself: a coin nobody trades keeps its last price in the list, and only its holders are a new reading.
- Size: measured with 600 coins, 26 MB with the index once the hourly days are full and 79 MB (365,000 rows) after 400 days, before what deleted rows leave behind.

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
-- scanner: a snapshot's largest holders with what the provider values each wallet at ($2 = WHALE_MIN_USD of the SDK).
-- 'not measured' is a wallet never looked up, and a floor that does not pass the line by itself
SELECT e.value ->> 'wallet' AS wallet, e.value ->> 'amount' AS amount, v.total_usd, v.complete, v.checked_at,
       CASE WHEN v.total_usd > $2 THEN 'above' WHEN v.complete THEN 'not above' ELSE 'not measured' END AS reading
  FROM scan_holders h CROSS JOIN LATERAL jsonb_array_elements(h.top) WITH ORDINALITY AS e(value, at)
  LEFT JOIN scan_wallet_values v ON v.address = e.value ->> 'wallet' AND v.found
 WHERE h.mint = $1 ORDER BY e.at;
-- scanner: the other coins one creator address created, newest first
SELECT mint, created_slot, complete_slot FROM scan_coins WHERE creator = $1 AND mint <> $2 ORDER BY created_slot DESC, mint LIMIT 50;
-- scanner: what a coin's early wallets held in its snapshot (early IS NULL: not measured)
SELECT h.slot, h.early_capped, e.value ->> 'wallet' AS wallet, e.value ->> 'amount' AS amount
  FROM scan_holders h CROSS JOIN LATERAL jsonb_array_elements(h.early) AS e(value) WHERE h.mint = $1;
-- scanner: the first funder of each of a set of wallets, and how many wallets are on file with that funder
SELECT f.address, f.funder, f.funder_name, f.funder_type, f.funded_slot, f.funded_signature,
       (SELECT count(*) FROM scan_funders o WHERE o.funder = f.funder) AS on_file
  FROM scan_funders f WHERE f.address = ANY($1) AND f.found;
-- scanner: the SOL/USD price a US dollar figure may be printed from ($1 = the list's read time: now() inside its snapshot). No row: print in SOL
SELECT price::text, conf::text, expo, publish_time, read_at FROM scan_quote_prices
 WHERE quote_mint = 'So11111111111111111111111111111111111111112' AND cluster = 'mainnet-beta' AND source = 'pyth'
   AND publish_time >= $1::timestamptz - interval '300 seconds';
-- scanner: a SOL coin's market cap in micro US dollars, exact and rounded down ($1 = its market cap in lamports)
SELECT div($1::numeric * price * 1000000, 10::numeric ^ (9 - expo))::text AS usd_micro FROM scan_quote_prices
 WHERE quote_mint = 'So11111111111111111111111111111111111111112';
-- scanner: the other coins whose creation was sent by the same wallet ($1 = scan_coins.creator_sender), counted up to 21 (21 reads "more than 20")
SELECT count(*)::int AS n FROM (SELECT 1 FROM scan_coins o WHERE o.creator_sender = $1 AND o.mint <> $2 LIMIT 21) x;
-- keeper: store a newer price, never an older one
INSERT INTO scan_quote_prices (quote_mint, price, conf, expo, publish_time, posted_slot, read_slot, read_at, account, feed_id, cluster, source)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pyth')
ON CONFLICT (quote_mint) DO UPDATE SET price = EXCLUDED.price, conf = EXCLUDED.conf, expo = EXCLUDED.expo, publish_time = EXCLUDED.publish_time,
  posted_slot = EXCLUDED.posted_slot, read_slot = EXCLUDED.read_slot, read_at = EXCLUDED.read_at, account = EXCLUDED.account,
  feed_id = EXCLUDED.feed_id, cluster = EXCLUDED.cluster, source = EXCLUDED.source
WHERE scan_quote_prices.publish_time < EXCLUDED.publish_time;
-- builder index: one page of the list ($1 = how many, $2 = from which row), and the same under one verdict ($3)
SELECT mint, name, symbol, score, verdict, commits90, pushed_at, confirmed, weeks, contributors, icon IS NOT NULL AS has_icon
  FROM gw_tokens WHERE source = 'list' AND market_at IS NOT NULL AND (market ->> 'verified') IS DISTINCT FROM 'false'
 ORDER BY score DESC NULLS LAST, priority DESC, mint LIMIT $1 OFFSET $2;
SELECT mint FROM gw_tokens WHERE source = 'list' AND market_at IS NOT NULL AND (market ->> 'verified') IS DISTINCT FROM 'false' AND verdict = $3
 ORDER BY score DESC NULLS LAST, priority DESC, mint LIMIT $1 OFFSET $2;
-- builder index: how many tokens of each verdict are listed
SELECT verdict, count(*)::int AS n FROM gw_tokens WHERE source = 'list' AND market_at IS NOT NULL AND (market ->> 'verified') IS DISTINCT FROM 'false' GROUP BY verdict;
-- builder index: the next token whose links are to be read ($1 = read before this time counts as stale)
SELECT mint FROM gw_tokens WHERE market_at IS NOT NULL AND (links_at IS NULL OR links_at < $1)
 ORDER BY priority DESC, links_at ASC NULLS FIRST, mint LIMIT 1;
-- builder index: the next token whose code is to be read: one never read before any re-read ($1 as above)
SELECT mint FROM gw_tokens WHERE links_at IS NOT NULL AND site_at IS NOT NULL AND (dev_at IS NULL OR dev_at < $1)
 ORDER BY (dev_at IS NULL) DESC, priority DESC, dev_at, mint LIMIT 1;
-- builder index: when a reader last worked here (no row: none has)
SELECT updated_at FROM gw_meta WHERE key = 'reader_lease';
-- pulse index: a coin's points for its line, oldest first ($1 = mint)
SELECT at, price_usd, holders FROM gw_points WHERE mint = $1 ORDER BY at;
-- pulse index: what a report says of the launch and of known wallets ($1 = mint)
SELECT launch, kols FROM gw_tokens WHERE mint = $1;
```

