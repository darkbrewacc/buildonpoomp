# The coin scanner: design

Asked for by the owner on 2026-12-08: show every coin pump.fun shows, and on each coin's page the labelled wallets ("KOLs") that bought, the 100 largest buyers, the number of holders, bundled buys and snipers, as close to real time as the data source allows.

Status: **the data backbone is built and tested locally; nothing is deployed, switched on, or reading mainnet.** Section 7 lists what waits on the owner.

## 1. What it is, in one paragraph

A second indexer beside the vault keeper. It reads pump.fun's own programs (the bonding curve program and PumpSwap), not this platform's vault program, so it sees every pump.fun coin whether or not it was launched here. It stores one row per coin, one row per trade for a retention period, one running total per coin and wallet, and a holders snapshot per coin. The site reads those tables only: a page view makes no chain read.

## 2. The line it does not cross

The scanner prints **facts with their measuring rule and the slot they were read at**. It prints no score, rating, verdict, "safe" or "risky", no alert, no price target and no buy or sell advice (CLAUDE.md, "Words on the site"). "Guides traders" in the request is met by showing what is on chain, plainly, never by telling anyone what to do.

- A wallet is a wallet, not a person. Every list of wallets says so.
- "Bundled", "sniper" and "KOL" are the owner's words. Each one is printed only next to its rule (section 4), never beside a judgement.
- A label is printed only with its public source. With no label rows the site prints a marked slot, never a made-up name.
- No figure is invented: a figure that was not measured prints "Not measured yet."
- A coin's name and ticker are its creator's words, not the site's. They print only under a label that says so ("Name its creator gave it" and "Ticker its creator gave it" in a coin's facts, "Coin, as its creator named it" over the list's column), never as a heading, a first sentence or a page title. A coin's view is headed "Coin" and its shortened mint, and so are its title and share card. A name or ticker that fails the house word list, mixes alphabets, uses look-alike letters or holds a link prints as the shortened mint.

## 3. Data

Migration `0006_scanner.sql` (additive; no table here references `coins`, so a coin needs no vault):

| Table | One row per | Holds |
|---|---|---|
| `scan_coins` | pump.fun coin | mint, name, symbol, uri, creator, bonding curve, token program, quote mint, creation slot, time and signature, completion slot, pool, last trade slot, last curve reserves |
| `scan_trades` | pump.fun trade event | as `trades`, without the vault columns. Kept for a retention period (section 5) |
| `scan_wallets` | coin and wallet | coins bought and sold, counts, first buy's slot, slot offset from creation, signature |
| `scan_holders` | coin | slot, time, supply, holders count, the 100 largest holders |
| `scan_cursors` | data source | the slot it started at and the last slot fully read |
| `wallet_labels` | address and kind | display name, public source, who added it and when, removal record. **Ships empty.** |

`scan_wallets` is updated in the same database transaction that inserts the `scan_trades` rows, and only for rows that were actually inserted, so reading a transaction twice changes nothing. A source never reads below its own start slot, so a second source cannot count again what the first one counted and then pruned.

## 4. The figures and their rules

| Owner's word | Rule | From |
|---|---|---|
| Holders | Wallets holding more than zero, summed over their token accounts. The bonding curve, the pool and burn addresses are not holders | `scan_holders` |
| 100 largest holders | Same snapshot, largest first, ties by address | `scan_holders` |
| Top 100 traders that bought | The 100 wallets that bought the most coins since creation, by coins bought | `scan_wallets` |
| Bundled buys | Wallets whose first buy was in the coin's creation slot; and, of those, each group of two or more that bought in one transaction | `scan_wallets` (slot offset 0, shared signature) |
| Snipers | Wallets whose first buy was in slots 1 to 9 after creation (`SNIPER_DISPLAY_SLOTS`) | `scan_wallets` |
| KOLs that bought | Buyers whose address has a live `wallet_labels` row of kind `kol`, printed with the label's source | join |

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
2. **Mainnet.** pump.fun's coins are on mainnet. The site is a devnet preview and refuses mainnet. Showing mainnet coins needs the mainnet wording (HANDOFF item 10) and the approval phrase.
3. **KOL labels.** Who counts, where the list comes from (addresses a person published themselves, or a third party's list and its licence), whether names or handles are shown, and a correction and removal path. For the lawyer first.
4. **Words.** Whether the site prints "bundled", "sniper" and "KOL" as built here, or the neutral words the holders tab already uses.
5. **Price.** The site has no price, chart or "market cap" on home by rule. A scanner list is usually sorted by one of these. Not built.
6. **Other people's coins.** Names and pictures chosen by strangers (slurs, pictures from other hosts), and listing coins not launched here beside pump.fun's name: part of legal review L1.
7. **Where the list lives.** Home must fit one screen and shows coins launched here. A fifth panel or a separate page is a design decision.
8. **How much history.** From the scanner's start only (built), or a backfill.
