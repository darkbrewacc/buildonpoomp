// The scanner's labelled wallets (docs/SCANNER.md sections 3, 4 and 8): the
// whale rule, the labelled holders of a snapshot, the rules a label row must
// pass, and reading a provider's documented answers: a wallet's identity, its
// first funder, and what the provider values its holdings at.
//
// Everything here is pure: no network, no clock, no database. Each answer is
// parsed strictly against the shape the provider documents; an answer of any
// other shape is an error, and no error text ever repeats what the answer
// said (an answer is a stranger's text, and an error ends in a log).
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
 * "Whale" is this site's own rule, always printed beside the word (the
 * owner's decision of 2026-12-08): a wallet whose WHOLE holdings, SOL and
 * tokens together, a provider values at MORE than this many US dollars.
 * Change it here and nowhere else.
 *
 * It is a rule on a reading, never a stored name: the reading is a
 * `scan_wallet_values` row (what the provider valued the wallet at, and when),
 * and it is printed with its time. It replaces the rule of 1% of a coin's
 * supply, which is gone.
 */
export const WHALE_MIN_USD = 10_000;

/** US dollars as whole cents, exactly, from a number or from the text a NUMERIC(20,2) column gives back. Throws on anything that is not a plain amount of zero or more. */
function usdCents(usd: number | string): bigint {
  const text = typeof usd === "number" ? (Number.isFinite(usd) && usd >= 0 && usd < 1e15 ? usd.toFixed(2) : "") : usd;
  const m = /^(\d{1,18})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error("the value is not an amount of US dollars of zero or more with at most two decimal places");
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
}

/**
 * True when `totalUsd` is more than `WHALE_MIN_USD`: exactly 10,000.00 is not
 * a whale, 10,000.01 is. `totalUsd` is a `scan_wallet_values.total_usd`, as a
 * number or as the decimal text the column gives back; compared in whole
 * cents, never as a float. Throws on a value that is not an amount.
 */
export function isWhale(totalUsd: number | string, minUsd: number = WHALE_MIN_USD): boolean {
  return usdCents(totalUsd) > usdCents(minUsd);
}

/** What the whale rule says of one wallet's reading. */
export type WhaleReading = "whale" | "not-whale" | "not-measured";

/**
 * The whale rule on one `scan_wallet_values` row, or on none.
 *
 * `not-measured` when there is no row, the row is not `found`, or the total
 * is a floor (`complete` false: the wallet has more valued holdings than were
 * read) that does not pass the line by itself. A floor above the line is a
 * whale: more can only add. `not-measured` is never printed as "not a whale".
 */
export function whaleReading(value: { found: boolean; totalUsd: number | string | null; complete: boolean | null } | null | undefined, minUsd: number = WHALE_MIN_USD): WhaleReading {
  if (!value || !value.found || value.totalUsd === null) return "not-measured";
  if (isWhale(value.totalUsd, minUsd)) return "whale";
  return value.complete === true ? "not-whale" : "not-measured";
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

// ---- the provider's funding lookup -------------------------------------------------------------
// Helius Wallet API, funded-by (beta), as its public documentation pages "How
// to Find a Solana Wallet's Funding Source" (/docs/wallet-api/funded-by) and
// its API reference (/docs/api-reference/wallet-api/funded-by) give it, read
// on 2026-12-08. As with identity, this package names no host and makes no
// request: the one place a request is made is the keeper.
//
//   GET /v1/wallet/{wallet}/funded-by                           header X-Api-Key
//   200  {"funder": string, "funderName": string|null, "funderType": string|null,
//         "mint": string, "symbol": string, "amount": number, "amountRaw": string,
//         "decimals": integer, "signature": string, "timestamp": integer, "date": string,
//         "slot": integer, "explorerUrl": string}
//        (every field but funderName and funderType is required)
//   404  {"error": "No funding transaction found", "code": 404}
//   400 a bad address, 401 a missing or wrong key, 403 a plan without the lookup, 429 too many requests, 500
//
// What the pages say the answer is, and its limits, all of which a page that
// prints it must keep: the sender of the wallet's FIRST incoming SOL transfer;
// the direct sender only, "not necessarily the ultimate source of funds"; no
// data for a wallet created without a SOL transfer; and "Historical data is
// only available for wallets created after this feature was deployed", with
// no date given. So a 404 is stored as "the provider has no funding record"
// and is never printed as "never funded".
//
// Two things the pages disagree with themselves about, so nothing is built on
// either: the value of "mint" for SOL (one page ends it in 1, the other in 2),
// and the words used in "funderType" (the field notes show `exchange`, the
// table of types shows the identity categories such as `Centralized
// Exchange`). `funderType` is therefore kept as the provider's text and never
// compared with a fixed word; the only question asked of it is whether it is there.
// (The address of the provider's public page about this lookup, to print beside what it answered, is the
// keeper's to name, as it names the identity page: this file holds no link.)

/** What the scanner keeps of a funding answer. */
export interface HeliusFunding {
  /** The address that sent the wallet's first incoming SOL transfer. */
  funder: string;
  /** The provider's name for the funder; null when it has none. A stranger's text: see `heliusFundingRow`. */
  funderName: string | null;
  /** The provider's category for the funder; null when it has none. */
  funderType: string | null;
  /** The slot, the signature and the time (Unix seconds) of that transfer. */
  slot: number;
  signature: string;
  timestamp: number;
  /** The amount of that transfer in lamports, as the provider's digit string. */
  amountRaw: string;
}

/** An answer of a wallet lookup that is not of the documented shape. Its text says which rule failed and never what the answer held. */
export class HeliusWalletShapeError extends Error {
  constructor(lookup: "funding" | "balances", rule: string) {
    super(`the ${lookup} answer does not match the documented shape: ${rule}`);
    this.name = "HeliusWalletShapeError";
  }
}

const FUNDING_KEYS = new Set(["funder", "funderName", "funderType", "mint", "symbol", "amount", "amountRaw", "decimals", "signature", "timestamp", "date", "slot", "explorerUrl"]);
/** A transaction signature as base58 text: 64 bytes are at most 88 characters, and never fewer than 64. */
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/**
 * Pure and strict: the body of a 200 answer of the funding lookup, already
 * parsed from JSON. It must be an object holding the eleven required fields
 * with the documented types, at most the two optional ones (each text or
 * null), and nothing else. Anything else throws `HeliusWalletShapeError`, and
 * the caller stores nothing.
 *
 * The answer does not repeat the address it is about, so it cannot be checked
 * against the one that was asked: the caller ties the two by the request it made.
 */
export function parseHeliusFundedBy(body: unknown): HeliusFunding {
  const bad = (rule: string) => new HeliusWalletShapeError("funding", rule);
  if (!isRecord(body)) throw bad("it is not an object");
  for (const k of Object.keys(body)) if (!FUNDING_KEYS.has(k)) throw bad("it holds a field the documentation does not name");
  const text = (key: string): string => {
    const v = body[key];
    if (typeof v !== "string") throw bad(`"${key}" is not text`);
    if (v.length > TEXT_MAX) throw bad(`"${key}" is longer than ${TEXT_MAX} characters`);
    return v;
  };
  const optional = (key: string): string | null => (body[key] === undefined || body[key] === null ? null : text(key));
  const whole = (key: string): number => {
    const v = body[key];
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw bad(`"${key}" is not a whole number of zero or more`);
    return v;
  };
  const funder = text("funder");
  if (!isWalletAddress(funder)) throw bad('"funder" is not a 32-byte address');
  // read for their types only: required by the documentation, not kept
  text("mint");
  text("symbol");
  text("date");
  text("explorerUrl");
  whole("decimals");
  if (typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount < 0) throw bad('"amount" is not a number of zero or more');
  const amountRaw = text("amountRaw");
  if (!/^\d{1,20}$/.test(amountRaw)) throw bad('"amountRaw" is not a string of digits');
  const signature = text("signature");
  if (!SIGNATURE.test(signature)) throw bad('"signature" is not a transaction signature');
  return { funder, funderName: optional("funderName"), funderType: optional("funderType"), slot: whole("slot"), signature, timestamp: whole("timestamp"), amountRaw };
}

/** A `scan_funders` row for a wallet the provider answered for (`found` is true). */
export interface FunderRecord {
  funder: string;
  funderName: string | null;
  funderType: string | null;
  /** True when the provider gave a name or a type that may not be printed: that text is not in the row (its field is null), and the funder still counts as one the provider names. */
  funderWordsHeld: boolean;
  fundedSlot: number;
  fundedSignature: string;
}

/**
 * The row a funding answer makes. The provider's name and category for the
 * funder are a stranger's text that the site prints, so each must pass the
 * rules every display name passes (`labelNameProblem`). One that does not is
 * left out of the row, and the row says so (`funderWordsHeld`); `problem`
 * says which rule failed, without the text, for a log line.
 *
 * The text is never just dropped: a funder stored with no name and no mark
 * would read as "the provider has no entry for it", and that would list an
 * exchange's wallet among the unnamed funders. And the row is always made:
 * with none, the wallet would be asked about again, for a fee, every time the
 * lookup forgot it had asked.
 */
export function heliusFundingRow(funding: HeliusFunding): { row: FunderRecord; problem: string | null } {
  const problems: string[] = [];
  const kept = (what: string, value: string | null): string | null => {
    if (value === null) return null;
    const problem = labelNameProblem(value);
    if (problem) problems.push(`the ${what}: ${problem}`);
    return problem ? null : value;
  };
  const funderName = kept("funder name", funding.funderName);
  const funderType = kept("funder type", funding.funderType);
  return {
    row: { funder: funding.funder, funderName, funderType, funderWordsHeld: problems.length > 0, fundedSlot: funding.slot, fundedSignature: funding.signature },
    problem: problems.length > 0 ? problems.join("; ") : null,
  };
}

// ---- the provider's balances lookup ------------------------------------------------------------
// Helius Wallet API, balances (beta), as its public documentation pages "How
// to Get Wallet Balances" (/docs/wallet-api/balances) and its API reference
// (/docs/api-reference/wallet-api/balances) give it, read on 2026-12-08.
//
//   GET /v1/wallet/{wallet}/balances?page=N                      header X-Api-Key
//        page (from 1, default 1), limit (1 to 100, default 100), showZeroBalance (default false),
//        showNative (default true), showNfts (default false)
//   200  {"balances": [{"mint": string, "symbol": string|null, "name": string|null, "balance": number,
//                       "decimals": integer, "pricePerToken": number|null, "usdValue": number|null,
//                       "logoUri": string|null, "tokenProgram": "spl-token"|"token-2022"}],
//         "nfts"?: [...],                       (only when showNfts=true)
//         "totalUsdValue": number,
//         "pagination": {"page": integer, "limit": integer, "hasMore": boolean}}
//        (mint, balance, decimals and tokenProgram are required in an entry; balances,
//         totalUsdValue and pagination are required in the answer)
//   400 a bad address, 401 a missing or wrong key, 429 too many requests, 500. No 404 is documented.
//
// THE ANSWER HOLDS NO WHOLE-WALLET TOTAL. What the pages say, word for word:
//   - "totalUsdValue": "Total USD value of balances on this page (not total portfolio value)". "For
//     full-portfolio value, paginate through all pages and sum each balance's `usdValue`."
//   - "Results are sorted by USD value in descending order. Tokens with pricing data appear first,
//     followed by tokens without prices." With showNative=true "SOL appears as the first element".
//   - "USD prices are sourced from DAS and update hourly, covering the top 10,000 tokens by market
//     cap. `pricePerToken` and `usdValue` are `null` for unsupported tokens. Prices are estimates,
//     not real-time market rates."
// So the whole wallet's figure is built here the way the pages say to build it: the sum of
// `usdValue` over the entries, SOL included (it is an entry), a holding with no value adding
// nothing. And because valued entries come before the ones without a value, the sum is known to be
// WHOLE as soon as a page says there is no further page or ends in an entry with no value; until
// then it is a floor. `totalUsdValue` is checked for its type and not used: it is a page's figure.
//
// What the pages do not say, so nothing is built on it: whether SOL is listed again on a page
// after the first, and what the answer for an address that holds nothing looks like. A caller
// that reads page 1 only stays clear of the first; the second is why no "not found" answer exists.
/** Most entries the lookup returns on one page (its documented `limit` ceiling). */
export const HELIUS_BALANCES_PAGE_MAX = 100;

/** What the scanner reads of one page of a balances answer. No mint, no amount and no name is kept. */
export interface HeliusBalancesPage {
  /** The page number the answer says it is (from 1). */
  page: number;
  /** True when the provider says a further page exists. */
  hasMore: boolean;
  /** Entries on the page, and how many of them the provider put a value on. */
  entries: number;
  valued: number;
  /** The sum of `usdValue` over the valued entries of the page, in US dollars. */
  usd: number;
  /** True when the page's last entry has a value: valued entries come first, so a further page may hold more of them. */
  lastEntryValued: boolean;
}

const BALANCES_KEYS = new Set(["balances", "nfts", "totalUsdValue", "pagination"]);
const BALANCE_ENTRY_KEYS = new Set(["mint", "symbol", "name", "balance", "decimals", "pricePerToken", "usdValue", "logoUri", "tokenProgram"]);
const PAGINATION_KEYS = new Set(["page", "limit", "hasMore"]);
/** Above any holding a real wallet has, and it keeps a sum of a page inside what a number holds exactly to the cent. */
const USD_MAX = 1e12;
/** The page's entries may be one over the limit: the pages do not say whether SOL counts toward it. */
const BALANCES_ENTRIES_MAX = HELIUS_BALANCES_PAGE_MAX + 1;

/**
 * Pure and strict: the body of a 200 answer of the balances lookup for page
 * `asked`, already parsed from JSON. The object must hold the three required
 * fields (and `nfts` at most), every entry its four required fields with the
 * documented types and only documented fields, and the answer must say it is
 * the page that was asked for. Anything else throws `HeliusWalletShapeError`,
 * and the caller stores nothing.
 */
export function parseHeliusBalancesPage(body: unknown, asked = 1): HeliusBalancesPage {
  const bad = (rule: string) => new HeliusWalletShapeError("balances", rule);
  if (!isRecord(body)) throw bad("it is not an object");
  for (const k of Object.keys(body)) if (!BALANCES_KEYS.has(k)) throw bad("it holds a field the documentation does not name");
  const usdNumber = (v: unknown, what: string): number => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > USD_MAX) throw bad(`${what} is not a number of US dollars of zero or more`);
    return v;
  };
  usdNumber(body.totalUsdValue, '"totalUsdValue"');
  if ("nfts" in body && !Array.isArray(body.nfts)) throw bad('"nfts" is not a list');
  const pagination = body.pagination;
  if (!isRecord(pagination)) throw bad('"pagination" is not an object');
  for (const k of Object.keys(pagination)) if (!PAGINATION_KEYS.has(k)) throw bad('"pagination" holds a field the documentation does not name');
  const { page, limit, hasMore } = pagination;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) throw bad('"pagination.page" is not a page number');
  if (page !== asked) throw bad("it is another page than the one asked for");
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > HELIUS_BALANCES_PAGE_MAX) throw bad('"pagination.limit" is not from 1 to 100');
  if (typeof hasMore !== "boolean") throw bad('"pagination.hasMore" is not true or false');
  const balances = body.balances;
  if (!Array.isArray(balances)) throw bad('"balances" is not a list');
  if (balances.length > BALANCES_ENTRIES_MAX) throw bad("\"balances\" holds more entries than a page can");
  let usd = 0;
  let valued = 0;
  let lastEntryValued = false;
  const nullableText = (e: Record<string, unknown>, key: string) => {
    const v = e[key];
    // Checked for its type only. The pages give these three as text or null with no length limit (a picture link
    // can be a long inline one), none of them is kept, and the caller's cap on the whole body bounds what is read.
    if (v !== undefined && v !== null && typeof v !== "string") throw bad(`an entry's "${key}" is not text or null`);
  };
  for (const entry of balances) {
    if (!isRecord(entry)) throw bad("an entry is not an object");
    for (const k of Object.keys(entry)) if (!BALANCE_ENTRY_KEYS.has(k)) throw bad("an entry holds a field the documentation does not name");
    // base58 text of an address's length, and no more than that: the pages print the SOL entry's mint in two spellings
    if (typeof entry.mint !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(entry.mint)) throw bad('an entry\'s "mint" is not an address');
    if (typeof entry.balance !== "number" || !Number.isFinite(entry.balance) || entry.balance < 0) throw bad('an entry\'s "balance" is not a number of zero or more');
    if (typeof entry.decimals !== "number" || !Number.isInteger(entry.decimals) || entry.decimals < 0 || entry.decimals > 255) throw bad('an entry\'s "decimals" is not a whole number');
    if (entry.tokenProgram !== "spl-token" && entry.tokenProgram !== "token-2022") throw bad('an entry\'s "tokenProgram" is not one of the two documented');
    nullableText(entry, "symbol");
    nullableText(entry, "name");
    nullableText(entry, "logoUri");
    if (entry.pricePerToken !== undefined && entry.pricePerToken !== null && (typeof entry.pricePerToken !== "number" || !Number.isFinite(entry.pricePerToken) || entry.pricePerToken < 0)) throw bad('an entry\'s "pricePerToken" is not a number or null');
    lastEntryValued = entry.usdValue !== undefined && entry.usdValue !== null;
    if (lastEntryValued) {
      usd += usdNumber(entry.usdValue, 'an entry\'s "usdValue"');
      valued += 1;
    }
  }
  if (usd > USD_MAX) throw bad("the page's values add up to more than can be stored");
  return { page, hasMore, entries: balances.length, valued, usd, lastEntryValued };
}

/** What the provider values a wallet's holdings at: the two figures of a `scan_wallet_values` row. */
export interface WalletValue {
  /** US dollars with two decimal places, as text for a NUMERIC(20,2) column. */
  totalUsd: string;
  /** True: every holding the provider values is in the sum. False: the sum is a floor. */
  complete: boolean;
}

/**
 * Pure: the whole-wallet figure from the pages read, which must be pages 1,
 * 2, ... in order with none left out (it throws otherwise: a sum with a hole
 * in it is not a floor of anything a reader would expect).
 *
 * `complete` when the last page read says there is no further page, or ends
 * in an entry with no value, or is empty: valued entries come first, so
 * nothing with a value is left. Otherwise the sum is a floor. One page is
 * enough for nearly every wallet; a wallet holding more than 100 valued
 * tokens is the case that is not.
 *
 * Only read page 1 unless the provider's pages come to say whether SOL is
 * listed again on later pages: this function adds up what it is given.
 *
 * The total is rounded to the cent, except that a sum above `WHALE_MIN_USD`
 * is never rounded down onto the line: the rule is "more than", and the
 * stored figure must read on the side of the line the sum is on.
 */
export function walletValue(pages: readonly HeliusBalancesPage[]): WalletValue {
  if (pages.length === 0) throw new Error("no page was read");
  let usd = 0;
  pages.forEach((p, i) => {
    if (p.page !== i + 1) throw new Error("the pages are not 1, 2, ... in order");
    if (i < pages.length - 1 && !p.hasMore) throw new Error("a page follows one that said it was the last");
    usd += p.usd;
  });
  if (!Number.isFinite(usd) || usd < 0 || usd > USD_MAX) throw new Error("the values add up to more than can be stored");
  const last = pages.at(-1)!;
  // To the cent, and never onto the other side of the whale line: a sum above the line by less than half a cent
  // would round down onto it and read as "not above", so it is stored as the first cent above the line.
  let totalUsd = usd.toFixed(2);
  if (usd > WHALE_MIN_USD && !isWhale(totalUsd)) totalUsd = (WHALE_MIN_USD + 0.01).toFixed(2);
  return { totalUsd, complete: !last.hasMore || !last.lastEntryValued };
}
