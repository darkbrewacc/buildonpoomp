# The coin scanner: design

Asked for by the owner on 2026-12-08: show every coin pump.fun shows, and on each coin's page the labelled wallets ("KOLs") that bought, the 100 largest buyers, the number of holders, bundled buys and snipers, as close to real time as the data source allows.

Status: **the data backbone is built and tested locally; nothing is deployed, switched on, or reading mainnet.** Section 7 lists what waits on the owner. Section 8 (labelled wallets, the whale rule, the scanner's own network) was added after the owner's answers of 2026-12-08; its data side is built and tested the same way, and no request to the provider it names has ever been made. Section 9 (what each early wallet did next, places in the creation block, fee payers, first funders, and a whale rule read from a provider's valuation) was added the same day, with migration `0008_scanner_signals.sql`; it is built and tested the same way, and neither of its two lookups has ever sent a request.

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

Migrations `0006_scanner.sql`, `0007_scanner_labels.sql` and `0008_scanner_signals.sql` (additive; no table here references `coins`, so a coin needs no vault):

| Table | One row per | Holds |
|---|---|---|
| `scan_coins` | pump.fun coin | mint, name, symbol, uri, creator, bonding curve, token program, quote mint, creation slot, time and signature, completion slot, pool, last trade slot, last curve reserves, and (0008) `creator_sender`: the wallet that sent the creation, which can differ from the creator pump.fun records, and `created_tx_index`: where the creation transaction sat in its block |
| `scan_trades` | pump.fun trade event | as `trades`, without the vault columns, and (0008) `tx_index` and `fee_payer`: where the transaction sat in its block and the account that paid its network fee. Kept for a retention period (section 5) |
| `scan_wallets` | coin and wallet | coins bought and sold, counts, first buy's slot, slot offset from creation, signature, and (0008) that first buy's place in its block, fee payer, coins and tip, and the slots of the wallet's first and newest sale |
| `scan_holders` | coin | slot, time, supply, holders count, the 100 largest holders, and (0007) `labelled`: every wallet with a label that was live at that read and that held more than zero in it, at any rank, at most 500, and (0008) `early`: the balance in the same read of every wallet whose first buy was in the coin's first 10 slots, of its creator and of the wallet that sent its creation, each only when it held more than zero, at most 500, with `early_capped` when the list was cut |
| `scan_cursors` | data source | the slot it started at and the last slot fully read, and (0007) `cluster`: the network it reads |
| `wallet_labels` | address and kind | display name, public source, who added it and when, removal record. **Ships empty.** Source kinds: `self`, `list`, and (0007) `provider` |
| `scan_identity_checks` (0007) | address | when the provider's identity lookup last answered for it, and whether that answer listed a "Key Opinion Leader". Nothing else of the answer, and never a key |
| `scan_funders` (0008) | address | what the provider's funding lookup answered: the direct sender of the wallet's first incoming SOL, the provider's own name and type for that sender, the slot and signature of that transfer; or that the provider has no funding record. Never a key |
| `scan_wallet_values` (0008) | address | what the provider values the wallet's holdings at, in US dollars, whether that sum is whole or a floor, and when it was read. No holding is named, and never a key |

`scan_wallets` is updated in the same database transaction that inserts the `scan_trades` rows, and only for rows that were actually inserted, so reading a transaction twice changes nothing. A source never reads below its own start slot, so a second source cannot count again what the first one counted and then pruned.

**NULL in a 0008 column means not measured** (the row was written before the column, or the node or the provider did not give the figure). It never means zero and never means "none", and the site prints it as "Not measured yet."

## 4. The figures and their rules

| Owner's word | Rule | From |
|---|---|---|
| Holders | Wallets holding more than zero, summed over their token accounts. The bonding curve, the pool and burn addresses are not holders | `scan_holders` |
| 100 largest holders | Same snapshot, largest first, ties by address | `scan_holders` |
| Top 100 traders that bought | The 100 wallets that bought the most coins since creation, by coins bought | `scan_wallets` |
| Which wallets held it in that snapshot | The share of the snapshot's supply held by wallets whose first buy was in the creation slot, by wallets whose first buy was in slots 1 to 9 after it, and by the 10 largest holders; and the largest holders with no buy on record here. | `scan_holders.top`, `early` and `supply`, `scan_wallets` |
| Bundled buys | Wallets whose first buy was in the coin's creation slot, each with its place in the block, the coins of that first buy, the share of its coins it has sold, the slots from its first buy to its first sale and what it held at the holders snapshot; and each group of two or more of them that bought in one transaction. | `scan_wallets` (slot offset 0, shared signature, 0008 columns), `scan_holders` |
| Side by side in the creation block | First-buy transactions at the places directly after the creation transaction in its block, with no gap, two or more of them. Each is printed with what it moved to an address Jito's documentation lists as a tip account. Places side by side do not show that transactions were sent together | `scan_wallets.first_buy_tx_index` and `first_buy_tip`, `scan_coins.created_tx_index`; `blockRuns` (SDK) |
| One address paying the network fee | An address that paid the network fee of the first buys of two or more of these wallets, and is not one of the wallets it paid for. | `scan_wallets.first_buy_fee_payer`; `sharedFeePayers` (SDK) |
| The same first funder | Two or more of these wallets whose first incoming SOL came from one address, by a data provider's lookup. Only the direct sender of that first transfer is known. A funder the provider names is listed apart. | `scan_funders`; `funderGroups` (SDK) |
| Snipers | Wallets whose first buy was in slots 1 to 9 after creation, each with the share of its coins it has sold, the slots from its first buy to its first sale and what it held at the holders snapshot. | `scan_wallets`, `scan_holders` |
| KOLs that bought | Buyers since creation whose address has a live label on file, each printed with where its label comes from. In the table's words: buyers whose address has a live `wallet_labels` row of kind `kol` | join |
| Buys and sales of the labelled wallets | Each labelled wallet that bought, with its first buy, its coins bought and the share of them sold since creation, its first and newest sale, and two counts: wallets whose first buy of this coin came after the slot of the labelled wallet's first buy and no later than the slot of its first sale, and wallets whose first buy came after that and no later than the slot of its newest sale. The counts say when wallets bought, not why. | `scan_wallets`, two counts in one statement over `scan_wallets` |
| KOLs that hold the coin | KOLs are wallets with a live label on file that held more than zero in the holders snapshot, at any rank when the label was on file at that snapshot, each printed with where its label comes from. In the table's words: a live `wallet_labels` row of kind `kol`; for a label added after the snapshot, among the snapshot's 100 largest only, and the page says so. A labelled holder with no buy on record is printed as that: anyone can send coins to a wallet | `scan_holders.labelled` and `top`, joined to `wallet_labels` |
| Whales | Wallets in the holders snapshot whose whole holdings, SOL and tokens, are valued by the provider at more than 10,000 US dollars (`WHALE_MIN_USD`, section 9), each printed with the time of that reading. The bonding curve, the pool and burn addresses are not holders, so never whales. A holder the provider was not asked about, or whose reading is a floor at or under the line, is counted as "Not measured yet" | `scan_holders.top` and `labelled`, `scan_wallet_values`; `whaleReading` (SDK) |
| Links to labelled wallets | A buyer listed on this page is listed here when a stored fact ties it to a wallet with a live label that bought or holds this coin: one first-buy transaction for both, the labelled wallet paying the network fee of the buyer's first buy, one address paying that fee for both, the labelled wallet as the buyer's first funder, or one first funder of both that the provider does not name. Each row gives the fact and where to check it. No fact here says two wallets have one owner. | `scan_wallets`, `scan_funders`, `wallet_labels`; `labelLinks` (SDK) |

Every rule in this table is printed on the coin's page as a line that starts with "Rule: ", under the heading it belongs to; a test holds the page's lines to this table.

Not measured, and said so on the page, each with its reason: funding traced through more than one wallet (the lookup gives only the direct sender of a wallet's first incoming SOL); transfers between wallets (the scanner stores pump.fun trades only); wallets that buy together across several coins (each coin's view is counted from that coin's records alone); public posts (nothing said off the chain is read); and whether transactions were sent to the network as one bundle (that is not written to the chain: the page gives places in the block and what each transaction moved to a tip account, and no more).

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

**Whale** is this site's own rule, printed beside the word. The first rule (a share of supply, `WHALE_SHARE_BPS`) was replaced on 2026-12-08 by the owner's: a wallet in the holders snapshot whose whole holdings, SOL and tokens, are valued by the provider at more than 10,000 US dollars (`WHALE_MIN_USD` in `packages/sdk/src/labels.ts`). Section 9 says where that figure comes from and what it is not.

**"Owns the coin."** A holders snapshot also stores the balance of every wallet with a live label that held more than zero, at any rank, in `scan_holders.labelled` (at most 500, the same slot as the rest of the row). The label itself is joined at read time, so a label removed after the snapshot is not printed. A label added after the snapshot is not in its `labelled` list: a coin is measured again only after it trades again, so until then such a wallet is found only if it is among the snapshot's 100 largest. The coin view compares the newest label's time with the snapshot's and prints that limit when it applies (a snapshot's `taken_at` is the time its pass read the label set, just before its first read of the node, so a label added while the pass ran always counts as added after it); it never prints "none" for wallets that were not looked for. (Measuring every coin again after an import was not built: the holders read is the heaviest one the scanner makes.)

**The scanner's network.** The scanner's own service reads the node at `SCANNER_RPC_URL`, which may be another network than the keeper's. It writes that network on its cursor row (`scan_cursors.cluster`: `mainnet-beta`, `devnet`, `testnet` or `localnet`, from the genesis hash it checked), and the site reads it from there. One database holds one network: a scanner that finds a cursor row of another network, or one written before the column, reads and writes nothing.

**Not built:** any reading of pump.fun, fomo or kolscan.io; the provider's batch lookup (its pages do not say what an address with no entry looks like in a batch answer); a label of kind "whale" (it is a rule on a snapshot, never a stored name).

## 9. What the early wallets did next, and the two wallet lookups

Added on 2026-12-08 with migration `0008_scanner_signals.sql`. The rules are in section 4; this section says how each figure is measured and what it cannot say. Section 2 holds for all of it: every figure is a fact about transactions and balances, no figure is a statement about who owns a wallet, and the page says "wallets, not people".

**From the chain, by the scanner itself.**

- **Place in the block.** `tx_index` counts every transaction of the block as the node lists it, votes and failed ones included, from 0 (the page prints it from 1). A block is ordered by fees, so two wallets with nothing in common can sit side by side and transactions sent together can be split apart. The page prints the places and says exactly that.
- **Fee payer.** The first account of the transaction. Some services pay fees for the wallets that use them, and the page says so.
- **Tip.** The rise, over one transaction, of the balance of any of the 8 addresses Jito's documentation lists as tip accounts (`JITO_TIP_ACCOUNTS` in the SDK). 0 means it moved none. It is a fact about one transaction. Whether transactions were sent as one bundle is not on chain and is never printed.
- **Share sold.** Coins sold over coins bought since creation, both from `scan_wallets`. It passes the whole when a wallet sold coins that were sent to it; the page says so.
- **First and newest sale.** `first_sell_slot` and `last_sell_slot`. A wallet that sold before these columns existed has sales on record and no first sale slot, and keeps it that way: its first sale was not measured.
- **Held now.** A wallet's balance in the newest holders snapshot: from the 100 largest, from `labelled`, or from `early`. `early` is NULL, and every "held now" that depends on it prints "Not measured yet", until one source has read the coin's first 10 slots whole (it started below the creation slot and its cursor is at or past the creation slot plus 9): a snapshot taken before that looked for nothing. Such a coin is measured once more as soon as that holds, whether or not it traded again, so a coin that went quiet inside its first slots does not stay unmeasured. (The furthest cursor of any source is not the test: a second source can be far ahead of the one still reading those slots.) An empty list means they were looked for and none held the coin. With `early_capped` the list is the 500 largest, and a sum over it is printed as "at least".
- **No buy on record.** A holder among the 100 largest with no `scan_wallets` buy. Its coins arrived another way: a transfer, or a buy made before the scanner started. Anyone can send coins to a wallet, and the page says so beside the count and beside any labelled holder it applies to.
- **Other coins by this creator.** A count over `scan_coins` by creator address, and how many of them completed. Only coins created since the scanner started are on file.

**From the provider, by two lookups that are off by default.** Both use the Helius Wallet API (beta) through the one function that names the host and holds the key (`providerGet` in `apps/keeper/src/scanner/identity.ts`); each has its own switch, needs `HELIUS_API_KEY`, and runs only when the scanner reads mainnet-beta. No request has ever been made: the parsers are tested against the examples on the provider's pages.

- **First funder** (`scanFunders`, `SCANNER_FUNDERS_ENABLED`, table `scan_funders`). Asked about: for the coins with the newest holders snapshot, the wallets whose first buy was in the coin's first 10 slots, the creator, the wallet that sent the creation, and wallets with a live `kol` label that bought or hold the coin. The answer is **the direct sender of the wallet's first incoming SOL transfer and nothing further back**: one transfer, which can be a small one from a stranger. It says nothing about who controls either wallet. A 404 is stored as `found = false` and means **the provider has no funding record for this address**, never "never funded": its page says its records start when the feature was deployed and gives no date. A funder the provider names (an exchange, an app) funds a great many unrelated wallets, so the page lists those apart from the groups and never as a tie between wallets. A name or type that does not pass the rules every printed name passes is not stored: the row is kept without that text and marked `funder_words_held`, so the funder still counts as named, the page says "The provider names this address. Its words are not printed here.", and the wallet is not asked about again (before, no row was stored and the same paid request was made again every day and after every restart). The page prints the limit of a first funder beside the groups and under the links table: one transfer, which can be a small one from anyone.
- **Wallet value** (`scanValues`, `SCANNER_VALUES_ENABLED`, table `scan_wallet_values`). Asked about: the 100 largest holders and the labelled holders of the coins with the newest holders snapshot, at most once in 24 hours. `total_usd` is **the provider's valuation of page 1 of the wallet's holdings** (up to 100 holdings, SOL among them), added up from each holding's own figure. The provider values only the 10,000 largest tokens by its own measure, from hourly estimates; a holding it does not value adds nothing. `complete = false` means more valued holdings follow page 1, so the sum is a floor. The sum is stored to the cent and never rounded across the 10,000 line: a sum above the line by less than half a cent is stored as 10,000.01.
- **How a value reads** (`whaleReading`): above 10,000 US dollars is a whale, whole or floor. A whole sum at or under the line is not. **A floor at or under the line is "Not measured yet"**, and so is a wallet with no row. Such a floor never resolves: no further page is read, so the wallet is asked again every 24 hours while it is among the wallets asked about, the answer is again a floor, and the page goes on printing "Not measured yet" for it. That cost is accepted and is in the keeper README's arithmetic; a longer wait for such rows, or a line of their own on the page, is not built. The site prints only on which side of the line a wallet reads, with the time of the reading and the words "valued by the provider at"; it never prints the provider's figure, and it never calls the figure a market value.

**What the site needs.** The coin view reads the 0008 columns and both tables in its one snapshot, so the site's database must have migration 0008 before the scanner pages are switched on. Without it the list at `/scan` still reads (it touches no 0008 column), and every coin view answers that the records could not be read, until 0008 is applied (the web service's pre-deploy migration applies it). A list that reads is therefore no sign that the migration is in: open a coin. The site makes no request to a node or a provider. The groupings (runs of places, shared fee payers, shared funders, links to labelled wallets) are worked out by the SDK's pure functions among the wallets the page lists (at most 100 to a list), not over every row on file, and the page says so when a list was cut.

**Cost.** At the defaults each lookup makes at most 2,880 requests a day (10 a pass, a pass every 300 seconds), failed ones included. What a request costs is the provider's to say: read its pricing page before switching either on. Nothing here is priced (`apps/keeper/README.md` has the arithmetic).

**Not built, and why.** Funding traced past the direct sender (the lookup gives one hop). Transfers between wallets (the scanner stores pump.fun trades only). Wallets that buy together across several coins. Anything said off the chain. A total for a whole wallet past page 1 (the provider's pages do not say whether SOL is listed again on later pages).

**For the lawyer before any of this is shown on a public network:** printing a sale figure or a link fact beside a wallet that carries a name (section 7 item 3 already asks this of the label itself), and the words on the page.
