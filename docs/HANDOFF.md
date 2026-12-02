# Handoff, 2026-12-02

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

**Next for Claude Code, needing no decision from the owner** (the report's IDs, in this order): KF1; then the keeper fixes KF2 to KF9; the A5 and A7 test lanes; CI and a verifiable build (A3, I5); the mainnet init and lookup-table script (G6); a signing tool for the hardware-wallet roles (K6); the M2 watcher; the M5 runbook; W1, site wording that says "devnet preview" only on devnet. The owner had not answered "start the fixes?"; a later session started them anyway on a local branch that is not pushed: see section 2a.

**Needs the owner's decisions first:** the program changes PF2 to PF7, P1 and P2 (the report's section 5, decisions 3, 5, 6, 7, 8 and 19). Every program change must land before the audit freeze.

**The owner's own list:** quotes from two or three firms that audit Solana programs; a lawyer; RPC accounts; hardware wallets; naming the admin holder, a different guardian holder, the multisig signers and an epoch reader; the platform fee; whether holder rewards are in the first mainnet release.

**The review's evidence files** (scripts, simulations, mainnet reads, a local proof for U1) are not in git on purpose: the repository is public and one of them demonstrates an unfixed weakness. On 2026-12-02 they sat on the owner's Mac in `.audit-evidence/2026-12-02/` inside the old session's folder (excluded from git), which is deleted with that session unless the owner moves it. They are for the auditor, handed over directly. Everything else needed to carry on is in the report.

## 2a. The mainnet-prep fixes, 2026-12-02 (local branch `claude/mainnet-prep-fixes`, NOT pushed, NOT deployed)

Nine commits on top of 66bf29d. Nothing here is live. Nothing was signed or sent on any network, no key was read, nothing was pushed. The owner has not reviewed or approved any of it: the first step is to read the branch and decide whether to push it.

| Commit | What it does | Report IDs |
|---|---|---|
| 4a220be | Every transaction reader asks for version 1. A recorded mainnet version 1 transaction is the test. | KF1 |
| 03f3a78 | No reward round pays an address nobody can spend from (off-curve owners, a default list of pool authorities). Round files are version 3 and say who was kept out and why. | KF2, SR-02, SR-14 |
| 8efa56f | Round files carry closing accruals and name the round before; `verifyEpochFile` checks the chain; `npm run watch-rounds` recomputes rounds read-only. | KF3, SR-04 (keeper half), M2 |
| 410ed21 | A task has a time budget and a per-tick read cap, so cheap address spam cannot hold the loop; `/healthz` lists overruns. | KF5, SR-06 (part) |
| e6a70f3 | The keeper refuses mainnet without `EXPECTED_CLUSTER=mainnet-beta` and `KEEPER_MAINNET_APPROVED`, refuses shared or wrong hot keys there, and takes a database lock so two copies with the same keys cannot both run. | KF8, KF9, SR-17, SR-18 |
| 07d6d59 | The site says "devnet preview" only while it is configured for devnet (`apps/web/lib/network.ts`). | W1 |
| 0cfa9a4 | Workflow files: `ci.yml`, `program-build.yml` (solana-verify), `watch-rounds.yml` (hourly, off until switched on). `Cargo.toml` names the build container's Solana version. | I5, A3, M2 |
| 0119329 | `npm run ops` (apps/keeper): the mainnet setup and the cold-key actions as unsigned transactions, with a plain-words reader and read-back checks. | G6, K6 |
| (this commit) | These notes and the checklist statuses. | |

**New environment variables** (none is set anywhere; `render.yaml` is unchanged). Keeper: `EXPECTED_CLUSTER`, `KEEPER_MAINNET_APPROVED`, `ALLOWED_OFFCURVE_HOLDERS`, `MAX_INDEX_TX_PER_TICK` (500), `TASK_BUDGET_SECS` (120). Watcher: `WATCH_RPC_URL`, `WATCH_FILES_URL`, `WATCH_MINTS`, `WATCH_LOOKBACK`, `WATCH_ALLOWED_OFFCURVE`. Ops tool: `EXPECTED_CLUSTER`, `OPS_MAINNET_APPROVED`, and the addresses each operation names (apps/keeper/README.md). The three approval phrases are in `apps/web/lib/config.ts`, `apps/keeper/src/guards.ts` and `apps/keeper/src/ops.ts`; setting any of them is the owner's act.

**What deploying this branch would change on devnet, before any mainnet step.** The keeper would write version 3 round files, skip off-curve holders, take the instance lock (it needs the database it already uses) and log a warning that `EXPECTED_CLUSTER` is not set. Set `EXPECTED_CLUSTER=devnet` on `bop-keeper` first. The site reads the same on devnet.

**Checked here** (2026-12-02, Node 24.21.0): SDK 191 tests, 181 pass, 10 skipped (they need the program's test bed), 0 fail; keeper 132 of 132 with a throwaway PostgreSQL; `packages/db` 10 of 10 with the same; site 218 of 218, typecheck and lint clean, and a production build that completes, whose prerendered home, kit and 404 pages carry the devnet wording as before.

**Review pass, same day** (one more commit on the branch): the gates above were re-run from the committed tree with the same counts; the pinned GitHub Action commits were checked against the actions' public tags and match; the four default venue addresses re-derive from their program and seed. One fix: a site build whose configuration is refused no longer calls itself devnet in the fine print or the JSON routes (`CLUSTER_NAME` in `apps/web/lib/network.ts`; site tests now 219). A production build with `NEXT_PUBLIC_CLUSTER=mainnet-beta` and no approval phrase was built and opened in a browser at 1024x768 and 375x812: it says "preview", never "devnet".

**Not checked here.** The program tests and the keeper end to end (no `target/` and no snapshot under `scripts/spike/fixtures` on this clone, and the disk had under 1 GB free; `.keys/` with the local test program keypair is present). The three workflow files have never run; Docker and solana-verify are not installed. The ops tool has only run in unit tests: never against a local validator, devnet or mainnet, and no hardware wallet or multisig has signed its output. The keeper's guards and lock were not tried against a real node or on Render. No browser pass, `lint.mjs` or `inspect.mjs` for the wording change, and no build with a cluster other than the default.

**Left for the outside auditor, untouched on purpose:** U1 (buyback price manipulation) and U2 (the stall rule). Nobody tried to confirm or disprove them, and no attack test was written.

**Next, needing no owner decision:** the A5 and A7 test lanes; the rest of KF5 (index from the program's history; the early-window read); KF6's keeper-side alert and the `/healthz` trim; the remaining lows in KF7; a durable-nonce option and a signing path for the ops tool; the M5 runbook; a local-validator run of the ops tool and of the keeper's guards; poomp's persona wording (`docs/DEPLOY.md`).

**Needs the owner:** read and push (or drop) this branch; KF4 (decision 8, the early rule); PF1 to PF7 (program changes, which move the audit freeze); the mainnet sentences behind "Mainnet wording to confirm"; the solana-verify version; required checks and `autoDeployTrigger: checksPass`; the watcher's variables and an RPC that is not the keeper's; whether the default list of pool authorities in `packages/sdk/src/holders.ts` is the list they want. The Mac's disk was 96 to 99% full during this work, which stopped several checks: free space before the next session.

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
