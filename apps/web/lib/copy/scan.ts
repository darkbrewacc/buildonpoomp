// Copy for the coin scanner's two views: the list at /scan and a coin's facts at /scan/[mint] (docs/SCANNER.md).
// One file per package under lib/copy/. It exports its strings and `ALL`, the list of every sentence the file can
// print (every template called on sample values). test/copy-rules.test.ts walks every file here and holds each line
// to the house rules, and test/scan.test.ts holds this deck to the scanner's own line (docs/SCANNER.md section 2):
// facts with their measuring rule and the slot and UTC time they were read at, and no judgement of any coin or wallet.
// "Bundled buys", "Snipers", "KOLs" and "whales" are the owner's words. Each is a heading that is only ever printed with its
// rule and with WALLETS_LINE (see SECTIONS). Every figure these templates print is one the scanner stored. With none,
// the page prints SCAN.notMeasured and nothing else: never a made-up figure.
// A coin's name and ticker are a stranger's words. No sentence here is built around one: they are printed only as the
// value of a row or a column whose label says who wrote them (nameGiven, symbolGiven, colCoin).
import { SCAN_HOME_LABEL } from "../scan-link";
import { whalePercent } from "../scan-whale";

const n = (v: number) => v.toLocaleString("en-US");
const wallets = (v: number) => (v === 1 ? "1 wallet" : `${n(v)} wallets`);
/** The whale rule's share, from the one constant (lib/scan-whale.ts). */
const WHALE = whalePercent();

/** Said under every list of wallets. */
export const WALLETS_LINE = "These are wallets, not people: one person can use many wallets.";

/** The list's three filters, as the links say them. */
export const FILTERS = { all: "all", curve: "still on the curve", completed: "completed" } as const;

export const SCAN = {
  notMeasured: "Not measured yet.",
  homeLink: SCAN_HOME_LABEL,

  // ---- the list ----
  listTitle: "coin scanner",
  listLede: "Coins this site's scanner read being created on pump.fun, newest first. Holders are each coin's latest snapshot, read at the slot under the figure. Wallets that bought are counted since creation.",
  listDescription: "Coins this site's scanner read being created on pump.fun, newest first, with facts from the chain. A coin's own view has the rule each figure was counted by.",
  filtersLabel: "Which coins to list",
  caption: (filter: string) => `Coins read by the scanner, newest first, ${filter}`,
  colCoin: "Coin: its creator's name, or its mint",
  colCreated: "Created, UTC",
  colHolders: "Holders",
  holdersAt: (slot: string) => `slot ${slot}`,
  colBuyers: "Wallets that bought",
  colState: "State",
  stateCurve: "On the curve",
  stateCompleted: "Curve completed",
  statePool: "Curve completed, pool created",
  empty: "No coin has been read yet.",
  emptyFilter: "No coin read so far is in this list.",
  pastEnd: "There is nothing further that way in this list.",
  off: "The scanner's records are not connected to this site, so there is nothing to list.",
  down: "The scanner's records could not be read just now. Nothing is listed, since a guess would not be a fact.",
  unread: (from: string, to: string) => `Not every slot from ${from} to ${to} was read: a coin created in an unread slot is not listed, and a trade made in one is in no figure.`,
  pageStatus: (newest: string, oldest: string) => `Listing coins created from ${oldest} to ${newest} UTC.`,
  notRead: "The scanner has stored no slot yet.",
  startNote: "Coins created before the scanner started are not listed.",
  pagerLabel: "Pages of the list",
  newer: "newer coins",
  older: "older coins",
  newest: "back to the newest",
  reading: "Reading the scanner's records.",

  // ---- one coin ----
  coinLede: "A pump.fun coin, as this site's scanner read it. Facts from the chain, each with the rule it was counted by.",
  coinHeading: (shortMint: string) => `Coin ${shortMint}`,
  coinTitle: (shortMint: string) => `Coin ${shortMint}, scanner facts`,
  coinDescription: "What this site's scanner read of one pump.fun coin: holders, buyers and first buys, each with the rule it was counted by.",
  missingTitle: "No coin read at that address",
  missing: "The scanner holds no creation record for that address. It lists only coins it read being created after it started.",
  downTitle: "This page could not be read just now",
  downBody: "The scanner's records did not answer, so there is nothing true to show here. Reload in a moment.",
  back: "back to the list",
  pumpLink: "View on pump.fun",
  explorerLink: "View on explorer",
  newTab: " (opens in a new tab)",
  opens: (explorer: string) => ` (opens ${explorer} in a new tab)`,
  noLinks: "The network these records were read from is not recorded, so no address here is linked to an explorer or to pump.fun.",
  noLocalLinks: (network: string) => `On ${network}, read from a node whose address this site does not know, so no address here is linked to an explorer. pump.fun's own site lists mainnet coins only.`,
  txPlain: (signature: string) => `transaction ${signature}`,
  noPumpPage: (network: string) => `On ${network}. pump.fun's own site lists mainnet coins only, so there is no pump.fun page to link.`,
  tradesReadAt: (slot: string, at: string) => `Trades read up to slot ${slot}, ${at} UTC.`,

  factsTitle: "The coin",
  factsCaption: "What the creation record says",
  mint: "Mint",
  nameGiven: "Name its creator gave it",
  symbolGiven: "Ticker its creator gave it",
  creator: "Creator",
  created: "Created",
  createdValue: (slot: string, at: string) => `Slot ${slot}, ${at} UTC`,
  state: "Curve or pool",
  stateCurveLong: "On the bonding curve. No completion has been read.",
  stateCompletedLong: (slot: string) => `The bonding curve completed in slot ${slot}. No pool creation has been read.`,
  statePoolLong: (slot: string) => `The bonding curve completed in slot ${slot}, and a pool was created.`,
  statePoolOnly: "A pool was created. The completion slot was not read.",
  pool: "Pool",
  lastTrade: "Newest trade read",
  lastTradeValue: (slot: string) => `Slot ${slot}`,
  lastTradeNone: "No trade read yet.",

  holdersSnapshot: (slot: string, at: string) => `Snapshot at slot ${slot}, ${at} UTC. Shares are of the supply in that snapshot.`,
  holdersCount: (v: number) => `${wallets(v)} held more than zero.`,
  holdersCaption: "Up to 100 largest holders in the snapshot, largest first",
  colRank: "Place",
  colWallet: "Wallet",
  colHeld: "Coins held",
  colShare: "Share of supply",
  holdersNone: "No wallet held the coin in that snapshot.",

  buyersCount: (v: number) => `${wallets(v)} bought since creation.`,
  buyersNone: "No wallet has bought since creation.",
  buyersCaption: "Up to 100 wallets that bought the most coins since creation, by coins bought",
  colBought: "Coins bought",
  colSold: "Coins sold",
  colBoughtSince: "Coins bought since creation",
  colSoldSince: "Coins sold since creation",
  sinceNote: "Coins bought and sold are each wallet's totals since creation. The size of a first buy is not measured.",
  colBuys: "Buys",
  colSells: "Sells",

  bundledCount: (v: number) => `${wallets(v)} first bought in the creation slot.`,
  bundledNone: "No wallet first bought in the creation slot.",
  bundledCaption: "Wallets whose first buy was in the creation slot, by coins bought since creation",
  groupsTitle: "Sharing one transaction",
  groupsNone: "No two of them made that first buy in one transaction.",
  group: (v: number) => `${n(v)} wallets made their first buy in one transaction`,
  groupTx: "the transaction",

  snipersCount: (v: number) => `${wallets(v)} first bought in slots 1 to 9 after the creation slot.`,
  snipersNone: "No wallet first bought in slots 1 to 9 after the creation slot.",
  snipersCaption: "Wallets whose first buy was in slots 1 to 9 after the creation slot, earliest first, with coins bought since creation",
  colOffset: "Slots after creation",
  colFirstBuy: "First buy",

  kolSlot: "KOL list to confirm. No KOL label is on file.",
  heldLabelled: (v: number) => `${wallets(v)} with a label on file held the coin in that snapshot.`,
  heldLabelledNone: "No labelled wallet held the coin in that snapshot.",
  heldLabelledNoneFound: "No labelled wallet was found holding the coin in that snapshot.",
  labelsAfter: "Labels added after this snapshot was taken were looked for among its 100 largest holders only: a labelled wallet further down is not listed until the coin is measured again.",
  heldWhales: (v: number) => `${wallets(v)} held at least ${WHALE} of the supply in that snapshot.`,
  heldWhalesNone: `No wallet held at least ${WHALE} of the supply in that snapshot.`,
  heldCaption: `Labelled wallets that held the coin and wallets that held at least ${WHALE} of the supply, in one snapshot, largest first`,
  labelledCut: (v: number) => `A snapshot stores at most ${n(v)} labelled wallets, largest first, and this one is full: there may be more.`,
  whalesMayBeShort: "Whales are counted among the 100 largest holders only: with this share there may be more.",
  labelNote: "A label is what its source says about a wallet. It is not this site's statement.",
  colLabelMark: "Label and mark",
  markLabel: "label",
  markWhale: "whale",
  markBoth: "label and whale",
  noLabel: "No label on file",
  whaleSource: "This site's count from the snapshot",
  kolBoughtTitle: "Labelled wallets that bought",
  kolBoughtRule: "Rule: buyers since creation whose address has a live label on file, each printed with where its label comes from.",
  kolNoneBought: "No labelled wallet has bought this coin.",
  kolCaption: "Labelled wallets that bought this coin, each with where its label comes from",
  colLabel: "Label",
  colSource: "Where the label comes from",
  sourceSelf: "Source on file, recorded as a self-published page",
  sourceList: "Source on file, recorded as a published list",
  sourceProvider: "Label from a data provider's lookup. The lookup's public page",

  // ---- which network the scanner reads (lib/scan.ts, scanStatus). The site's own status is lib/network.ts's. ----
  readsList: (network: string) => `This list reads ${network}.`,
  readsCoin: (network: string) => `This coin was read on ${network}.`,
  networkUnrecorded: "The network these records were read from is not recorded.",
  launchingStill: (preview: string) => `Launching here is still a ${preview}.`,

  notMeasuredTitle: "Not measured here",
  notMeasuredBody: "Bundles sent as several transactions in one block, and wallets funded from one source. Neither can be told from the records this page reads.",

  listed: (shown: number, total: number) => `The first ${n(shown)} of ${n(total)} are listed.`,
  showAll: (v: number) => `show all ${n(v)}`,
  showFirst: (v: number) => `show the first ${n(v)}`,
  under1: "under 1",
  wide: "Scroll the table sideways for more columns.",
} as const;

/**
 * The sections of a coin's view whose heading is one of the owner's words, or a plain one. A heading never travels
 * alone: the view prints `title`, then `rule`, then WALLETS_LINE, from this one place (lib/scan.ts, sectionHead).
 * The rules are the ones of docs/SCANNER.md section 4.
 */
export const SECTIONS = {
  holders: { title: "Holders", rule: "Rule: wallets holding more than zero, summed over their token accounts. The bonding curve, the pool and burn addresses are not holders." },
  buyers: { title: "Buyers", rule: "Rule: the wallets that bought the most coins since the coin was created, by coins bought, up to 100 of them. Amounts are whole coins." },
  bundled: { title: "Bundled buys", rule: "Rule: wallets whose first buy was in the coin's creation slot, and each group of two or more of them that bought in one transaction." },
  snipers: { title: "Snipers", rule: "Rule: wallets whose first buy was in slots 1 to 9 after creation." },
  kols: { title: "KOLs and whales", rule: `Rule: KOLs are wallets with a live label on file that held more than zero in the holders snapshot, at any rank when the label was on file at that snapshot, each printed with where its label comes from. Whales are wallets in the holders snapshot holding at least ${WHALE} of supply. The bonding curve, the pool and burn addresses are not holders, so never whales.` },
} as const;

export const ALL: string[] = [
  WALLETS_LINE, FILTERS.all, FILTERS.curve, FILTERS.completed,
  SCAN.notMeasured, SCAN.homeLink, SCAN.listTitle, SCAN.listLede, SCAN.listDescription, SCAN.filtersLabel,
  SCAN.caption(FILTERS.all), SCAN.caption(FILTERS.curve), SCAN.caption(FILTERS.completed),
  SCAN.colCoin, SCAN.colCreated, SCAN.colHolders, SCAN.holdersAt("412,345,678"), SCAN.colBuyers, SCAN.colState, SCAN.stateCurve, SCAN.stateCompleted, SCAN.statePool,
  SCAN.empty, SCAN.emptyFilter, SCAN.pastEnd, SCAN.off, SCAN.down, SCAN.unread("412,300,001", "412,340,000"), SCAN.pageStatus("2027-01-05 14:02", "2027-01-05 13:10"), SCAN.notRead, SCAN.startNote,
  SCAN.pagerLabel, SCAN.newer, SCAN.older, SCAN.newest, SCAN.reading,
  SCAN.coinLede, SCAN.coinHeading("2Dag…pnhW"), SCAN.coinTitle("2Dag…pnhW"), SCAN.coinDescription, SCAN.missingTitle, SCAN.missing, SCAN.downTitle, SCAN.downBody,
  SCAN.back, SCAN.pumpLink, SCAN.explorerLink, SCAN.newTab, SCAN.opens("Solana Explorer"), SCAN.noLinks, SCAN.noPumpPage("devnet"), SCAN.noLocalLinks("localnet"), SCAN.txPlain("5Gh1…k2Qd"), SCAN.tradesReadAt("412,345,678", "2027-01-05 14:02"),
  SCAN.factsTitle, SCAN.factsCaption, SCAN.mint, SCAN.nameGiven, SCAN.symbolGiven, SCAN.creator, SCAN.created, SCAN.createdValue("412,345,000", "2027-01-05 13:58"), SCAN.state,
  SCAN.stateCurveLong, SCAN.stateCompletedLong("412,345,600"), SCAN.statePoolLong("412,345,600"), SCAN.statePoolOnly, SCAN.pool,
  SCAN.lastTrade, SCAN.lastTradeValue("412,345,670"), SCAN.lastTradeNone,
  SCAN.holdersSnapshot("412,345,678", "2027-01-05 14:02"), SCAN.holdersCount(1), SCAN.holdersCount(1234), SCAN.holdersCaption,
  SCAN.colRank, SCAN.colWallet, SCAN.colHeld, SCAN.colShare, SCAN.holdersNone,
  SCAN.buyersCount(1), SCAN.buyersCount(140), SCAN.buyersNone, SCAN.buyersCaption, SCAN.colBought, SCAN.colSold, SCAN.colBoughtSince, SCAN.colSoldSince, SCAN.sinceNote, SCAN.colBuys, SCAN.colSells,
  SCAN.bundledCount(1), SCAN.bundledCount(6), SCAN.bundledNone, SCAN.bundledCaption, SCAN.groupsTitle, SCAN.groupsNone, SCAN.group(4), SCAN.groupTx,
  SCAN.snipersCount(1), SCAN.snipersCount(12), SCAN.snipersNone, SCAN.snipersCaption, SCAN.colOffset, SCAN.colFirstBuy,
  SCAN.kolSlot, SCAN.heldLabelled(1), SCAN.heldLabelled(12), SCAN.heldLabelledNone, SCAN.heldLabelledNoneFound, SCAN.labelsAfter, SCAN.heldWhales(1), SCAN.heldWhales(3), SCAN.heldWhalesNone, SCAN.heldCaption,
  SCAN.labelledCut(500), SCAN.whalesMayBeShort, SCAN.labelNote, SCAN.colLabelMark, SCAN.markLabel, SCAN.markWhale, SCAN.markBoth, SCAN.noLabel, SCAN.whaleSource,
  SCAN.kolBoughtTitle, SCAN.kolBoughtRule, SCAN.kolNoneBought, SCAN.kolCaption, SCAN.colLabel, SCAN.colSource, SCAN.sourceSelf, SCAN.sourceList, SCAN.sourceProvider,
  SCAN.readsList("mainnet"), SCAN.readsCoin("mainnet"), SCAN.networkUnrecorded, SCAN.launchingStill("devnet preview"),
  SCAN.notMeasuredTitle, SCAN.notMeasuredBody, SCAN.listed(100, 140), SCAN.showAll(100), SCAN.showFirst(5), SCAN.under1, SCAN.wide,
  ...Object.values(SECTIONS).flatMap((s) => [s.title, s.rule]),
];
