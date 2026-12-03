# Runbook: off switches and incidents

Checklist item M5 in `docs/MAINNET_READINESS.md`. Written 2026-12-03 on the `claude/mainnet-prep-fixes` branch.

**Status of this document.** Every command below exists in the repository and was run against a local validator (`apps/keeper/test/e2e/ops-guards.e2e.ts`), not against devnet or mainnet. Nobody other than the author has followed it yet. M5 is not done until the owner and a second person have followed it once on devnet (section 9).

Nothing here needs a key on the machine that builds a transaction. The cold-key tool (`npm run ops`, from `apps/keeper`) prints unsigned transactions; the holder of the key signs them on the device that holds the key.

## 0. Fill these in before mainnet

These are the owner's to decide. They are slots, not suggestions.

| Slot | Value |
|---|---|
| Who holds the guardian key, and a second person who can reach them | To confirm |
| Who holds the admin key | To confirm |
| Who holds the upgrade authority (multisig members and threshold) | To confirm |
| Where the alerts go (the outside monitor of `/healthz`, the watcher's schedule and who it pages) | To confirm |
| How quickly the guardian must be able to sign (a cancel works until the round expires, but only a cancel in the first 24 hours, before claims open, saves everything) | To confirm |
| Where the audited binary's hash is written down | To confirm |
| Where the database backups are and who can restore them (M4) | To confirm |

## 1. The signals

| Signal | Where | Means |
|---|---|---|
| `"attention": true` | `GET /healthz` on the keeper | There is an alert or a task ran over its time. Read `alerts` and `overruns` in the same answer. The HTTP status stays 200 while the loop is alive, so point the monitor at this field as well as at the status code. |
| HTTP 503 | `GET /healthz` | The loop has stalled or is stopping. |
| A task with `"failing": true` | `GET /healthz`, under `tasks` | That task's last pass failed. `errorCode` is one of `rpc`, `database`, `transaction_version`, `program`, `timeout`, `other`. The error's own text is in the service log only, never in `/healthz`. |
| A log line whose `msg` begins with `ALERT` | The keeper's log. Its lines are JSON, so search for `"msg":"ALERT`, not for a line that starts with the word. | Something a person must look at. The cases that also set `/healthz` `attention`: `foreign_round`, `round_mismatch`, `round_closed_unseen`, and a pass that ran out of its time budget. Other `ALERT` messages (a milestone with no eligible holder, a refused claim, an index that cannot read a transaction, and more) are in the log only: this list is not complete. |
| Exit code 1 and lines starting `ALERT` on stderr | `npm run watch-rounds` | The independent watcher found a round on chain with no published file, a file that does not hash to the round's commitment, or a file that does not recompute. |
| `upstream` flags | `GET /healthz` | pump.fun's programs or fee settings are not what this code was written for. |
| The keeper exits at start with a refusal | The keeper's log | The mainnet guard (wrong cluster, missing approval, a shared or wrong hot key) or the instance lock (a second copy). |

Run the watcher at least hourly, somewhere the keeper does not run, with its own RPC URL:

```
WATCH_EXPECTED_CLUSTER=<devnet or mainnet-beta> WATCH_RPC_URL=... BOP_VAULT_PROGRAM_ID=... WATCH_FILES_URL=https://<the keeper's public address> npm --prefix apps/keeper run watch-rounds
```

It holds no key and writes nothing. `WATCH_MINTS` narrows it to some coins; `WATCH_LOOKBACK` sets how many of each coin's newest rounds it checks (default 8). It stops if the node is not the cluster named in `WATCH_EXPECTED_CLUSTER`, and it exits 1 when it found no vault at all or no vault for a `WATCH_MINTS` entry: a run that checked nothing is not a pass. Its first line says how many rounds it did not look at (closed, or older than the lookback). On mainnet set `WATCH_MIN_FILE_VERSION=3` and `WATCH_REQUIRE_BUCKET=yes`: an older file version, or a round whose posted event cannot be read, is then an `ALERT` and not a note.

## 2. Off switches

| To stop | Do this | What it does not stop |
|---|---|---|
| New launches from the site | `NEXT_PUBLIC_LAUNCH_ENABLED=false` on `bop-web`, "Save, rebuild, and deploy" | The program is public: anyone can still call it directly. |
| "Poke the vault" buttons | `NEXT_PUBLIC_CRANK_ENABLED` unset or not `true`, same button | The instructions stay public on chain. |
| The trade tab | `NEXT_PUBLIC_TRADE_ENABLED` unset or not `true`, same button | Trading on pump.fun itself. |
| The keeper sending anything | `DRY_RUN=true` on `bop-keeper`, or **Suspend** the service | Coins keep trading; fees wait in each vault. Every crank except posting a rewards round is open to anyone (`bop-crank`, section 5). |
| One bad or forged rewards round | The guardian cancels it (section 3) | Other rounds: cancelling is one round at a time. |
| A rewards-authority change you did not expect | The guardian vetoes it: `npm run ops -- build veto-rewards-authority` with `GUARDIAN` set | The current rewards key keeps the role. |
| poomp | `POOMP_KILL_SWITCH=true` on `poomp-tick`, or suspend the cron job | Nothing else. |
| The whole program | There is no pause (owner decision 5 in `docs/MAINNET_READINESS.md`). The only stop is a program upgrade signed by the upgrade authority. | |

`DRY_RUN` and `POOMP_KILL_SWITCH` are not in `render.yaml` on purpose, so a blueprint sync cannot switch them back.

## 3. A round the keeper did not post, or a wrong round

**How you find out.** The keeper logs `ALERT: ...` with code `foreign_round` or `round_mismatch` and `/healthz` shows `attention: true`; or the watcher exits 1 naming the coin and the round.

**Treat it as a stolen rewards key until shown otherwise.** The guardian can cancel a round until it expires. Claims open 24 hours after the post, so only a cancel inside those 24 hours saves everything; a later cancel still saves what is unclaimed.

1. Confirm it. On a machine that is not the keeper's: run the watcher (section 1). Note the coin (`MINT`), the asset (0 fee round, 1 dev-token round) and the round id it names.
2. Find who paid for the round: the `payer` field of the round's epoch account, read on an explorer or with the SDK's `getRewardEpoch`. `cancel-round` needs it as `ROUND_PAYER`; the program refuses any other.
3. Build the cancel, unsigned:

   ```
   RPC_URL=... BOP_VAULT_PROGRAM_ID=... EXPECTED_CLUSTER=<cluster> \
   GUARDIAN=<guardian address> MINT=<coin> ROUND_PAYER=<payer> ASSET=<0 or 1> EPOCH_ID=<id> \
   npm --prefix apps/keeper run ops -- build cancel-round
   ```

   On mainnet the tool also needs `OPS_MAINNET_APPROVED` set to the phrase in `apps/keeper/src/ops.ts`.
4. Read it back on a second machine before signing: `BOP_VAULT_PROGRAM_ID=... npm run ops -- explain <base64>`. Read the `argument` lines (the keys and numbers the transaction sets are there, not in the account list) and compare the last line, `message sha256`, with the one `build` printed.
5. The guardian signs and sends it. A built transaction stops being valid about a minute after it was built: build it when the guardian is ready.
6. Check: the round's account is gone, and the vault's holder bucket is back up by the round's total. Run the watcher again; it should exit 0 for that coin.
7. Repeat for every round the watcher names. There is no batched cancel (finding MONEY-01; a design is owner decision 6).
8. Rotate the key (section 4).

Tested locally: a round posted with a copy of the rewards key is raised by the keeper, named by the watcher, cancelled by the guardian with the money back in the holder bucket, and a key that is not the guardian is refused by the program.

**Known limit.** Cancelling returns the money to the bucket, but the keeper's own record of what each holder is owed (accruals) is not rolled back by a cancel (finding SR-08, open). After cancelling a round the keeper itself posted, do not let the keeper post the next round for that coin until someone has checked its accruals against the last good round file.

## 4. A stolen or lost key

| Key | What the thief can do | What to do |
|---|---|---|
| Rewards key (hot, on Render) | Post rounds that pay themselves, from the holder bucket and fired dev tranches. Cannot touch other buckets. | 1. Guardian cancels every open forged round (section 3). 2. Admin proposes a new rewards authority: `ops build update-platform` with `ADMIN` and `NEW_REWARDS_AUTHORITY`. It takes effect after 48 hours, when anyone sends `apply_rewards_authority`: `PAYER=<any funded address> npm --prefix apps/keeper run ops -- build apply-rewards-authority`, signed by that payer. Nothing sends it on its own. 3. During those 48 hours the old key still works: keep the watcher running and keep cancelling. 4. Replace `REWARDS_KEYPAIR` on Render, and assume the database password leaked with it. |
| Keeper fee key (hot) | Spend that wallet's SOL. No role in the program. | Replace `KEEPER_KEYPAIR`, move what is left. |
| Admin key | Change the treasury and the platform fee at once (new vaults only for the fee), propose a rewards key (48 hours, guardian can veto), hand the admin role on. Cannot touch holder, team, reserve or buyback buckets. | Guardian vetoes any pending rewards authority. If the thief has not moved the role: the admin proposes a new admin (`NEW_ADMIN`), the new key accepts (`ops build accept-admin`). If the role is gone: only a program upgrade recovers it. |
| Guardian key, stolen | Veto every rotation, cancel every round, keep the role. Cannot move money. | If you still hold it: `ops build set-guardian` with `NEW_GUARDIAN` (both keys sign). If not: only a program upgrade (finding SA-4; a replacement path is owner decision 7). |
| Guardian key, lost | Nothing can cancel a round or veto a rotation. | A program upgrade. Until then the 24 hour brake does not exist: consider `DRY_RUN=true`. |
| Upgrade authority | Replace the program. | Out of scope for a runbook: this is why it is a multisig (K1). |

The program keeps the three roles with three keys: it refuses an admin that is the guardian, the rewards authority or a pending one of either, and the same the other way round (SA-2). One consequence: a key that is the pending rewards authority cannot be proposed as admin in the same `update-platform` that withdraws it. Withdraw it in one transaction, propose it in the next.

## 5. The keeper is down, or Render is

Coins keep trading. Fees wait in each vault. Posted rounds stay claimable.

1. Anyone can run every crank except posting a rewards round:

   ```
   npm --prefix apps/keeper run crank -- --help
   ```

   It reads one keypair file named with `--keypair` (any funded wallet; never the rewards key). On mainnet it is not switched on yet (checklist item G2).
2. Rewards rounds wait until the keeper is back. Nothing is lost: the bucket keeps filling.
3. When the keeper comes back it reconciles by itself: a round it sent that landed is confirmed, one that cannot land any more is given up and posted again on a later pass.
4. If the keeper will not start, read its first log lines: section 6.

## 6. The keeper refuses to start

| The log says | Cause | Do |
|---|---|---|
| The node is another cluster than `EXPECTED_CLUSTER` | Wrong `RPC_URL` or wrong `EXPECTED_CLUSTER` | Fix the one that is wrong. Do not unset `EXPECTED_CLUSTER`. |
| mainnet-beta is refused | `KEEPER_MAINNET_APPROVED` is not set to the approval phrase (`apps/keeper/src/guards.ts`), or one of the mainnet conditions it lists is not met (https RPC, a separate rewards key, `SAMPLE_MASTER_SECRET`, a hot key that is the admin or the guardian) | Only the owner sets the approval. Fix the named condition; do not work around it. |
| Another keeper holds the instance lock | A second copy with the same keys on the same database | Find and stop the other copy. Two keepers would both post rounds. |
| `ALERT: the instance lock was lost` and the keeper stops | Database restart or network | It stops on purpose, so two keepers never run with the same keys. Start it again; it takes the lock when the old connection is gone. |
| Database migration checksum | A migration file that was already applied was edited | Restore the file. Never edit an applied migration. |

## 7. The keeper runs but something is wrong

| Sign | Likely cause | Do |
|---|---|---|
| `errorCode: "rpc"` on several tasks | The RPC provider | Check the provider; switch `RPC_URL` to the fallback. Nothing is lost while it waits. |
| `errorCode: "database"` | PostgreSQL | Check `bop-db`. If data is lost, restore (M4), then let the keeper re-index; see the limit below. |
| `errorCode: "program"` after a pump.fun change, or `upstream` flags set | pump.fun changed a program or a fee setting | `DRY_RUN=true` until someone has read the change. `docs/pump-fun-modifiable-surface.md` lists what they can change. |
| `overruns` not empty | A pass ran out of its time budget (`TASK_BUDGET_SECS`) | It continues with the coins it did not reach. If it never catches up: more coins than one keeper serves in time (finding SR-06). |
| A claim keeps failing | One leaf that cannot pass | The keeper retries it on its own, less and less often, and pays the rest of the batch (SR-13). No action unless it is every leaf. If it is every leaf (a node that is behind, an empty fee wallet), fix the cause and restart the keeper: the waits it built up, as long as 6 hours a leaf, are held in memory and a restart clears them. |
| `round_closed_unseen` | A round was posted and closed without this keeper seeing its file | Read the coin's history on an explorer. If nobody you know posted it: section 3 and 4. |

**Known limit, database loss.** Accruals (what each holder is owed and not yet paid) live in the database and in the chain of published round files. After a restore from an older backup, do not let the keeper post until the newest round files have been checked against the chain with the watcher.

## 8. The site

| Problem | Do |
|---|---|
| The site is down | Coins and vaults are on chain and unaffected. Metadata and pictures are served from this domain: while it is down a coin's name and picture do not load elsewhere. Restore `bop-web` first. |
| A wrong value was compiled in | `NEXT_PUBLIC_*` values are part of the build: fix it and "Save, rebuild, and deploy". |
| The site names the wrong network | It cannot name mainnet without the approval phrase in `apps/web/lib/config.ts`; a refused build says "preview" and names no network. |

## 9. Rehearsal (not done)

To close M5, on devnet, a person who is not the owner follows this list with this document open and nothing else, and writes down every place it was unclear:

- [ ] Find `attention` in `/healthz` and say what it means.
- [ ] Run the watcher and read its result.
- [ ] Build, explain and have the guardian sign a `cancel-round` for a round posted on purpose.
- [ ] Build and have the guardian sign a `veto-rewards-authority` for a proposal made on purpose.
- [ ] Propose a new rewards authority, wait out the 48 hours, apply it with `ops build apply-rewards-authority`, replace the key in the service.
- [ ] Switch launches off and on again from the dashboard.
- [ ] Set `DRY_RUN=true`, see the keeper stop sending, remove it.
- [ ] Start a second keeper against the same database and see it refused.
- [ ] Stop the keeper and run `bop-crank` with an ordinary wallet.
- [ ] Restore the database from a backup (M4) and run the watcher before the keeper posts again.
