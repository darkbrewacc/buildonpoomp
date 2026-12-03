# Post-quantum: what this launchpad can and cannot do

Checked 2026-12-03 against branch `claude/mainnet-prep-fixes`.
- The web facts come from primary sources and from TLS handshakes made from the owner's Mac that day, except the Edge and Safari defaults, which come from Cloudflare's table. A second reader re-checked them.
- A third reader then checked this whole document against the code and the sources. Its corrections are included.
- A second check by three readers found 36 more problems. Each was re-checked against the code and the sources: 25 held in full, 11 in part, and none was refuted. All are corrected here.
- None of the changes proposed here has been built.

## Short answer

The launchpad cannot be made fully post-quantum today, by this project or by anyone building on Solana.
- Every Solana wallet and every transaction is signed with Ed25519, and every wallet address is the public key itself.
- A large enough quantum computer breaks Ed25519 (Shor's algorithm). It could therefore take a wallet's key from its address alone, without waiting for a signature.
- Solana has no post-quantum transaction signature yet. Even the v1 format (SIMD-0385, live since 2026-09-15) needs an Ed25519 signature from the fee payer.

The Solana Foundation published its plan on 2026-12-03 ("Solana Is Going Post-Quantum"):
- **Assets, target 2027-03-31.**
  - A new native program will let key holders pre-register post-quantum recovery keys for their accounts. If a signature scheme breaks, the network is to stop accepting it and move to a key the holder still has.
  - The Foundation says wallets made from a seed phrase can still prove ownership after a break, with Ed25519-PoKoS. Anza's code for it is an experimental prototype. As written, it proves its own key derivation, not the BIP-39 and SLIP-0010 path that wallets use, so how existing wallets will be covered is not yet shown.
  - For keys imported without a seed, the Foundation says a separate migration path will be detailed soon.
- **Consensus, target end of 2027.** Post-quantum consensus.
- **Its advice.** Asset owners need do nothing today. Developers should plan to support backup-key registration and Ed25519-PoKoS proofs. Custodians should plan to register backup keys for the accounts they manage.
- **What is not there yet.** These are targets, not shipped features, and how the switch will work is not published.

What the launchpad can do:
1. Keep its hash-based parts, which already resist quantum computers.
2. Store only a hash of the held-share claim key (F7, below), the one key on chain guarding money that nobody will register a backup key for. It is a small program change before the audit freeze. Leaving F7 as it is remains a sound choice.
3. Register backup keys for the keys it holds once Solana's program ships, and keep each role movable.
4. Never say on the site that the launchpad is post-quantum. Every wallet and transaction is still Ed25519, so it would be a false promise.

## Already resistant

Hashes lose only part of their strength to a quantum computer (Grover's algorithm), so 256-bit hashes stay strong. These constructions need no change:
- **Merkle claim proofs.** keccak256, with leaves and inner nodes kept apart. The program (`programs/vault/src/util.rs`) and the SDK (`packages/sdk/src/merkle.ts`) build them the same way.
- **The sampling commit and reveal.** keccak256 commitments over HMAC-SHA256 seeds (`programs/vault/src/h_milestones.rs`, `packages/sdk/src/rewards.ts`).
- **Round files.** Each is committed on chain by its keccak256. From a coin's second fee round on, each also names the previous round's hash.
- **Program addresses (PDAs)**, such as the inbox and the vault. They are off the curve, so no private key exists to recover.

The Merkle proofs, the sampling and the round files are still only as safe as the Ed25519 rewards authority, which posts the roots, the round commitments and the sample commitments. The program addresses are only as safe as the program and the Ed25519 keys that steer it. All four are only as safe as the Ed25519 upgrade authority, which can replace the program.

**HTTPS.** Where hybrid post-quantum key exchange (X25519MLKEM768) is negotiated, traffic recorded today stays secret later.
- **Browser to `buildonpoomp.fun` and `dashboard.render.com`.**
  - Both negotiated it in handshakes from the owner's Mac. For the site, that is because Render's edge is Cloudflare; which edge serves the dashboard was not checked. Render documents none of this.
  - Browsers that offer it: Chrome and Edge 131+, Firefox 132+ on desktop (145+ on Android), and Safari 26+ according to Cloudflare's table.
  - On the dashboard it protects the API keys and other secrets pasted there, but only from the browser to the dashboard's edge. The hops behind that edge were not checked.
  - It cannot stop a quantum attacker from taking a pasted Ed25519 key's signing power from its on-chain address. On that hop it does keep the 32-byte private key itself secret, which the address does not give away. Whether a proof of ownership after a break could rest on that key is not published.
- **Node to the RPC.**
  - `render.yaml` pins Node 24.21.0, whose official build bundles OpenSSL 3.5.8 and offers X25519MLKEM768 by default. The project never turns it off.
  - From the owner's Mac, Helius and a test QuickNode name negotiated it.
  - The Solana Foundation's public RPC and Triton's devnet did not. Triton's mainnet did in about 3 to 6% of handshakes.
  - None of this was run on Render: the keeper has never started there, and poomp is parked.

The certificates are still classical (ECDSA P-256). Hybrid TLS keeps sessions secret, but it does not prove who the server is against a future quantum attacker.

## Fixed by Solana and others

- **Every wallet and fee payer is Ed25519.** That covers users, launchers, the keeper key, the rewards key, the admin, the guardian, the treasury and the upgrade authority. Hardware wallets and multisigs do not change it, because their members' keys are Ed25519 too.
- **No mainstream wallet was found offering post-quantum signing for Solana.** Searches found none for Phantom, Solflare, Backpack or Ledger's Solana app; this is absence of evidence only. Blueshift's Winterwallet, a hash-signature wallet program, is on mainnet. It is unaudited and upgradeable by one Ed25519 key. By 2026-12-03, 25 transactions had invoked it, and 16 of them succeeded.
- **Other parties' keys stay classical.** That means pump.fun's programs and their upgrade authority, USDC's authorities, and the validators.

The program checks signers, not signature types (Anchor `Signer` and `has_one`). If Solana's switch keeps each account's address and lets its registered key sign for it, the role checks keep working. Whether the switch works that way is not published. Four places to recheck when it is:
- `observe_market` refuses a transaction that holds any instruction other than compute-budget ones. A switch that adds an instruction would break it.
- Every launch has a brand-new mint keypair sign each of its transactions: the one launch transaction, or both of a two-transaction launch, and the coin's transaction again if the site resends it (`finishLaunch`). In a two-transaction launch the mint's address is public from the first transaction until the coin exists. A quantum attacker who took the key in that gap could create the coin first under another creator. The launcher would then have to close the vault, which could never bind (low).
- Every transaction the project builds is legacy or v0, capped at 1,232 bytes: the SDK and so the site (`MAX_TRANSACTION_BYTES` in `packages/sdk/src/constants.ts`), the keeper (`apps/keeper/src/chain.ts`) and the ops tool (`apps/keeper/src/ops.ts`).
  - Of the schemes in the Foundation's table, only a Falcon-512 signature without its public key (666 bytes) is under that. ML-DSA-44 signatures are 2,420 bytes and SLH-DSA-128s signatures 7,856. The v1 format allows 4,096 bytes, still too few for SLH-DSA-128s.
  - If backup keys must sign inside each transaction, these builders need v1. The keeper signs with its own keys in code, so it would also need a post-quantum signer, and item 2 below would be more than ops for the keeper and rewards keys.
- The site's upload check. Every launch from the site starts with the wallet signing a message, and the server accepts only a 64-byte Ed25519 signature from the 32-byte address (`verifyWalletSignature` in `apps/web/lib/server/metadata.ts`). If wallets sign messages with another scheme after the switch, no launch could start from the site.

## What this project controls, ranked

1. **The F7 held-share claim key: one small program change, recommended.**
   - **Today.** `register_held_share` stores a random Ed25519 public key on chain (`HeldShare.claim_key`), and its event carries the key too. `claim_held_share` accepts that key's signature for 30 to 730 days (`MIN_HELD_DEADLINE_SECS`, `MAX_HELD_DEADLINE_SECS`); the site offers 90 days unless the launcher changes it. The new wallet is inside the message the key signs. So a relay, the site's RPC provider included, can delay a claim or block it until the deadline, but it cannot take it.
   - **Why this key.** It lives only inside a link, not in a wallet that could register a backup key for it. It was made from random bytes, not from a seed phrase. No source says whether Solana's paths will cover such a key.
   - **What a break would do to it.**
     - Before Solana's switch, whoever could break Ed25519 could take the key from the chain and claim every open share. The same attacker could take any wallet, so there F7 is not the weak point.
     - After the switch, the Foundation says the network stops accepting a broken scheme. If keys made from random bytes are not covered, an open share could then never be claimed, and at its deadline its money would go to buy and burn: the teammate loses the share, and nobody steals it. If such keys may keep signing, open shares could be stolen while wallets with backup keys are safe. That is where F7 would be the weak point.
     - Anza put the chance of a quantum computer that breaks it within five years at 3 to 5% (April 2026).
   - **The options.** Three reviewers weighed them: as a security engineer, as the auditor, and for the owner. The first two recommend (a). The third recommends (b) and ranks (a) second, as a cheap hedge.
     - **(a) Keep only a hash of the claim key on chain: recommended.** The program would store keccak256 of a domain tag and the public key in the same 32 bytes, instead of the key, and the claim would compare the hash of its signer.
       - The key still signs, so nothing changes for a teammate or a relay: a relay can still only delay or block a claim. Neither the launch transaction nor the account grows.
       - The key would reach the chain only in its claim, which uses it at once. Until then, anyone reading the chain sees only a hash, and matching it would take a keccak256 preimage. That also covers the case where keys made from random bytes may keep signing after the switch.
       - Some risk remains. A party with a quantum computer in the claim's path, such as the site's RPC provider, could still take the share if it broke the key while holding the claim back. A claim that is sent and then fails or is dropped has shown the key: to the RPC, to the wallet's own services and, if it failed on chain, to everyone. That share is then back to today's level until it is claimed. After a strict switch it ends like today: an open share could never be claimed.
       - A mistake in it costs claims, not money. If the program and the SDK hash differently, every claim fails and each open share goes to buy and burn at its deadline. One shared test vector and the end-to-end held-share suite guard against that.
       - It changes about 10 lines in the program, plus the SDK, the site's pre-check, the event, the IDL and the tests; renaming the field touches more. It is new in this review, so it needs the same review rounds before it reaches the auditor. Estimates: one to two days of work, and under a day of audit.
     - **(b) Leave F7 as it is for the audit.** Nothing changes before the freeze, and each open share's key stays readable on chain until the share is claimed or expires. Revisit when Solana publishes its recovery-key program and its path for keys made without a seed phrase. The site might then register a backup key for each new claim key, with no program change, but only if Solana lets a registered key sign for an address that holds nothing. Cutting the 730-day limit would shorten only the longest exposures; the site already offers 90 days. The third reviewer picks this to keep the freeze for classical fixes with money at stake, such as U1 and U2.
     - **(c) A one-time hash-based signature over the share and the new wallet: the right shape later, not now.** It is the only option that also stops a quantum attacker in the claim's path, and it still works if Ed25519 is switched off. But:
       - Blueshift's `solana-winternitz` 0.3.0, with an 849-byte signature and about 34,800 compute units to verify, is unaudited and was published 2026-11-14. The site would also need a matching signer. A verifier written in the program to a published standard would be easier to audit, but would cost far more compute (an estimate).
       - The claim would come close to the 1,232-byte limit: about 1,140 to 1,150 bytes, counted by hand. Keeping the Ed25519 key as a second signer would put it about 2 bytes over with the site's compute-limit instruction.
       - Nothing could stop a teammate from signing for a second wallet, say on another device. Whoever saw both signatures could then forge a claim in about 2^45 hashes, and the RPC sees a signature even when preflight fails. On its own, that or a bug in the verifier would allow a theft that needs no quantum computer. Beside the Ed25519 key, either would only drop a share back to today's level.
       - `HeldShare.kind` lets a second kind of share come later, as its own audited upgrade.
     - **(d) Solana's own paths.** The Foundation says Ed25519-PoKoS covers keys made from a seed phrase, and that keys imported without a seed get a separate path, to be detailed. Whether either covers F7's keys is not published. So under every option this is something to recheck when it is published, not a fix by itself.
     - **Withdrawn: the two-step hash claim proposed earlier.** It would store keccak256 of the link's secret; a claim would commit to the secret, the new wallet and the share, wait, then reveal the secret. To stop a future attacker it creates a present one:
       - The site sends every transaction through one RPC (`NEXT_PUBLIC_RPC_URL`), so that provider sees each reveal before the network does. It could hold back the reveal and every resend from the site while its own commitment ages, then claim the share itself. Sending reveals through more than one independent RPC would narrow this, but not remove it.
       - From its first reveal, the claimant has one wait to land a reveal. The site learns that a reveal cannot land only when its blockhash expires, about 150 blocks (about a minute) after it was built, and a new reveal needs the wallet to sign again. So the wait must be several times longer than a blockhash's lifetime plus the time to sign.
       - Anyone who sees a commit can send the same one, so a commit must never change an account that already exists, its payer must get no power over it, and while the share is open only the claim that uses it may close it.
       - A commit made less than one wait before the deadline can never finish, so the claim window would close one wait early.
       - It would be the widest change: a new instruction and account, a two-step site flow, and at least five SDK modules. Leaving out the post-quantum notes, 46 files mention the claim key, 36 of them by a code name such as `claim_key` or `claimKey`.
       - Its one advantage: if Solana switches Ed25519 off and gives keys like this no path, its claims would keep working without an upgrade.
   - **If Ed25519 is switched off.** Under (a) or (b), an upgrade could still let a link holder claim by proving the link's seed behind a commit and a wait, because a quantum attacker gets the key's signing scalar, not the seed. It is not designed, and it would bring back the withdrawn design's relay risk.
   - **No code at all.** Decision 8 already lets the owner keep claim links off in the form at launch.
   - **Shares registered before any later fix** keep their Ed25519 key on chain until they are claimed or expire. The site never stores link secrets, so a later fix helps only new links.

2. **Backup keys: ops, once Solana's program ships (target Q1 2027).** Register post-quantum backup keys for the keys the project holds: the admin, guardian, rewards, keeper, upgrade authority and treasury keys. For a multisig, each member registers for their own key. This is the custodian step in the Foundation's advice. If backup keys must sign inside each transaction, the keeper and rewards keys also need code: v1 transactions and a post-quantum signer in the keeper (see the recheck list above).

3. **The roles and the upgrade authority: no program change now.**
   - **The roles can move later.** Each role is a signer check, so a program address can hold it later and sign through CPI, as a multisig vault does.
     - The rewards authority also pays the rent for each round account, so whatever holds it must be able to pay through CPI, as a Squads vault can.
     - The keeper signs every round and every sampling step with `REWARDS_KEYPAIR` itself. On mainnet it refuses to start unless that key is the rewards authority (`apps/keeper/src/guards.ts`). Moving this role to a program address therefore also means changing the keeper.
     - Nothing should be added that requires a role to be a wallet on the curve.
   - **The lookup table.** `table-freeze` before mainnet removes the table authority's power over the lookup table (`TABLE_AUTHORITY` in `npm run ops`; the devnet script in `docs/DEPLOY.md` uses the deployer). This is already planned.
   - **The upgrade authority.** Making the program immutable would remove the upgrade key, and with it the fix path (MONEY-09). The ops tool cannot build that step: `set-upgrade-authority` always names a new authority.
   - **A post-quantum second factor inside the program is possible, but not recommended yet.** It would be a post-quantum signature from the admin or the guardian over the whole instruction, its accounts as well as its arguments. The guardian's instructions take no arguments, so a signature over the arguments alone would bind nothing and could be reused. The program would also store a counter, so that each signature works only once. A Winternitz key must sign only once, so each action would also commit the next key. The verifiers are all unaudited:
     - Winternitz: about 35,000 compute units, published 2026-11-14.
     - XMSS: about 36,500 compute units with 256 signatures per key, published 2026-11-14. It is Blueshift's own variant over Keccak-256, not compatible with RFC 8391, so it is not the XMSS that SP 800-208 approves.
     - Falcon-512: about 175,000 compute units, first published May 2026.

     Squads has reported a mainnet test of Falcon-512 member signing. It is not released and could not be verified.

4. **The holder rule (SR-02).** An owner off the curve never counts as a holder unless allowlisted (`packages/sdk/src/holders.ts`). The allowlist lifts only that rule. An owner whose own account is executable or belongs to a program other than the System Program never counts, allowlisted or not (`findProgramOwned` in `apps/keeper/src/snapshot.ts`). So the allowlist can bring a vault wallet back only if its address has no account or a System-owned one. A holder who moves coins into an app-level post-quantum vault wallet, which is a program address, would therefore drop out of rewards. The plan registers backup keys for existing accounts, which suggests wallets keep their addresses, though this is not published. Revisit when such vault wallets are in real use.

5. **Secrets: ops, no code.** NIST IR 8547 says approved symmetric primitives that provide at least 128 bits of classical security are believed to meet at least Category 1, the lowest of its five post-quantum categories. So a secret with 128 or more random bits is enough. A typed phrase may have far fewer, and the `SAMPLE_MASTER_SECRET` check accepts any text of 32 characters or more. Generate it with `openssl rand -hex 32` (256 bits).

6. **The program id: low, no change suggested.** A quantum attacker could take a program's keypair from its published id and deploy at that address first. The plan uses one id on devnet and mainnet (`docs/DEPLOY.md` section 4.2). The id is committed before the devnet deploy, so while the repository is public, the id is public from the push of that commit until the mainnet deploy. Changing that is owner decision 3 (the program id).

## Not post-quantum, and not encrypted at all

As `render.yaml` configures it, the database link is unencrypted. The live settings were not checked.
- The site, the keeper and the migrations turn TLS on only with `DATABASE_SSL=true`, or when the URL or `PGSSLMODE` asks for it. poomp's clients take it only from the URL or `PGSSLMODE`.
- `render.yaml` sets none of these, and Render's internal URL carries no `sslmode`.

Turning TLS on would encrypt the link without authenticating it, and it would still not be post-quantum:
- Render's internal certificates are self-signed. Turning TLS on there therefore means turning certificate checks off: `DATABASE_SSL_REJECT_UNAUTHORIZED=false`, or `PGSSLMODE=no-verify` for poomp.
- PostgreSQL 17, which `render.yaml` pins, takes a single curve. PostgreSQL 18 and later take a list, but no Render setting for it was found.

This is listed because the check found it. It is not a quantum issue.

## Standards, for dates

- **NIST IR 8547, final October 2026.** EdDSA, which covers Ed25519, and ECDH are deprecated after 2030 and disallowed after 2035.
- **Approved post-quantum standards.** ML-KEM (FIPS 203), ML-DSA (FIPS 204), SLH-DSA (FIPS 205), and the stateful hash-based LMS and XMSS (SP 800-208). Falcon (FIPS 206) is still being written.
- **RFC 10024 (August 2026)** standardizes X25519MLKEM768 for TLS 1.3.

## Not verified

- **The hops behind the edge:** Cloudflare to Render's origin, and Render's proxy to the app. For the dashboard, which edge it uses and every hop behind it.
- **Render's OpenSSL.** Which OpenSSL Render's Node runtime links. In a Render shell, `node -p process.versions.openssl` should print 3.5 or later.
- **Two browsers.** Safari 26 by Apple's own word (Apple says only that Safari is rolling out support), and Firefox on Android.
- **Real QuickNode and Triton customer endpoints.** Made-up names under their certificates were tested.
- **The database.** The live settings, and what Render Postgres negotiates.
- **The wallet survey.** It found only absence of evidence.
- **Solana's switch.** How the switch to backup keys will work, and whether it covers keys imported without a seed or made from random bytes, such as the F7 link's. Whether Ed25519-PoKoS will cover keys that wallets derive through BIP-39 and SLIP-0010.
- **The Squads Falcon-512 test.**
- **The F7 options.** None was built or measured. The claim's size under (c) and the days of work for (e) are estimates. Whether a registered backup key could sign for a claim key, an address that holds nothing, depends on Solana's switch.
