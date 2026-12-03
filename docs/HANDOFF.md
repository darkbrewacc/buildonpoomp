# Handoff, 2026-12-03

Written by Claude Code at the end of a long session, so that another Claude Code session (another account, another machine) can carry on. Read `CLAUDE.md` at the root first: it holds the owner's standing rules.

## 1. Where things stand

- **Live:** https://buildonpoomp.fun serves commit `d7a4460` (Render `bop-web`, deploy `dep-dc7oate7bikc73d00mtg`, live since 2026-12-02 02:43 UTC). It is a devnet preview: nothing can be launched, traded or poked from the site, because `NEXT_PUBLIC_LAUNCH_ENABLED`, `NEXT_PUBLIC_TRADE_ENABLED` and `NEXT_PUBLIC_CRANK_ENABLED` are not `true`.
- **On chain:** nothing. The vault program has never been deployed on any cluster, and no transaction has ever been sent to devnet or mainnet.
- **Branches:** `main` is what is live, and `growth-v3` is the working branch. When this was written both pointed at the same commit, the one that added this file, `CLAUDE.md` and `docs/MAINNET_READINESS.md` (docs only, so nothing redeployed).
- **Render** (the owner's account, logged in on the owner's Mac through the Render CLI):

| Service | Id | State |
|---|---|---|
| `bop-web`, the site | `srv-dc5r1he1egvs73cvor0g` | Live. Auto-deploys from `main` when `apps/web/**` or `packages/sdk/**` change. |
| `bop-keeper` | `srv-dc6ij0tg1s2s73cmnvlg` | Never started. Its last deploy stopped before start by design: it has no keys. Auto-deploy is off. |
| `poomp-tick`, the mascot's cron job | `crn-dc6ikj0u01pc73ch1ibg` | Parked on a once-a-year schedule until its keys are in. |
| `bop-db`, Postgres | `dpg-dc6iio8u01pc73cgres0-a` | Up. |

- **GitHub:** `darkbrewacc/buildonpoomp`, **public**. Anything pushed is visible to everyone.

## 2. What the owner wants next: real launches on mainnet

On 2026-12-02 the owner chose mainnet over a devnet-first launch. A read-only readiness review the same day says **not ready today**: see `docs/MAINNET_READINESS.md`, sections 1, 5, 6 and 7 first. In short:

- The pre-review found no way for a stranger to take money out of a vault and confirmed nothing critical or high. It confirmed six medium findings, led by a stolen hot rewards key that cannot be switched off for 48 hours.
- **Two items have no verdict (U1, U2), and both are treated as blocking.** U1: a local test suggests a well-funded attacker could make a pool buyback get about half the coins it should. U2: the optional stall rule could send small holders' rewards to buy and burn while the keeper is healthy. The in-house verification of these two was stopped by the AI provider's automated safeguards (it involved writing attack tests). Leave their verification to the independent auditor, or fix the weakness defensively without writing attack code.
- pump.fun's programs on mainnet were byte for byte the snapshot every test ran on, as of 2026-12-02.
- **Blocker for any mainnet keeper (KF1):** mainnet now carries version 1 transactions, which every transaction reader in the keeper and the SDK refuses, so the keeper would stop indexing a coin for good. The report lists every reader by file and line.
- The longest waits are the owner's: an independent audit with fixes and a re-audit, and a legal review.

**Next for Claude Code, needing no decision from the owner** (the report's IDs, in this order): KF1; then the keeper fixes KF2 to KF9; the A5 and A7 test lanes; CI and a verifiable build (A3, I5); the mainnet init and lookup-table script (G6); a signing tool for the hardware-wallet roles (K6); the M2 watcher; the M5 runbook; W1, site wording that says "devnet preview" only on devnet. The owner had not answered "start the fixes?"; later sessions did the items that need no decision on a local branch that is not pushed. Most of this list is now done there: see section 2a for what is done, what was checked and what is left.

**Needs the owner's decisions first:** the program changes PF2, PF5, PF7, the rest of PF4, P1 and P2 (the report's section 5, decisions 3, 5, 6, 7, 8 and 19). PF3, PF6 and the SA-2 half of PF4 needed no decision and are on the branch. Decision 20 (post-quantum) is settled: on 2026-12-04 the owner chose to store only the F7 claim key's hash, and that program change is on the branch (section 2a). Every program change must land before the audit freeze.

**The owner's own list:** quotes from two or three firms that audit Solana programs; a lawyer; RPC accounts; hardware wallets; naming the admin holder, a different guardian holder, the multisig signers and an epoch reader; the platform fee; whether holder rewards are in the first mainnet release.

**The review's evidence files** (scripts, simulations, mainnet reads, a local proof for U1) are not in git on purpose: the repository is public and one of them demonstrates an unfixed weakness. On 2026-12-02 they sat on the owner's Mac in `.audit-evidence/2026-12-02/` inside the old session's folder (excluded from git), which is deleted with that session unless the owner moves it. They are for the auditor, handed over directly. Everything else needed to carry on is in the report.

## 2a. The mainnet-prep branch, as of 2026-12-04 (local branch `claude/mainnet-prep-fixes`, NOT pushed, NOT deployed)

Three rounds of work and a pass over an independent review, all on top of `origin/growth-v3` (66bf29d); `git log --oneline origin/growth-v3..HEAD` lists every commit. Nothing here is live. Nothing was signed or sent on devnet or mainnet, no real key was read or made, nothing was pushed. The owner has not reviewed any of it. Every round kept to the same line: only items that need no owner decision. The one exception is F7's hashed claim key, which the owner chose on 2026-12-04 ("Store only its hash", item 14 under "Waiting on the owner").

**Round 1 (2026-12-02), keeper, SDK, site, tools**

| Commit | What it does | Report IDs |
|---|---|---|
| 4a220be | Every transaction reader asks for version 1. A recorded mainnet version 1 transaction is the test. | KF1 |
| 03f3a78 | No reward round pays an address nobody can spend from (off-curve owners, a default list of pool authorities). Round files are version 3 and say who was kept out and why. | KF2, SR-02, SR-14 |
| 8efa56f | Round files carry closing accruals and name the round before; `verifyEpochFile` checks the chain; `npm run watch-rounds` recomputes rounds read-only. | KF3, SR-04 (keeper half), M2 |
| 410ed21 | A task has a time budget and a per-tick read cap, so cheap address spam cannot hold the loop; `/healthz` lists overruns. | KF5, SR-06 (part) |
| e6a70f3 | The keeper refuses mainnet without `EXPECTED_CLUSTER=mainnet-beta` and `KEEPER_MAINNET_APPROVED`, refuses shared or wrong hot keys there, and takes a database lock so two copies with the same keys cannot both run. | KF8, KF9, SR-17, SR-18 |
| 07d6d59, 6ea90f4, 1cfa91e | The site says "devnet preview" only while it is configured for devnet; a refused build never calls itself devnet; explorer links follow the build's network. | W1 |
| 0cfa9a4 | Workflow files: `ci.yml`, `program-build.yml` (solana-verify), `watch-rounds.yml` (hourly, off until switched on). | I5, A3, M2 |
| 0119329 | `npm run ops` (apps/keeper): the mainnet setup and the cold-key actions as unsigned transactions, with a plain-words reader and read-back checks. | G6, K6 |

**Round 2 (2026-12-02), keeper lows, runbook, first runs on a local validator**

| Commit | What it does | Report IDs |
|---|---|---|
| edb032a | A round the keeper did not post is an alert; a round is given up only when it cannot land. | SR-16, SR-10 |
| e15f03f | `/healthz` gives a fixed word for a failed task, never its text, and says when a person must look. | SR-18, KF6 |
| dd983b4 | A balance sample is read at its slot or later, never overwritten, and private until its period is revealed. | SR-11, SR-12, SR-15 |
| 813288a | One claim that cannot pass no longer blocks its batch. | SR-13 |
| fb78d6b | Rent is read from the cluster on every rewards pass. | SR-19 (keeper half) |
| bf69fbb, 50dcf47 | poomp says "devnet preview" only on devnet, and treats `mainnet-beta` as mainnet. | W1 |
| ee7588e | An end-to-end test of the ops tool, the start-up guard, the instance lock and the round watcher on a local validator. | G6, K6, KF8, KF9 |
| a6068b6 | `docs/RUNBOOK.md`: every off switch and incident. Written, not yet rehearsed by anyone. | M5 |

**Round 3 (2026-12-03), program hardening, test lanes, review**

| Commit | What it does | Report IDs |
|---|---|---|
| ec4b612, 39638d6 | **Program.** One key cannot hold two of the platform's roles, at setup and at every change. | PF4 (SA-2 only) |
| 2c0f3f8 | **Program.** After every pump.fun call the inbox signs, the program checks that the inbox is still a plain system account and that the two inbox token accounts that call names (the coin's, and the quote's where the handler pins one) are still its own, with no delegate, no close authority and not frozen (new error `InboxChanged`, 6124). It does **not** look at the other writable accounts the call forwards, nor at the quote slot of a SOL coin on the curve, which no handler pins. The helper is unit-tested; no test fails if a call site is removed, because the test bed runs the real pump.fun programs and nothing there can make the check fire. | PF3 (CPI-2, part) |
| 6bd843b, 19cfb91 | **Program, SDK, keeper.** A round's posted event says what the bucket held before it; `verifyEpochFile` and the watcher compare the file with it. An event from a build before the field reads as "not checked", never as zero. | PF6, SR-04 (program half) |
| 22aca72 | The early window is read from blocks, not from an address history that can be padded; the keeper caches what it read. | KF5, SR-06 (early-window read) |
| 5d44601 | The site's example coin names the build's own network. | W1 |
| 4fe7d38 | Review fixes in the keeper: claims backoff after a timeout, the off-curve list in the file, a timeout on the instance lock's probe. | KF2, KF9 |
| 0d08160 | Test lanes: the production build's real time locks (`scripts/test-prod-locks.sh`), a clock warp through the 24 hour, 48 hour, 3 day and 14 day locks (`scripts/test-prod-timetravel.sh`), the suite with mainnet's inactive features off plus a measure of every transaction sent through `tests/helpers.ts` (not the SDK-built cranks and other raw sends) (`scripts/test-vault-mainnet-features.sh`). | A5, A7 |
| 337571f | Keeper end-to-end tests check a round file's bucket against the chain. | SR-04 |

**Review pass (2026-12-03), fixes from the second independent review** (`build/evidence-round3/30-independent-review.md`: 36 findings, 28 confirmed and 8 plausible, none high)

| Commit | What it does | Review |
|---|---|---|
| 7768504 | Keeper: a stall-rule coin whose index has a backlog still gets the foreign-round alert and the pending-round check; only planning a new round waits. | 2 |
| f2b70ed | SDK: `verifyEpochFile` can be told the coin, kind and round it is checking and refuses a file for another; it can refuse old file versions; a version 1 or 2 fee file always says its chain of rounds was not checked. | 5, 6 |
| c014770 | Watcher: it must be told its cluster (`WATCH_EXPECTED_CLUSTER`) and refuses another; it is red when it checked nothing (no vault found, or a coin named in `WATCH_MINTS` has none; a file it could not fetch was already a finding before); `localnet` means any node whose genesis is not devnet, testnet or mainnet-beta; its first line says how many rounds it did not look at; `WATCH_REQUIRE_BUCKET=yes` turns an unread posted event into a finding. | 4, 5, 6, 7 (part), 24 |
| dfa4c83 | Ops tool: `explain` prints every decoded argument and a `message sha256` line for the second machine; new operation `apply-rewards-authority`; `status` reports role overlaps an older build could have left (admin is also the rewards authority, a pending key that already holds a role, one key pending for both roles; unit tests for these added in 9b2276b). Runbook and keeper README brought in line (cancel window, alert wording, setup order). | 3, 8, 10, 12, 24, 25, 28 |
| caf3aee | poomp: `mainnet-beta` is mainnet in the fact sheet, the policy and the config. | 9 |
| 23cfdc0 | Program, comment only: the inbox check says what it covers and what it does not. No change to the binary's behaviour. | 1 |
| 0d5aead | Keeper: a lost instance lock always reaches the exit (the goodbye has a 5 second limit), and a loss during start-up is acted on. | 15, 16 |
| ad4130d | Keeper: the two 404 answers of `/samples` cost the same reads. | 30 |
| 87c32c9 | SDK: the block-by-block early-window read refuses a block list that stops short of the window or has a gap. | 31, 33 |
| 4c9a4af | Keeper: "health endpoint listening" is printed only after the stop handlers are installed. The ops-guards end-to-end file starts each keeper in a process group of its own and kills the group when it ends. | found by the gate run |
| 9b2276b | Keeper tests: every child of the ops-guards file, the ops scripts too, runs in a process group of its own, killed in the `after` hook and on SIGINT, SIGTERM or SIGHUP; the lock test's third keeper is stopped only once it listens; a unit test for the `status` overlap checks, which fails with the checks taken out (`39-ops-test-without-role-checks.log`). | found by the gate run; 12 |
| ac5352f | Keeper ops-guards test: the keeper is started as one `node --import tsx` process, as production runs one `node dist/main.js` process, so the test's SIGTERM reaches the keeper's own handler. | found by the gate run |
| ba045a4 | The mainnet-features lane exits 2 when it switched nothing off, and says it measures the transactions sent through `tests/helpers.ts`, not every transaction; `build/` is in `.gitignore`. | 22, 34, 36 |

The program commits (ec4b612, 39638d6, 2c0f3f8, 6bd843b, and the comment-only 23cfdc0) change no split, fee, lock or payout. Three refuse something that was never meant to be allowed; 6bd843b only adds a field to the posted event. The role checks and the event field have tests; the CPI-2 helper is unit-tested but its three call sites are not (finding 11). The IDL and the generated client are in sync with them. They are **not deployed anywhere**: the program has never been deployed on any cluster (section 1), and on 2026-12-04 a read-only check found no account at its id on devnet or mainnet. All of this belongs in the audit scope.

**F7, the hashed claim key (2026-12-04), the owner's choice** ("Store only its hash": item 14 under "Waiting on the owner", readiness decision 20, `docs/POST_QUANTUM.md`)

| Commit | What it does | Decision |
|---|---|---|
| f7e5cd7 | Program: a held share stores keccak256 of a domain tag and its claim key, never the key. `register_held_share` takes the hash and refuses an empty one; `claim_held_share` checks that the hash of its signer is the stored one. Same account size and error codes. The SDK, IDL, site, keeper and tests follow, and the SDK refuses one claim key in two held rows. | 20 |

It is a program change, in the audit scope, and not deployed. Its gates are under "Gates for the F7 change" below.

**Two older problems the F7 runs found, fixed on 2026-12-04** (the owner said "Yes, fix both")

| Commit | What it does | Found by |
|---|---|---|
| d95dd53 | The SDK's `getHeldShares` no longer passes a held share it cannot read for absent. An account of the program at a held-share address that does not read as a `HeldShare` is an error naming the slot: only the program writes there, so the SDK and the program disagree (most likely different builds). No account there, or only lamports someone sent, is still no share. The crank planner then pays no held slot and skips expiring with the reason, the site's chain check says the chain could not be read, and the keeper's discover writes and expires none of that coin's held shares in that pass, records a `read_held_shares` error row and goes on with the rest of the coin. | The first F7 run: this silent catch hid a stale generated client, so crank and disclosure read no share instead of failing |
| d95dd53 (same commit) | An SDK test of the claim link's parser appended one character to a random secret and expected a refusal, but for about 1 random secret in 75 the longer text still reads as 32 bytes and parses (13,320 of 1,000,000, `40-claim-typo-rate.log`). It now uses fixed 31-byte and 33-byte secrets, and a new test shows that a mistyped secret that still reads as 32 bytes parses as another key, which the share's hash refuses. The parser's comments (the SDK's and the site's own copy) and the SDK README no longer say it refuses every mistyped secret. | The F7 SDK run `21-` |

No program change; nothing here touches the buyback, price, stall or rewards code (U1, U2). Three reviews, each finding checked by a second reader (two of the change, then one of the fixes they led to), found one problem in what the code does: the keeper's discover read the held shares inside its one per-coin `try`, so the new error would have skipped the rest of the coin on every pass while the builds disagree (its row, its created slot, its milestones, its name) and recorded a failed discover, which holds up the site's cleanup of unused uploads. That read now has its own catch, with two keeper unit tests and a sentence in the keeper README: an `ALERT` when the SDK and the program disagree, a plain error line when the node fails the read (read again next pass). For the auditor (U2): without it, a coin with a claim-link share launched while the builds disagree would get no created slot until they agree again, so its early-rule rounds (fee and dev-token) would wait, and with a stall rule a wait of a whole stall period (at least 14 days on the production build) could end in a stall release of its holder bucket or a stall burn of a fired milestone's dev tokens; with it the created slot is written as before. The reviews also found five comments that were wrong or incomplete (the SDK's `getHeldShares` and `getDisclosure` docs and a comment in its `held.test.ts`, the site's `parseClaimFragment` and `ChainCheck` comments), all fixed in the same commit, and the wrong rate and cause given for the old flaky test in this file's F7 gates (the SDK row) and in `docs/POST_QUANTUM.md`, corrected with this entry. Five older problems they found are not part of this change and are not fixed: `planCranks` reads Milestones with `.catch(() => null)`, so a failed or unreadable read passes for "nothing due" with no skip reported; the keeper's start reads the platform with `.catch(() => null)`, so an unreadable platform reads as a missing one; the site's disclosure unit test fails about 1 run in 470 when a random address contains "NaN"; a keeper guards test rejects the valid lock key -2^31 (about 1 run in 2 billion); and the site's claim box tells a visitor what a link opens before anything checks the link (`HELD.lede` and `HELD.ledeShare` in `apps/web/lib/copy/actions.ts`: only pressing claim checks it, and nothing is signed for a wrong link), which is a wording choice for the owner (item 15 under "Waiting on the owner").

Gates on the final code of d95dd53 (logs `80-` to `96-` in `build/evidence-f7/`; the two runs before the last review, `40-` to `57-` and `60-` to `79-`, gave the same counts apart from the keeper's new tests): the SDK's typecheck is clean and 197 of its 198 tests pass (the 1 skipped is the early-rule fixture, which needs a local curve); the keeper's and the site's copies of the SDK are identical to its build; the keeper's typecheck is clean and its unit tests pass 149 of 149 with a throwaway PostgreSQL; the site's typecheck and lint are clean and its unit tests pass 220 of 220; on a local validator the crank and disclosure files pass 11 of 11; against a production build of the site on a local dev stack, main 39 of 39, trade 9 of 9, crank 5 of 5, disclosure 3 of 3. The 1-minute load was between 4.89 and 6.17 where recorded. The new `getHeldShares` test fails against the old reader (`43-`). Not run: the program's host tests (`cargo test`) and every Anchor file but crank and disclosure (no program change: the validator ran the test build already tested, `91-test-build.sha256`, and only those two files reach `getHeldShares`); the keeper's end-to-end files (none registers a held share; the dev stack's keeper, built from this code, discovered 41 coins through the site runs and logged no error, `95-`); the A5 and A7 lanes. Nothing ran on devnet or mainnet.

**New environment variables** (none is set anywhere; `render.yaml` is unchanged). Keeper: `EXPECTED_CLUSTER`, `KEEPER_MAINNET_APPROVED`, `ALLOWED_OFFCURVE_HOLDERS`, `MAX_INDEX_TX_PER_TICK` (500), `TASK_BUDGET_SECS` (120), `EARLY_MAX_COINS_PER_TICK` (5), `EARLY_MAX_SIGNATURES` (20,000). Watcher: `WATCH_RPC_URL`, `WATCH_FILES_URL`, `WATCH_EXPECTED_CLUSTER` (required: `localnet`, `devnet` or `mainnet-beta`), `WATCH_MINTS`, `WATCH_LOOKBACK`, `WATCH_ALLOWED_OFFCURVE`, `WATCH_MIN_FILE_VERSION`, `WATCH_REQUIRE_BUCKET`. Ops tool: `EXPECTED_CLUSTER`, `OPS_MAINNET_APPROVED`, and the addresses each operation names (apps/keeper/README.md). Test lanes only: `SPIKE_KEEP_LEDGER`, `MEASURE_TX_ACCOUNTS`, `A7_FEATURE_LIST`. The three approval phrases are in `apps/web/lib/config.ts`, `apps/keeper/src/guards.ts` and `apps/keeper/src/ops.ts`; setting any of them is the owner's act.

**What pushing this branch would change on devnet, before any mainnet step.** There are two different pushes. Pushing the branch under its own name (`refs/heads/claude/mainnet-prep-fixes`) makes it public and deploys nothing: the services deploy from `main`. Pushing it to `refs/heads/main` redeploys the live site (`apps/web` and `packages/sdk` changed) and, if its auto-deploy is on, rebuilds the parked `poomp-tick` (`apps/poomp` changed). It does not start `bop-keeper`: its auto-deploy is off and it has no keys, so it changes only when the owner deploys it with its keys in place. Once deployed, the keeper would write version 3 round files, skip off-curve holders, take the instance lock (it needs the database it already uses) and log a warning that `EXPECTED_CLUSTER` is not set: set `EXPECTED_CLUSTER=devnet` on `bop-keeper` before deploying it. No vault program runs on devnet yet (section 1). Deploy the program and the site from the same commit: a site from this branch sends only the claim key's hash, which a program of an older build would store as if it were the key, so nobody could claim that share; and an older program's events have no `bucket_before`, so the watcher would list each fee round's bucket as "not checked" (leave `WATCH_REQUIRE_BUCKET` off there, or every round is a finding). The site reads the same on devnet. `/healthz` shows less than before (a fixed word per failed task): anything that reads it should be checked.

### Gates, run 2026-12-03 on the owner's Mac (Node 24.21.0)

The Mac was under load from other work for most of the day. On the load files kept beside the logs, the 1-minute average on 15 cores ran from 28.71 to 166.73 during the first gate runs (the 01- to 30- files), from 13.13 to 324.52 during the runs after the review fixes (33- to 37-), from 3.94 to 287.67 during the timing reruns (`rerun/load.txt`) and from 4.48 to 29.56 during the last gate runs (40- to 50-); the 15-minute average peaked at 292.34. Logs are in `build/evidence-round3/` (not in git).

| Gate | Result |
|---|---|
| Program unit tests on the host (`cargo test`) | 31 of 31 (again after the comment-only program commit, `35-cargo-host-tests.log`) |
| Anchor suite, version 1 files, test build, local validator | 21 of 21 (three runs) |
| Anchor suite, version 2 files, test build, local validator | 111 tests: 108 pass, 2 fail, 1 known todo. **Not a clean pass.** See below. |
| Same suite with mainnet's inactive features off (A7), on the final program | version 1: 21 of 21. Version 2: 111 tests, 106 pass, 4 fail, 1 known todo. **Not a clean pass.** 952 transactions sent through `tests/helpers.ts` measured (not the SDK-built cranks and other raw sends): the largest loads 31 accounts, against a limit of 64. |
| Production build, real time locks (A5) | 3 of 3 |
| Production build, clock warp (A5) | 5 of 5 phases: hour 0, past 24 hours, past 48 hours, past day 4 (the 3 day claim window closed), past day 14 |
| SDK | 195 tests: 194 pass, 1 skipped, 0 fail, after the review fixes (`33-sdk-tests.log`); typecheck clean (`31-typecheck-sdk.log`) |
| Keeper unit, with a throwaway PostgreSQL | 146 of 146 after the review fixes (`34-keeper-unit.log`); 147 of 147 with the new `status` overlap test, on 9b2276b (`41-keeper-unit.log`) and on ac5352f (`46-keeper-unit.log`). Typecheck clean each time (`32-`, `40-` and `45-typecheck-keeper.log`: the compiler printed nothing) |
| Keeper end to end, local validator | Three files. Ops tool, guards, lock and watcher: 9 of 9 in each of three runs on ac5352f (`47-` to `49-test-keeper-e2e-ops-guards.log`); before that, 7 of 9 with a hang after the review fixes, 9 of 9 on 4c9a4af and 8 of 9 on 9b2276b, for the reasons in "The ops-guards failures" below. Version 3 loop: 3 of 3 each time (`36-`, `43-` on 9b2276b and `50-test-keeper-e2e-v3.log` on ac5352f). Version 2 loop: two round 3 gate runs, 9 of 13 (`12-test-keeper-e2e.log`: F2, F4, F5 and "version 1 behaviours kept" failed; in the same run the version 3 file was 2 of 3, F3 failed) and 11 of 13 (`15-test-keeper-e2e-keeper.log`: F4, F5), F4 and F5 timing out waiting for the keeper to fire a milestone; then 13 of 13 in each of three timing reruns on this branch, as on `origin/growth-v3`, at lower load. See "The timing reruns" below. |
| `packages/db` | 10 of 10 |
| poomp | 264 of 264 |
| Site | typecheck clean, lint clean, 220 of 220 tests, production build completes (16 pages) |
| Site end to end (four suites) | Against a production build on a local dev stack: main suite 39 of 39, trade 9 of 9, crank 5 of 5, disclosure 3 of 3 (on its second run, after its expected wording was brought up to W1) |

**The Anchor failures.** Every failing test is one that drives a milestone window with 2 second intervals on the test build, or compares a simulated cost with the real one while other transactions of the same wallet are still landing. Under this load readings arrive late, so a window is disarmed or a reading count is off by one. The set of failing tests changes from run to run: F4 on the curve, "a window is confirmed only by a reading...", the USDC F5, the stall test's case 9 and the crank test's cost check each failed in one or two runs and passed in another, on the same program. The same family failed on the unchanged program in round 2 (`build/evidence-round2/`). The two milestone files run alone still had 2 of 9 fail. So: judged to be timing on a loaded machine, not a regression, but **no run of the whole version 2 suite was fully green on this Mac this round** (the five timing-sensitive files alone were, on this branch and on `origin/growth-v3`, in the quietest timing rerun below). Run `scripts/test-vault.sh` on an idle machine or in CI before relying on it. **The two keeper end-to-end failures** are the same kind: the keeper has 240 seconds to carry a 2 second interval window to a fired milestone, and timed out. In the gate runs F4 failed in round 2 and in both round 3 runs, and F5 failed in both round 3 runs (it passed in round 2, `build/evidence-round2/12-test-keeper-e2e.log:43`), each time right after F4 had timed out on the same two coins. The keeper's milestone task is text-identical to `origin/growth-v3`. In the timing reruns below, at lower load, both passed in all three runs on this branch and in all three on `origin/growth-v3`.

**The ops-guards failures (2026-12-03, after the review fixes).** The first run of that file after the fixes was 7 of 9 and then hung for an hour (`36-test-keeper-e2e-ops-guards-FAILED-first-run.log`). Neither failure was a regression in what the keeper does.
- (1) "SIGTERM is a clean stop: 143 !== 0". It had two causes; the first version of this note named only the first.
  - The keeper printed "health endpoint listening" before it installed its SIGTERM handler, and the test sends SIGTERM as soon as it sees that line. The order is the same on `origin/growth-v3`. It is a real, small defect (a stop in that instant is not clean, though nothing has started yet), and 4c9a4af fixes it in the keeper.
  - The same assertion failed again on 9b2276b, with the handlers in place: 8 of 9 (`42-test-keeper-e2e-ops-guards.log`, 1-minute load 8.20 to 5.52). The test started the keeper through the `tsx` command, which runs the script in a child process and relays signals to it. If the child does not report a signal within about 30 ms, because its event loop is busy (as the keeper's is while it starts), the wrapper kills it with SIGKILL and exits 143. A local experiment with a busy script gave 143 in 4 of 6 stops through the `tsx` command, and a clean stop in 6 of 6 as one `node --import tsx` process. Here the test was wrong: since ac5352f it starts the keeper as one `node --import tsx` process, as production runs one `node dist/main.js` process. Production never goes through that wrapper, so a real SIGTERM was never affected.
  - Either cause gives 143, and the first run's log cannot tell which one hit it.
- (2) The watcher's first line gained "; not looked at: ..." in c014770 and the test still expected the old line: the test was wrong and now follows the new line, which is the right behaviour (it tells the reader what was skipped).

The hang: the test's cleanup killed tsx's wrapper process, not the keeper under it, so a keeper outlived the failed test with no parent and held the test runner open. Keepers, and the ops scripts the file runs, now start in a process group of their own; the file kills every group in its `after` hook and on SIGINT, SIGTERM or SIGHUP. The local helper scripts used for these runs (in `build/`, not in git) ran each file under `timeout`; `scripts/test-keeper.sh` itself has no time limit. A review of the fix found the same race still open for the third keeper of the lock test (it was stopped as soon as it said "instance lock taken", before its handlers existed); that test now waits for "health endpoint listening" too.

The runs of the file since: 9 of 9 on 4c9a4af while the 1-minute load rose from 28.53 to 324.52 (`37-ops-guards-load.txt`); 8 of 9 on 9b2276b, the second cause above; then 9 of 9 in each of three runs on ac5352f (`47-` to `49-test-keeper-e2e-ops-guards.log`; 1-minute load 11.42 to 29.56, 29.56 to 9.97 and 9.97 to 5.36, with another session's Rotorhead `xcodebuild` running). After each run no keeper process was left and nothing listened on the test port (`47-` to `49-ops-guards-load.txt`).

**The timing reruns, branch against base (2026-12-03, 18:37 to 21:43).** The five timing-sensitive Anchor files (milestones, stall, usdc, crank, trial: 31 tests) and the keeper's version 2 loop (13 tests), in three rounds. Each round ran this branch, then the unchanged `origin/growth-v3` in a separate worktree, one at a time, each against its own test build made beforehand (`rerun/00-prepare.log`). Before each round the runner waited for a quiet machine (1-minute load under 15 on 15 cores and no process naming `xcodebuild`): round 1 started quiet; rounds 2 and 3 waited the full 15 minutes and started anyway, because another session's Rotorhead `xcodebuild` was running. **So the comparison was made under load**, though far less than during the gate runs. Load below is the 1-minute average before and after each run; `rerun/load.txt` has every reading with the `xcodebuild` lines, and the logs are beside it in `build/evidence-round3/rerun/`. A first attempt at round 1 started at a load of 441.44 and was cut short when the Mac restarted (`rerun/interrupted/`).

| Round | Branch, Anchor files | Branch, keeper loop | Base, Anchor files | Base, keeper loop |
|---|---|---|---|---|
| 1 | 28 of 31 (6.75 to 287.67: a Rotorhead UI test run started mid-run) | 13 of 13 (287.67 to 62.20) | 30 of 31 (62.20 to 13.02) | 13 of 13 (13.02 to 13.15) |
| 2 | 30 of 31 (8.26 to 17.08) | 13 of 13 (17.08 to 29.00) | 29 of 31 (29.00 to 14.07) | 13 of 13 (14.07 to 14.29) |
| 3 | 31 of 31 (11.64 to 6.48) | 13 of 13 (6.48 to 4.69) | 31 of 31 (4.69 to 5.42) | 13 of 13 (5.42 to 3.94) |

Every Anchor failure is in the milestone-window family above. On this branch: round 1, F4 on the curve, "a window is confirmed only by a reading..." and the stall test's case 9; round 2, "a window is confirmed only by a reading...". On the base: round 1, the crank test "a wallet with no role drives a SOL coin's whole life..." ("the window confirmed in time"); round 2, F4 on the curve and "a window is confirmed only by a reading...". **Result: not a regression.** F4 and F5 of the keeper loop passed in every rerun on this branch, as on the base, so their failures in the gate runs came with the load of those runs (up to 324.52), not with the branch. The Anchor failures fall on both sides, in the same family, and the quietest round was fully green on both. The branch runs used the working tree at 4c9a4af; its only uncommitted changes then were test files these two lanes do not load (committed since in 9b2276b) and docs.

The known todo is probe P1 (PumpSwap accepts `deposit` on the test bed's pools), which was already tripped before this branch and is the owner's F4 decision.

**Not verified.**
- A fully green run of the whole version 2 Anchor suite, as above. The plain lane's version 2 files were not rerun after the last program commit (39638d6); the A7 lane ran them on that program.
- The three workflow files have never run. Docker and solana-verify are not installed, so the verifiable build (A3) was never produced.
- The ops tool has run against a local validator with stand-in keys only. No hardware wallet or multisig has signed its output. There is no durable-nonce option yet.
- The keeper's guards and lock were tried on a local validator and a local database, never on Render. The keeper's end-to-end files run its TypeScript source through tsx; the built `dist/main.js` that Render starts was not run.
- The runbook (M5) has not been followed by anyone.
- The clock-warp lane restarts a local validator from a snapshot at a later slot. It proves the program's own time checks, not how a real cluster behaves.
- Nothing was run on devnet or mainnet.

**Review, round 3.** An independent reviewer read the whole diff since `origin/growth-v3`. Fixed from it: the setup instruction now also keeps admin and rewards authority apart; an old-layout event no longer reads as a bucket of zero; the round file lists every allowed off-curve owner; a timed-out claims batch is not treated as refused; the instance lock's probe has a timeout; the site example and poomp name the right network; on-chain tests now assert `bucket_before`. It found no keys, secrets or build output in the diff. Left open, none needing an owner decision but none small:
- The watcher's chain check raises false alerts when a coin moves from version 1 or 2 files to version 3, and reports `previous: null` after a foreign or cancelled round. Until fixed, read such alerts with that in mind. (An old-version fee file now always carries a "not checked" line saying so.)
- Samples stored before the upgrade keep off-curve holders that the new rule drops, so the first round after the switch may not recompute.
- Indexing still pages a coin's full signature history; a long backlog delays the planning of that coin's rounds (the budget keeps the loop alive, and since 7768504 the foreign-round alert no longer waits on it). Indexing from the program's history needs a cursor table, which is a database migration that ships with a deploy.
- `reconcileEpochs` can give up a round that did land when the node it asks is behind.
- `/healthz` `attention` stays on until the keeper restarts. `INBOX_RESERVE_LAMPORTS` is still a constant in `crank.ts` and `launch.ts` (SR-19, SDK half). An older `bop-crank` rejects version 3 files.

**Second review, what was not fixed.** One line each; the finding numbers are those of `build/evidence-round3/30-independent-review.md`.
- 1: the inbox check covers the two named inbox token accounts only (see the row for 2c0f3f8). Widening it means deciding which forwarded accounts the vault owns and what a SOL coin's quote slot may hold, on the buyback path beside U1: left for the audit, wording corrected here, in `util.rs` and in the readiness report.
- 7, rest: the watcher finds a round's posted event through the vault's address history (5,000 entries at most). Publishing each round's posting signature with its file would remove that dependence; it changes the file format. Strict mode (`WATCH_REQUIRE_BUCKET=yes`) exists for a cluster where every event has the field.
- 11: no test fails if a CPI-2 call site is removed. It needs a test-only stand-in program at pump.fun's id on a lane of its own.
- 12, rest: the role re-checks in `accept_admin` and `apply_rewards_authority` cannot be reached on a platform set up by this build and have no test in the program; `ops status` now shows the overlaps they guard against, and those status checks have unit tests.
- 13: the role-overlap refusals reuse `InvalidAddress` (6006), whose text speaks of the default key. A new error code changes the IDL; best decided with the audit freeze.
- 14: one `update_platform` call cannot both withdraw a pending rewards authority and propose that key as admin; two transactions do it (noted in the runbook).
- 17: a cause shared by every claim (a node that is behind, an unfunded payer) backs off each tried leaf, for up to 6 hours, in memory. A restart clears the waits (noted in the runbook).
- 18: claim filters run after the SQL `LIMIT`, so stuck leaves at the lowest indexes can starve the rest of a round. Mostly older than this branch.
- 19: a one-snapshot round that does not land stores a new snapshot on every pass and nothing prunes them.
- 20: `ops build` uses one blockhash for a whole plan, and a partly sent `table-create` cannot be resumed by the tool (noted in the keeper README). A durable nonce follows the signing method (owner item 6).
- 21: **owner decision**, see "Waiting on the owner" item 13.
- 23: a build whose configuration is refused (network "none") still links coins to Solana Explorer with no cluster, which is mainnet's view. Not fixed: hiding the links is a change to what the site shows across several components.
- 29: the instance lock is per pair of keys, so two keepers sharing only the rewards key and the database both run. That was a deliberate choice in e6a70f3; changing it reverses two tests.
- 31, rest: the address-history read of the early window (the default path) has the same blind spot for a node that is behind; it predates this branch.
- 32: a round can be given up on one unpinned reading of a failed status. Older than this branch; the branch adds the alert that follows.
- 34, rest: the lane refuses an empty or unreadable list, but it does not ask the validator it started which gates are off (`solana feature status`), so a listed gate the validator leaves on goes unnoticed.
- 36, rest: home-folder paths already tracked on `origin` (`apps/web/.taste-skill/fix/report.json`, `apps/web/.taste-skill/int/report.json`, `tools/logo/banner-work/poster/render.mjs`) are not scrubbed; rewriting tracked history is the owner's call.
- `apply-rewards-authority` in the ops tool has unit tests only; it has not been sent on a local validator.

**For the outside auditor.** U1 (buyback price manipulation) and U2 (the stall rule) are untouched: nobody tried to confirm or disprove them and no attack test was written. No commit on this branch changes the buyback's pricing or the stall rule's logic. Two places touch nearby code: the CPI-2 check runs after each buyback call (it reads the inbox, it does not change what the buyback pays; it covers the two named inbox token accounts and not the other writable accounts forwarded to pump.fun, nor a SOL coin's unpinned quote slot on the curve: `programs/vault/src/util.rs`, `assert_inbox_unchanged`, and `h_trade.rs` near line 139. That gap sits on the buyback path beside U1 and was left as found: nobody tried to use it), and phase 5 of the clock-warp lane exercises only the plain 14 day stall lock on the production build. SR-08 (a guardian cancel after claims began) is not fixed: the fix decides who is paid what after a cancel. The default list of pool authorities in `packages/sdk/src/holders.ts` needs the auditor's eye. The F7 change of 2026-12-04 (only the claim key's hash on chain) touches the held-share register and claim path alone: `h_held.rs`, the `HeldShare` account and the `HeldShareRegistered` event. It changes no buyback, price, stall or rewards code, so it has no interaction with U1 or U2. If the program and the SDK ever hashed differently, claims would fail and the shares would go to buy and burn at their deadline; nobody else could claim them. One test vector shared by the program and the SDK guards against that. The held-share fixes of 2026-12-04 (d95dd53) change no program code and no buyback, price, stall or rewards code; their one note for the auditor (U2) is under "Two older problems the F7 runs found" above.

### Gates for the F7 change, run 2026-12-04 on the owner's Mac

The hashed claim key (commit f7e5cd7). Logs are in `build/evidence-f7/` (not in git). The 1-minute load on 15 cores was between about 5 and 38 where it was recorded (the `*load*.txt` files); another session's `xcodebuild` was running beside the last site run.

| Gate | Result |
|---|---|
| Program unit tests on the host (`cargo test`) | 33 of 33, including the two new ones and the vector shared with the SDK (`01-` and, on the final source, `34-cargo-host-tests-final.log`) |
| Anchor suite, test build, local validator: the six version 2 files that register, claim or read held shares (held-share, v3-smoke, team-wallets, disclosure, trial, crank) | First run, 41 tests: 38 pass, 3 fail (`02-test-vault-f7-files.log`). held-share 6 of 6 with the new hash test, v3-smoke 12 of 12, team-wallets 3 of 3. The crank and disclosure failures each read held shares through the SDK's source, whose generated client still had the old field when those two files ran first (00:16 to 00:20); it was regenerated at 00:21. The trial failure was `TrialLapsed` on a seconds-long test window at a load near 30, the timing family of round 3. The three files again on the same build: 20 of 20 (`06-test-vault-f7-rerun.log`, load 6.49 to 4.76). So each of the 41 tests passed on this build. |
| The program binaries after the last change to the program (a comment) | Rebuilt: the test build and the production build are byte for byte the ones tested, and the IDL is unchanged (`19-` and `20-`). |
| SDK | 196 tests: 195 pass, 1 skipped, 0 fail, on the final code (`22-sdk-tests-fixes-rerun.log`); typecheck clean. The run before it (`21-`) had 1 fail, in an older test of the claim link's parser (from 5fd0a18; the hash change did not touch it). It added one character to a random secret and expected the parser to refuse it as 33 bytes, but for about 1 random secret in 75 the longer text still reads as 32 bytes and parses (13,320 of 1,000,000, `40-claim-typo-rate.log`). d95dd53 fixes it ("Two older problems the F7 runs found" above). |
| Keeper | typecheck clean; unit 147 of 147 (`25-`, `26-`, on the final SDK copy; also `07-` and `15-` before the review fixes) |
| Site | typecheck clean, lint clean, unit 220 of 220 (`27-` to `29-`, final; `08-`, `09-`, `16-` before); Taste source lint on `lib/chain/vault-actions.ts`: 0 fail, 0 warn (`14-`) |
| Site end to end, against a production build on a local dev stack | Before the review fixes: main 39 of 39, trade 9 of 9, crank 5 of 5, disclosure 3 of 3 (`12-site-*.log`). On the final code: main 39 of 39, trade 9 of 9, crank 5 of 5, disclosure 3 of 3 (`32-site-*.log`; load 13.8 at the start, 26.0 at the end). The main suite's held-share test claims through the site's own code (a wrong link refused before the wallet is asked, the right one paying the wallet it names) and, in the final run, scans the launch as it landed for the claim key. |
| Independent review of the diff (program; SDK, site and keeper; threat model and tests), each finding then checked by a second reader | No problem in the program. Five low findings elsewhere, all real: three comments and the SDK README promised that no key is on chain for the whole wait, though a claim that lands and fails puts it there; two comments and the keeper README still said the public key is stored or in the event; the on-chain test's "no key in the instruction" check exercised only its own helper; one claim key in two held rows was not refused. All five are fixed (the second readers found four already fixed in the working tree and confirmed the fifth). |

Not run: the version 1 Anchor files and the other version 2 files (none registers, claims or reads a held share); the keeper's end-to-end files (none registers a held share; the keeper's event row is covered by its unit test); the A5 and A7 lanes. Nothing ran on devnet or mainnet.

### Waiting on the owner

1. **Keep this branch or drop it, and if kept, which push.** Read it first. Three exact answers: "push for review" (`git push origin claude/mainnet-prep-fixes`: public, deploys nothing); "push to main" (`git push origin claude/mainnet-prep-fixes:refs/heads/main`: redeploys the live site on devnet and, if its auto-deploy is on, rebuilds `poomp-tick`; `bop-keeper` changes only when the owner deploys it, see above; set `EXPECTED_CLUSTER=devnet` on `bop-keeper` before that deploy); or "drop".
2. **The outside audit.** Quotes from two or three firms that audit Solana programs, then the audit, fixes and a re-audit. Hand the auditor the evidence folder directly: a copy (193 files, identical to the original) is at `buildonpoomp-audit-evidence/2026-12-02/` beside this checkout, outside any git repository, so it no longer depends on the old session's folder. Name U1 and U2 as open, and the inbox check's coverage (above).
3. **The legal review** (a lawyer; decision 17 follows from it).
4. **The platform fee** (decision 9): a number from 0 to 1,000 basis points for `PLATFORM_FEE_BPS`. The site keeps saying "Fee to confirm" until then.
5. **The approval phrases.** Setting `KEEPER_MAINNET_APPROVED`, `OPS_MAINNET_APPROVED` or the site's phrase is the owner's act alone, after the audit.
6. **The cold-key signing method** (K6, decisions 4 and 10): hardware wallet, Squads multisig, or both, and who holds which role. The ops tool builds unsigned transactions; the signing step is built once this is chosen.
7. **Program decisions before the audit freeze**, each changes what the program does for money or trust: the rewards-key brake (PF2, decision 6); guardian replacement and instant admin changes (PF4's SA-4 and SA-5, decision 7); the early rule, the stall default and which lows and infos to fix (KF4, PF7 with CPI-3, decision 8); how a cancel after claims shares money (SR-08); an emergency stop (P1, decision 5); a security contact (P2, decision 19); the program id, with a separate id for the test build (PF5, A4, decision 3). Decision 20, the F7 claim key's hash, is settled and built (item 14).
8. **Decision 18 is no longer needed**: A5 was done with the validator's own clock warp, without a new test dependency.
9. **The first devnet deploy of the program**, if the owner wants this branch's checks and the hashed claim key live on devnet before the audit: a signing act. The program has never been deployed (section 1).
10. **Site wording**: the mainnet sentences behind "Mainnet wording to confirm".
11. **GitHub and CI**: the solana-verify version; required checks and `autoDeployTrigger: checksPass`; the watcher's variables and an RPC that is not the keeper's.
12. **People and accounts** (decisions 1, 2, 10 to 16): RPC accounts, hardware wallets, the admin holder, a different guardian holder, the multisig signers, an epoch reader, whether holder rewards are in the first mainnet release, and a second person to follow `docs/RUNBOOK.md` once on devnet.
13. **How strict the round check is about a small bucket** (review finding 21). Today `verifyEpochFile` accepts a round file that states a smaller bucket than the chain held (a note, not a problem), and a round may open from no accruals when what the last round still owed is more than the bucket the file states. Together a keeper could post a small round and start the accruals again, and the check would pass. The fix proposed is to test that exception against the chain's bucket and to treat a stated bucket far below the chain's as a problem. That decides when holders' carried-over amounts may be reset, which is a rule about who is paid what and sits beside the stall rule (U2). Exact action: say whether a round file may state a smaller bucket than the chain held before the round and, by doing so, reset what earlier rounds still owed (the dropped amounts stay in the vault and are shared again by weight); if not, the check is tightened as proposed. Or leave it for the auditor.
14. **Post-quantum: settled 2026-12-04, and the code is on this branch** (the whole check is in `docs/POST_QUANTUM.md`). The launchpad cannot be made fully post-quantum while Solana signs every wallet and transaction with Ed25519; the Solana Foundation targets 2027-03-31 for post-quantum asset security, through recovery keys that key holders register in advance. Nor can it launch a post-quantum coin and keep its features (asked 2026-12-04): every holder's wallet and every trade on pump.fun needs Ed25519, and the one hash-signature wallet on Solana is unaudited and cannot trade on pump.fun. The F7 held-share claim key was the one key on chain guarding money that no wallet holds, so no wallet will register a backup key for it. On 2026-12-04 the owner chose to store only its hash ("Store only its hash"): the launch transaction, the account and the event now carry keccak256 of a domain tag and the key, and the claim checks the hash of its signer, so the key reaches the chain only in its claim. It still signs, so nothing changes for a teammate or a relay. It is built and tested locally ("Gates for the F7 change" above), not deployed, and it belongs in the audit scope. What still waits on the owner: once Solana's recovery-key program ships, register backup keys for the admin, guardian, rewards, keeper, upgrade authority and treasury keys (for a multisig, each member for their own key). The site must not say that it, or any coin launched on it, is post-quantum.
15. **The claim box's wording** (found by the review of 2026-12-04). A browser that opens a claim link shows what the link opens before anything checks its key: "This link lets one wallet take over 25% of this coin's creator payout. It is set once." (`HELD.ledeShare` in `apps/web/lib/copy/actions.ts`, with the share's own size; `HELD.lede` says the same without it). Only pressing claim checks the key against the chain, and nothing is signed for a wrong one, but until then a link with the wrong key reads the same as a real one. Two exact answers: "say it is not checked yet" (proposed: "A claim link lets one wallet take over 25% of this coin's creator payout, once. This page has not checked this link. The claim checks it on the chain before anything is signed."; a change to site copy, checked at phone and desktop sizes before it ships) or "leave it as it is".

## 3. What shipped in the last stretch (all live)

Newest first:

- `d7a4460` Home: the launch button paints above the note's crayon.
- `cc28b31` Home fits again on short laptops and wide short screens; Back closes an open pop-up (the "save your claim links" box brings the launch panel back instead).
- `3069b91` Home: poomp keeps his size on wide screens.
- `966c16d` Home: the milestone coins, twelve in all.
- `5cc00b0` Home: every main feature a coin.
- `8dd0d9d` A share picture on every link, clean activity rows, room for the doodles, a pop-up close race fixed.
- `829452f` People-first wording on every panel. `6d6c338` Six people-first poomp memes.

Each commit message says what was measured. `apps/web/.taste-skill/card.md` has the design reasoning for each.

## 4. Known small issues on the live site

- On phones 320 to 355px wide, poomp's right edge is cut off by the card.
- On phones and tablets, poomp's focus ring is a short pill across his middle, not around him.
- At 1366x800 and 1280x720, the "peepl 1st" sticker touches poomp's corner (it takes no clicks).
- Home still scrolls inside its panel under 700px tall on desktop, under about 893px tall at tablet widths, and on short phones. Nothing scrolls more than before the twelve coins.
- Coin names wrap to three lines from 1782 to about 1808px wide.
- On a slow connection the late web fonts shift home (layout shift about 0.12 at 390x844), and the 5 second no-script fallback causes a large shift when the app starts late.
- No Strict-Transport-Security or Permissions-Policy header.
- The not-found page's CSS is preloaded on every page, which logs a console warning.
- Older follow-ups: focus after an async wallet result; no devnet or mainnet row in `packages/sdk/src/generated/pump-caps.ts`; Mayhem is not in the keeper's upstream watch; no separate database role for poomp; static chunks are not cached at the edge; an unknown coin address answers 200; a heading skip in the launch review (h2 to h4).
- Never checked: Safari, Firefox, real phones, real wallets, a screen reader. The owner has not yet run the motion review (`/review-animations` on `apps/web/components/panels/home/BadgeArt.tsx`, `FeatureDemo.tsx` and `home.module.css`).

## 5. Older owner items still open

- Keys, program deploy and init, and the keeper's secrets on Render: `docs/DEPLOY.md` sections 2, 4 and 5.1, plus the keeper's 1 GB disk.
- poomp: a GitHub token, an Anthropic API key and X API keys on `poomp-tick`, then its schedule back to every 30 minutes (`*/30 * * * *`). See `apps/poomp/README.md`.

## 6. Tools on the owner's Mac (2026-12-02)

`solana-cli` 2.1.0, `anchor-cli` 0.31.1, Node 24, the Render CLI and `gh`, both logged in to the owner's accounts. Playwright's Chrome is not installed. Brave is installed, and the Taste skill's `cdp.mjs` drives it headless. Reduce Motion is on.

On a fresh clone, two things are missing because git ignores them: `target/` (rebuilt by `scripts/test-vault.sh`) and `.keys/`, the throwaway keys the local tests use. Most of them are made on demand, but `scripts/test-vault.sh` stops without `.keys/bop_vault-keypair.json`, the keypair of the test program id in `programs/vault/src/lib.rs`. Either the owner copies `.keys/` from the old machine (local test keys only, never for devnet or mainnet), or make a fresh program keypair and change the id as `docs/DEPLOY.md` section 4.2 describes, which the mainnet plan does anyway (A4).
