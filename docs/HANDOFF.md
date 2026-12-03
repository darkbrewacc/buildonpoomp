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

**Needs the owner's decisions first:** the program changes PF2, PF5, PF7, the rest of PF4, P1 and P2 (the report's section 5, decisions 3, 5, 6, 7, 8 and 19). PF3, PF6 and the SA-2 half of PF4 needed no decision and are on the branch. Every program change must land before the audit freeze.

**The owner's own list:** quotes from two or three firms that audit Solana programs; a lawyer; RPC accounts; hardware wallets; naming the admin holder, a different guardian holder, the multisig signers and an epoch reader; the platform fee; whether holder rewards are in the first mainnet release.

**The review's evidence files** (scripts, simulations, mainnet reads, a local proof for U1) are not in git on purpose: the repository is public and one of them demonstrates an unfixed weakness. On 2026-12-02 they sat on the owner's Mac in `.audit-evidence/2026-12-02/` inside the old session's folder (excluded from git), which is deleted with that session unless the owner moves it. They are for the auditor, handed over directly. Everything else needed to carry on is in the report.

## 2a. The mainnet-prep branch, as of 2026-12-03 (local branch `claude/mainnet-prep-fixes`, NOT pushed, NOT deployed)

Three rounds of work, 32 commits on top of `origin/growth-v3` (66bf29d). Nothing here is live. Nothing was signed or sent on devnet or mainnet, no real key was read or made, nothing was pushed. The owner has not reviewed or approved any of it. Every round kept to the same line: only items that need no owner decision.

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
| 2c0f3f8 | **Program.** After every pump.fun call the inbox signs, the program checks that the inbox is still a plain system account and that each of its token accounts is still its own, with no delegate, no close authority and not frozen (new error `InboxChanged`, 6124). | PF3 (CPI-2) |
| 6bd843b, 19cfb91 | **Program, SDK, keeper.** A round's posted event says what the bucket held before it; `verifyEpochFile` and the watcher compare the file with it. An event from a build before the field reads as "not checked", never as zero. | PF6, SR-04 (program half) |
| 22aca72 | The early window is read from blocks, not from an address history that can be padded; the keeper caches what it read. | KF5, SR-06 (early-window read) |
| 5d44601 | The site's example coin names the build's own network. | W1 |
| 4fe7d38 | Review fixes in the keeper: claims backoff after a timeout, the off-curve list in the file, a timeout on the instance lock's probe. | KF2, KF9 |
| 6e30e1b | Test lanes: the production build's real time locks (`scripts/test-prod-locks.sh`), a clock warp through the 24 hour, 48 hour, 3 day and 14 day locks (`scripts/test-prod-timetravel.sh`), the suite with mainnet's inactive features off plus a measure of every transaction (`scripts/test-vault-mainnet-features.sh`). | A5, A7 |
| 337571f | Keeper end-to-end tests check a round file's bucket against the chain. | SR-04 |

The four program commits are plain hardening: each refuses something that was never meant to be allowed, changes no split, fee, lock or payout, and has tests. The IDL and the generated client are in sync with them. They are **not deployed anywhere**: the devnet program is still the old build. All of this belongs in the audit scope.

**New environment variables** (none is set anywhere; `render.yaml` is unchanged). Keeper: `EXPECTED_CLUSTER`, `KEEPER_MAINNET_APPROVED`, `ALLOWED_OFFCURVE_HOLDERS`, `MAX_INDEX_TX_PER_TICK` (500), `TASK_BUDGET_SECS` (120), `EARLY_MAX_COINS_PER_TICK` (5), `EARLY_MAX_SIGNATURES` (20,000). Watcher: `WATCH_RPC_URL`, `WATCH_FILES_URL`, `WATCH_MINTS`, `WATCH_LOOKBACK`, `WATCH_ALLOWED_OFFCURVE`. Ops tool: `EXPECTED_CLUSTER`, `OPS_MAINNET_APPROVED`, and the addresses each operation names (apps/keeper/README.md). Test lanes only: `SPIKE_KEEP_LEDGER`, `MEASURE_TX_ACCOUNTS`. The three approval phrases are in `apps/web/lib/config.ts`, `apps/keeper/src/guards.ts` and `apps/keeper/src/ops.ts`; setting any of them is the owner's act.

**What pushing this branch would change on devnet, before any mainnet step.** A push redeploys the live site and the keeper. The keeper would write version 3 round files, skip off-curve holders, take the instance lock (it needs the database it already uses) and log a warning that `EXPECTED_CLUSTER` is not set: set `EXPECTED_CLUSTER=devnet` on `bop-keeper` first. The devnet program stays the old build until the owner upgrades it, so on devnet the watcher lists each fee round's bucket as "not checked" (the old event has no `bucket_before`), and the three program checks are not in force there. The site reads the same on devnet. `/healthz` shows less than before (a fixed word per failed task): anything that reads it should be checked.

### Gates, run 2026-12-03 on the owner's Mac (Node 24.21.0)

The Mac was under heavy load the whole time from other work (load average 45 to 250 on the logs). Logs are in `build/evidence-round3/` (not in git).

| Gate | Result |
|---|---|
| Program unit tests on the host (`cargo test`) | 31 of 31 |
| Anchor suite, version 1 files, test build, local validator | 21 of 21 (three runs) |
| Anchor suite, version 2 files, test build, local validator | 111 tests: 108 pass, 2 fail, 1 known todo. **Not a clean pass.** See below. |
| Same suite with mainnet's inactive features off (A7), on the final program | version 1: 21 of 21. Version 2: 111 tests, 106 pass, 4 fail, 1 known todo. **Not a clean pass.** 952 transactions measured: the largest loads 31 accounts, against a limit of 64. |
| Production build, real time locks (A5) | 3 of 3 |
| Production build, clock warp (A5) | 5 of 5 phases: hour 0, past 24 hours, past 48 hours, past day 4 (the 3 day claim window closed), past day 14 |
| SDK | 194 tests: 193 pass, 1 skipped, 0 fail; typecheck clean |
| Keeper unit, with a throwaway PostgreSQL | 145 of 145; typecheck clean |
| Keeper end to end, local validator | Three files. Ops tool, guards, lock and watcher: 9 of 9. Version 3 loop: 3 of 3. Version 2 loop: 13 tests, 11 pass, 2 fail. **Not a clean pass**: F4 and F5 timed out waiting for the keeper to fire a milestone. See below. |
| `packages/db` | 10 of 10 |
| poomp | 264 of 264 |
| Site | typecheck clean, lint clean, 220 of 220 tests, production build completes (16 pages) |
| Site end to end (four suites) | Against a production build on a local dev stack: main suite 39 of 39, trade 9 of 9, crank 5 of 5, disclosure 3 of 3 (on its second run, after its expected wording was brought up to W1) |

**The Anchor failures.** Every failing test is one that drives a milestone window with 2 second intervals on the test build, or compares a simulated cost with the real one while other transactions of the same wallet are still landing. Under this load readings arrive late, so a window is disarmed or a reading count is off by one. The set of failing tests changes from run to run: F4 on the curve, "a window is confirmed only by a reading...", the USDC F5, the stall test's case 9 and the crank test's cost check each failed in one or two runs and passed in another, on the same program. The same family failed on the unchanged program in round 2 (`build/evidence-round2/`). The two milestone files run alone still had 2 of 9 fail. So: judged to be timing on a loaded machine, not a regression, but **no run of the version 2 files was fully green on this Mac this round**. Run `scripts/test-vault.sh` on an idle machine or in CI before relying on it. **The two keeper end-to-end failures** are the same kind: the keeper has 240 seconds to carry a 2 second interval window to a fired milestone, and timed out in both runs this round and in round 2. The branch did not change the keeper's milestone task. These two tests have not been seen passing on this Mac on this branch, so treat them as unproven, not as passed.

The known todo is probe P1 (PumpSwap accepts `deposit` on the test bed's pools), which was already tripped before this branch and is the owner's F4 decision.

**Not verified.**
- A fully green Anchor run, as above. The plain lane's version 2 files were not rerun after the last program commit (39638d6); the A7 lane ran them on that program.
- The three workflow files have never run. Docker and solana-verify are not installed, so the verifiable build (A3) was never produced.
- The ops tool has run against a local validator with stand-in keys only. No hardware wallet or multisig has signed its output. There is no durable-nonce option yet.
- The keeper's guards and lock were tried on a local validator and a local database, never on Render.
- The runbook (M5) has not been followed by anyone.
- The clock-warp lane restarts a local validator from a snapshot at a later slot. It proves the program's own time checks, not how a real cluster behaves.
- Nothing was run on devnet or mainnet.

**Review, round 3.** An independent reviewer read the whole diff since `origin/growth-v3`. Fixed from it: the setup instruction now also keeps admin and rewards authority apart; an old-layout event no longer reads as a bucket of zero; the round file lists every allowed off-curve owner; a timed-out claims batch is not treated as refused; the instance lock's probe has a timeout; the site example and poomp name the right network; on-chain tests now assert `bucket_before`. It found no keys, secrets or build output in the diff. Left open, none needing an owner decision but none small:
- The watcher's chain check raises false alerts when a coin moves from version 1 or 2 files to version 3, and reports `previous: null` after a foreign or cancelled round. Until fixed, read such alerts with that in mind.
- Samples stored before the upgrade keep off-curve holders that the new rule drops, so the first round after the switch may not recompute.
- Indexing still pages a coin's full signature history; a long backlog delays that coin's rounds (the budget keeps the loop alive). Indexing from the program's history needs a cursor table, which is a database migration that ships with a deploy.
- `reconcileEpochs` can give up a round that did land when the node it asks is behind.
- `/healthz` `attention` stays on until the keeper restarts. `INBOX_RESERVE_LAMPORTS` is still a constant in `crank.ts` and `launch.ts` (SR-19, SDK half). An older `bop-crank` rejects version 3 files.

**For the outside auditor.** U1 (buyback price manipulation) and U2 (the stall rule) are untouched: nobody tried to confirm or disprove them and no attack test was written. No commit on this branch changes the buyback's pricing or the stall rule's logic. Two places touch nearby code: the CPI-2 check runs after each buyback call (it reads the inbox, it does not change what the buyback pays), and phase 5 of the clock-warp lane exercises only the plain 14 day stall lock on the production build. SR-08 (a guardian cancel after claims began) is not fixed: the fix decides who is paid what after a cancel. The default list of pool authorities in `packages/sdk/src/holders.ts` needs the auditor's eye.

### Waiting on the owner

1. **Keep and push this branch, or drop it.** Read it first. A push redeploys the live site and keeper on devnet (see above) and makes everything public. Exact action: say "push" or "drop"; if push, set `EXPECTED_CLUSTER=devnet` on `bop-keeper` first.
2. **The outside audit.** Quotes from two or three firms that audit Solana programs, then the audit, fixes and a re-audit. Hand the auditor `.audit-evidence/2026-12-02/` directly (it sits in the old session's folder and is deleted with that session: move it), and name U1 and U2 as open.
3. **The legal review** (a lawyer; decision 17 follows from it).
4. **The platform fee** (decision 9): a number from 0 to 1,000 basis points for `PLATFORM_FEE_BPS`. The site keeps saying "Fee to confirm" until then.
5. **The approval phrases.** Setting `KEEPER_MAINNET_APPROVED`, `OPS_MAINNET_APPROVED` or the site's phrase is the owner's act alone, after the audit.
6. **The cold-key signing method** (K6, decisions 4 and 10): hardware wallet, Squads multisig, or both, and who holds which role. The ops tool builds unsigned transactions; the signing step is built once this is chosen.
7. **Program decisions before the audit freeze**, each changes what the program does for money or trust: the rewards-key brake (PF2, decision 6); guardian replacement and instant admin changes (PF4's SA-4 and SA-5, decision 7); the early rule, the stall default and which lows and infos to fix (KF4, PF7 with CPI-3, decision 8); how a cancel after claims shares money (SR-08); an emergency stop (P1, decision 5); a security contact (P2, decision 19); the program id, with a separate id for the test build (PF5, A4, decision 3).
8. **Decision 18 is no longer needed**: A5 was done with the validator's own clock warp, without a new test dependency.
9. **Upgrading the devnet program** to the branch's build, if the owner wants the three new checks live on devnet before the audit: a signing act with the upgrade authority.
10. **Site wording**: the mainnet sentences behind "Mainnet wording to confirm".
11. **GitHub and CI**: the solana-verify version; required checks and `autoDeployTrigger: checksPass`; the watcher's variables and an RPC that is not the keeper's.
12. **People and accounts** (decisions 1, 2, 10 to 16): RPC accounts, hardware wallets, the admin holder, a different guardian holder, the multisig signers, an epoch reader, whether holder rewards are in the first mainnet release, and a second person to follow `docs/RUNBOOK.md` once on devnet.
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
