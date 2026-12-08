# The coin scanner: design

Asked for by the owner on 2026-12-08: show every coin pump.fun shows, and on each coin's page the labelled wallets ("KOLs") that bought, the 100 largest buyers, the number of holders, bundled buys and snipers, as close to real time as the data source allows.

Status: **the data backbone is built and tested locally; nothing is deployed, switched on, or reading mainnet.** Section 7 lists what waits on the owner. Section 8 (labelled wallets, the whale rule, the scanner's own network) was added after the owner's answers of 2026-12-08; its data side is built and tested the same way, and no request to the provider it names has ever been made.

## 1. What it is, in one paragraph

A second indexer beside the vault keeper. It reads pump.fun's own programs (the bonding curve program and PumpSwap), not this platform's vault program, so it sees every pump.fun coin whether or not it was launched here. It stores one row per coin, one row per trade for a retention period, one running total per coin and wallet, and a holders snapshot per coin. The site reads those tables only: a page view makes no chain read.

## 2. The line it does not cross

The scanner prints **facts with their measuring rule and the slot they were read at**. It prints no score, rating, verdict, "safe" or "risky", no alert, no price target and no buy or sell advice (CLAUDE.md, "Words on the site"). "Guides traders" in the request is met by showing what is on chain, plainly, never by telling anyone what to do.

- A wallet is a wallet, not a person. Every list of wallets says so.
- "Bundled", "sniper" and "KOL" are the owner's words. Each one is printed only next to its rule (section 4), never beside a judgement.
- A label is printed only with a public page that says where it comes from. For a label a person added that page is the source itself; for a provider's label it is the provider's page about its lookup, which says how the label was made and shows nothing about the one wallet (the answer itself needs the provider's key). The site words the two differently. With no label rows the site prints a marked slot, never a made-up name.
- No figure is invented: a figure that was not measured prints "Not measured yet."
- A coin's name and ticker are its creator's words, not the site's. They print only under a label that says so ("Name its creator gave it" and "Ticker its creator gave it" in a coin's facts, "Coin, as its creator named it" over the list's column), never as a heading, a first sentence or a page title. A coin's view is headed "Coin" and its shortened mint, and so are its title and share card. A name or ticker that fails the house word list, mixes alphabets, uses look-alike letters or holds a link prints as the shortened mint.

## 3. Data

Migrations `0006_scanner.sql` and `0007_scanner_labels.sql` (additive; no table here references `coins`, so a coin needs no vault):

| Table | One row per | Holds |
|---|---|---|
| `scan_coins` | pump.fun coin | mint, name, symbol, uri, creator, bonding curve, token program, quote mint, creation slot, time and signature, completion slot, pool, last trade slot, last curve reserves |
| `scan_trades` | pump.fun trade event | as `trades`, without the vault columns. Kept for a retention period (section 5) |
| `scan_wallets` | coin and wallet | coins bought and sold, counts, first buy's slot, slot offset from creation, signature |
| `scan_holders` | coin | slot, time, supply, holders count, the 100 largest holders, and (0007) `labelled`: every wallet with a label that was live at that read and that held more than zero in it, at any rank, at most 500 |
| `scan_cursors` | data source | the slot it started at and the last slot fully read, and (0007) `cluster`: the network it reads |
| `wallet_labels` | address and kind | display name, public source, who added it and when, removal record. **Ships empty.** Source kinds: `self`, `list`, and (0007) `provider` |
| `scan_identity_checks` (0007) | address | when the provider's identity lookup last answered for it, and whether that answer listed a "Key Opinion Leader". Nothing else of the answer, and never a key |

`scan_wallets` is updated in the same database transaction that inserts the `scan_trades` rows, and only for rows that were actually inserted, so reading a transaction twice changes nothing. A source never reads below its own start slot, so a second source cannot count again what the first one counted and then pruned.

## 4. The figures and their rules

| Owner's word | Rule | From |
|---|---|---|
| Holders | Wallets holding more than zero, summed over their token accounts. The bonding curve, the pool and burn addresses are not holders | `scan_holders` |
| 100 largest holders | Same snapshot, largest first, ties by address | `scan_holders` |
| Top 100 traders that bought | The 100 wallets that bought the most coins since creation, by coins bought | `scan_wallets` |
| Bundled buys | Wallets whose first buy was in the coin's creation slot; and, of those, each group of two or more that bought in one transaction | `scan_wallets` (slot offset 0, shared signature) |
| Snipers | Wallets whose first buy was in slots 1 to 9 after creation (`SNIPER_DISPLAY_SLOTS`) | `scan_wallets` |
| KOLs that bought | Buyers whose address has a live `wallet_labels` row of kind `kol`, printed with where the label comes from | join |
| KOLs that hold the coin | Wallets with a live `wallet_labels` row of kind `kol` that held more than zero in the holders snapshot, at any rank when the label was on file at that snapshot (for a label added after it: among the snapshot's 100 largest only, and the page says so), printed with where the label comes from | `scan_holders.labelled` and `top`, joined to `wallet_labels` |
| Whales | Wallets in the holders snapshot holding at least `WHALE_SHARE_BPS` of supply (100 basis points, 1%; **threshold to confirm by the owner**). The bonding curve, the pool and burn addresses are not holders, so never whales | `scan_holders.top` and `supply` |

Not measured, and said so: bundles sent as several transactions in one block (a Jito bundle cannot be told from chain data alone), and wallets funded from one source.

## 5. Ingestion

`parsePumpTransaction` (SDK) reads one transaction and returns every pump.fun event in it for all coins at once: creations, trades on the curve, completions, pool creations, pool trades. Pool events carry no mint, so the scanner maps pool to coin from `scan_coins.pool`.

A **source** hands transactions to the scanner. One is built:

- **Block follower** (standard RPC only: `getSlot`, `getBlocks`, `getBlock`). It reads each finished block once, keeps the transactions that name a pump.fun program, and moves `scan_cursors`. It works on any node, a local validator included, which is how it is tested. On mainnet it is the costly way to read (a full block per slot).

A streaming source (a provider's transaction stream) is the cheaper way on mainnet and plugs into the same interface. It is not built: it needs a paid plan and a key (section 7).

The scanner is off unless `SCANNER_ENABLED=true`. It starts at the newest slot, not at pump.fun's first coin: coins created before it started have no creation row and are not listed. Holders snapshots are taken for coins that traded since their last snapshot, a few per tick, never for every coin.

What it refuses to guess: a trade of a coin it holds no creation row for (curve or pool) is counted and not stored, since its totals would read as "since creation" and miss everything before the start. A block the node does not serve, a block off the chain it read before, a transaction without its metadata, or an event that does not decode against the vendored layouts stops the scanner at that slot with an alert; it never moves on past data it could not read. The operator's way out is in `apps/keeper/README.md`, "The coin scanner".

Retention: `scan_trades` rows older than `SCANNER_TRADE_DAYS` are pruned; the totals in `scan_wallets` stay.

## 6. What "real time" means here

Each figure carries the slot it was read at. Trader figures lag the chain by the source's delay plus one tick. Holders are a snapshot, minutes old on a busy coin. The site says the slot and time beside every figure rather than the words "real time".

Two things follow on the site (`apps/web/lib/scan.ts`, `lib/scan-read.ts`):

- **The pin (`from`).** The list is paged by a key of creation slot and mint: `after` (older than the key), `before` (newer than it) and `from` (the coin of the key and older). An open list on the newest page moves its address, once, about 1.5 seconds after it opens, to `/scan?from=<creation slot>.<mint>` of its first row, in place of the history entry it has. From then on a refresh reads "this coin and older", so no row moves under the pointer when a coin is created; the pager's "newer coins" link becomes available instead. A page turned back to the newest end that comes back short is read as its `from` page at once.
- **The gap line.** With more than one source, the furthest slot read can hide a span no source covered (one stopped, the next started later). The read point is printed from every row of `scan_cursors`, and such a span is said in the same line: "No source read slots A to B: coins created then are not listed, and trades made then are in no figure." A cursor that does not read gives no read point at all.

## 7. Waiting on the owner

1. **Data source and cost.** Reading all of pump.fun needs a paid RPC plan or a transaction stream, a larger database and an always-on service. Nothing is priced here.
2. **Mainnet.** pump.fun's coins are on mainnet. The owner said on 2026-12-08: "put the site on mainnet" and "i will provide helius rpc". The scanner can read a network of its own (section 8); it still does not read mainnet without `EXPECTED_CLUSTER=mainnet-beta` and the approval phrase, which the owner types. Showing mainnet coins on the site needs the mainnet wording (HANDOFF item 10).
3. **KOL labels.** The owner asked for the lists of pump.fun and fomo. Neither publishes a list of wallets or an API, and the terms of both forbid taking one by machine, so no reader of those sites (or of kolscan.io) is built. The two routes that are built are in section 8. Still for the lawyer first: whether a provider's label of a wallet as a "Key Opinion Leader" may be printed with a name, and the correction and removal path (a removal tool is built).
4. **Words.** Whether the site prints "bundled", "sniper" and "KOL" as built here, or the neutral words the holders tab already uses.
5. **Price.** The site has no price, chart or "market cap" on home by rule. A scanner list is usually sorted by one of these. Not built.
6. **Other people's coins.** Names and pictures chosen by strangers (slurs, pictures from other hosts), and listing coins not launched here beside pump.fun's name: part of legal review L1.
7. **Where the list lives.** Home must fit one screen and shows coins launched here. A fifth panel or a separate page is a design decision.
8. **How much history.** From the scanner's start only (built), or a backfill.

## 8. Labelled wallets, whales, and the scanner's own network

Decided by the coordinator after the owner's answers of 2026-12-08 ("kol list from pump.fun and fomo", "list all kols or whales (from pump.fun and fomo) that owns the coin").

**Where a KOL label comes from.** Two routes, and no other:

- **A provider's documented identity lookup** (`apps/keeper/src/scanner/identity.ts`): the Helius Wallet API's identity endpoint (beta), one wallet per request. A wallet whose answer carries the category or tag `Key Opinion Leader` (the provider's exact text) gets a `wallet_labels` row of kind `kol`, source kind `provider`, added by `helius-identity`, with the provider's public page about the lookup as its source. The name printed is the provider's name for the wallet. The label is the provider's statement, not this site's: the page must say so.
- **A file the owner supplies** (`npm run labels` in `apps/keeper`): rows of address, kind, display name, source link and source kind (`self` or `list`). The tool checks every row and writes them; it fetches nothing.

A row a person added is never written over by the lookup, and a label a person removed is never put back by it or by a later import (the import has `--restore` for the case where it is meant).

**Which wallets are asked of the provider.** Only wallets already in the scanner's own tables that a coin view shows: the 100 largest holders of a snapshot and the 100 wallets that bought the most, for the coins whose snapshot is newest. Each is asked about at most once in `IDENTITY_RECHECK_DAYS` (30). A per-pass cap on requests and the task's time budget apply. A wallet with a live label the lookup wrote is asked about again once that period has passed, wherever it ranks by then and before any new wallet: a label the provider has dropped does not stay live because its wallet left the lists.

**Off unless** `SCANNER_IDENTITY_ENABLED=true` and `HELIUS_API_KEY` is set, and the scanner reads mainnet-beta (the provider's entries are of mainnet wallets). The key travels in a request header only: it is in no address, log line, error or stored row (an answer that repeats the key anywhere is refused whole). The host is fixed in code. An answer that does not match the documented shape stores nothing.

**Whale** is this site's own rule, printed beside the word: a wallet in the holders snapshot holding at least `WHALE_SHARE_BPS` of supply (`packages/sdk/src/labels.ts`; 100 basis points, **threshold to confirm by the owner**). With 1% or more, the snapshot's 100 largest are sure to hold every whale (`whaleRuleFitsTop`); with a lower share they are not, and the page must then say the list may be short.

**"Owns the coin."** A holders snapshot also stores the balance of every wallet with a live label that held more than zero, at any rank, in `scan_holders.labelled` (at most 500, the same slot as the rest of the row). The label itself is joined at read time, so a label removed after the snapshot is not printed. A label added after the snapshot is not in its `labelled` list: a coin is measured again only after it trades again, so until then such a wallet is found only if it is among the snapshot's 100 largest. The coin view compares the newest label's time with the snapshot's and prints that limit when it applies; it never prints "none" for wallets that were not looked for. (Measuring every coin again after an import was not built: the holders read is the heaviest one the scanner makes.)

**The scanner's network.** The scanner's own service reads the node at `SCANNER_RPC_URL`, which may be another network than the keeper's. It writes that network on its cursor row (`scan_cursors.cluster`: `mainnet-beta`, `devnet`, `testnet` or `localnet`, from the genesis hash it checked), and the site reads it from there. One database holds one network: a scanner that finds a cursor row of another network, or one written before the column, reads and writes nothing.

**Not built:** any reading of pump.fun, fomo or kolscan.io; the provider's batch lookup (its pages do not say what an address with no entry looks like in a batch answer); a label of kind "whale" (it is a rule on a snapshot, never a stored name).
