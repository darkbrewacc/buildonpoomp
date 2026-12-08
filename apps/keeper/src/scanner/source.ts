// Where the coin scanner's transactions come from (docs/SCANNER.md section 5).
//
// A SOURCE hands the scanner fetched transactions with their signatures, one
// slot at a time and in chain order, and can say the last slot it has fully
// delivered. One is built here: the block follower, on standard RPC only
// (`getSlot`, `getBlocks`, `getBlock`). A provider's transaction stream would
// be a second class behind the same interface; none is built.
//
// The block follower never skips data it could not read:
//   - a slot `getBlocks` does not list has no block (it was skipped by the
//     cluster), and nothing is asked for it;
//   - a listed block the node does not hand over stops the pass there, and
//     the next pass asks for it again;
//   - every block names its parent, and every slot the cursor holds is a slot
//     with a block, so the parent of the next block must be the last slot
//     delivered. A parent above it means the node left a block out of its
//     list (a node that lags, or one that no longer has that part of the
//     ledger). A parent below it means the block at the last slot delivered
//     is not on this chain (the cluster dropped it, or the ledger was reset).
//     Either way the pass stops there;
//   - a newest slot below the cursor (a ledger that was reset, or a node far
//     behind) stops the pass before anything is asked for;
//   - a transaction that names a pump.fun program and comes without its
//     metadata, or without its list of inner instructions, cannot be told
//     from one with no event: the pass stops at its block.
// The scanner moves its cursor only past slots a source delivered. What a
// parent cannot show is a reset ledger that has grown past the cursor and
// happens to have a block at the cursor's slot: that needs the operator.
//
// Nothing here signs or sends, and the connection it is given is asked three
// read-only questions.
import type { Finality, PublicKey } from "@solana/web3.js";
import { MAX_SUPPORTED_TRANSACTION_VERSION, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, isUnsupportedTransactionVersion, type ScanTransaction } from "@bop/sdk";
import { errorMessage } from "../log.js";

/**
 * One transaction as `parsePumpTransaction` of @bop/sdk takes it, with its
 * signature. A source that read the whole block sets `tx.txIndex`, the
 * transaction's position in the block (migration 0008); one that cannot know
 * it leaves it out, and the position is then stored as not measured.
 */
export interface ScanSlotTransaction {
  signature: string;
  tx: ScanTransaction;
}
/** Everything of one slot that names a pump.fun program, in the order the block lists it. */
export interface ScanSlot {
  slot: number;
  /** Unix seconds; null when the node did not report a block time. */
  blockTime: number | null;
  transactions: ScanSlotTransaction[];
}

/** Why a pass ended before it reached the newest slot. Null: it reached it. */
export type ScanStop =
  /** The per-tick cap was reached; the rest waits for the next pass. */
  | "cap"
  /** The time budget ran out. */
  | "budget"
  /** The node did not hand over a block it had listed. Asked for again on the next pass. */
  | "missing_block"
  /** A block's parent is above the last slot delivered: the node left a block out. Asked again on the next pass. */
  | "gap"
  /** A block's parent is below the last slot delivered: the block stored at that slot is not on this chain. Nothing is repaired; it needs the operator. */
  | "fork"
  /** The source's newest slot is below the cursor: a ledger that was reset, or a node far behind. */
  | "tip_below_cursor"
  /** A pump.fun transaction came without its metadata or its inner instructions. Asked again on the next pass. */
  | "no_metadata"
  /** The slot holds a pump.fun event this build does not decode. Nothing of the slot is stored until it does (set by the scanner, not by a source). */
  | "undecoded"
  /** The scanner was asked to stop. */
  | "stopping"
  | null;

export interface ScanPumpLimits {
  /** Most slots with a block one pass hands over. */
  maxBlocks: number;
  /** `Date.now()` after which no further block is asked for. One is always read, so a pass makes progress. */
  deadline: number;
  stopping(): boolean;
}
export interface ScanPumpResult {
  /** Slots handed over in this pass. */
  blocks: number;
  /** The newest slot of the source when the pass began. */
  tip: number;
  /** The last slot fully delivered; the slot the pass started after when nothing was. */
  deliveredThrough: number;
  stopped: ScanStop;
  /** The slot a `missing_block`, `gap`, `fork`, `no_metadata` or `undecoded` stop is at; the cursor's slot for `tip_below_cursor`. */
  stoppedAt?: number;
  /** What the node said, for the log. */
  why?: string;
  /** True when the node refused the block as holding a transaction newer than this build reads. */
  unsupportedVersion?: boolean;
}

export interface ScanSource {
  /** Names the source's row in `scan_cursors`. */
  readonly name: string;
  /** The newest slot the source can deliver: where a scanner that has never run starts. */
  tip(): Promise<number>;
  /**
   * Hands every slot after `afterSlot` to `deliver`, oldest first, one at a
   * time, and waits for each `deliver` to finish before the next. When
   * `deliver` throws, the pass ends with that error and the slot counts as
   * not delivered.
   */
  pump(afterSlot: number, deliver: (slot: ScanSlot) => Promise<void>, limits: ScanPumpLimits): Promise<ScanPumpResult>;
  /** The last slot this source has fully delivered since it was made; null before the first. */
  deliveredThrough(): number | null;
}

// ---- the block follower ------------------------------------------------------------------------
/** A block as `getBlock` answers it with full transactions: only what the follower reads. */
export interface FetchedBlock {
  blockTime: number | null;
  parentSlot: number;
  transactions: {
    transaction: { signatures: string[]; message: ScanTransaction["transaction"]["message"] & { staticAccountKeys: PublicKey[] } };
    meta: ScanTransaction["meta"];
  }[];
}
/** The three calls the block follower makes. A web3.js `Connection` fits. */
export interface BlockConnection {
  getSlot(commitment: Finality): Promise<number>;
  getBlocks(startSlot: number, endSlot: number, commitment: Finality): Promise<number[]>;
  getBlock(slot: number, config: BlockConfig): Promise<FetchedBlock | null>;
}
/**
 * What `getBlock` is asked with. The version field is declared by its name as
 * a key, so the one place that gives it a value (`BlockFollower.fetch`, with
 * the SDK's shared ceiling) is the only line the SDK's guard test reads.
 */
export type BlockConfig = { commitment: Finality; transactionDetails: "full"; rewards: false } & Record<"maxSupportedTransactionVersion", number>;

/** Slots asked of `getBlocks` in one call. The RPC's own limit is 500,000; a list of slot numbers this long is small. */
export const BLOCK_LIST_SPAN = 10_000;

/** True when the transaction names pump.fun's curve program or PumpSwap, among its own keys or the ones its lookup tables load. */
export function namesPump(t: FetchedBlock["transactions"][number]): boolean {
  const hit = (k: PublicKey) => k.equals(PUMP_PROGRAM_ID) || k.equals(PUMP_AMM_PROGRAM_ID);
  if (t.transaction.message.staticAccountKeys.some(hit)) return true;
  const loaded = t.meta?.loadedAddresses;
  return !!loaded && (loaded.writable.some(hit) || loaded.readonly.some(hit));
}

/**
 * Why a transaction of a served block cannot be read, or null when it can (or
 * does not matter). "Failed" and "not readable" are two things: a failed
 * transaction emitted nothing and is left out; one the node hands over without
 * its metadata, or without its inner instructions, may hold events nobody can
 * see, and the slot must not count as read.
 */
export function unreadable(t: FetchedBlock["transactions"][number]): string | null {
  if (!t.meta) {
    // without metadata the keys its lookup tables load are not known either: a transaction that uses a table may name pump.fun
    const mayNamePump = namesPump(t) || ((t.transaction.message as { addressTableLookups?: readonly unknown[] }).addressTableLookups?.length ?? 0) > 0;
    return mayNamePump ? "the node returned a transaction without its metadata" : null;
  }
  if (t.meta.err || !namesPump(t)) return null;
  return Array.isArray(t.meta.innerInstructions) ? null : "the node returned a pump.fun transaction without its inner instructions";
}

export interface BlockFollowerOptions {
  commitment: Finality;
  /** Blocks asked for at once. They are still handed over one by one, in order. */
  concurrency: number;
}

/**
 * Follows the chain block by block. Each block is read once: the scanner's
 * cursor says where the next pass begins. It works on any node, a local
 * validator included. On mainnet it is the costly way to read (a full block
 * per slot).
 */
export class BlockFollower implements ScanSource {
  readonly name = "blocks";
  private delivered: number | null = null;
  constructor(
    private readonly connection: BlockConnection,
    private readonly opts: BlockFollowerOptions,
  ) {}

  tip(): Promise<number> {
    return this.connection.getSlot(this.opts.commitment);
  }
  deliveredThrough(): number | null {
    return this.delivered;
  }

  private async fetch(slot: number): Promise<{ block: FetchedBlock } | { missing: string; unsupportedVersion: boolean }> {
    try {
      const block = await this.connection.getBlock(slot, { commitment: this.opts.commitment, maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION, transactionDetails: "full", rewards: false });
      return block ? { block } : { missing: "the node listed the block and returned none", unsupportedVersion: false };
    } catch (e) {
      return { missing: errorMessage(e), unsupportedVersion: isUnsupportedTransactionVersion(e) };
    }
  }

  async pump(afterSlot: number, deliver: (slot: ScanSlot) => Promise<void>, limits: ScanPumpLimits): Promise<ScanPumpResult> {
    const { commitment } = this.opts;
    const tip = await this.connection.getSlot(commitment);
    const out: ScanPumpResult = { blocks: 0, tip, deliveredThrough: afterSlot, stopped: null };
    if (tip < afterSlot) return { ...out, stopped: "tip_below_cursor", stoppedAt: afterSlot, why: `the node's newest slot is ${tip}, below the last slot read (${afterSlot}): a ledger that was reset, or a node far behind` };
    // The slots after the cursor that have a block. A stretch with none (the cluster skipped them all) is walked
    // window by window until a block shows up or the tip is reached; the block found says, by its parent, that
    // nothing was in between.
    let listed: number[] = [];
    for (let from = afterSlot + 1; from <= tip; from += BLOCK_LIST_SPAN) {
      if (limits.stopping()) return { ...out, stopped: "stopping" };
      if (from > afterSlot + 1 && Date.now() > limits.deadline) return { ...out, stopped: "budget" };
      listed = (await this.connection.getBlocks(from, Math.min(tip, from + BLOCK_LIST_SPAN - 1), commitment)).filter((s) => s > afterSlot && s <= tip).sort((a, b) => a - b);
      if (listed.length > 0) break;
    }
    const todo = listed.slice(0, limits.maxBlocks);
    let last = afterSlot;
    const step = Math.max(1, this.opts.concurrency);
    for (let i = 0; i < todo.length; i += step) {
      if (limits.stopping()) return { ...out, stopped: "stopping" };
      if (i > 0 && Date.now() > limits.deadline) return { ...out, stopped: "budget" };
      const slots = todo.slice(i, i + step);
      const got = await Promise.all(slots.map((s) => this.fetch(s)));
      for (let j = 0; j < slots.length; j++) {
        const slot = slots[j]!;
        const g = got[j]!;
        if ("missing" in g) return { ...out, stopped: "missing_block", stoppedAt: slot, why: g.missing, unsupportedVersion: g.unsupportedVersion };
        if (g.block.parentSlot > last) return { ...out, stopped: "gap", stoppedAt: slot, why: `the block at slot ${slot} names slot ${g.block.parentSlot} as its parent, and the node did not list a block there` };
        if (g.block.parentSlot < last) return { ...out, stopped: "fork", stoppedAt: slot, why: `the block at slot ${slot} names slot ${g.block.parentSlot} as its parent, not slot ${last}, the last one read: the block read at slot ${last} is not on this chain` };
        const transactions: ScanSlotTransaction[] = [];
        // txIndex is the transaction's place in the block as the node lists it, counted over EVERY transaction (votes,
        // failed ones and the ones that name no pump.fun program included) and before anything is left out below: two
        // pump.fun transactions with other transactions between them must not read as side by side.
        for (let txIndex = 0; txIndex < g.block.transactions.length; txIndex++) {
          const t = g.block.transactions[txIndex]!;
          const why = unreadable(t);
          if (why) return { ...out, stopped: "no_metadata", stoppedAt: slot, why };
          const signature = t.transaction.signatures[0];
          // a failed transaction changed nothing and emitted nothing
          if (!signature || !t.meta || t.meta.err || !namesPump(t)) continue;
          transactions.push({ signature, tx: { slot, blockTime: g.block.blockTime, txIndex, meta: t.meta, transaction: t.transaction } });
        }
        await deliver({ slot, blockTime: g.block.blockTime, transactions });
        last = slot;
        this.delivered = slot;
        out.blocks += 1;
        out.deliveredThrough = slot;
      }
    }
    if (listed.length > todo.length) out.stopped = "cap";
    return out;
  }
}
