# @bop/keeper

Long-running worker for every coin launched through `bop_vault` (version 3; version 2 vaults read as "every new rule off"). It needs one funded key and Postgres.

Every amount it handles is in the coin's **quote units**: lamports for a SOL coin, the quote token's smallest units for a USDC or custom-pair coin.

## What it does

Fourteen tasks run one after another, in the order of this table, each on its own interval. Each re-reads the chain before it acts. Every task writes a row in `keeper_heartbeat` when it starts and when it ends (see "Heartbeat").

| Task | What it sends |
|---|---|
| `discover` | `activate` for SOL and USDC vaults not yet bound (custom pairs and vaults with dev-token milestones can only be bound by their launcher). On a completed curve: the latching `collect` at once (fees earned on the curve are booked under the bonding split), `note_completion` and later `latch_graduation` if that collect fails, then pump.fun's `migrate_v2`. `check_binding` when pump.fun no longer pays the coin's creator fees to the vault (logged as an ALERT). `release_reserve` once a burn reserve is past its deadline or the vault is detached. Refreshes the `coins`, `team_members` and `milestones` tables. **Version 3:** the fallback latch is never sent while the latching `collect` passes simulation, nor while a creator fee is still parked on the curve (the program refuses it then). Also sends `settle_trial` for a hold whose collect window has passed and `expire_held_share` for a claim link past its deadline, each simulated first; reads the `HeldShare` accounts of held team slots into `held_shares`; writes `platform_state` and `platform_key_changes`; records each coin's `created_slot` and where it was read. When a coin's held shares cannot be read, it writes and expires none of them in that pass (the read is all or nothing), records a `read_held_shares` error row, and goes on with the rest of the coin's discover. It logs an `ALERT` when an account of the program at a held address is not a `HeldShare` (this keeper's SDK and the program disagree), and a plain error line when the node fails the read. |
| `index` | nothing; stores every `bop_vault` event of each vault in `vault_events` (except `MarketObserved`) and applies what they mean for epochs, claims, team totals, milestones and held shares. Each row carries `fee_payer`, the wallet that sent the transaction. A `StalledRewardsReleased` empties that coin's `reward_accruals` in the same database transaction (see "After a stall release"). Also writes `coins.pending_creator_fee`: what pump.fun is still holding for the coin (see below). |
| `trades` | nothing; indexes every trade of every coin on its bonding curve and on its PumpSwap pool into `trades`, decoded from pump.fun's own events. A coin with no cursor is read from its first transaction; a trade is stored once whatever happens. |
| `early` | nothing; F3: once a coin's early window is finalized it reads the window's buys once, at `finalized`, and writes `early_buyers`, the window file in `early_files` and `coins.early_collected_at` in one database transaction. It runs for every coin and covers max(10, the vault's `sniper_window_slots`) slots. A window the node cannot serve is retried with a growing pause (5 minutes doubling to 6 hours) and never guessed. Capped by `EARLY_MAX_COINS_PER_TICK`; a venue with more than `EARLY_MAX_SIGNATURES` transactions is never read. Does nothing under `DRY_RUN` or with no database. |
| `collect` | `collect` and, after graduation, `collect_amm` (and `unwrap_quote` on a SOL coin), when a simulation says at least the coin's threshold would be booked. When `collect_amm` fails in simulation **inside PumpSwap**, the pool still names the inbox and at least a threshold is waiting, it takes pump.fun's own single-creator route instead: PumpSwap's `sweep_creator_fee` and `collect_coin_creator_fee` into the inbox's quote account, then the vault's `unwrap_quote` (SOL) or `sync` (token). On a SOL coin that costs the keeper one token account's rent, which ends up in the vault. Any other failure is left alone |
| `buyback` | one `buyback_and_burn` (or `_amm`) chunk per coin: a random spend in the 90% to 100% band the program accepts, `min_tokens_out` from reserves read just before, then the vault's interval plus a random pause. Buys with the coin's own quote token. |
| `payout` | `pay_team_member` for every member owed at least the threshold, and `pay_platform`, to the addresses stored on-chain. A team slot held for a claim link is skipped (it has no wallet until the link names one). Also `release_dev_tokens`: the dev lock's vested coins go to the creator wallet in steps of half a percent of the creator's portion, plus the remainder once the schedule has run out, and only when the creator's token account exists |
| `sampling` | F2: `commit_samples`, balance samples at slots only the period's secret seed determines, `roll_samples` (reveal and commit the next) when the period ends, `abandon_samples` for a period it cannot reveal |
| `milestones` | F4, F5: `observe_market` when the next milestone's threshold is reached (to arm a window) and at random moments while a window is open (at once when the price is below the threshold), `fire_milestone` when the window is confirmed |
| `rewards` | one fee epoch per coin (`post_rewards_epoch`) and one dev-token epoch per fired dev milestone (`post_dev_epoch`), each with its published inputs; expires epochs past their window; reconciles the database with the chain. A coin whose launch set an early window gets **no round** until its window file is published and its trade history has caught up with the round's newest sample (see "The early rule"); a coin with the stall rule has its events indexed first |
| `claims` | `claim_reward`, `claim_reward_token` and `claim_dev_tokens` for open leaves, so holders are paid without asking |
| `holders` | nothing; F3: holders figures per coin into one overwritten `holder_stats` row (one token-account read and one supply read per measurement). A coin is measured when it has no figures yet, has traded since its figures, or its figures are older than `HOLDERS_MAX_AGE_SECS`; oldest first, at most `HOLDERS_MAX_COINS_PER_TICK` per tick. **Only coins whose early window has been read are measured**, because the launch-slot figures come from that window. Does nothing under `DRY_RUN` or with no database. |
| `stall` | F1: `release_stalled_rewards` and `burn_stalled_dev_tokens` when the program's clock says they are due, on coins whose creator switched the stall rule on. Logs an `ALERT` every time it sends (see "The stall fallbacks"). |
| `upstream` | nothing; hourly and once at start it reads pump.fun's three programs and config accounts and says whether they still match the build this keeper was tested against (see "The pump.fun watch") |

## What the keeper key can and cannot do

Every instruction above except the epoch posts and the sampling instructions can be sent by anyone. The key receives no fee income: buckets pay the team wallets, the treasury and holders directly. It pays network fees and rent, and for a buyback it lends the inbox 0.01 SOL that comes back in the same instruction.

**The keeper never pays account-creation rent for a third party.** On a USDC or custom-pair coin a team member, the treasury and a holder each need their own token account for the quote token; a holder of a dev-token release needs a coin account. The keeper sends a payout or a claim only when that account exists (`create_if_missing = false`). Until then the amount stays owed (team), stays in the bucket (platform) or stays claimable by the holder, who can claim from the website and pay the rent. `team_members.has_quote_account` says which members can be paid.

The one-time pump.fun rents of a coin (creator-vault accounts, volume accumulators: about 0.004 SOL for a SOL coin, about 0.01 SOL for a USDC coin) are paid by whoever cranks first, normally the keeper. On a custom pair the program refunds them from the launcher's 0.012 SOL prepayment.

`post_rewards_epoch`, `post_dev_epoch`, `commit_samples`, `roll_samples` need the platform's rewards authority (`REWARDS_KEYPAIR`, by default the keeper key). That key is trusted for the content of a merkle root and for keeping the sampling seed secret until its period ends. The program limits the damage: 24 h challenge delay, guardian veto, at most 50% of the holder bucket per fee epoch, at most one milestone's tranche per dev-token epoch.

## Version 3: what changed in the keeper

### Heartbeat

`keeper_heartbeat` has one row per task: the fee wallet the keeper runs as, when the task last started, last finished well and last failed, and the last error text (cut at 500 characters). The site reads it to say when the keeper last checked in. A heartbeat that cannot be written never fails a task, and `DRY_RUN` writes none.

### Who sent it

`vault_events.fee_payer` is the first account key of the transaction an event came from. The site compares it with `keeper_heartbeat.keeper` to print "sent by our keeper" or the sender's address. Rows indexed before version 3 hold NULL, and nothing is printed for them.

New event kinds: `stalled_release` (`StalledRewardsReleased`), `dev_stall_burn` (`StalledDevTokensBurned`), `dev_release` (`DevTokensReleased`), `trial` (`TrialStarted`, `TrialCommitted`, `TrialForfeited`), `held_share` (`HeldShareRegistered`, `HeldShareClaimed`, `HeldShareExpired`, `HeldShareClosed`). `DevVestingStarted` stays `other`: it happens in the transaction that latches, and `Graduated` is that moment's row. The `lamports` column holds what moved: the released bucket, what the creator collected from a hold, what a hold or an expired claim link sent to buy and burn.

### New cranks are simulated first

`settle_trial`, `expire_held_share`, `release_dev_tokens`, the two stall instructions and the `collect_amm` fallback are open to any wallet. The keeper simulates each one and sends it only when the simulation passes, so losing a race to somebody else's crank writes no error row and costs nothing.

### Held team shares (claim links)

`discover` reads the `HeldShare` account of every team slot whose wallet is its own HeldShare address, and keeps one row per slot in `held_shares`: the account's address, its status, its deadline, and once claimed the wallet. **The keeper never holds a claim key, and nothing about one is stored**, not even the claim key's hash that is in the on-chain event (`claimKeyHash`; an older SDK copy names the same bytes `claimKey`, and both are dropped). A status never moves backwards in the table.

### The platform account and its keys

Every `discover` pass writes one `platform_state` row: admin, pending admin, guardian, rewards authority (and a pending one with its date), treasury, the platform fee, the minimum claim window, the allowed quote kinds, who can replace the program (read from its ProgramData account) and the slot it was last deployed at, and what kind of account each of those addresses is (`wallet`, `program_account`, `program`, `missing`). An address that differs from the stored row gets one row in `platform_key_changes` and an `ALERT` in the log. An upgrade record that could not be read is not a change, and a program under a loader this code does not know is never called immutable.

### The stall fallbacks

A creator can switch on "if rewards are not posted for N days, anyone may send them to buy and burn". The `stall` task sends that instruction, and the matching burn of an undistributed dev tranche, once the program's clock allows it. In this keeper that can only happen after its own `rewards` task has posted no real round for the whole period, so each send comes with an `ALERT`: check the rewards key, its SOL, and the sampling. It still sends, because the rule is the creator's promise to holders, not ours to hold back.

Two settings may not put the keeper's own threshold above the program's floor, or the stall clock would run while the keeper waits:

| Setting | Limit | Why |
|---|---|---|
| `MIN_REWARDS_EPOCH_LAMPORTS` | at most 50,000,000 | the program's floor for SOL coins |
| `TOKEN_QUOTE_THRESHOLD_DIVISOR` | at least 3000 | a token coin's smallest round is 5 x seed / divisor; the floor is seed / 600 |

The keeper refuses to start outside them. The rewards key pays the rent of every round it posts; when it is a wallet of its own, a balance under `MIN_KEEPER_BALANCE_LAMPORTS` is logged at start.

This covers a keeper that has stopped. It does not cover a rewards key that posts bad rounds: that is what the challenge delay and the guardian are for.

### After a stall release

A stall release moves the whole holder bucket to buy and burn, so nothing a wallet was still owed from earlier rounds exists any more. Three things keep the books honest:

1. The indexer sets that coin's `reward_accruals` to zero **in the database transaction that stores the event**, including anything a not-yet-confirmed round had staged.
2. The next fee round for the coin plans from no accruals, is written with `resets: [{ "kind": "stall_release", "signature": ... }]`, and stores the signature in `reward_epochs.reset_signature`. `verifyEpochFile` accepts the marker only when the chain holds a `StalledRewardsReleased` of that coin under that signature.
3. `planEpoch` drops accruals that exceed the bucket, so "bucket minus what is owed" cannot go below zero even if 1 and 2 were skipped.

Before it plans a round for a coin with the stall rule, `rewards` brings that coin's event index up to now, so a release that landed a moment ago is seen.

Every epoch file this keeper writes is version 3 (see "Hardening before mainnet" below).

### The early rule (F3)

The program stores a coin's early window and nothing else: the rule is applied by whoever posts the rounds, here this keeper. `rewards` asks `earlyRound` (`src/tasks/early.ts`) before every fee or dev-token round of a coin with a window. A round is cut only when all three hold:

- the coin's creation slot is known (`discover` reads it),
- the `early` task has read the window and published its file,
- the trade index has caught up with the round's newest sample. `trade_cursors.last_slot` is the slot of the last transaction a venue had, so on a quiet coin the gate also asks the node for that venue's transactions newer than the cursor (the curve and the canonical pool): a successful one at or before the sample slot means wait, none means the index is complete. A full page of 1000 or a node error means wait.

Until then **the coin gets no round**, the keeper says so once, and no snapshot is kept for a round that waits. When it is cut, the weights are the SDK's `computeEarlyWeights` over the counted buys (`src/tasks/counted.ts`): coins bought inside the window never count, coins that arrived by transfer never count, and a sale comes off counted coins first. The epoch file carries the `early` block, so anyone can recompute it.

Known limit: while a rule coin's window cannot be read (the node no longer serves the coin's first transactions, or a venue has more than `EARLY_MAX_SIGNATURES` transactions and the node does not serve the window's blocks either) it gets no reward round. On a coin that also has the stall rule this can end with the holders' bucket going to buy and burn.

### bop-crank

`bop-crank` (`src/crank-main.ts`, `npm run crank -- ...`) is the public crank loop: anyone can run it with any funded wallet. It is a loop over the SDK's `planCranks` and nothing else. It has no database and no role, and it cannot post reward rounds or take samples: those stay with the rewards key.

```
bop-crank --rpc <url> --program <id> --keypair <file> [--mint <mint>]... [--once] [--dry-run]
          [--epoch-files <url>] [--save-epoch-files <dir>]
          [--interval <secs>] [--priority-fee <microlamports>] [--min-collect <n>] [--min-payout <n>]
          [--latch-fallback-secs <n>] [--rearm-cooldown-secs <n>] [--trial-commit-window-secs <n>]
```

- The keypair comes from the `--keypair` file only (a JSON array of 64 bytes). There is no default path, no environment variable and no Solana CLI config read. Without `--keypair` it refuses and sends nothing.
- Without `--mint` it lists every vault of the program each round. Each round it plans, simulates and sends the first action, then plans again until the plan is empty; a failed action is left out for the rest of that round; one coin gets at most 16 transactions per round. `--interval` is the pause between rounds (60 s).
- `--dry-run` plans once, simulates every action, prints the balance change and sends nothing.
- `--epoch-files <url>` lets it pay out rounds that are already posted, from their published files. `--save-epoch-files <dir>` mirrors a round file under `<dir>/epoch-files/<mint>/<asset>/<id>.json` only after it checks against the on-chain round.
- The three `-secs` options are for a short-timelocks test build; production uses the program's constants.
- This build refuses a node whose genesis hash is mainnet-beta, and a node that does not answer.
- Cost: the sender pays the network fee and, on a few first-time steps, the rent of an account the step has to open. Measured once on the local test build: 890,880 lamports on a coin's first `collect`, 3,918,480 on its first buyback.
- `--help` and every run print "This build is a devnet preview." and "Not affiliated with pump.fun".

## Hardening before mainnet (2026-12)

Each item names the finding in `docs/MAINNET_READINESS.md` it answers.

- **Version 1 transactions (KF1).** Every reader asks a node for transactions up to version 1 (`MAX_SUPPORTED_TRANSACTION_VERSION` in the SDK). If a node ever refuses one as newer, the task logs an `ALERT` naming the coin.
- **Bounded passes (SR-06).** One pass of one task runs for at most `TASK_BUDGET_SECS` (default 120). When the budget runs out the pass stops, logs an `ALERT`, and the next pass starts with the coins it did not reach. The event index reads at most `MAX_INDEX_TX_PER_TICK` transactions per coin per pass (default 500), oldest first. On a coin with the stall rule, a reward round waits while that coin's index has a backlog. `/healthz` reports `overruns` apart from liveness, and the loop keeps stamping itself alive inside a long pass, so a keeper working through a backlog is not restarted into the same backlog. A transaction that names many vaults is fetched once in a pass, not once per vault (a cache that lives for one `index` pass, at most 2,000 transactions). Not done: indexing from the program's own history instead of each vault address, which needs a cursor of its own in the database; the cap, the budget and the cache bound the cost of spam without it.
- **The mainnet guard (KF8, SR-17, SR-18).** At start the keeper asks the node for its genesis hash and reads the platform account, before the database is touched (`src/guards.ts`). When `EXPECTED_CLUSTER` (`localnet`, `devnet`, `testnet` or `mainnet-beta`) is set and the node is another cluster, it stops. On mainnet-beta it stops unless all of these hold: `EXPECTED_CLUSTER=mainnet-beta`; `KEEPER_MAINNET_APPROVED` holds the approval phrase in `guards.ts` (the owner has not set it, and `docs/DEPLOY.md` says when it may be); `RPC_URL` is https; `REWARDS_KEYPAIR` is set, is not the keeper key, and is the platform's rewards authority on chain; `SAMPLE_MASTER_SECRET` is set; neither hot key is the platform's admin or guardian. `DRY_RUN` changes none of this. Off mainnet the same checks are warnings, as before.
- **One keeper per pair of keys (KF9).** A keeper that is not a dry run takes a PostgreSQL advisory lock named after the cluster, the program and both public keys, on a connection of its own (`src/instance-lock.ts`). A second copy against the same database stops at start. If the lock's connection is lost, the running keeper logs an `ALERT` and stops. PostgreSQL drops the lock with the connection, so a crash leaves nothing stale. Limits: it needs a direct database connection (not a pooler in transaction mode), and it cannot see a copy that uses a different database, so the mainnet keys still belong in exactly one service.
- **The early window survives address spam (SR-06).** The window is read from the curve's and the pool's transaction history. When either history has more transactions after the window than `EARLY_MAX_SIGNATURES`, the read no longer fails for good: the window's blocks are read one by one instead (`fetchEarlyBuyersByBlock` in the SDK), one call per block, and give the same list. It still needs a node that serves the coin's first blocks, and it throws rather than return part of a window. Checked against a local validator in `test/e2e/ops-guards.e2e.ts`: both reads return the same buyers.
- **Rounds this keeper did not post (SR-16).** On every rewards pass, each round id below the vault's next one is compared once with the keeper's own published files. An id with no file here, or with a file whose commitment is not the one on chain, is logged as an `ALERT` and listed under `alerts` on `/healthz` with a fixed code: `foreign_round` (the round is on chain), `round_closed_unseen` (the id was used and closed), `round_mismatch` (the chain holds another round under an id this keeper sent). The 16 newest ids are compared when a coin is first seen, so a keeper started on an empty database reports old rounds once. The list lives in memory and is rebuilt after a restart.
- **Giving a round up (SR-10).** A round whose send did not confirm stays `pending` and is abandoned only when it can no longer land: it failed on chain, the node's preflight refused it, or its blockhash is expired at finalized and the epoch account is still not there. Until then nothing is posted over it.
- **What `/healthz` says (SR-18).** The status code is liveness only (the loop runs and is not stopping). `attention` is `true` when there is an alert or an overrun: point the outside monitor at `"attention":false` as well as at the status code. Per task it gives runs, times, `failing` and an `errorCode` from a fixed list (`rpc`, `database`, `transaction_version`, `program`, `timeout`, `other`). The error's text is in the log and in `keeper_heartbeat.last_error`, not on the public route.
- **Balance samples (SR-11, SR-12, SR-15).** A holder snapshot tells the node the earliest slot it may answer from (`minContextSlot`) and is refused when the answer comes from below it: nothing is stored and the pass tries again. A second attempt at a one-snapshot round stores its snapshot under `cut-0-<epoch id>-s<slot>`, so a published sample file is never overwritten or reused. `/samples/<mint>/<id>.bin` answers 404 for a sample of a sampling period until that period is revealed.
- **One failing claim (SR-13).** When a batch of claims fails, each claim is sent on its own, so the others are paid in that pass. A claim that fails alone waits 5 minutes, then twice as long each time, up to 6 hours. The holder can still claim it themselves.
- **Rent (SR-19).** The smallest SOL reward leaf is the cluster's rent for an empty account, read on every rewards pass and never cached. The SDK's `INBOX_RESERVE_LAMPORTS` (890,880) is only a default for estimates; mainnet read 650,240 on 2026-12-02.

## Holder rewards

- Eligible holders are the owners of the coin's Token-2022 accounts, minus the bonding curve, the pool, the vault, **every inbox of this program**, the dev lock, burn addresses, `EXCLUDED_HOLDERS`, a built-in list of venue authorities (`KNOWN_VENUE_OWNERS` in the SDK), every owner that is off the ed25519 curve (a program-derived address: no private key exists, so nobody could spend the reward) unless `ALLOWED_OFFCURVE_HOLDERS` names it, every owner that is itself a program-owned or executable account, and (F2) every wallet under the vault's `min_eligible_balance`.
- Every round file says why each excluded owner is excluded (`excludedReasons`) and lists every off-curve owner the keeper was told to count (`offCurveAllowed`), paid in that round or not. The claims task never cranks a claim to an off-curve owner that is not allowed: it logs an ALERT and leaves the leaf to expire.
- Rounds form a chain: a fee file states what it leaves owed (`accrualsAfter`) and names the fee round before it by file hash (`previous`). `npm run watch-rounds` is the independent, read-only watcher: it holds no key, reads the chain through `WATCH_RPC_URL` and the published files through `WATCH_FILES_URL`, recomputes every round still on chain (the file's coin, kind, round id and epoch address against the round being checked, file hash against the on-chain commitment, samples, weights, leaves, exclusions, the chain of accruals, and the bucket a fee file shares out against `bucket_before` in the round's `RewardsEpochPosted` event; when that event cannot be read the round is listed as not checked, not passed) and exits 1 with one `ALERT` line per problem. A round on chain with no published file is a problem: that is what a round posted with a stolen key looks like. Run it at least hourly from somewhere the keeper is not.
- **One-snapshot vaults** (`loyalty_mode` 0): the bucket is shared pro rata by balance at one snapshot taken when the epoch is cut, as in version 1.
- **Loyalty-weighted vaults** (`loyalty_mode` 1): each sampling period is committed on chain as a hash of a secret seed, sampled 8 times at slots derived from that seed (one per eighth of the period), and revealed when it ends. A fee epoch's window is every sample of the revealed periods no earlier epoch used (at least `MIN_WINDOW_SAMPLES`). Weight = average balance over the window x 10000 + the smallest balance held through the lookback x the vault's boost. A wallet that buys before one sample is in one eighth of a period's samples and gets no boost.
- The seed of a period is `HMAC-SHA256(master secret, "bop-sample-seed" || vault || index)`. Nothing but the master secret (`SAMPLE_MASTER_SECRET`, or derived from the rewards key) is needed to reveal any period, so a restored database loses no period. A missed sample stays missed: the keeper never backfills a slot it did not see.
- A holder owed less than the minimum leaf gets no leaf yet (SOL: the rent-exempt minimum, 890,880 lamports; token quote: a tenth of the collect threshold). The amount is kept in `reward_accruals` and paid once it crosses the minimum. A holder with no weight forfeits an unpaid accrual, which is shared out again.
- When the payable total is above half the bucket, everyone is paid the same fraction and keeps the rest accrued.
- **Dev-token epochs** (F5): when a milestone with a dev share has fired, its tranche is handed out by the same weights, computed only from samples taken **before the milestone's window opened** (one-snapshot vaults: the last sample before it). Shares under 1/10000 of the tranche are dropped and their weight redistributed; the whole tranche is in the tree. Unclaimed tokens are burned when the epoch expires. A fired milestone with no sample from before its window is not posted: the keeper logs an ALERT and the tokens stay locked.
- An epoch is written to the database as `pending` before the transaction is sent and confirmed from the chain afterwards. A pending epoch that never landed is abandoned after 3 minutes.

### Published inputs: anyone can recompute an epoch

For every epoch the keeper stores, and serves from its HTTP port:

| Path | Content |
|---|---|
| `GET /epoch-files/<mint>/<asset>/<epoch id>.json` | the epoch file (`asset` 0 fee epoch, 1 dev-token epoch): canonical JSON with the vault's rule, the bucket or tranche, the sampling periods with their revealed seeds and commitments, the exclusion list, every sample used (slot, target slot, root, path), which samples form the window and the lookback, each wallet's `avg`, `floor` and `weight`, the accruals before the cut, the ordered leaves and the merkle root |
| `GET /samples/<mint>/<sample id>.bin` | one balance sample: 40-byte records (wallet, balance u64 LE) sorted by wallet |
| `GET /epoch-files/<mint>/index.json` | `{ cluster, notice, mint, files: [{ asset, epochId, commitment, path }] }`: every published epoch file of a coin, so a mirror can copy them without scanning the chain. Cached for 30 seconds, since it grows. |
| `GET /early/<mint>.json` | `{ cluster, notice, mint, commitment, file }`: the coin's early-window file, once the `early` task has written one (404 until then). `file` is the record itself; in canonical JSON it is the exact text `commitment` is the hash of. |

`cluster` is named from the node's genesis hash (`mainnet-beta`, `devnet`, `testnet`, anything else `local`) and `notice` is always "Not affiliated with pump.fun".

`keccak256` of the epoch file is the `commitment` stored in the epoch account on chain. `verifyEpochFile` in `@bop/sdk` recomputes sample roots, seeds, sample slots, weights, shares, leaves and the root from these files. What it cannot check is that a sample's balances are what the chain held at that slot: that needs an archive node.

## The pump.fun watch (version 3, P0.12b)

We cannot change pump.fun's programs and we do not get told when they change. The `upstream` task reads them instead: pump.fun's bonding curve program, PumpSwap and the fee program, their deploy slot and a sha256 of their executable bytes, pump.fun's `Global`, its fee config and PumpSwap's global config. `checkPumpCompat` in `@bop/sdk` does the reading against the vendored official IDLs (`packages/sdk/idl/pump/`, with the commit they came from in `SOURCE.json`); the on-chain Anchor IDL accounts are stale on both clusters and are never used. The task sends nothing and signs nothing.

It writes one row per program into `upstream_programs` and publishes two separate flags on `GET /healthz`:

| Flag | When | What it means |
|---|---|---|
| `upstreamChanged` | a program differs from the acknowledged build, an account pump.fun owns is longer than the vendored layout, or `checkPumpCompat` found a problem | look at pump.fun before trusting a quote. The keeper keeps cranking: every crank simulates first, so a real break shows up as a failed simulation. |
| `upstreamConfigChanged` | only the settings pump.fun can change without a deploy moved: the first-slot fee rate, the create flag, PumpSwap's disable flags, the fee config account | a note, nothing more. Those values are read fresh for every quote. |

Both are `null` until the first check has run. The full status (cluster, capabilities, problems, warnings, notes, per-program rows, the IDL commit) is in `/healthz` under `upstream`. When something changed, the log line also carries PumpSwap's error names from the vendored IDL, so a `custom program error: 0x…` from the creator-fee sweep (`transfer_creator_fees_to_pump_v2`, the CPI `collect_amm` makes) can be read without going to find the table.

A build nobody has acknowledged yet is **not** reported as changed: there is nothing it changed from. It says so instead ("has no acknowledged build on record"). Acknowledge one with the CLI, after the compatibility tests pass against the cluster:

```sh
(cd ../../packages/sdk && npm test)                 # the vendored IDLs and the layout (U1 to U3)
node ../../scripts/pump-compat/check-upstream.mjs   # what upstream changed, if anything
npm run ack-upstream -- --dry-run                   # what would be acknowledged
npm run ack-upstream                                # node dist/ack-upstream.js in production
```

`ack-upstream` copies every `last_*` value in `upstream_programs` into its `acked_*` column. It needs `DATABASE_URL` and nothing else: no keypair, no `RPC_URL`, no cluster. `--errors` prints PumpSwap's error table; `--help` explains itself.

The website reads the same two flags straight from the table (the keeper is not asked):

```sql
SELECT
  bool_or((acked_deploy_slot IS NOT NULL AND last_deploy_slot IS DISTINCT FROM acked_deploy_slot)
       OR (acked_data_hash   IS NOT NULL AND data_hash         IS DISTINCT FROM acked_data_hash))   AS upstream_changed,
  bool_or( acked_config_fingerprint IS NOT NULL
       AND config_fingerprint IS DISTINCT FROM acked_config_fingerprint)                            AS upstream_config_changed
FROM upstream_programs;
```

Two things worth knowing about the readings. On a local validator the fixtures are loaded at genesis, so every `last_deploy_slot` is 0 and the program hash is the only signal that tells two builds apart (measured on the local snapshot). And a value a tick could not read (a program that is missing, or not upgradeable) is stored as NULL, which keeps the value that was there: the table is the record of the last reading, not of the last tick.

## Fees still waiting at pump.fun (P0.7)

`coins.pending_creator_fee` is what pump.fun holds for a coin that the vault has not collected yet, in quote units: on the bonding curve, in the PumpSwap pool, in either of pump.fun's creator vaults, and what has reached the inbox but is not split yet. The `index` task reads it for up to `MAX_PENDING_FEE_COINS_PER_TICK` coins per tick (default 100), longest-unrefreshed first, so a long coin list costs the same per tick; the write moves `updated_at`, which makes that order a round robin. `0` turns the figure off.

It is a reading, not a promise: anyone can send the next `collect` or `collect_amm`, and the vault then splits what arrives by the coin's own rules. The figure keeps counting both creator vaults after pump.fun has redirected a coin's creator fees, because the drain calls still work.

## Trade rows: two more fees (P0.10)

Every `trades` row now also carries `fee_block0` (pump.fun's first-slot fee, a part of `fee_protocol`) and `fee_buyback` (the slice pump.fun buys and burns with later). Both are copied from pump.fun's own event, like the other fee columns; nothing is computed from a fee schedule, and `fee_block0` and `fee_buyback` are **not** added together with `fee_protocol`, because upstream does not say whether the buyback slice sits inside it. Rows pump.fun's boost vault made (`side = 'boost'`) also get a real price now, from the reserves in the event.

Rows indexed before this version keep `0` in the two columns and, for boost rows, a price of `0`. To read them again, delete that coin's cursor and let the indexer walk the venue once more; it is idempotent on `(signature, event_index)`, so nothing is duplicated:

```sql
DELETE FROM trade_cursors WHERE mint = '<mint>' AND venue = 'pool';
```

## Milestones

- While the reading (price x 1,000,000,000 coins, read off chain) is below the next threshold the keeper sends nothing.
- At or above it, the first `observe_market` arms the confirmation window. While the window is open the keeper sends a reading after a random delay of `OBSERVE_MIN_DELAY_SECS` to `OBSERVE_MAX_DELAY_SECS` (40 to 80 s), and at once when its own reading is below the threshold. `observe_market` is always alone in its transaction.
- A window that is disarmed (too many intervals below the threshold, too few watched, or not confirmed in time) is logged; the keeper arms it again when the conditions hold.
- A dev-token milestone is armed only after graduation, on the pool, once a sampling period has been revealed.
- When the program marks the window confirmed the keeper sends `fire_milestone`.

Not built: priority-fee escalation when a reading does not land, the "no reading landed for a whole interval" alert, and the flag that holds a dev-token epoch back for a person to look. The program's own limits (one milestone per window, 25% per milestone, 24 h delay, guardian veto) are the protection.

## The coin scanner (off by default)

Design and what waits on the owner: `docs/SCANNER.md`. Status: built and tested on this machine with a fake node and a throwaway PostgreSQL. It has never read a public cluster, and nothing of it is deployed or switched on.

A second indexer beside the keeper's own tasks. It reads pump.fun's programs (the curve program and PumpSwap), so it sees every pump.fun coin whether or not it was launched here, and it writes the tables of `0006_scanner.sql`, `0007_scanner_labels.sql` and `0008_scanner_signals.sql` and, for the SOL/USD price, of `0009_scanner_prices.sql`. It prints facts with the slot they were read at: no score, no verdict, no advice.

It is **off unless `SCANNER_ENABLED=true`**. With it off, nothing of it runs, reads or writes, and `/healthz` says `"scanner":null`.

**No key.** The scanner is handed a read-only connection, a source and SQL of its own. It is never given `KEEPER_KEYPAIR`, `REWARDS_KEYPAIR` or the keeper's transaction sender, and its files (`src/scanner/`, `src/repo-scan.ts`) hold no keypair type and no call that signs, simulates or sends (a test reads the files for it). It can run as a service of its own that reads no key at all: `npx tsx src/scanner/main.ts`, or `node dist/scanner/main.js` after a build, with `RPC_URL` (or `SCANNER_RPC_URL`), `DATABASE_URL` and the `SCANNER_*` settings.

**Its failures stay inside it.** Inside the keeper it runs in a loop of its own with a database pool of its own (3 connections), so a slow or failing pass never holds up a crank. A failed pass is a log line and `"failing":true` under `scanner.tasks` on `/healthz`; it never changes the status code or `attention`. If it cannot be set up at start (the guard below, the database), the keeper logs why and runs without it. The same holds for a `SCANNER_*` value that is out of range or misspelt, with the scanner asked for or not: the keeper starts, logs `a scanner setting is wrong: the scanner stays off`, and runs its own tasks. (The scanner as a service of its own does stop on such a value: it has nothing else to run.) A dry run (`DRY_RUN=true`) writes nothing, so the scanner stays off in one.

**Its node.** The scanner asks for a full block per slot, several at once, and for every token account of a few coins every half minute. Inside the keeper it has a connection object of its own, but on the keeper's `RPC_URL` it still shares that plan's rate limit with the cranks, and the one Node thread parses its blocks: when the provider answers 429 to the scanner, the keeper's own reads on that plan are limited too. How large the effect is has not been measured. So on a public cluster run the scanner as the service of its own (`src/scanner/main.ts`) with an RPC key of its own; inside the keeper, at the least give it `SCANNER_RPC_URL`, a node of its own. That node passes the same guard as `RPC_URL` and must be the same cluster as the keeper's, or the scanner stays off. No requests-per-second cap is built. On a local validator none of this matters.

**Mainnet.** `src/scanner/guards.ts`: on mainnet-beta it does not start without `EXPECTED_CLUSTER=mainnet-beta`, `KEEPER_MAINNET_APPROVED` set to the keeper's own approval phrase, and an https `RPC_URL` (`SCANNER_RPC_URL` when that is the node it reads). A node that does not say which cluster it is reads as a refusal. Inside the keeper the keeper's own guard has already passed by then; the service of its own makes the same check itself.

Seven tasks:

| Task | Every | What it does |
|---|---|---|
| `scan` | `SCANNER_INTERVAL_SECS` (2) | asks the source for the slots after the cursor and stores each one in its own database transaction |
| `scanHolders` | `SCANNER_HOLDERS_INTERVAL_SECS` (30) | a holders snapshot for up to `SCANNER_HOLDERS_MAX_COINS_PER_TICK` (5) coins that traded since their last one: coins with no snapshot first, then the oldest snapshot |
| `scanIdentity` | `SCANNER_IDENTITY_INTERVAL_SECS` (300) | off unless switched on (below): asks a provider's identity lookup about up to `SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK` (10) wallets the scanner already holds, and stores a label for each one the provider lists as a "Key Opinion Leader" |
| `scanFunders` | `SCANNER_FUNDERS_INTERVAL_SECS` (300) | off unless switched on (below): asks the same provider's funding lookup who sent up to `SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK` (10) early buyers, creators and labelled wallets their first SOL, and stores one `scan_funders` row per wallet |
| `scanValues` | `SCANNER_VALUES_INTERVAL_SECS` (300) | off unless switched on (below): asks the same provider's balances lookup what it values the holdings of up to `SCANNER_VALUES_MAX_REQUESTS_PER_TICK` (10) holders at, and stores one figure per wallet in `scan_wallet_values` |
| `scanPrice` | `SCANNER_PRICE_INTERVAL_SECS` (60) | off unless switched on (below): reads Pyth's SOL/USD price from its two price feed accounts in one call through the scanner's own node, and stores the newest valid read in `scan_quote_prices` when it is newer than the stored one. No key |
| `scanPrune` | `SCANNER_PRUNE_INTERVAL_SECS` (60) | deletes up to `SCANNER_PRUNE_BATCH` (20000) `scan_trades` rows older than `SCANNER_TRADE_DAYS` (7), oldest first. `scan_wallets` is never touched |

**The source** (`src/scanner/source.ts`). A source hands over fetched transactions with their signatures, one slot at a time in chain order, and says the last slot it fully delivered. One is built, the block follower, on `getSlot`, `getBlocks` and `getBlock` only (full transactions, `maxSupportedTransactionVersion` from the SDK). It keeps the transactions that name a pump.fun program, among their own keys or the ones a lookup table loads, and drops failed ones (a failed transaction emitted nothing). A streaming source would be a second class behind the same interface; none is built.

It skips nothing it could not read:

- A slot `getBlocks` does not list was skipped by the cluster. Nothing is asked for it.
- A listed block the node does not hand over (no answer, or an error) stops the pass there. The cursor stays, and the next pass asks again.
- Every block names its parent, and every slot the cursor holds is a slot with a block, so the next block's parent must be the last slot delivered. A parent above it means the node left a block out of its list (a node that lags, or one that no longer has that stretch of the ledger): `gap`. A parent below it means the block read at the last slot is not on this chain (the cluster dropped it, which can happen at `confirmed`, or the ledger was reset): `fork`, an `ALERT` at once. Nothing is repaired: the rows of the dropped block are still stored, and the scanner waits for the operator.
- A newest slot below the cursor (a local validator started on a fresh ledger, or a node far behind) stops the pass before anything is asked for: `tip_below_cursor`. What this cannot see is a reset ledger that has already grown past the cursor.
- A transaction that names a pump.fun program and comes without its metadata, or without its list of inner instructions (the events are inner instructions), cannot be told from one with no event. The pass stops at its block (`no_metadata`) and asks again.
- **An event that does not decode holds the slot** (`undecoded`). A creation, a completion, a move to a pool, a pool creation or a trade whose body matches neither the vendored layout nor the older decoder would otherwise be lost for good, because a slot at or below the cursor is never read again. Nothing of that slot is stored, the cursor stays, the log says `ALERT: a pump.fun event did not decode` with the signature and the event's name, and `/healthz` carries `undecodedSlot`. It lasts until a build that reads the event is deployed (an SDK update). The cost is that everything after that slot waits too.
- After 10 passes stopped at one and the same slot the log line becomes an `ALERT`. A node that refuses a block as newer than this build reads is an `ALERT` at once.

A pass reads at most `SCANNER_MAX_BLOCKS_PER_TICK` (60) blocks, `SCANNER_BLOCK_CONCURRENCY` (4) at a time, and runs for at most `TASK_BUDGET_SECS`. One block is always read, so a pass makes progress. A scanner with no `scan_cursors` row writes the newest slot as its cursor and reads nothing older: coins created before it started have no creation row. To start over at the newest slot after a long stop, delete the `blocks` row of `scan_cursors` (the slots in between are then never read). That is also the way out of a `fork` or `tip_below_cursor` stop once the operator has looked at it.

**What one slot writes** (`src/scanner/ingest.ts`, one database transaction, the cursor move included):

- `parsePumpTransaction` of `@bop/sdk` on every transaction.
- A creation inserts a `scan_coins` row. A coin that has a row is never written over, whatever a later event says. A NUL character is taken out of name, symbol and link (PostgreSQL refuses one); nothing else of the text is changed, and it is only ever a query parameter.
- A completion sets `complete_slot`; a move to a pool, or the creation of the coin's own pump.fun pool, sets `pool`. The first one read stays.
- A pool trade carries no mint. Its coin is found through `scan_coins.pool` (remembered in memory once read, and a move in the same slot counts). **A pool with no coin row is skipped and counted (`poolTradesWithoutCoin` on `/healthz`), never guessed at.**
- **A curve trade of a coin with no creation row is not stored either** (the coin was created before the scanner started). It is counted as `curveTradesWithoutCoin`. Nothing could list such a row, `scan_wallets` is never pruned, and its totals would miss every buy before the start while reading as "since creation".
- Trades go in with `ON CONFLICT DO NOTHING ... RETURNING`, and `scan_wallets` is added to **only from the rows that were actually inserted** (`applyTradesToWallets` of the SDK, in chain order). A stored first buy is kept unless a new one is earlier: in a strictly lower slot, or in the same slot at a lower position in the block when both positions are on file.
- **Where a transaction sat and who paid for it** (migration `0008`). The block follower counts every transaction of a block, votes and failed ones included, before it drops the ones that do not name pump.fun; that count is `tx_index`. Each trade row carries it and `fee_payer` (the transaction's first account). A creation stores `creator_sender` (the wallet that sent it, which can differ from `creator`) and `created_tx_index`. A wallet's row keeps, of its first buy: the position, the fee payer, the coins bought in that transaction, and `first_buy_tip`, the lamports that transaction moved to one of the eight tip accounts Jito's documentation lists (`tipPaid` of the SDK, measured from the balances before and after; 0 means it moved none). It also keeps the slots of the wallet's first and newest sale. **NULL in any of these means not measured** (a row from before `0008`, or a node that gave no position or no balances), never zero. Nothing backfills rows stored before `0008`.
- A slot at or below the source's own cursor is not applied at all, so reading a block twice changes nothing, also after its trade rows were pruned.
- A slot another source has already read only moves this source's cursor. `scan_cursors` keeps, per source, the slot it started after (`start_slot`) and its cursor; every slot in between was stored whole. While a slot's `scan_trades` rows are there their primary key says the same thing; after `scanPrune` deleted them only this range does, and without it a second source (a stream, a backfill) would add those trades to `scan_wallets` a second time. A slot no source has read (below every start, or above every cursor) is stored by whichever source hands it over first. Not covered: a cursor row moved back or deleted by hand over slots older than `SCANNER_TRADE_DAYS`. Those slots would be counted twice.
- A slot with no pump.fun transaction writes nothing of its own; the cursor passes a run of them in one statement.

Two things to know about the rows:

- **Reserves.** A creation writes the curve's two virtual reserves and its real coin reserve. A curve trade then overwrites the two virtual ones and sets the real ones to NULL: the SDK's trade row carries the virtual reserves only.
- **`token_program` is empty text** when the creation event carried the zero key. The holders task then reads the mint account's owner from the node, and refuses a mint that is not owned by one of the two token programs.

**Holders snapshots** (`src/scanner/holders.ts`): every token account of the mint on the coin's own token program (`fetchTokenAccounts` of `snapshot.ts`, which now takes the program and still asks Token-2022 when none is named), then `scanExcludedOwners` and `holdersTop` of the SDK, and one overwritten `scan_holders` row with the slot it was read at. Coins with no snapshot are read first, then the coin whose snapshot is oldest, so a coin that trades on every pass goes to the back once it was measured and cannot keep a quiet coin from ever being read. With more coins due than `SCANNER_HOLDERS_MAX_COINS_PER_TICK` per pass can serve, snapshots still fall behind; the slot on each row says how far. A coin whose read failed waits ten minutes.

A snapshot also writes `scan_holders.labelled`: the balance of every wallet with a live `wallet_labels` row that held more than zero in the same read, at any rank, largest first, at most 500 (`labelledHolders` of the SDK). "Live" means live when the snapshot was taken: a label added later (an import, a lookup's answer) enters a coin's `labelled` only with that coin's next snapshot, which is taken after its next trade. Until then a coin view finds a later label only among the snapshot's 100 largest, and says so. The live label addresses are read once per pass, and only when a coin is due. The bonding curve, the pool and burn addresses are left out as they are from `top`. Whales are not stored on the snapshot. The owner's rule of 2026-12-08: a whale is a wallet whose whole holdings the provider values at more than 10,000 US dollars (`WHALE_MIN_USD` and `whaleReading` of the SDK, read from `scan_wallet_values`; "Wallet value lookups" below). The rule it replaced, a share of the coin's supply, is gone from the SDK and from this service.

A snapshot also writes `scan_holders.early` (migration `0008`): the balance, from the same read, of every wallet whose first buy of the coin was in its first 10 slots (`SCAN_EARLY_SLOTS`), of the coin's creator and of the wallet that sent its creation, each only when it held more than zero, at any rank, at most 500 (`SCAN_EARLY_MAX`; `early_capped` says when the list was cut, and a sum over it is then a floor). The wallets come from one query (`earlyWallets`), with no further call to the node. `early` is NULL, not an empty list, until one source has read the coin's first 10 slots whole (it started below the creation slot and its cursor is at or past creation slot + 9): a short list would understate what those wallets hold. A coin measured before that is due once more as soon as it holds, whether or not it traded again (`holdersDue`), and that snapshot stores the list. A snapshot from before migration 0008 is taken once more the same way, when the coin's creation is on file and its first slots were read. `taken_at` is the time the pass read the label set, just before its first read of the node, for every snapshot of the pass: a label added while the pass runs is then always newer than the snapshots it is not in.

**`/healthz`** carries `scanner`: the source, the cursor slot, the newest slot and how far behind the cursor was at the last pass, why the last pass stopped (`cap`, `budget`, `missing_block`, `gap`, `fork`, `tip_below_cursor`, `no_metadata`, `undecoded`), `stalledPasses`, `undecodedSlot` (the slot it is held at by an event it does not decode, or null), running totals (with `identityRequests`, `identityLabels`, `fundersRequests`, `fundersStored`, `valuesRequests`, `valuesStored`, `priceReads`, `priceSaved` and `priceRefused`), `cluster` (the network it reads), `identity`, `funders` and `values` (each `on`, and `paused` with a fixed word or null), `price` (`on`, `publishedAt`, `missedPasses` and the fixed words of the last pass's refusals; "The SOL/USD price" below), and the seven tasks with a fixed error word and never an error's text.

Two scanners on one database do not change a figure (the cursor row is locked while a slot is written); the second one only costs RPC calls.

### The scanner's network

The service of its own (`src/scanner/main.ts`) reads the node at `SCANNER_RPC_URL` (or `RPC_URL`), and that may be another network than the keeper and the site use. It takes the network from the node's genesis hash (`scannerVerdict` and `scanClusterOf` in `src/scanner/guards.ts`; a local or private ledger is `localnet`, and a node that does not say which cluster it is was refused before this) and writes it on every cursor row it makes: `scan_cursors.cluster`, one of `mainnet-beta`, `devnet`, `testnet`, `localnet`. The site reads the scanner's network from that column and from nowhere else.

One database holds one network. Before it reads anything, the scanner looks at every `scan_cursors` row (`claimCluster`) and reads and writes nothing when:

- a row names another network, or
- a row has no network (it was written before migration `0007`).

The check runs again where it matters: a first cursor row is written under a lock and only while no row says another network or none, and a scanner whose own cursor row turns out to belong to another network stops there. So two scanners of two networks started at once beside empty tables cannot both go on. Not covered: scan tables with coin rows and no cursor row at all (someone deleted every cursor row by hand); the scanner takes such a database as empty. Inside the keeper a refusal is a log line and the keeper runs without the scanner; the service of its own exits.

The way out is the operator's, and it is by hand: a database for each network, or empty the scan tables (`scan_trades`, `scan_wallets`, `scan_holders`, `scan_coins`, `scan_cursors`) before pointing the scanner at another network. For rows written before `0007` on a network the operator is sure of, set `cluster` on them by hand. Nothing in this repository does either.

The mainnet guard above is unchanged: a mainnet node is still refused without `EXPECTED_CLUSTER=mainnet-beta` and the approval phrase.

### Identity lookups (off by default)

Design: `docs/SCANNER.md` section 8. Code: `src/scanner/identity.ts`. **No request to the provider has ever been made from this repository**: the tests hand the task a fake fetch built from the examples on the provider's pages.

The `scanIdentity` task asks the Helius Wallet API's identity lookup (beta; `GET /v1/wallet/{wallet}/identity` on `api.helius.xyz`) about one wallet per request. An answer whose `category` or one of whose `tags` is exactly `Key Opinion Leader` becomes a `wallet_labels` row: kind `kol`, source kind `provider`, added by `helius-identity`, display name the provider's `name`, source link the provider's public page about the lookup.

- **On only when** `SCANNER_IDENTITY_ENABLED=true`, `HELIUS_API_KEY` is set, and the scanner reads mainnet-beta. Anything else: the task does nothing and `/healthz` says `"identity":{"on":false,...}`.
- **Which wallets.** Only ones already in the scan tables: the 100 largest holders (`scan_holders.top`) and the 100 largest buyers (`scan_wallets` by `bought`) of the `SCANNER_IDENTITY_MAX_COINS_PER_TICK` (20) coins with the newest holders snapshot. Ahead of those in every pass: each wallet with a live label this lookup wrote whose last check is older than the recheck period, wherever it ranks today, so a label the provider dropped is retired even when its wallet has left every list. No other address is ever sent. A wallet a person labelled as a KOL, or whose lookup label a person removed, is never asked about: the answer could not be written.
- **Coverage.** At the defaults a pass looks through up to about 4,000 wallets and asks about 10, and the 20 newest snapshots change between passes. Most wallets of most coin views are never asked about. Raising the two caps raises the cost with them.
- **How often.** A wallet is asked about at most once in `IDENTITY_RECHECK_DAYS` (30); `scan_identity_checks` holds the address, the time and yes or no. A pass makes at most `SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK` (10) requests, failed ones included, and stops at the task's time budget. At the defaults that is at most 2,880 requests a day. The provider charges credits for each request: read its pricing page for the figure before switching this on (not checked here, and nothing in this repository prices it).
- **The key.** Read in one place (`identityKeyOf` in `src/config.ts`), held in an object that prints as `[set]`, and put into the `X-Api-Key` request header only. It is never in an address, a log line, an error or a row. The host is fixed in code and a redirect is an error.
- **Answers.** 200 with exactly the documented fields: stored. 200 with any other shape, or one that repeats the key it was sent anywhere in it: an error, nothing stored, the task pauses an hour. 404: the provider has no entry, stored as `found = false`; the body of a 404 is never read, so if the provider ever moved the lookup and answered 404 for everything, rechecked labels would be retired and wallets marked unfound for the recheck period (retired labels come back with the next answer that lists them). An answer the database does not take: nothing stored, five minutes. 401 or 403: the task pauses six hours and logs the status. 429: fifteen minutes. Anything else (400 and 500 included), or no answer: five minutes. The wallet whose request failed is not asked about again for a day.
- **A person's row wins.** A label a person added (`npm run labels`) is never written over, and a label a person removed is never put back. When a later answer no longer lists a wallet as a "Key Opinion Leader", the provider's own row is marked removed with the reason `the provider no longer lists it` (or `the provider's name for it does not pass the label rules`, when the answer still lists the wallet under a name that may not be printed; `found` is then true); only a row removed for one of these two reasons can come back by a later answer, and `npm run labels -- remove` refuses both as its `--why`, so a person's removal is never taken for one.
- **`identityLabels`** in `/healthz` counts labels written, brought back or renamed. A recheck that finds the same name counts as nothing.
- **A malformed `HELIUS_API_KEY`** is refused at start only when one of `SCANNER_IDENTITY_ENABLED`, `SCANNER_FUNDERS_ENABLED` and `SCANNER_VALUES_ENABLED` is `true`. With all three lookups off the key is neither checked nor held, so it cannot stop the block scanning.
- The provider bills each request and says the lookup needs a paid plan; see its pages. Nothing here is priced.
- Not used: the batch lookup. The provider's pages do not say what an address with no entry looks like in a batch answer, so the task could not tell "no entry" from a fault.

### Funding lookups and wallet value lookups (off by default)

Design: `docs/SCANNER.md` section 9. Code: `src/scanner/funders.ts`, `src/scanner/values.ts`, and the pass they share, `src/scanner/lookup.ts`. **No request to the provider has ever been made from this repository**: the tests (`test/scanner-lookups.test.ts`) hand the tasks a fake fetch built from the examples on the provider's pages, so both parsers are checked against the documentation only, never against a real answer.

Both are lookups of the same provider and the same Wallet API as the identity lookup (beta), on the same fixed host `api.helius.xyz`, with the same key in the same `X-Api-Key` header. Neither file makes a request itself: both call `providerGet` of `src/scanner/identity.ts`, which stays the one file that names the host and takes the key's text out of its holder. The provider's RPC-host methods (`getTransfersByAddress` and the like) are not used: their key travels in the address.

Each has its own switch, and each is **on only when** its switch is `true`, `HELIUS_API_KEY` is set, and the scanner reads mainnet-beta. One switch never turns another lookup on. `/healthz` says `"funders":{"on":...,"paused":...}` and `"values":{...}`.

**`scanFunders`: who sent a wallet its first SOL** (`GET /v1/wallet/{wallet}/funded-by`, switch `SCANNER_FUNDERS_ENABLED`).

- **Which wallets.** For the `SCANNER_FUNDERS_MAX_COINS_PER_TICK` (20) coins with the newest holders snapshot: the wallets whose first buy of the coin was in its first 10 slots, the coin's creator, the wallet that sent its creation, and the wallets with a live `kol` label that bought the coin or are among the snapshot's labelled holders. No other address is ever sent.
- **What is stored.** One `scan_funders` row per wallet: the sender's address, the provider's own name and type for that sender when it has them, and the slot and signature of that transfer. The amount and the time of the transfer are in the answer and are not kept.
- **A 404 is `found = false`, and it means "the provider has no funding record for this address"**, never "never funded": the provider's page says its records cover wallets created after the feature was deployed, and gives no date. The body of a 404 is not read.
- **How often.** A wallet with a record on file is never asked about again (the provider's page says a funding source never changes), and a later "no record" never replaces a record. A wallet with no record is asked about again after `FUNDER_RECHECK_DAYS` (30).
- **A name that may not be printed.** The funder's name and type are a stranger's text that the site prints, so each must pass the rules every display name passes. When one does not, the row is stored **without that text and with `funder_words_held = true`**, and a log line says which rule failed (never the text). The funder still counts as one the provider names, so it is never listed among the unnamed ones, and the wallet has its row, so it is never asked about again.
- **What the answer is not.** It is the direct sender of the first incoming SOL transfer only: one transfer, which can be a small one from a stranger. It says nothing of who controls either wallet. A funder the provider names (an exchange) funds a great many unrelated wallets.

**`scanValues`: what the provider values a wallet's holdings at** (`GET /v1/wallet/{wallet}/balances`, switch `SCANNER_VALUES_ENABLED`). This is the figure the whale rule reads.

- **Which wallets.** The 100 largest holders (`scan_holders.top`) and the labelled holders (`scan_holders.labelled`) of the `SCANNER_VALUES_MAX_COINS_PER_TICK` (20) coins with the newest holders snapshot. A wallet is asked about at most once in `VALUE_RECHECK_HOURS` (24).
- **What is stored.** One `scan_wallet_values` row per wallet: `total_usd` and `complete`, with the time of the reading. No mint, no amount and no name of a holding is kept.
- **The provider documents no total for a whole wallet.** Its `totalUsdValue` is one page's, by its own words, and its page says to add up each holding's `usdValue`. So the task reads **page 1 only**, with the lookup's defaults and no query at all (up to 100 holdings, SOL among them, the valued ones first and largest first), and `walletValue` of the SDK adds them up. `complete = true`: every holding the provider values is in the sum. `complete = false`: page 1 says more follow and ends in a valued holding, so the sum is a floor. Further pages are not read: the pages do not say whether SOL is listed again on them.
- **How a row reads** (`whaleReading`): a figure above 10,000 US dollars is a whale, whole or floor. A whole figure at or under it is not. **A floor at or under it is "not measured"**, as is a wallet with no row. Such a floor never resolves (no further page is read), so the wallet is asked again every `VALUE_RECHECK_HOURS` for as long as it is among the wallets asked about: one request a day for an answer that stays "not measured". The stored figure is rounded to the cent and never across the line.
- **It is the provider's valuation, not a market figure.** Its page says it values only the 10,000 largest tokens by market value, from hourly estimates. A holding it does not value adds nothing, so a wallet rich in such tokens reads as worth little. The site must say "valued by the provider at".
- **A 404 is not a documented answer of this lookup.** It stores nothing and rests the task an hour, like any answer of an undocumented shape. `scan_wallet_values.found = false` therefore has no writer today: every row this task writes has `found = true`. If the provider turned out to answer 404 for an empty wallet, the task would stall on it with an `ALERT` and nothing would be stored wrongly.
- An answer is read up to 1,048,576 characters (a page of 100 holdings with names and picture links is tens of thousands); a longer one is refused whole.

**Both.** The answers follow the identity lookup's rules: 200 with exactly the documented fields is stored; 200 with any other shape, or one that repeats the key anywhere in it, stores nothing and rests that task an hour with an `ALERT`; 401 or 403 rests it six hours; 429 fifteen minutes; anything else, no answer, or an answer the database does not take, five minutes. The wallet whose request failed is not asked about again for a day. Each lookup rests on its own: a plan that refuses one does not stop the others. No text of an answer is ever logged.

**Request ceilings, by arithmetic** (counted from the settings, not measured; nothing has ever been sent):

- A pass every 300 s is 86,400 / 300 = 288 passes a day. At 10 requests a pass that is **at most 2,880 requests a day for each of the two lookups**, failed ones included, on top of the identity lookup's 2,880.
- The provider's pages, read on 2026-12-08, gave 100 credits for one funding request and 100 credits for one page of balances. At that figure the ceiling is 288,000 credits a day for each lookup. **Read the provider's pricing page before switching either on: the figure is its to change, the pages say the funding lookup is refused on the free plan, and nothing here is priced.**
- The funding lookup asks about a wallet with a record once, ever, so its use falls off as wallets repeat; the ceiling is reached only while new early buyers keep arriving. The wallet value lookup asks again every 24 hours, so it can sit at its ceiling for good: one coin's 100 largest holders are 100 requests, which is 10 passes, 50 minutes at the defaults.
- Coverage is thin at the defaults, as for the identity lookup: most holders of most coins are never looked up, and the site prints those as "Not measured yet". Raising a cap raises the cost with it.

### The SOL/USD price (off by default)

Code: `src/scanner/price.ts`, with `decodePriceUpdate` of `@bop/sdk` (`packages/sdk/src/pyth.ts`), and migration `0009_scanner_prices.sql` (the owner's decision of 2026-12-09). **It has never read a public cluster**: the tests hand the task two real reads of the two accounts, kept as a fixture (`packages/sdk/test/fixtures/pyth-sol-usd.json`), through a fake node.

The site prints a SOL coin's market cap in US dollars only from a price the scanner stored. The `scanPrice` task reads Pyth's SOL/USD price from the raw bytes of Pyth's two sponsored SOL/USD price feed accounts (`PYTH_SOL_USD_ACCOUNTS` of the SDK: the account of Pyth's receiver program and the one of its "Core Compatible" receiver), both in one `getMultipleAccounts` call at `confirmed`, through the scanner's own node. No other service is asked and no key is used.

- **On only when** `SCANNER_PRICE_ENABLED=true` and the scanner reads mainnet-beta: SOL on another network has no US dollar price. Anything else: the task reads nothing and `/healthz` says `"price":{"on":false,...}`. The switch set on another network is a warning in the log at start.
- **What is taken.** An account's bytes are taken only when `decodePriceUpdate` passes them: the owner is the expected receiver, the account is 134 bytes, it starts with the PriceUpdateV2 discriminator, its verification is Full, its feed id is SOL/USD's, the price is above 0, and the confidence interval is at most 2% of the price. The task refuses one thing more, `publish-time`: a publish time not above 0, or more than 60 seconds ahead of the scanner's clock (such a row would read as fresh and hold the table, since only a newer publish time replaces it). An account the node does not have is `missing`. Every refusal is a fixed word.
- **What is stored.** Of the reads taken, the one with the newest publish time (on a tie, the receiver's account), in the one `scan_quote_prices` row of the wrapped SOL mint, and only when it is newer than that row: a read as old as the row, or older, writes nothing. Every figure is the integer Pyth stores (price and confidence in units of 10^expo US dollars), never a float. The row also keeps the slot Pyth posted the update in, the slot of the node's answer, the time of the read, the account, the feed id and the network.
- **What the site does with it.** It prints US dollars only from a mainnet-beta row whose publish time is at most 300 seconds (`PYTH_PRICE_MAX_AGE_SECS`) before its own read, and figures stay in SOL otherwise. So when reads stop, the site goes back to SOL by itself within five minutes.
- **When no price comes.** A pass that ends with no price the site could print (every account refused or missing, or the newest read older than 300 seconds) is a warning at once and an `ALERT` every 10 passes in a row; the next good pass logs `the SOL/USD price is back`. `/healthz` carries `"price":{"on":...,"publishedAt":...,"missedPasses":...,"refused":[...]}` (fixed words, no address) and the totals `priceReads` (calls in passes that completed), `priceSaved` (rows written) and `priceRefused` (accounts refused or missing). A pass whose node read or database write fails is not one of these: like every scanner task it is a `scanner task failed` line and `"failing":true` under `scanner.tasks.scanPrice`, and it counts in none of the totals.
- **Its cost, by arithmetic** (counted from the settings, not measured): **one call a pass for both accounts**. A pass every `SCANNER_PRICE_INTERVAL_SECS` (60 by default; 10 to 3,600 allowed) is 86,400 / 60 = **1,440 calls a day**; 8,640 at 10 s, 24 at 3,600 s. Each answer is two accounts of 134 bytes. The call goes to the scanner's node and counts against its plan like any other call; what a call costs is on the provider's own pages. Nothing here is priced.

### The labels tool: `npm run labels`

`src/labels.ts`. It reads a file the owner supplies and `DATABASE_URL`; it fetches nothing and reads no node and no key.

```
DATABASE_URL=... npm run labels -- import <file.csv|file.json> --by <who> [--dry-run] [--restore]
DATABASE_URL=... npm run labels -- remove <address> <kind> --why "<reason>"
DATABASE_URL=... npm run labels -- list [--all]
```

- A row is `address`, `kind` (`kol` or `trader`), `display_name`, `source_url` (https) and `source_kind` (`self`: the person published the address themselves; `list`: a third party's public list). A CSV file starts with that header line; a JSON file is an array of objects with those keys. `provider` is not accepted from a file.
- Every row is checked first (`labelRowProblems` of the SDK: a real address, a known kind, a one-line name, an https link). One bad row and nothing is written; each problem is printed with its row number.
- `--by` is who is adding the rows, stored as `added_by`. `--dry-run` prints what would be written.
- A label that was removed stays removed: the import skips it and says so. `--restore` is for the case where putting it back is meant.
- `remove` keeps the row and records when and why, so the site stops printing it and a later import or lookup does not bring it back. `list` prints the live rows; `--all` the removed ones too.

### A mainnet scanner service on Render: what the owner types

Not deployed, and nothing here creates a service. These are the names only; every value is the owner's to type into the service's settings, and none belongs in a file of this repository. Start command: `node dist/scanner/main.js`.

| Name | What it is |
|---|---|
| `SCANNER_ENABLED` | the switch |
| `SCANNER_RPC_URL` | the mainnet node (https). It carries the provider's key, so it is a secret |
| `DATABASE_URL`, `DATABASE_SSL` | the database, with `0006`, `0007` and `0008` applied (and `0009` for the SOL/USD price), holding no other network's scan rows |
| `EXPECTED_CLUSTER` | the network the owner means the service to read |
| `KEEPER_MAINNET_APPROVED` | the approval phrase of `src/scanner/guards.ts`, typed by the owner |
| `SCANNER_IDENTITY_ENABLED`, `HELIUS_API_KEY` | only for the identity lookups; the second is a secret |
| `SCANNER_FUNDERS_ENABLED`, `SCANNER_VALUES_ENABLED` | only for the funding and the wallet value lookups; each needs `HELIUS_API_KEY` too |
| `SCANNER_PRICE_ENABLED` | only for the SOL/USD price; it needs no key |
| optional | `IDENTITY_RECHECK_DAYS`, `SCANNER_IDENTITY_INTERVAL_SECS`, `SCANNER_IDENTITY_MAX_REQUESTS_PER_TICK`, `SCANNER_IDENTITY_MAX_COINS_PER_TICK`, `FUNDER_RECHECK_DAYS`, `SCANNER_FUNDERS_INTERVAL_SECS`, `SCANNER_FUNDERS_MAX_REQUESTS_PER_TICK`, `SCANNER_FUNDERS_MAX_COINS_PER_TICK`, `VALUE_RECHECK_HOURS`, `SCANNER_VALUES_INTERVAL_SECS`, `SCANNER_VALUES_MAX_REQUESTS_PER_TICK`, `SCANNER_VALUES_MAX_COINS_PER_TICK`, `SCANNER_PRICE_INTERVAL_SECS`, and the other `SCANNER_*` settings of `.env.example` |

It needs no `KEEPER_KEYPAIR`, no `REWARDS_KEYPAIR` and no program id of ours.

### How many RPC calls the block follower makes in a day on mainnet

Counted from the code and the cluster's slot time, not measured: the scanner has never read mainnet. What a call costs is on the provider's own pages.

- A slot takes about 400 ms, so a day has about 216,000 slots (86,400 s / 0.4 s).
- **`getBlock`: one per slot that has a block**, so at most about 216,000 a day; skipped slots need none. Each answer is a full block with every transaction, which is the heavy part.
- **`getSlot` and `getBlocks`: one each per pass.** A pass starts every `SCANNER_INTERVAL_SECS` (2 s), so at most 43,200 of each a day (fewer when passes run long).
- Together the follower makes at most about 302,400 calls a day while it keeps up. After a stop it reads the same blocks later, not more of them; a block the node did not hand over is asked for again on the next pass.
- **Holders snapshots, apart from the follower:** up to `SCANNER_HOLDERS_MAX_COINS_PER_TICK` (5) coins every `SCANNER_HOLDERS_INTERVAL_SECS` (30 s) is at most 14,400 snapshots a day. Each is one `getProgramAccounts` (every token account of the mint) and one `getTokenSupply`, plus one `getAccountInfo` when the creation event did not name the token program: at most 28,800 to 43,200 calls a day.
- **The SOL/USD price, apart from the follower** (off by default): one `getMultipleAccounts` call for its two accounts every `SCANNER_PRICE_INTERVAL_SECS` (60 s), so 1,440 calls a day at the default, 8,640 at the floor of 10 s and 24 at 3,600 s.
- The identity, funding and wallet value lookups are not RPC calls: at most 2,880 requests a day each at the defaults (8,640 with all three on), to the provider's Wallet API.

Not built, and not measured: a streaming source, a backfill of coins created before the start, any figure on mainnet (block size, calls per day, how far behind a pass falls, the size of the tables), and the end-to-end run on a local validator with pump.fun's programs (`scripts/test-keeper.sh` does not start the scanner).

## Run

```sh
(cd ../../packages/sdk && npm ci && npm run build)
(cd ../../packages/db && npm ci && DATABASE_URL=... npm run migrate)
npm ci && npm run build
npm start                    # node dist/main.js
```

Configuration is in `.env.example` (version 3 adds `EARLY_INTERVAL_SECS` 30, `HOLDERS_INTERVAL_SECS` 120 and `STALL_INTERVAL_SECS` 3600). `DRY_RUN=true` simulates every transaction, sends nothing and writes nothing; it also runs without `DATABASE_URL`.

`GET /healthz` returns 200 with task status while the loop is alive, 503 when it has stalled or is stopping (see "What `/healthz` says" above for the fields). `SIGTERM` and `SIGINT` let the task in flight finish (30 s at most) before the process exits. Run exactly one instance: two keepers would each send the same cranks (harmless but wasteful) and could each commit a sampling period.

Settings that must match the deployed program build: `REWARDS_CLAIM_DELAY_SECS` (86400), `LATCH_FALLBACK_SECS` (3600), `REARM_COOLDOWN_SECS` (900), `TRIAL_COMMIT_WINDOW_SECS` (1209600, the 14 days a creator has to collect a hold before the keeper may settle it). `SAMPLE_PERIOD_SLOTS` must be between the program's 9000 and 432000.

The platform operator creates the treasury's token account once per quote token in use (USDC, each custom quote); until it exists the keeper logs a warning and leaves the platform bucket in the vault.

## Test

```sh
npm run typecheck && npm test            # pure logic, the HTTP endpoints, the pump.fun watch, the version 3 tasks and the coin scanner: 192 tests (20 need a database and are skipped without one)
bash ../../scripts/with-test-db.sh npm test   # the same, with the 20 SQL tests run against a throwaway PostgreSQL
bash ../../scripts/test-keeper.sh        # end to end: local validator + pump.fun programs + Postgres, each file of test/e2e on its own fresh ledger (13 and 3 tests); `npm run test:e2e` runs the same script
bash ../../scripts/with-test-db.sh bash ../../scripts/smoke-keeper.sh   # the built process
```

`npm test` needs no cluster and no database: the `upstream` tests drive the real check over a fake connection that can only read accounts, and the new SQL is checked against a fake pool that records the statements it is given. What that SQL does to a real PostgreSQL is covered by the migration tests in `packages/db`, by the end-to-end run, and for version 3 by the six `SQL:` tests of `test/keeper-v3.test.ts`, which run when `TEST_DATABASE_URL` is set and apply `schema.sql` and every migration to a fresh database first. The version 3 tests drive the real keeper over accounts encoded with the program's own coder, a chain fake that records what was simulated and what was sent, and a database fake that records the writes.

The coin scanner's tests (`test/scanner.test.ts`, `test/scanner-config.test.ts`, `test/scanner-identity.test.ts`, `test/scanner-lookups.test.ts`, `test/labels.test.ts`) use pump.fun events encoded from the vendored IDLs, a fake node that serves blocks, and a fake database that runs the same steps as the SQL. Its twelve `SQL:` tests run the same scenarios against PostgreSQL when `TEST_DATABASE_URL` is set and compare every stored column.

The end-to-end run launches a SOL coin and a USDC coin with every feature, a coin priced in a quote-control token and a coin priced in another pump.fun coin, trades them through the SDK's trading builders, and takes them through fee collection, buyback and burn, team payouts, loyalty epochs with claims, burn milestones, graduation with the split switching, and dev-lock milestones paying holders. A plain SOL coin then covers what version 1's run covered: the one-transaction launch, one-snapshot rewards, recovery after a crash between sending an epoch and recording it, an abandoned epoch and an expired one. It uses the TEST build of the program (seconds instead of hours) and never leaves this machine.

### The cold-key tool: `npm run ops` (2026-12, never run against a public cluster)

`src/ops.ts` and `src/ops-main.ts` build the transactions the upgrade authority, the admin, the guardian and the lookup table's authority sign, as UNSIGNED transactions. The tool reads no key file, signs nothing and sends nothing; `test/ops.test.ts` fails if a signing or sending call is added.

```
RPC_URL=... BOP_VAULT_PROGRAM_ID=... EXPECTED_CLUSTER=devnet npm run ops -- status
... npm run ops -- build init-platform | table-create | table-freeze | set-upgrade-authority
... npm run ops -- build update-platform | accept-admin | set-guardian | veto-rewards-authority | apply-rewards-authority | cancel-round
BOP_VAULT_PROGRAM_ID=... npm run ops -- explain <base64>      # no network: read a transaction back on a second machine
```

- `EXPECTED_CLUSTER` is always required and must be the cluster the node really is. On mainnet-beta it also needs `OPS_MAINNET_APPROVED` set to the phrase in `src/ops.ts`. The owner has not set it.
- It refuses to run when a `*_KEYPAIR`, `SAMPLE_MASTER_SECRET` or similar variable is set: run it in a shell that holds no key.
- Each operation takes addresses and numbers from the environment (`ADMIN`, `GUARDIAN`, `TREASURY`, `REWARDS_AUTHORITY`, `UPGRADE_AUTHORITY`, `PLATFORM_FEE_BPS`, `MIN_CLAIM_WINDOW_SECS`, `TABLE_AUTHORITY`, `LOOKUP_TABLE`, `NEW_*`, `MINT`, `EPOCH_ID`, `ASSET`, `ROUND_PAYER`); a missing one is named in the refusal.
- `build` prints, per transaction: what it does, warnings to read, every account and its flags, the message's sha256 and the unsigned transaction as base64. Signing is done elsewhere: a multisig's transaction importer, or a wallet that signs a serialized transaction with a hardware key. That signing step is not part of this repository and has not been tried.
- `explain` prints, for a serialized transaction: who pays, who must sign, each instruction with its accounts, an `argument` line for every key and number a vault instruction sets (the new admin, guardian, treasury, rewards key and fee are arguments, not accounts), the lamports of a System transfer, the addresses a table extend adds, and last the `message sha256`. `build` prints the same lines, so the two machines compare the last line and read the arguments.
- `apply-rewards-authority` is the step that ends a rewards-key rotation: after the program's time lock, anyone sends it (`PAYER` is any funded address). Nothing else in this repository sends it.
- `status` is the read-back after every setup step: upgrade authority, program hash, the TEST BUILD string, the platform's roles, the table's contents and whether it is frozen, each compared with `EXPECT_*`. What was not given is printed as "not checked".

**The setup order for mainnet.** Run `status` with the `EXPECT_*` values after every step; go on only when it prints no `PROBLEM`.

| Step | Command | Who signs | `status` must then show |
|---|---|---|---|
| 1 | Deploy the audited artifact (outside this tool) | The deployer, as upgrade authority | The program hash equal to `EXPECT_PROGRAM_HASH`, no TEST BUILD string, the upgrade authority |
| 2 | `build init-platform` | The upgrade authority | Admin, guardian, treasury and rewards authority equal to `EXPECT_*`; the fee and claim window as decided |
| 3 | `build table-create` | The table authority, one transaction after the other | The table with every address a launch needs, not frozen |
| 4 | `build table-freeze` with `LOOKUP_TABLE` | The table authority | The table frozen (`EXPECT_TABLE_FROZEN=yes`) |
| 5 | `build set-upgrade-authority`, last | The current upgrade authority only | The new upgrade authority (for a multisig, its vault address) |

A `table-create` whose create landed and whose extends expired cannot be finished by this tool: a rebuild derives a new table from a new slot. Start again with a new table (the old one holds nothing of value), and build when the signer is ready.

- A transaction built from a recent blockhash is valid for about a minute. A hardware-wallet or multisig flow that takes longer needs a durable nonce, which this tool does not build yet.
