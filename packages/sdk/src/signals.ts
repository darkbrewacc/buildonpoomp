// The coin scanner's figures that compare wallets with each other
// (docs/SCANNER.md): buys that sat side by side in the creation block, one
// account paying the network fee of several buyers, wallets with the same
// first funder, how much of what a wallet bought it sold, what a set of
// wallets holds now, holders with no buy on record, and the facts that tie a
// buyer to a labelled wallet.
//
// Every function here is pure: no network, no clock, no database. Each one
// returns FACTS WITH THEIR EVIDENCE (a position in a block, a signature, an
// address) and the rule that put them there. None returns a score, a rating
// or a verdict, and none says what a wallet is, who is behind it, or what
// anyone meant. A wallet is a wallet, not a person: two wallets that share a
// fact below share that fact and nothing more is claimed.
//
// What none of these can see, to be said wherever they are printed: funding
// passed through more than one wallet, transfers between wallets, wallets
// that buy together across several coins, anything said in public, and
// whether transactions were sent to the network as one group (that is not
// written to the chain).
//
// NULL is NOT MEASURED. A row whose figure is null is left out of the fact it
// would feed, and never read as zero or as "none".
import { LAUNCH_SLOT_SPAN } from "./constants.js";

type Amount = bigint | string;
const big = (v: Amount): bigint => (typeof v === "bigint" ? v : BigInt(v));
/** As `scan.ts`: by the address as text, code unit by code unit (in SQL: `COLLATE "C"`). */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---- side by side in the creation block --------------------------------------------------------
/** One transaction of a run: where it sat, and what is known of it. */
export interface BlockRunPosition {
  /** Position of the transaction in its block. */
  txIndex: number;
  signature: string;
  /** The wallets whose first buy is this transaction, by address. */
  wallets: string[];
  /** Lamports the transaction moved to an address in `JITO_TIP_ACCOUNTS`. 0n = none; null = not measured. */
  tip: bigint | null;
}
/** First buys at consecutive positions of the creation block, starting at the position right after the creation transaction. */
export interface BlockRun {
  /** Position of the creation transaction. */
  createdTxIndex: number;
  /** Two or more transactions at `createdTxIndex + 1`, `+ 2`, and so on, with no gap. */
  positions: BlockRunPosition[];
  /** The positions of `positions` whose transaction carried a tip above 0. */
  tipped: number[];
  /** How many of `positions` have a tip that was not measured. */
  tipUnmeasured: number;
}

/**
 * Pure: the run of first buys that sat directly after the creation
 * transaction in the creation block, from the wallet rows of ONE coin.
 *
 * Rule: among the wallets whose first buy was in the creation slot (slot
 * offset below `LAUNCH_SLOT_SPAN`), take the first-buy transactions at
 * positions `createdTxIndex + 1`, `+ 2`, ... for as long as there is one at
 * each position. A run of two or more is returned, as a list of at most one
 * run; a single transaction after the creation is not a run. Several wallets
 * that bought in one transaction are one position. A buy inside the creation
 * transaction itself is not a position after it.
 *
 * What it shows: these transactions sat one after another in the block, right
 * behind the creation. What it does not show: that they were sent together.
 * Block builders order by fee, so buyers who do not know each other can land
 * side by side; and transactions sent together can be split up, so no run
 * proves nothing either way. Print the positions, and which carried a tip.
 *
 * An empty list also when `createdTxIndex` is null: then nothing was measured,
 * and the caller must say so and not "none".
 */
export function blockRuns<T extends { wallet: string; firstBuySlotOffset: number | null; firstBuySignature: string | null; firstBuyTxIndex: number | null; firstBuyTip: Amount | null }>(
  rows: Iterable<T>,
  createdTxIndex: number | null,
): BlockRun[] {
  if (createdTxIndex === null || !Number.isInteger(createdTxIndex) || createdTxIndex < 0) return [];
  const at = new Map<number, BlockRunPosition>();
  for (const r of rows) {
    const offset = r.firstBuySlotOffset;
    if (offset === null || offset < 0 || offset >= LAUNCH_SLOT_SPAN) continue;
    const txIndex = r.firstBuyTxIndex;
    if (txIndex === null || !Number.isInteger(txIndex) || txIndex <= createdTxIndex || r.firstBuySignature === null) continue;
    const p = at.get(txIndex);
    // one position is one transaction: a row that names another signature there is a row of another block reading, and is left out
    if (p && p.signature !== r.firstBuySignature) continue;
    const tip = r.firstBuyTip === null ? null : big(r.firstBuyTip);
    if (p) {
      p.wallets.push(r.wallet);
      if (p.tip === null) p.tip = tip;
    } else at.set(txIndex, { txIndex, signature: r.firstBuySignature, wallets: [r.wallet], tip });
  }
  const positions: BlockRunPosition[] = [];
  for (let i = createdTxIndex + 1; at.has(i); i++) {
    const p = at.get(i)!;
    positions.push({ ...p, wallets: [...new Set(p.wallets)].sort(byText) });
  }
  if (positions.length < 2) return [];
  return [{ createdTxIndex, positions, tipped: positions.filter((p) => p.tip !== null && p.tip > 0n).map((p) => p.txIndex), tipUnmeasured: positions.filter((p) => p.tip === null).length }];
}

// ---- one account paying for several buyers -----------------------------------------------------
/** One address that paid the network fee of the first buys of two or more other wallets. */
export interface SharedFeePayer<T> {
  feePayer: string;
  /** The wallets whose first buy it paid for, by address. Never the fee payer itself. */
  wallets: T[];
  /** The first-buy transactions it paid for, by signature. Fewer than `wallets` when several of them bought in one transaction. */
  signatures: string[];
}

/**
 * Pure: every address that paid the network fee of the first-buy transaction
 * of two or more DIFFERENT wallets and is not itself that wallet, from the
 * wallet rows the caller picks (of one coin). Largest group first, ties by the
 * fee payer's address.
 *
 * A wallet that paid its own fee is in no group, and a row whose fee payer is
 * null (not measured) is left out. The fact is who paid; services that pay
 * fees for their users exist, so it is not a statement about who owns what.
 */
export function sharedFeePayers<T extends { wallet: string; firstBuySignature: string | null; firstBuyFeePayer: string | null }>(rows: Iterable<T>): SharedFeePayer<T>[] {
  const groups = new Map<string, Map<string, T>>();
  for (const r of rows) {
    const payer = r.firstBuyFeePayer;
    if (payer === null || payer === r.wallet || r.firstBuySignature === null) continue;
    let g = groups.get(payer);
    if (!g) groups.set(payer, (g = new Map()));
    if (!g.has(r.wallet)) g.set(r.wallet, r);
  }
  return [...groups]
    .filter(([, g]) => g.size >= 2)
    .map(([feePayer, g]) => {
      const wallets = [...g.values()].sort((a, b) => byText(a.wallet, b.wallet));
      return { feePayer, wallets, signatures: [...new Set(wallets.map((w) => w.firstBuySignature!))].sort(byText) };
    })
    .sort((a, b) => b.wallets.length - a.wallets.length || byText(a.feePayer, b.feePayer));
}

// ---- the same first funder ---------------------------------------------------------------------
/** What a provider's funding lookup answered for one wallet (a `scan_funders` row with `found`). */
export interface FunderRow {
  address: string;
  /** The address that sent the wallet's first incoming SOL transfer: the direct sender only. */
  funder: string;
  /** The provider's own name for the funder; null when it has none. */
  funderName: string | null;
  /** The provider's own category for the funder; null when it has none. */
  funderType: string | null;
  /** The signature of that first transfer, when the caller has it. */
  fundedSignature?: string | null;
}
/** Two or more wallets with one and the same first funder. */
export interface FunderGroup {
  funder: string;
  funderName: string | null;
  funderType: string | null;
  /** By address. */
  wallets: string[];
}
/** `funderGroups`: the groups apart by whether the provider names the funder. */
export interface FunderGroups {
  /** Groups whose funder the provider gives a name or a category (an exchange, a bridge, a trading app and the like: many wallets that have nothing to do with each other share such a funder). */
  named: FunderGroup[];
  /** Groups whose funder the provider gives neither. That is "the provider has no entry for it", which is not the same as "a private wallet". */
  unnamed: FunderGroup[];
}

/** True when the provider gave the funder a name or a category. */
export const funderIsNamed = (f: Pick<FunderRow, "funderName" | "funderType">): boolean => f.funderName !== null || f.funderType !== null;

/**
 * Pure: the groups of two or more wallets whose first funder is the same
 * address, from the funder rows of the wallets the caller picks. A wallet
 * given twice counts once (its first row). A wallet that is its own funder's
 * entry (`funder === address`) is left out. Largest group first, ties by the
 * funder's address; `named` and `unnamed` apart, never mixed.
 *
 * Limits to print with it: the funder is the sender of the wallet's FIRST
 * incoming SOL transfer only, which can be a small amount from a stranger;
 * funding passed on through one more wallet shows no common funder; and a
 * wallet with no row was not asked or has no record, which is not "none".
 */
export function funderGroups(rows: Iterable<FunderRow>): FunderGroups {
  const seen = new Set<string>();
  const groups = new Map<string, FunderGroup>();
  for (const r of rows) {
    if (seen.has(r.address) || r.funder === r.address) continue;
    seen.add(r.address);
    const g = groups.get(r.funder);
    if (g) {
      g.wallets.push(r.address);
      // the provider's words are about the funder, so they are the same on every row; keep the first that has any
      g.funderName ??= r.funderName;
      g.funderType ??= r.funderType;
    } else groups.set(r.funder, { funder: r.funder, funderName: r.funderName, funderType: r.funderType, wallets: [r.address] });
  }
  const all = [...groups.values()]
    .filter((g) => g.wallets.length >= 2)
    .map((g) => ({ ...g, wallets: g.wallets.sort(byText) }))
    .sort((a, b) => b.wallets.length - a.wallets.length || byText(a.funder, b.funder));
  return { named: all.filter(funderIsNamed), unnamed: all.filter((g) => !funderIsNamed(g)) };
}

// ---- sold, and held now ------------------------------------------------------------------------
/**
 * Pure: the share of the coins a wallet bought that it sold, in basis points
 * (10000 = all of them), rounded down. null when it bought nothing on record:
 * there is then no share to speak of. It can be above 10000: a wallet can sell
 * coins that were sent to it, and the figure is printed as it is.
 */
export function soldShareBps(bought: Amount, sold: Amount): number | null {
  const b = big(bought);
  const s = big(sold);
  if (b <= 0n || s < 0n) return null;
  return Number((s * 10_000n) / b);
}

/** What a set of wallets held in one snapshot. */
export interface HeldByGroup {
  /** Coin base units the set held. */
  held: bigint;
  /** `held` as a share of the snapshot's supply, in basis points, rounded down; null when the supply is 0. */
  shareBps: number | null;
  /** How many wallets of the set held more than zero. */
  holders: number;
}

/**
 * Pure: what a set of wallets held in a holders snapshot, from one of its
 * lists of `{wallet, amount}` (`scan_holders.early` for the coin's early
 * wallets, or `top` for its largest holders).
 *
 * null when the list is null: the snapshot was taken before the list existed,
 * so nothing was measured. A wallet of the set that is not in the list held
 * nothing in that read, PROVIDED the list was not cut: when
 * `scan_holders.early_capped` is true the sum is a floor, and the caller says so.
 */
export function heldByGroup(list: readonly { wallet: string; amount: Amount }[] | null | undefined, wallets: Iterable<string>, supply: Amount): HeldByGroup | null {
  if (list === null || list === undefined) return null;
  const set = wallets instanceof Set ? (wallets as ReadonlySet<string>) : new Set(wallets);
  const counted = new Set<string>();
  let held = 0n;
  for (const e of list) {
    if (!set.has(e.wallet) || counted.has(e.wallet)) continue;
    const a = big(e.amount);
    if (a <= 0n) continue;
    counted.add(e.wallet);
    held += a;
  }
  const s = big(supply);
  return { held, shareBps: s > 0n ? Number((held * 10_000n) / s) : null, holders: counted.size };
}

/**
 * Pure: the entries of a snapshot's largest holders that have no buy on
 * record: no `scan_wallets` row for the coin, or one with nothing bought. In
 * the order given. `bought` maps a wallet to the coins it bought.
 *
 * Their coins arrived another way (a transfer, or a buy before the scanner
 * started). That is all it says: anyone can send coins to any wallet.
 */
export function unexplainedHolders<T extends { wallet: string }>(top: readonly T[], bought: ReadonlyMap<string, Amount>): T[] {
  return top.filter((t) => {
    const b = bought.get(t.wallet);
    return b === undefined || big(b) <= 0n;
  });
}

// ---- facts that tie a wallet to a labelled wallet -----------------------------------------------
/** The facts `labelLinks` looks for, in the order they are listed for one pair. */
export const LABEL_LINK_KINDS = ["same-transaction", "fee-paid-by-labelled", "same-fee-payer", "funded-by-labelled", "same-unnamed-funder"] as const;
export type LabelLinkKind = (typeof LABEL_LINK_KINDS)[number];

/** One fact about a wallet and a labelled wallet of the same coin, with what shows it. */
export interface LabelLink {
  wallet: string;
  /** The labelled wallet. The caller prints its label, joined live. */
  labelled: string;
  kind: LabelLinkKind;
  /** A transaction anyone can look up: the shared first buy, the wallet's first buy whose fee was paid, or the funding transfer. null when the caller did not have it. */
  signature: string | null;
  /** The address the fact turns on: the shared fee payer or the shared funder. null for a fact that needs none. */
  address: string | null;
}

/** The part of a wallet row `labelLinks` reads. */
export interface LabelLinkWallet {
  wallet: string;
  firstBuySignature: string | null;
  firstBuyFeePayer: string | null;
}

/**
 * Pure: every fact that ties a wallet of `wallets` to a wallet of `labelled`
 * (the live-labelled wallets of the SAME coin), each with its evidence. For a
 * wallet W and a labelled wallet L, W not L:
 *
 *   same-transaction      W's first buy and L's first buy are one transaction (both signed it, or it bought for both).
 *                         Evidence: that signature.
 *   fee-paid-by-labelled  L paid the network fee of W's first buy. Evidence: W's first-buy signature.
 *   same-fee-payer        one third address paid the fee of W's first buy and of L's (two transactions).
 *                         Evidence: that address, and W's first-buy signature.
 *   funded-by-labelled    the provider gives L as the sender of W's first incoming SOL transfer.
 *                         Evidence: the funding signature when the row has it.
 *   same-unnamed-funder   the provider gives one address as the first funder of both, and has no name and no
 *                         category for it. Evidence: that address. (A funder the provider names, such as an
 *                         exchange, ties nobody to anybody and is never a link.)
 *
 * A pair that shares one transaction is not also listed under a fee payer:
 * one transaction has one fee payer, so that would say the same thing twice.
 * A fact whose figure is null on either side (not measured) is not looked for.
 * `funders` holds the funder rows that were found; a wallet with none adds no
 * funder fact. Sorted by wallet, then labelled wallet, then `LABEL_LINK_KINDS`.
 *
 * Each of these is a fact about transactions. None says the two wallets have
 * one owner, and the page must not either.
 */
export function labelLinks(wallets: Iterable<LabelLinkWallet>, labelled: Iterable<LabelLinkWallet>, funders: Iterable<FunderRow> = []): LabelLink[] {
  const funderOf = new Map<string, FunderRow>();
  for (const f of funders) if (!funderOf.has(f.address)) funderOf.set(f.address, f);
  const labels = new Map<string, LabelLinkWallet>();
  for (const l of labelled) if (!labels.has(l.wallet)) labels.set(l.wallet, l);
  const out: LabelLink[] = [];
  const seen = new Set<string>();
  for (const w of wallets) {
    if (seen.has(w.wallet)) continue;
    seen.add(w.wallet);
    const wf = funderOf.get(w.wallet);
    for (const l of labels.values()) {
      if (l.wallet === w.wallet) continue;
      const link = (kind: LabelLinkKind, signature: string | null, address: string | null) => out.push({ wallet: w.wallet, labelled: l.wallet, kind, signature, address });
      const sameTx = w.firstBuySignature !== null && w.firstBuySignature === l.firstBuySignature;
      if (sameTx) link("same-transaction", w.firstBuySignature, null);
      else if (w.firstBuySignature !== null && w.firstBuyFeePayer !== null && w.firstBuyFeePayer !== w.wallet) {
        if (w.firstBuyFeePayer === l.wallet) link("fee-paid-by-labelled", w.firstBuySignature, null);
        else if (l.firstBuySignature !== null && w.firstBuyFeePayer === l.firstBuyFeePayer) link("same-fee-payer", w.firstBuySignature, w.firstBuyFeePayer);
      }
      if (!wf || wf.funder === w.wallet) continue;
      if (wf.funder === l.wallet) link("funded-by-labelled", wf.fundedSignature ?? null, null);
      else {
        const lf = funderOf.get(l.wallet);
        if (lf && lf.funder === wf.funder && !funderIsNamed(wf) && !funderIsNamed(lf)) link("same-unnamed-funder", null, wf.funder);
      }
    }
  }
  const order = new Map<string, number>(LABEL_LINK_KINDS.map((k, i) => [k, i]));
  return out.sort((a, b) => byText(a.wallet, b.wallet) || byText(a.labelled, b.labelled) || order.get(a.kind)! - order.get(b.kind)!);
}
