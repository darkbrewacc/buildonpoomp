// The scanner's labelled wallets (docs/SCANNER.md sections 3, 4 and 8): the
// whale rule, the labelled holders of a snapshot, the rules a label row must
// pass, and reading a provider's documented identity answer.
//
// Everything here is pure: no network, no clock, no database. The identity
// answer is parsed strictly against the shape the provider documents; an
// answer of any other shape is an error, and no error text ever repeats what
// the answer said (an answer is a stranger's text, and an error ends in a log).
//
// What is NOT here, on purpose: any reading of pump.fun's, fomo's or another
// site's pages or private endpoints. Neither publishes a list of wallets, and
// their terms forbid taking one by machine. A label has two ways in: the
// owner's own file (the keeper's `labels` tool) and the provider lookup below.
import { PublicKey } from "@solana/web3.js";

type Amount = bigint | string;
const big = (v: Amount): bigint => (typeof v === "bigint" ? v : BigInt(v));
/** As `scan.ts`: by the address as text, code unit by code unit (in SQL: `COLLATE "C"`). */
const byAddress = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---- the whale rule ----------------------------------------------------------------------------
/**
 * "Whale" is this site's own on-chain rule, always printed beside the word: a
 * wallet in a coin's holders snapshot that holds at least this share of the
 * coin's supply, in basis points (100 = 1%). The bonding curve, the pool and
 * burn addresses are not holders, so they are never whales.
 *
 * THRESHOLD TO CONFIRM BY THE OWNER: 1% is the coordinator's default, not a
 * decision. Change it here and nowhere else.
 */
export const WHALE_SHARE_BPS = 100;

/** True when `amount` is at least `bps` basis points of `supply`. Exact integer arithmetic; a supply of zero has no whale. */
export function isWhale(amount: Amount, supply: Amount, bps: number = WHALE_SHARE_BPS): boolean {
  if (!Number.isInteger(bps) || bps < 1 || bps > 10_000) throw new Error("the whale share must be a whole number of basis points from 1 to 10000");
  const s = big(supply);
  const a = big(amount);
  return s > 0n && a > 0n && a * 10_000n >= s * BigInt(bps);
}

/**
 * True when a list of the `topSize` largest holders is sure to hold every
 * whale: at most `10000 / bps` wallets can each hold `bps` of the supply. With
 * the default rule and the snapshot's 100 largest this is true; with a lower
 * share it is not, and a page must then say that the list may be short.
 */
export function whaleRuleFitsTop(bps: number = WHALE_SHARE_BPS, topSize = 100): boolean {
  return Number.isInteger(bps) && bps >= 1 && bps * topSize >= 10_000;
}

/** The whales among a snapshot's largest holders (`scan_holders.top`), in the order given. */
export function whalesOf<T extends { amount: Amount }>(top: readonly T[], supply: Amount, bps: number = WHALE_SHARE_BPS): T[] {
  return top.filter((t) => isWhale(t.amount, supply, bps));
}

// ---- labelled holders --------------------------------------------------------------------------
/** Most entries of `scan_holders.labelled` (`scan_holders_labelled_check` allows no more). */
export const SCAN_LABELLED_MAX = 500;

/**
 * Pure: the labelled wallets that hold a coin, at any rank, from the same
 * rows a holders snapshot is built from. An owner's token accounts are added
 * up as `holdersTop` adds them; an owner in `excludedOwners`, with nothing, or
 * not in `labelled` is left out. Largest first, ties by address, at most
 * `limit`. `total` is how many there were before the cut.
 */
export function labelledHolders(
  balancesByOwner: Iterable<readonly [string, Amount]>,
  labelled: ReadonlySet<string>,
  excludedOwners: Iterable<string> = [],
  limit: number = SCAN_LABELLED_MAX,
): { total: number; holders: { wallet: string; tokens: bigint }[] } {
  if (labelled.size === 0) return { total: 0, holders: [] };
  const excluded = excludedOwners instanceof Set ? (excludedOwners as ReadonlySet<string>) : new Set(excludedOwners);
  const balances = new Map<string, bigint>();
  for (const [owner, value] of balancesByOwner) {
    if (!labelled.has(owner) || excluded.has(owner)) continue;
    const tokens = big(value);
    if (tokens <= 0n) continue;
    balances.set(owner, (balances.get(owner) ?? 0n) + tokens);
  }
  const holders = [...balances]
    .sort((a, b) => (a[1] === b[1] ? byAddress(a[0], b[0]) : a[1] > b[1] ? -1 : 1))
    .slice(0, Math.max(0, limit))
    .map(([wallet, tokens]) => ({ wallet, tokens }));
  return { total: balances.size, holders };
}

// ---- the rules a label row must pass -----------------------------------------------------------
/** `wallet_labels.kind`. A whale is a rule on a snapshot and never a label. */
export const LABEL_KINDS = ["kol", "trader"] as const;
export type LabelKind = (typeof LABEL_KINDS)[number];
/**
 * `wallet_labels.source_kind`: `self` (the address was published by the named
 * person or team itself), `list` (it comes from somebody else's published
 * list), `provider` (a data provider's documented identity lookup answered it).
 */
export const LABEL_SOURCE_KINDS = ["self", "list", "provider"] as const;
export type LabelSourceKind = (typeof LABEL_SOURCE_KINDS)[number];
/** Longest display name, in characters. */
export const LABEL_NAME_MAX = 64;
/** Longest source link, in characters. */
export const LABEL_SOURCE_URL_MAX = 300;

/** True for the base58 text of a 32-byte address, written the one way `toBase58` writes it. */
export function isWalletAddress(text: unknown): text is string {
  if (typeof text !== "string" || text.length < 32 || text.length > 44) return false;
  try {
    return new PublicKey(text).toBase58() === text;
  } catch {
    return false;
  }
}

/**
 * Why a display name cannot be stored, or null when it can. A name is one line
 * of plain text: not empty, no space at either end, at most `LABEL_NAME_MAX`
 * characters, no control or invisible formatting character, no angle bracket,
 * and no link. The reason never repeats the name.
 */
export function labelNameProblem(name: unknown): string | null {
  if (typeof name !== "string") return "the name is not text";
  if (name.trim() === "") return "the name is empty";
  if (name !== name.trim()) return "the name starts or ends with a space";
  if ([...name].length > LABEL_NAME_MAX) return `the name is longer than ${LABEL_NAME_MAX} characters`;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u.test(name)) return "the name holds a control or invisible character";
  if (/[<>]/.test(name)) return "the name holds an angle bracket";
  if (/:\/\/|\bwww\./i.test(name)) return "the name holds a link";
  return null;
}

/**
 * Why a source link cannot be stored, or null when it can: https, a host with
 * a dot, no user name or password in it, no space, at most
 * `LABEL_SOURCE_URL_MAX` characters. The database's own CHECK is the first of
 * these only. The reason never repeats the link.
 */
export function labelSourceUrlProblem(url: unknown): string | null {
  if (typeof url !== "string") return "the source is not text";
  if (!/^https:\/\/[^\s]+$/.test(url)) return "the source is not an https link without spaces";
  if (url.length > LABEL_SOURCE_URL_MAX) return `the source is longer than ${LABEL_SOURCE_URL_MAX} characters`;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "the source is not a link";
  }
  if (u.protocol !== "https:") return "the source is not an https link without spaces";
  if (u.username !== "" || u.password !== "") return "the source carries a user name or a password";
  if (!u.hostname.includes(".") || u.hostname.endsWith(".")) return "the source's host is not a public name";
  return null;
}

/** One label as a file gives it or a provider's answer makes it. */
export interface LabelRow {
  address: string;
  kind: LabelKind;
  displayName: string;
  sourceUrl: string;
  sourceKind: LabelSourceKind;
}

/**
 * Every reason a label row cannot be stored; empty when it can. `sourceKinds`
 * is what the caller may write: a file names `self` or `list` and never
 * `provider`. No reason repeats a value of the row.
 */
export function labelRowProblems(row: { address?: unknown; kind?: unknown; displayName?: unknown; sourceUrl?: unknown; sourceKind?: unknown }, sourceKinds: readonly LabelSourceKind[] = LABEL_SOURCE_KINDS): string[] {
  const out: string[] = [];
  if (!isWalletAddress(row.address)) out.push("the address is not the base58 text of a 32-byte address");
  if (!(LABEL_KINDS as readonly unknown[]).includes(row.kind)) out.push(`the kind is not one of ${LABEL_KINDS.join(", ")}`);
  const name = labelNameProblem(row.displayName);
  if (name) out.push(name);
  const source = labelSourceUrlProblem(row.sourceUrl);
  if (source) out.push(source);
  if (!(sourceKinds as readonly unknown[]).includes(row.sourceKind)) out.push(`the source kind is not one of ${sourceKinds.join(", ")}`);
  return out;
}

// ---- the provider's identity lookup ------------------------------------------------------------
// Helius Wallet API, identity (beta), as its public documentation pages
// "How to Look Up a Solana Wallet Identity" and "Get Wallet Identity" give it,
// read on 2026-12-08. The address of the lookup, and the one place a request
// is made, are in the keeper (apps/keeper/src/scanner/identity.ts): this
// package names no endpoint and makes no request.
//
//   GET /v1/wallet/{wallet}/identity                            header X-Api-Key
//   200  {"address": string, "type": string, "name": string, "category": string,
//         "tags": string[], "domainNames"?: string[]}          (the first five are required)
//   404  the wallet has no identity entry
//   400 a bad address, 401 a missing or wrong key, 403 a plan without the lookup, 429 too many requests
//
//   POST /v1/wallet/batch-identity  {"addresses": [...]}        up to 100
//   200  an array of the same objects. An entry asked for by a domain name also carries
//        "inputDomain"; a domain that did not resolve comes back as
//        {"address": null, "type": "unknown", "inputDomain": string, "unresolved": true}.
//        The pages do not say what an ADDRESS with no identity entry looks like in a batch
//        answer, so the scanner asks one wallet at a time, where 404 is documented.
/** The provider's documented category, and tag, for the wallets this site prints as "KOL". */
export const HELIUS_KOL_CATEGORY = "Key Opinion Leader";
/** `wallet_labels.added_by` of a label the lookup wrote. A person's file never uses it. */
export const HELIUS_IDENTITY_ADDED_BY = "helius-identity";
/** Most entries one batch request may name. */
export const HELIUS_IDENTITY_BATCH_MAX = 100;

/** One identity entry, as documented. */
export interface HeliusIdentity {
  address: string;
  type: string;
  name: string;
  category: string;
  tags: string[];
  /** Left out by the provider when the wallet owns no domain name. */
  domainNames?: string[];
}
/** One entry of a batch answer: an identity (with the domain name it was asked by, when it was), or a domain name that did not resolve. */
export type HeliusBatchEntry = (HeliusIdentity & { inputDomain?: string }) | { address: null; inputDomain: string; unresolved: true };

/** An answer that is not of the documented shape. Its text says which rule failed and never what the answer held. */
export class HeliusIdentityShapeError extends Error {
  constructor(rule: string) {
    super(`the identity answer does not match the documented shape: ${rule}`);
    this.name = "HeliusIdentityShapeError";
  }
}

const SINGLE_KEYS = new Set(["address", "type", "name", "category", "tags", "domainNames"]);
const BATCH_KEYS = new Set([...SINGLE_KEYS, "inputDomain", "unresolved"]);
/** Longest text field and longest list an answer may hold: far above anything documented, and it bounds what is kept in memory. */
const TEXT_MAX = 512;
const LIST_MAX = 256;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function textField(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== "string") throw new HeliusIdentityShapeError(`"${key}" is not text`);
  if (v.length > TEXT_MAX) throw new HeliusIdentityShapeError(`"${key}" is longer than ${TEXT_MAX} characters`);
  return v;
}
function listField(o: Record<string, unknown>, key: string): string[] {
  const v = o[key];
  if (!Array.isArray(v)) throw new HeliusIdentityShapeError(`"${key}" is not a list`);
  if (v.length > LIST_MAX) throw new HeliusIdentityShapeError(`"${key}" holds more than ${LIST_MAX} entries`);
  for (const x of v) if (typeof x !== "string" || x.length > TEXT_MAX) throw new HeliusIdentityShapeError(`"${key}" holds an entry that is not short text`);
  return [...(v as string[])];
}
function identityOf(o: Record<string, unknown>, allowed: ReadonlySet<string>): HeliusIdentity {
  for (const k of Object.keys(o)) if (!allowed.has(k)) throw new HeliusIdentityShapeError("it holds a field the documentation does not name");
  const address = textField(o, "address");
  if (!isWalletAddress(address)) throw new HeliusIdentityShapeError('"address" is not a 32-byte address');
  const out: HeliusIdentity = { address, type: textField(o, "type"), name: textField(o, "name"), category: textField(o, "category"), tags: listField(o, "tags") };
  if (out.type === "") throw new HeliusIdentityShapeError('"type" is empty');
  if ("domainNames" in o) out.domainNames = listField(o, "domainNames");
  return out;
}

/**
 * Pure and strict: the body of a 200 answer of the single lookup, already
 * parsed from JSON, as a `HeliusIdentity`. It must be an object with the five
 * required fields of the documented types, at most the one optional field,
 * and nothing else, and its address must be the one that was asked about.
 * Anything else throws `HeliusIdentityShapeError`, and the caller stores nothing.
 */
export function parseHeliusIdentity(body: unknown, asked: string): HeliusIdentity {
  if (!isRecord(body)) throw new HeliusIdentityShapeError("it is not an object");
  const id = identityOf(body, SINGLE_KEYS);
  if (id.address !== asked) throw new HeliusIdentityShapeError("it is about another address than the one asked");
  return id;
}

/**
 * Pure and strict: the body of a 200 answer of the batch lookup. An array of
 * at most `HELIUS_IDENTITY_BATCH_MAX` entries, each an identity or a domain
 * name that did not resolve. Every identity that was not asked for by a domain
 * name must be about one of the addresses in `asked`, and none twice.
 *
 * The scanner does not call the batch lookup (see the note above): this is
 * here so that the documented shape has one reader and a test.
 */
export function parseHeliusBatchIdentity(body: unknown, asked: readonly string[]): HeliusBatchEntry[] {
  if (!Array.isArray(body)) throw new HeliusIdentityShapeError("it is not a list");
  if (body.length > HELIUS_IDENTITY_BATCH_MAX || body.length > asked.length) throw new HeliusIdentityShapeError("it holds more entries than were asked for");
  const wanted = new Set(asked);
  const seen = new Set<string>();
  return body.map((entry): HeliusBatchEntry => {
    if (!isRecord(entry)) throw new HeliusIdentityShapeError("an entry is not an object");
    for (const k of Object.keys(entry)) if (!BATCH_KEYS.has(k)) throw new HeliusIdentityShapeError("it holds a field the documentation does not name");
    if ("unresolved" in entry) {
      if (entry.unresolved !== true || entry.address !== null || entry.type !== "unknown") throw new HeliusIdentityShapeError("an unresolved entry is not as documented");
      return { address: null, inputDomain: textField(entry, "inputDomain"), unresolved: true };
    }
    const { inputDomain: _domain, ...rest } = entry;
    const id = identityOf(rest, SINGLE_KEYS);
    if ("inputDomain" in entry) return { ...id, inputDomain: textField(entry, "inputDomain") };
    if (!wanted.has(id.address)) throw new HeliusIdentityShapeError("an entry is about an address that was not asked");
    if (seen.has(id.address)) throw new HeliusIdentityShapeError("an address is answered twice");
    seen.add(id.address);
    return id;
  });
}

/** True when the provider lists the identity under its "Key Opinion Leader" category or tag (the exact text, nothing near it). */
export function heliusIdentityIsKol(identity: Pick<HeliusIdentity, "category" | "tags">): boolean {
  return identity.category === HELIUS_KOL_CATEGORY || identity.tags.includes(HELIUS_KOL_CATEGORY);
}

/**
 * The label a provider's identity makes, or null when it makes none: the
 * identity is not a "Key Opinion Leader", or its name does not pass the rules
 * every display name passes (`problem` then says which, without the name).
 * `sourceUrl` is the provider's public page about the lookup; the caller names it.
 */
export function heliusKolLabel(identity: HeliusIdentity, sourceUrl: string): { label: LabelRow | null; problem: string | null } {
  if (!heliusIdentityIsKol(identity)) return { label: null, problem: null };
  const problem = labelNameProblem(identity.name) ?? labelSourceUrlProblem(sourceUrl);
  if (problem) return { label: null, problem };
  return { label: { address: identity.address, kind: "kol", displayName: identity.name, sourceUrl, sourceKind: "provider" }, problem: null };
}
