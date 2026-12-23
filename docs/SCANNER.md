# The coin scanner: design

Asked for by the owner on 2026-12-08: show every coin pump.fun shows, and on each coin's page the labelled wallets ("KOLs") that bought, the 100 largest buyers, the number of holders, bundled buys and snipers, as close to real time as the data source allows.

Status: **the data backbone is built and tested locally; nothing is deployed, switched on, or reading mainnet.** Section 7 lists what waits on the owner. Section 8 (labelled wallets, the whale rule, the scanner's own network) was added after the owner's answers of 2026-12-08; its data side is built and tested the same way, and no request to the provider it names has ever been made. Section 9 (what each early wallet did next, places in the creation block, fee payers, first funders, and a whale rule read from a provider's valuation) was added the same day, with migration `0008_scanner_signals.sql`; it is built and tested the same way, and neither of its two lookups has ever sent a request. Sections 10 to 13 (the list on home, the safety score, the market cap, the pictures) follow the owner's request and answers of 2026-12-09, with migration `0009_scanner_prices.sql`; they are built and tested locally, not committed, not pushed and switched off, and no request to Pyth's accounts or to a picture gateway has ever been made from this work.

## 1. What it is, in one paragraph

A second indexer beside the vault keeper. It reads pump.fun's own programs (the bonding curve program and PumpSwap), not this platform's vault program, so it sees every pump.fun coin whether or not it was launched here. It stores one row per coin, one row per trade for a retention period, one running total per coin and wallet, and a holders snapshot per coin. The site reads those tables only: a page view makes no chain read. (The one request the site makes outside its own database is for a coin's picture, on the server, through one IPFS gateway: section 13.)

## 2. The line it does not cross

The scanner prints **facts with their measuring rule and the slot they were read at**. It prints no rating, verdict, "safe" or "risky", no alert, no price target and no buy or sell advice (CLAUDE.md, "Words on the site"). "Guides traders" in the request is met by showing what is on chain, plainly, never by telling anyone what to do.

**The owner's decision of 2026-12-09 changes two things here, and only these two.** The list on home shows each coin's market cap (section 12). The list and a coin's view show a safety score with its reasons (section 11): 100 less fixed points for each on-chain check that fires, every check printed with its rule, and beside it always the line "Safety score: 100 minus points for each on-chain check that fires. It is not advice." The score carries no verdict word: it is a number, "low" under 50, and the facts that took points. Everything else in this section stands as written.

- A wallet is a wallet, not a person. Every list of wallets says so.
- "Bundled", "sniper" and "KOL" are the owner's words. Each one is printed only next to its rule (section 4), never beside a judgement.
- A label is printed only with a public page that says where it comes from. For a label a person added that page is the source itself; for a provider's label it is the provider's page about its lookup, which says how the label was made and shows nothing about the one wallet (the answer itself needs the provider's key). The site words the two differently. With no label rows the site prints a marked slot, never a made-up name.
- No figure is invented: a figure that was not measured prints "Not measured yet."
- A coin's name and ticker are its creator's words, not the site's. They print only under a label that says so ("Name its creator gave it" and "Ticker its creator gave it" in a coin's facts), or, in a tile of the list on home (section 10), as the text of the link that opens the coin, never as a heading, a first sentence or a page title. A coin's view is headed "Coin" and its shortened mint, and so are its title and share card. A name or ticker that fails the house word list, mixes alphabets, uses look-alike letters or holds a link prints as the shortened mint.

## 3. Data

Migrations `0006_scanner.sql`, `0007_scanner_labels.sql`, `0008_scanner_signals.sql` and `0009_scanner_prices.sql` (additive; no table here references `coins`, so a coin needs no vault):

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
| `scan_quote_prices` (0009) | quote mint (wrapped SOL only, today) | Pyth's SOL/USD price as the scanner read it: the price, its confidence and its power of ten as Pyth stores them (whole numbers, never rounded), its publish time and slot, the slot and time of the read, the account it came from, the feed id, the network and the source (`pyth`). A newer publish time replaces the row; an older or equal one never does. Section 12 |

0009 also adds `scan_coins_sender_idx` (creation sender, newest first), which the score's count of a sender's other coins reads.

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

- **The pin (`from`).** The list is paged by a key of creation slot and mint: `after` (older than the key), `before` (newer than it) and `from` (the coin of the key and older). Since 2026-12-09 the list is on home (section 10), so its pages are addresses of home: `/`, `/?show=curve`, `/?after=<key>` and so on. The newest page moves its address, once, about 1.5 seconds after it opens, to `/?from=<creation slot>.<mint>` of its first tile shown, in place of the history entry it has, and keeps the address's `#` part. From then on a refresh (every 20 seconds while the page is visible) reads "this coin and older", so no tile moves under the pointer when a coin is created; the pager's "newer coins" link becomes available instead. A page turned back to the newest end that comes back short is read as its `from` page at once. The pin and the refresh run only while the address is `/` and the home panel is the one shown, never under a coin's view opened on a hard load.
- **The gap line.** With more than one source, the furthest slot read can hide a span no source covered (one stopped, the next started later). The read point is printed from every row of `scan_cursors`, and such a span is said in the same line: "No source read slots A to B: coins created then are not listed, and trades made then are in no figure." A cursor that does not read gives no read point at all.

## 7. Waiting on the owner

1. **Data source and cost.** Reading all of pump.fun needs a paid RPC plan or a transaction stream, a larger database and an always-on service. Nothing is priced here.
2. **Mainnet.** pump.fun's coins are on mainnet. The owner said on 2026-12-08: "put the site on mainnet" and "i will provide helius rpc". The scanner can read a network of its own (section 8); it still does not read mainnet without `EXPECTED_CLUSTER=mainnet-beta` and the approval phrase, which the owner types. Showing mainnet coins on the site needs the mainnet wording (HANDOFF item 10).
3. **KOL labels.** The owner asked for the lists of pump.fun and fomo. Neither publishes a list of wallets or an API, and the terms of both forbid taking one by machine, so no reader of those sites (or of kolscan.io) is built. The two routes that are built are in section 8. Still for the lawyer first: whether a provider's label of a wallet as a "Key Opinion Leader" may be printed with a name, and the correction and removal path (a removal tool is built).
4. **Words.** Whether the site prints "bundled", "sniper" and "KOL" as built here, or the neutral words the holders tab already uses.
5. **Price. Decided 2026-12-09:** the list on home shows each coin's market cap, in US dollars at Pyth's SOL price when the scanner reads mainnet and that price is fresh, else in SOL (section 12). Still not built: a price, a chart, or a list sorted by market cap; the list is newest first only. For the owner: switching the price on (`SCANNER_PRICE_ENABLED`, mainnet only).
6. **Other people's coins.** Names and pictures chosen by strangers (slurs, pictures from other hosts), and listing coins not launched here beside pump.fun's name: part of legal review L1. Since 2026-12-09 this is sharper: strangers' names and pictures are on the front page (pictures through this site's own server, section 13), the words "safety score" are printed, and a low score can sit beside a creator's address. All of it is for the lawyer before a public network.
7. **Where the list lives. Decided 2026-12-09:** home. A slim strip (poomp's title, one line and the launch button) sits above the list, and the rest of the old home moves into the how panel under "wat is this" (section 10). **Changed 2026-12-23:** when the builder index is on too, home is the index and this list is at `/scan` (section 10).
8. **How much history.** From the scanner's start only (built), or a backfill.
9. **The score's weights** (section 11). They are starting values taken from published tools and research, not checked against real coins. Before switching the score on, replay the first mainnet week after 4 Dec 2026 and look at how many coins come out low.
10. **The picture gateway** (section 13). The default, `ipfs.filebase.io`, is free and offered for testing and light use. A paid dedicated gateway is the production choice and costs money. Pictures can be hidden coin by coin with `SCAN_HIDE_PICTURES`.
11. **How fast coins get a score.** A new coin reads "not scored yet" until the keeper takes its holders snapshot: 5 coins every 30 seconds by default, coins with no snapshot first and, among them, the newest traded first. `SCANNER_HOLDERS_MAX_COINS_PER_TICK` raises that at the cost of RPC calls.
12. **Search engines.** `/scan` and every coin view say `noindex`. Home does not: whether home is kept out of search engines while it lists strangers' coins is the owner's call.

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

**What the site needs.** The coin view reads the 0008 columns and both tables in its one snapshot, and since 2026-12-09 the list on home does too (the safety score's facts use `created_tx_index` and `creator_sender`) and both read the 0009 table `scan_quote_prices`. So the site's database must have migrations 0008 and 0009 before the scanner is switched on; without them the list on home and every coin view say that the scanner's records could not be read (the web service's pre-deploy migration applies both). The site makes no request to a node or a provider. The one request it makes outside its database is a coin's picture, fetched on the server through one IPFS gateway and nothing else (section 13); a visitor's browser loads pictures from this site only. The groupings (runs of places, shared fee payers, shared funders, links to labelled wallets) are worked out by the SDK's pure functions among the wallets the page lists (at most 100 to a list), not over every row on file, and the page says so when a list was cut.

**Cost.** At the defaults each lookup makes at most 2,880 requests a day (10 a pass, a pass every 300 seconds), failed ones included. What a request costs is the provider's to say: read its pricing page before switching either on. Nothing here is priced (`apps/keeper/README.md` has the arithmetic).

**Not built, and why.** Funding traced past the direct sender (the lookup gives one hop). Transfers between wallets (the scanner stores pump.fun trades only). Wallets that buy together across several coins. Anything said off the chain. A total for a whole wallet past page 1 (the provider's pages do not say whether SOL is listed again on later pages).

**For the lawyer before any of this is shown on a public network:** printing a sale figure or a link fact beside a wallet that carries a name (section 7 item 3 already asks this of the label itself), and the words on the page.

## 10. The list on home

Decided by the owner on 2026-12-09: "i want the coin scanner to be the main page, where users can instantly see the coins, its image, MCAP, age, address, and safety score, and if low score, the reason why, but still compact". All of this needs `NEXT_PUBLIC_SCANNER_ENABLED=true`. With the switch off, home, how, `/scan` and `/scan/[mint]` are exactly as before (home's pitch; both scanner addresses are 404), and tests pin that.

**Where it is.** The home panel is a slim strip (poomp's title as the page's heading, one poomp line, the launch button) above the list. The rest of the old home, the pitch with its feature badges and this platform's own coin board, moved into the how panel, behind a two-way switch: "the story" (the how panel as it was) and "wat is this" (the old home). `/scan` keeps its query and sends the visitor to the same page of the list on home (`/scan?show=curve` goes to `/?show=curve`). A coin's view stays at `/scan/<mint>` and opens as a dialog over home; closing it returns to the same page of the list, with focus back on that coin's link. The "coin scanner" link on this platform's coin board now points at `#top`.

**With the builder index on too (the owner's change of 2026-12-23).** `NEXT_PUBLIC_GROUNDWORK_ENABLED=true` gives home to the builder index. While both switches are on, this list lives at `/scan`, in the same home panel under home's strip: its pages are `/scan`, `/scan?show=curve`, `/scan?after=<key>` and so on, `/scan` no longer sends anywhere, the pin and the refresh run only at that address, and closing a coin's view opened on a direct visit leads there. A coin's view opened on a hard load is drawn over the index, since `/scan/<mint>` has no list of its own. The board's "coin scanner" link and the index's foot lead to `/scan`, and the list's foot has one link back, "to the builder index". One helper decides all of it (`scannerListHref` in `apps/web/lib/scan-link.ts`); with the scanner's switch alone nothing in this section changes.

**What a coin shows.** Each coin is a small tile, newest first, two lines, a third only when its score is low:

- its picture (section 13; two letters on a tone when there is none), the name and ticker its creator gave it (cut to one line), and its safety score on a pill, or "not scored yet";
- "MC" and its market cap (section 12), its age ("12s", "5m", "3h", "2d", counted again in the browser every 10 seconds), and its shortened address with a button that copies the whole address;
- when the score is under 50: the reason that took the most points and "+N more" when other checks took points too.

The whole tile opens the coin's view; the copy button is the only other control in it. Above the tiles: the heading "coin scanner", the three filters (all, still on the curve, completed) and the pager (newer coins, older coins, back to the newest). Under them, always on screen: the score's line "Safety score: 100 minus points for each on-chain check that fires. It is not advice." and the scanner's network sentence. The market cap's rule line, the point the scanner has read to and "Coins created before the scanner started are not listed." are beside them on wide screens and inside a fold, "About these figures", on narrow ones.

**Paging by whole rows.** The page never scrolls and the list has no inner scroll. The server reads up to 80 coins for the page asked for (`HOME_BATCH`), and whether there are newer and older coins. The browser shows as many whole rows of tiles as fit the panel (columns of at least 20rem: one on a phone, two on a tablet, three at 1280 to 1440 wide) and hides the rest. The pager's keys come from the tiles shown: "older coins" is `after=` the last tile shown, "newer coins" is `before=` the first one shown, and a `before` page shows the tiles next to where the visitor came from. Without scripts every coin of the read shows and the panel scrolls inside its card. The pin and the refresh are in section 6.

Measured on the development server with the seed's 39 coins (not a production build): 33 tiles at 1440x900, 24 at 1280x720, 22 at 768x1024, 6 at 390x844 and 4 at 360x740, with 0px page scroll at each.

## 11. The safety score

Decided by the owner on 2026-12-09: a score from 0 to 100, 100 less fixed points for each check that fires, with the reasons shown when it is low, and a fixed line saying it counts on-chain checks and is not advice.

**The rule.** Score = 100 less the sum of every check's points, never under 0. **Low is under 50.** Each check takes the highest step it reaches. Every share is of S, the supply in the coin's holders snapshot, compared as whole numbers. The numbers below are `SAFETY_CHECKS` in `packages/sdk/src/safety.ts` (`safetyScore` is the one function that adds them up); the coin's view prints each check's "Rule: " line built from the same table, so no step is typed twice in the site. No test holds this document to the table: after a change of weights, change the table below too.

"Creator wallets" are pump.fun's recorded creator and the wallet that sent the creation (`creator_sender`, when it differs). "Early wallets" are the wallets whose first buy was in the creation slot or the 9 slots after it (first-buy offset 0 to 9), creator wallets left out. Two program wallets never count as anyone's holding and none of their buys counts: pump.fun's Mayhem Mode agent (`MAYHEM_AGENT`, `BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s`), and, for a coin launched here, the vault's inbox, whose balance is the locked dev buy (the sender still counts).

| Check, as printed | What it counts | Points |
|---|---|---|
| Creator wallets hold | What the creator wallets hold in the snapshot | more than 5%: 5; more than 10%: 15; more than 20%: 30; more than 35%: 55 |
| Early wallets hold | What the early wallets hold in the snapshot | more than 15%: 5; more than 25%: 15; more than 40%: 30. No higher step: early buying with no link to the creator cannot make a coin low by itself |
| Other large holders | The 10 largest holders that are not creator wallets, early wallets or program wallets: all of them together, and the largest one alone; the higher of the two counts | together more than 25%: 5; more than 40%: 15; more than 60%: 30. The largest alone more than 15%: 15; more than 30%: 30; more than 40%: 55 |
| Bought with the creator | Early wallets whose first buy was in the creation transaction, or whose buy fee a creator wallet paid | any such wallet: 15; their first buys took 5% or more: 30; 25% or more: 55; one step up (15, 30, 55) when they still hold 10% or more |
| Right behind the creation | Early wallets whose first buy was in the creation slot, at most 4 places behind the creation transaction in its block. A place that was not stored never counts | as "Bought with the creator" |
| Shared buy transactions | 2 or more of the remaining early wallets whose first buys were in one transaction | as "Bought with the creator", over every wallet in such a group |
| One fee payer | An address that is neither an early wallet nor a creator wallet paid the buy fees of 3 or more of the remaining early wallets | 5; their first buys took 5% or more: 15 |
| The creator wallet's other coins | Other coins the scanner read whose creation the same wallet sent (by the creator when no sender is stored), counted up to more than 20 | 5 or more: 5; 20 or more: 15 |

Each early wallet counts in the first of the four link checks it matches, in the order above, and in no other. A first buy whose amount was not stored counts as 0 of a share and still as one wallet. The list prints the reason of the check that took the most points (the first in the order above on a tie); the coin's view prints all eight, each with its name, its rule line, its points ("0 points" included) and its reason (for a coin with no score, each check reads "Not measured yet"), and the rule "Rule: 100 minus the points of every check below that fires, never under 0, read at the holders snapshot of slot N. Under 50 is low." The score is worked out at each read from the newest snapshot; it is not stored.

**When a coin has no score.** A score is printed only when all of these hold: the coin has a holders snapshot with its early list (`scan_holders.early` is not NULL: the keeper stores it only after one source read the coin's first 10 slots whole); its creation's place in the block is stored (`created_tx_index`, from 0008); the snapshot's supply is above 0; and every fact the score uses reads. Otherwise the list prints "not scored yet" and the coin's view says why: no such snapshot yet, or some facts were not stored (a coin from before 0008, an early list cut at 500 wallets, an entry that does not read). Points only subtract, so a check left out would raise the number: **a score is never built from part of the facts.**

**What is left out of the score, and why.**

- **The creator selling.** It happens on about 65% of coins in the research the weights came from, and a sale lowers what the creator can still sell. The coin's view prints the creator's trades as facts; what the creator wallets still hold carries the points.
- **Anything a provider says**: KOL labels, whales, first funders and wallet values (sections 8 and 9). They are a third party's statement about a wallet, not a fact about this launch, and the first-funder lookup is paid and off by default. The score uses the scanner's own chain facts only.
- **Tips to Jito's accounts.** Snipers tip too, and one tip can pay for a whole bundle; it stays a printed fact.
- **Holder count and an unfinished curve.** Nearly every new pump.fun coin would lose points: they measure age, not the launch.
- **Mint and freeze authority, metadata changes, a pool lock.** pump.fun's program fixes these the same way for every coin, and the scanner does not read them.
- **Wallets buying together across several coins**, **transfers between wallets** and **funding traced further back.** Not measured by the scanner (section 4).
- **Copycat names.** pump.fun names repeat on purpose.

The weights are starting values, not checked against real coins (section 7 item 9).

## 12. The market cap

Decided by the owner on 2026-12-09: the list on home shows each coin's market cap ("MC"); the coin's view shows it beside its picture.

**Where it comes from, by venue.** In base units of the coin's quote mint, as the scanner stored them:

- **On the curve** (not completed, no pool): the coin's last curve reserves in `scan_coins`, virtual quote reserves times 1,000,000,000,000,000 over virtual token reserves (1,000,000,000 coins of 6 decimals). That equals the newest curve trade's market cap, read without the trades.
- **Completed or in a pool:** `market_cap_after` of the newest trade the scanner kept (`scan_trades`, kept `SCANNER_TRADE_DAYS`, 7 by default). With no trade kept it is not measured.

**Units.** Wrapped SOL (or the zero key, which pump.fun also writes for SOL): 9 decimals. USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`): 6 decimals, printed in USDC and never turned into another currency. Any other quote: "not measured".

**US dollars.** A SOL figure prints in US dollars only when all of these hold: the scanner's network (its cursor row) is mainnet-beta; the stored price row is wrapped SOL's, from Pyth, of mainnet-beta; and its publish time is at most 300 seconds before the read (the database's own clock inside the list's snapshot; `PRICE_MAX_AGE_SECS`, equal to the SDK's `PYTH_PRICE_MAX_AGE_SECS`). The sum is exact, in whole millionths of a US dollar and rounded down: market cap in lamports times price times 1,000,000 over 10 to the power (9 less the price's exponent). Otherwise a SOL coin prints in SOL.

**The price.** The keeper's scanner task `scanPrice` (`apps/keeper/src/scanner/price.ts`; off unless `SCANNER_PRICE_ENABLED=true`, and then only when the scanner reads mainnet-beta) reads Pyth's SOL/USD feed (`ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d`, exponent -8) every `SCANNER_PRICE_INTERVAL_SECS` (60 by default, 10 to 3600), through the scanner's own node: one `getMultipleAccountsInfoAndContext` call at `confirmed` for its two sponsored accounts, `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (owner, Pyth's receiver, `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`) and `7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE` (owner `rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp`). Never the legacy account `H6ARHf6YXhGYeQfUzQNGk6rDNnLBQKrenN712K4AQJEG`, which stopped on 2024-11-02. That is 1,440 calls a day at 60 seconds. An account is refused when the node has none, when its owner, size (134 bytes), kind, verification (a partly verified update is refused) or feed is not the expected one, when its price is not above 0, when its confidence is more than 2% of its price, or when its publish time is 0 or more than 60 seconds ahead of the scanner's clock. The newest of what is left is stored (`packages/sdk/src/pyth.ts` decodes it; whole numbers, never floats). A pass with nothing usable stores nothing new, so the stored price ages past 300 seconds and the site prints SOL; the keeper logs a warning on each such pass and an ALERT after 10 in a row, and `/healthz` carries the count. It is never a reason for a 503.

**What prints, and when.**

| Case | Tile | Rule line under the list |
|---|---|---|
| SOL coin, fresh mainnet price | "MC $12.4K" | "MC: market cap, the newest trade's price times 1,000,000,000 coins, at Pyth's SOL price read at HH:MM UTC." (the time the keeper read the price) |
| SOL coin, no usable price | "MC 31.2 SOL" | "MC: market cap, the newest trade's price times 1,000,000,000 coins, in SOL." |
| USDC coin | "MC 12.4K USDC" | as above |
| Another quote, no trade kept, or a figure that does not read | "MC not measured" | as above |

Figures: under 10 with two decimals, under 100 with one, under 1,000 whole; then K, M and B the same way ("12.4K", "123K", "1.23M", "12.3M", "1.23B"), rounded half up; nothing from a thousand billion up. No price, chart or sort by market cap is built.

## 13. Pictures

Decided by the owner on 2026-12-09: pictures are shown, through this site's server, so visitors never contact the picture's host. Only IPFS links are fetched; anything else shows the two-letter badge.

**One gateway, and nothing else.** The server fetches through one gateway, `SCAN_IPFS_GATEWAY` (default `https://ipfs.filebase.io`; https, no path, no query), and builds every address as `<gateway>/ipfs/<content id>`. The host written in a coin's uri is a label and is never contacted. A uri gives a content id only in these forms, with nothing after the id: `ipfs://<id>`, `ipfs://ipfs/<id>`, `https://<any host>/ipfs/<id>`, `https://<id>.ipfs.<any host>/`; the id is `Qm...` (version 0), `bafkrei...` (raw) or `bafybei...`. The metadata's `image` must give an id the same way. The list decides whether a coin has a picture from its uri alone, with no fetch; a coin with no such uri gets no picture at all. A visitor's browser loads the picture from `/api/scan/image/<mint>` on this site only, and shows the letters when that answers 404.

**Limits.** Metadata: no redirect, 8 seconds, at most 64 KiB read off the stream. Image: no redirect, 15 seconds, at most 8 MiB; a raw id's bytes are checked against its digest (the other two kinds cannot be checked that way); the type is read from the bytes, PNG, JPEG, GIF or WebP only, never SVG; decoded by sharp, first frame only, at most 40,000,000 pixels and 5 seconds, made into a 96 px square WebP. At most 4 gateway requests at a time and 100 a minute; a 429 pauses every fetch for its Retry-After (1 minute when it gives none, never more than 15). A visitor's first request waits at most 20 seconds, then gets a 404.

**Caches.** In the memory of each server process: the small pictures by image id (up to 8 MiB in all, least recently used first out), a coin's image id (20,000 coins), and content ids that gave nothing usable, not asked for again for 10 minutes, then 1 hour, 6 hours and 24 hours. A restart empties them. A picture is answered with `Cache-Control: public, max-age=31536000, immutable` and its image id as a strong ETag; every failure is the same empty 404, cached for 5 minutes. Answers carry `nosniff` and `default-src 'none'; sandbox`.

**The hide list.** `SCAN_HIDE_PICTURES`: mints separated by commas, read once per server process. A hidden coin gets no picture in the list and a 404 from the route. An entry that is not a mint hides every picture until it is fixed. Hiding does not reach browsers (or a cache in between) that already hold the picture: it was sent as unchanging for a year.

**For local checks only:** `scripts/fixture-ipfs.mjs` serves the seed's pictures on 127.0.0.1, and `SCAN_IPFS_GATEWAY=http://127.0.0.1:<port>` is accepted only outside a production build, or with `SCAN_IPFS_LOCAL_GATEWAY=true`, which is never set on a server anyone else can reach.

**For the owner and the lawyer:** strangers' pictures and names on the front page are part of legal review L1 (section 7 item 6), and so is the gateway (section 7 item 10).
