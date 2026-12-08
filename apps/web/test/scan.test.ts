// The coin scanner's two views (lib/scan.ts, lib/copy/scan.ts, components/scan, app/(site)/scan): every row they
// print, what is said when nothing was measured (never a made-up figure), the check a stranger's coin name must pass,
// the wording (the owner's headings always beside their rule, and no judgement anywhere), the keys the list is paged
// by, and the switch (off means a not-found page and no link).
//   npm test   (with no NEXT_PUBLIC_* in the environment)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { resolveConfig } from "../lib/config";
import type { Network } from "../lib/network";
import { WHALE_SHARE_BPS, isWhale, whalePercent, whaleRuleFitsTop } from "../lib/scan-whale";
import { ALL, FILTERS, SCAN, SECTIONS, WALLETS_LINE } from "../lib/copy/scan";
import {
  FIRST_ROWS, LABELLED_CAP, LABEL_CAP, LIST_CAP, PAGE_SIZE, SCAN_CLUSTERS, SCAN_FILTERS, SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET,
  noPumpLine, scanAddressUrl, scanLinks, scanNetworkOf, scanStatus, scanTxUrl, shownLabel,
  GROUP_CAP, bundledSection, buyersSection, coinFactRows, coinHeading, coinLabel, coinPageTitle, cursorText, foldLookalikes, hasHouseWord, holdersSection, holdsLink, kolSection,
  listMessage, listPath, listRowView, looksDisguised, pageOf, pageStatus, parseCursor, parseFilter, parseHouseWords, parsePage, pastEnd, pinOf, plainText, readAtLine, scanCoinPath,
  sectionHead, shortKey, shortTop, shownName, shownSymbol, slotText, snipersSection, stampText, standOf, stateWord, wholeCoins,
  type ScanCoin, type ScanCoinFacts, type ScanHolders, type ScanLabel, type ScanList, type ScanListCoin, type ScanNetwork, type ScanWallet,
} from "../lib/scan";
import { SCAN_HOME_LABEL, SCAN_PATH, scanHomeLink } from "../lib/scan-link";

const MINT = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const A = "So11111111111111111111111111111111111111112";
const B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const C = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const SUPPLY = "1000000000000000"; // 1,000,000,000 coins at 6 decimals
const COIN = "000000";
const READ = { slot: "500004600", at: "2027-01-05T14:02:33.000Z" };

/** No figure at all: not a digit anywhere in what is printed. */
const noFigure = (line: string) => assert.ok(!/\d/.test(line), `a figure was printed: ${line}`);

// ---- the house word list: one list, read from poomp's policy file ---------------------------------------------------
const POLICY = readFileSync("../poomp/src/policy.ts", "utf8");
const WORDS = parseHouseWords(POLICY);

test("the house word list is read from poomp's policy file, and a file that no longer reads that way gives nothing", () => {
  assert.ok(WORDS, "apps/poomp/src/policy.ts still declares the lists lib/scan.ts reads");
  assert.ok(WORDS.stems.length >= 10 && WORDS.wordOnly.size > 0 && WORDS.tardOk.size > 0 && WORDS.patterns.length === 2);
  for (const broken of ["", "const SLUR_STEMS = [];", POLICY.replace("const SLUR_STEMS", "const OTHER"), POLICY.replace('id: "disability"', 'id: "other"')]) assert.equal(parseHouseWords(broken), null);
  // one list: neither the site's file nor this test holds a word of it
  const own = readFileSync("lib/scan.ts", "utf8").toLowerCase() + readFileSync("lib/scan-read.ts", "utf8").toLowerCase() + readFileSync("scripts/seed-scan-demo.mjs", "utf8").toLowerCase();
  for (const stem of WORDS.stems) assert.ok(!own.includes(`"${stem}"`), "the word list was copied into the site");
});

test("a stranger's coin name: printed as plain text when it passes, never when it holds a word of the house list", () => {
  assert.ok(WORDS);
  assert.equal(shownName("sample coin 1", WORDS), "sample coin 1");
  assert.equal(shownName("  brick   by  brick ", WORDS), "brick by brick");
  assert.equal(shownSymbol("BRICK", WORDS), "BRICK");
  // markup stays text: React escapes it, and nothing here turns it into anything else
  assert.equal(shownName("<img src=x onerror=alert(1)>", WORDS), "<img src=x onerror=alert(1)>");
  for (const stem of WORDS.stems) {
    assert.equal(shownName(stem, WORDS), null);
    assert.equal(shownName(`sample ${stem} coin`, WORDS), null);
    assert.equal(shownName(`Sample ${stem.toUpperCase()} Coin`, WORDS), null);
    assert.equal(shownSymbol(stem.toUpperCase(), WORDS), null);
    assert.equal(hasHouseWord(`the ${stem}s`, WORDS), true);
  }
  // the same disguises poomp's policy undoes: leetspeak, spacing, stretched letters (for a stem matched anywhere)
  const stem = WORDS.stems.find((s) => !WORDS.wordOnly.has(s) && s.includes("e") && s.includes("a"));
  assert.ok(stem);
  assert.equal(shownName(stem.replace(/e/g, "3").replace(/a/g, "4"), WORDS), null);
  assert.equal(shownName([...stem].join(" "), WORDS), null);
  assert.equal(shownName(stem.replace(/a/, "aaa"), WORDS), null);
  // a word that must not be cut in half to get through: judged whole, then cut
  assert.equal(shownName(`${"x".repeat(30)} ${stem}`, WORDS), null);
  // innocent words that only look close
  for (const fine of ["custard", "mustard coin", "tardis", "raccoon", "spice", "pakistan"]) assert.equal(shownName(fine, WORDS), fine, fine);
});

test("a name is not printed when it cannot be checked, is not text, is empty or hides characters; long ones are cut", () => {
  assert.ok(WORDS);
  assert.equal(shownName("sample coin 1", null), null, "no list read: nothing passes");
  for (const bad of [undefined, null, 7, {}, "", "   ", "a​b", "a‮b", "\u0007", "bell\u0007name"]) assert.equal(shownName(bad, WORDS), null, JSON.stringify(bad));
  // it is one line of text: a tab or a line break inside it becomes a space
  assert.deepEqual([shownName("tab\tname", WORDS), shownName("line\nbreak", WORDS)], ["tab name", "line break"]);
  assert.equal(shownName("n".repeat(80), WORDS), "n".repeat(32));
  assert.equal(shownSymbol("S".repeat(40), WORDS), "S".repeat(13));
  assert.equal(plainText("  sample   label ", 40), "sample label");
  assert.equal(plainText("a​b", 40), null);
  // a coin whose name is not printed is called by its shortened mint
  assert.equal(coinLabel({ mint: MINT, name: null }), "2Dag…pnhW");
  assert.equal(coinLabel({ mint: MINT, name: "sample coin 1" }), "sample coin 1");
  assert.equal(shortKey(SIG), "5VER…kQUW");
});

// ---- wording ----------------------------------------------------------------------------------------------------------
test("wording: facts only. No judgement, no price talk, no dash, and never the words real time", () => {
  assert.ok(ALL.length > 80);
  const banned = /real[- ]?time|\bscor(e|es|ed|ing)\b|\brat(ing|ings|ed)\b|verdict|\balert|\brisk|\bsafe|price|\bchart|market ?cap|advice|advis|\bbest\b|top pick|trending|featured|\brug|scam|suspicious|\bwarn/i;
  for (const line of ALL) {
    assert.ok(!banned.test(line), `a word the scanner does not use: ${line}`);
    assert.ok(!/[‒-―−]/.test(line) && !/\s-\s|--/.test(line), `a dash: ${line}`);
  }
  assert.equal(SCAN.notMeasured, "Not measured yet.");
  noFigure(SCAN.notMeasured);
  assert.equal(WALLETS_LINE, "These are wallets, not people: one person can use many wallets.");
  assert.equal(SCAN.kolSlot, "KOL list to confirm. No KOL label is on file.");
  assert.match(SCAN.notMeasuredBody, /several transactions in one block/);
  assert.match(SCAN.notMeasuredBody, /funded from one source/);
  assert.deepEqual([FILTERS.all, FILTERS.curve, FILTERS.completed], ["all", "still on the curve", "completed"]);
});

test("the owner's headings are printed only beside their rule and the wallets line, and the rules are the spec's", () => {
  assert.deepEqual([SECTIONS.bundled.title, SECTIONS.snipers.title, SECTIONS.kols.title], ["Bundled buys", "Snipers", "KOLs and whales"]);
  for (const key of Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]) {
    const head = sectionHead(key);
    assert.deepEqual(head, { title: SECTIONS[key].title, rule: SECTIONS[key].rule, wallets: WALLETS_LINE });
    assert.match(head.rule, /^Rule: /);
  }
  // docs/SCANNER.md section 4, word for word where it matters
  const spec = readFileSync("../../docs/SCANNER.md", "utf8").toLowerCase();
  for (const [key, phrases] of Object.entries({
    holders: ["wallets holding more than zero, summed over their token accounts", "the bonding curve, the pool and burn addresses are not holders"],
    buyers: ["bought the most coins since", "by coins bought"],
    bundled: ["first buy was in the coin's creation slot", "group of two or more"],
    snipers: ["first buy was in slots 1 to 9 after creation"],
    kols: ["that held more than zero in the holders snapshot, at any rank", "wallets in the holders snapshot holding at least", "the bonding curve, the pool and burn addresses are not holders, so never whales"],
  })) {
    for (const phrase of phrases) {
      assert.ok(spec.includes(phrase), `the spec no longer says: ${phrase}`);
      assert.ok(SECTIONS[key as keyof typeof SECTIONS].rule.toLowerCase().includes(phrase), `${key}: the rule no longer says: ${phrase}`);
    }
  }
  // the second fact under the KOL heading has its own rule, the spec's
  assert.ok(spec.includes("buyers whose address has a live") && SCAN.kolBoughtRule.toLowerCase().includes("whose address has a live label on file"));
  assert.match(SCAN.kolBoughtRule, /^Rule: /);
  // Outside the three headings and their rules, the words appear only in lines printed inside the same section.
  const inSection = new Set<string>([SCAN.kolSlot, SCAN.kolNoneBought, SCAN.kolCaption, SCAN.whalesMayBeShort, SCAN.markWhale, SCAN.markBoth, SCAN.snipersCaption, SCAN.bundledCaption, SCAN.notMeasuredBody, ...Object.values(SECTIONS).flatMap((s) => [s.title, s.rule])]);
  for (const line of ALL) if (/bundle|sniper|\bkols?\b|whale/i.test(line)) assert.ok(inSection.has(line), `an owner's word outside its section: ${line}`);
  // No component or page types a heading itself: each comes from sectionHead through <Head>, which prints all three parts.
  const parts = readFileSync("components/scan/ScanParts.tsx", "utf8");
  assert.match(parts, /\{head\.title\}[\s\S]*\{head\.rule\}[\s\S]*\{head\.wallets\}/);
  for (const file of [...readdirSync("components/scan").map((f) => `components/scan/${f}`), "app/(site)/scan/page.tsx", "app/(site)/scan/[mint]/page.tsx"]) {
    const code = readFileSync(file, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.ok(!/SECTIONS/.test(code), `${file}: take a heading from sectionHead, never from SECTIONS`);
    assert.ok(!/Bundled buys|Snipers|KOLs|Whales/.test(code), `${file}: a heading typed by hand`);
    assert.ok(!/<img|<Image|next\/image|\buri\b|fetch\(/.test(code), `${file}: no picture and no fetch of a stranger's coin`);
  }
});

test("every scanner view says not affiliated with pump.fun, and its status line comes from one helper", () => {
  const parts = readFileSync("components/scan/ScanParts.tsx", "utf8");
  // one helper makes every status line (lib/scan.ts, scanStatus), from the site's network and the scanner's own
  assert.equal((parts.match(/scanStatus\(NETWORK, /g) ?? []).length, 2);
  assert.ok(!/statusSentence/.test(parts));
  const lib = readFileSync("lib/scan.ts", "utf8");
  assert.match(lib, /import \{ NOT_AFFILIATED, explorerNameOf, explorerQueryOf, previewLabel, statusSentence, type Network \} from "\.\/network";/);
  assert.ok(!/["'`][^"'`\n]*(devnet preview|Not affiliated)/.test(lib), "the site's own status words are lib/network.ts's");
  for (const file of ["components/scan/ScanList.tsx", "components/scan/ScanCoin.tsx"]) {
    const code = readFileSync(file, "utf8");
    assert.ok((code.match(/<ViewFoot/g) ?? []).length >= 2, `${file}: every state of the view has its foot`);
    // the status line stands in the dialog's lede, which never scrolls away; a foot may leave it out only there
    assert.match(code, /lede=\{<LedeWithStatus lede=\{SCAN\.(listLede|coinLede)\}>[\s\S]*?<\/LedeWithStatus>\}/, `${file}: the status line is in the lede`);
    assert.ok(!/devnet|mainnet/i.test(code), `${file}: the network is named by lib/network.ts and lib/scan.ts`);
  }
  // the list's frame never waits for the database: its status line streams in, and until then it is the site's own
  const list = readFileSync("components/scan/ScanList.tsx", "utf8");
  assert.match(list, /<Suspense fallback=\{<Status scan=\{null\} view="list" \/>\}><ListStatus query=\{query\} \/><\/Suspense>/);
  assert.match(list, /return <Status scan=\{list\.network\} view="list" \/>;/);
  assert.match(readFileSync("components/scan/ScanCoin.tsx", "utf8"), /<Status scan=\{read\.facts\.network\} view="coin" \/>/);
});

const SITES: Network[] = ["devnet", "localnet", "none", "mainnet-beta"];
const SCANS: (ScanNetwork | null)[] = [null, "unrecorded", ...SCAN_CLUSTERS];

test("the scanner's network: one name out of every cursor row, or not recorded, never a guess", () => {
  assert.deepEqual([...SCAN_CLUSTERS], ["mainnet-beta", "devnet", "testnet", "localnet"]);
  for (const name of SCAN_CLUSTERS) {
    assert.equal(scanNetworkOf([name]), name);
    assert.equal(scanNetworkOf([name, name, name]), name);
    // a row written before the column, beside one written after: not one network
    assert.equal(scanNetworkOf([name, null]), "unrecorded");
  }
  assert.equal(scanNetworkOf([]), "unrecorded", "no source has stored a cursor");
  assert.equal(scanNetworkOf([null]), "unrecorded");
  assert.equal(scanNetworkOf(["mainnet-beta", "devnet"]), "unrecorded", "two sources that disagree");
  for (const junk of ["mainnet", "Mainnet-Beta", "", undefined, 1]) assert.equal(scanNetworkOf([junk]), "unrecorded", String(junk));
  // read in the view's own snapshot, from the cursor rows the read point comes from
  const read = readFileSync("lib/scan-read.ts", "utf8");
  assert.match(read, /SELECT k\.slot::text AS slot, k\.start_slot::text AS start_slot, k\.updated_at, k\.cluster FROM scan_cursors k/);
  assert.match(read, /network: rows\.length === 0 \? null : scanNetworkOf\(rows\.map\(\(r\) => r\.cluster\)\)/, "no cursor row: nothing was read, so no network is called unrecorded");
  assert.equal((read.match(/await readStand\(q\)/g) ?? []).length, 2);
});

test("the status line: the scanner's network in plain words, this site's own status, and the notice, on every pair of networks", () => {
  // the case the owner asked for: a devnet preview whose scanner reads mainnet says all three things
  assert.equal(scanStatus("devnet", "mainnet-beta", "list"), "This list reads mainnet. Launching here is still a devnet preview. Not affiliated with pump.fun.");
  assert.equal(scanStatus("devnet", "mainnet-beta", "coin"), "This coin was read on mainnet. Launching here is still a devnet preview. Not affiliated with pump.fun.");
  // the scanner on the network this build previews, or nothing read at all: the site's line, as it was before
  for (const view of ["list", "coin"] as const) {
    assert.equal(scanStatus("devnet", "devnet", view), "Devnet preview. Not affiliated with pump.fun.");
    assert.equal(scanStatus("devnet", null, view), "Devnet preview. Not affiliated with pump.fun.");
    assert.equal(scanStatus("localnet", "localnet", view), "Localnet preview. Not affiliated with pump.fun.");
    assert.equal(scanStatus("devnet", "unrecorded", view), "The network these records were read from is not recorded. Launching here is still a devnet preview. Not affiliated with pump.fun.");
  }
  assert.equal(scanStatus("localnet", "mainnet-beta", "list"), "This list reads mainnet. Launching here is still a localnet preview. Not affiliated with pump.fun.");
  assert.equal(scanStatus("none", "mainnet-beta", "list"), "This list reads mainnet. Launching here is still a preview. Not affiliated with pump.fun.");
  assert.equal(scanStatus("devnet", "testnet", "list"), "This list reads testnet. Launching here is still a devnet preview. Not affiliated with pump.fun.");
  // a mainnet build is no preview: the scanner's network and the notice, and no sentence about mainnet made up here
  assert.equal(scanStatus("mainnet-beta", "mainnet-beta", "list"), "This list reads mainnet. Not affiliated with pump.fun.");
  assert.equal(scanStatus("mainnet-beta", "devnet", "coin"), "This coin was read on devnet. Not affiliated with pump.fun.");
  for (const site of SITES) for (const scan of SCANS) for (const view of ["list", "coin"] as const) {
    const line = scanStatus(site, scan, view);
    const at = `${site}, ${scan}, ${view}: ${line}`;
    assert.match(line, /Not affiliated with pump\.fun\.$/, at);
    // while this site is a devnet preview the line says so, whatever the scanner reads
    assert.equal(/devnet preview/i.test(line), site === "devnet", at);
    // the scanner's network is named whenever it is known and is not simply the network this build previews
    if (scan !== null && scan !== "unrecorded" && !(scan === site && site !== "mainnet-beta")) assert.ok(line.includes(scan === "mainnet-beta" ? "mainnet" : scan), at);
    assert.equal(/mainnet/.test(line), scan === "mainnet-beta", at);
    assert.equal(/not recorded/.test(line), scan === "unrecorded", at);
    assert.ok(!/mainnet-beta|undefined|null/.test(line), at);
  }
});

test("links out follow the scanner's network, never the site's; with none on record nothing is linked", () => {
  const sig = SIG;
  for (const site of SITES) {
    const main = scanLinks("mainnet-beta", site, "https://rpc.example.com");
    assert.deepEqual(main, { query: "", explorer: "Solana Explorer", pump: true, words: "mainnet" }, site);
    assert.equal(scanAddressUrl(main, A), `https://explorer.solana.com/address/${A}`);
    assert.equal(scanTxUrl(main, sig), `https://explorer.solana.com/tx/${sig}`);
    assert.equal(noPumpLine(main), null);
    const dev = scanLinks("devnet", site, "https://rpc.example.com");
    assert.deepEqual(dev, { query: "?cluster=devnet", explorer: "Solana Explorer", pump: false, words: "devnet" }, site);
    assert.equal(scanAddressUrl(dev, A), `https://explorer.solana.com/address/${A}?cluster=devnet`);
    assert.equal(noPumpLine(dev), "On devnet. pump.fun's own site lists mainnet coins only, so there is no pump.fun page to link.");
    assert.equal(scanLinks("testnet", site, null).query, "?cluster=testnet");
    for (const none of [null, "unrecorded"] as const) {
      const links = scanLinks(none, site, "https://rpc.example.com");
      assert.deepEqual([links.query, links.pump, links.words], [null, false, null]);
      assert.deepEqual([scanAddressUrl(links, A), scanTxUrl(links, sig)], [null, null]);
      assert.equal(noPumpLine(links), SCAN.noLinks);
    }
  }
  // a local validator: the explorer is pointed at this site's RPC only when this site is on that validator too
  const local = scanLinks("localnet", "localnet", "http://127.0.0.1:18899");
  assert.equal(local.query, `?cluster=custom&customUrl=${encodeURIComponent("http://127.0.0.1:18899")}`);
  assert.equal(local.explorer, "Solana Explorer, pointed at this computer");
  // a site on another network does not know the scanner's local node: nothing is linked (never the usual local port, which may be another chain)
  for (const site of ["devnet", "none", "mainnet-beta"] as const) {
    const far = scanLinks("localnet", site, "https://api.devnet.solana.com");
    assert.deepEqual([far.query, far.pump, far.words], [null, false, "localnet"], site);
    assert.deepEqual([scanAddressUrl(far, A), scanTxUrl(far, sig)], [null, null], site);
    assert.equal(noPumpLine(far), "On localnet, read from a node whose address this site does not know, so no address here is linked to an explorer. pump.fun's own site lists mainnet coins only.");
  }
  // the views take every link from these: not from the coin dialog's helpers, which follow the site's network
  for (const file of ["components/scan/ScanCoin.tsx", "components/scan/ScanParts.tsx", "components/scan/ScanList.tsx"]) {
    const code = readFileSync(file, "utf8");
    assert.ok(!/explorerAddress|explorerTx|explorerName|PUMP_SITE_HAS_COIN|CLUSTER_NAME|EXPLORER_/.test(code), `${file}: a link by the site's network`);
  }
  const view = readFileSync("components/scan/ScanCoin.tsx", "utf8");
  assert.match(view, /const links = scanLinks\(read\.facts\.network, NETWORK, CONFIG\.rpcUrl\);/);
  assert.match(view, /\{links\.pump \? \(/);
  // pump.fun's page is a link under the coin's facts, not a third button of the dialog's foot (two rows of buttons on a phone)
  assert.equal((view.match(/pumpCoinUrl\(coin\.mint\)/g) ?? []).length, 1);
  assert.ok(!/footer=\{[\s\S]*?pumpCoinUrl[\s\S]*?\n {8}\}/.test(view), "the foot holds the way back and the explorer only");
  // a transaction with nowhere to link to stays on the page as text
  assert.match(readFileSync("components/scan/ScanParts.tsx", "utf8"), /if \(!href\) return <span className=\{c\.plain\}>\{children \? SCAN\.txPlain\(shortKey\(signature\)\) : shortKey\(signature\)\}<\/span>;/);
  assert.equal((view.match(/<Table\b/g) ?? []).length, (view.match(/<Table\s+links=\{links\}/g) ?? []).length, "every table is given the scanner's links");
  const parts = readFileSync("components/scan/ScanParts.tsx", "utf8");
  assert.match(parts, /if \(!href\) return <span className=\{c\.plain\}>\{text\}<\/span>;/);
});

// ---- figures ----------------------------------------------------------------------------------------------------------
test("figures: slots, UTC stamps and whole coins, or nothing", () => {
  assert.equal(slotText("412345678"), "412,345,678");
  assert.equal(slotText("0"), "0");
  for (const bad of [null, undefined, 5, "", "-1", "1.5", "abc"]) assert.equal(slotText(bad), null);
  assert.equal(stampText("2027-01-05T14:02:33.000Z"), "2027-01-05 14:02");
  for (const bad of [null, undefined, "", "not a time", 5]) assert.equal(stampText(bad), null);
  assert.equal(wholeCoins(`1250000${COIN}`), "1,250,000");
  assert.equal(wholeCoins("1999999"), "1");
  assert.equal(wholeCoins("0"), "0");
  assert.equal(wholeCoins("999999"), "under 1");
  for (const bad of [null, undefined, 12, "", "-5", "1e9", "12.5"]) assert.equal(wholeCoins(bad), null);
  assert.equal(readAtLine(READ), "Trades read up to slot 500,004,600, 2027-01-05 14:02 UTC.");
  for (const bad of [null, { slot: "x", at: READ.at }, { slot: READ.slot, at: "never" }]) noFigure(readAtLine(bad));
});

// ---- the list ---------------------------------------------------------------------------------------------------------
const listCoin = (over: Partial<ScanListCoin> = {}): ScanListCoin => ({ mint: MINT, name: "sample coin 1", symbol: "SAMPLE1", createdSlot: "500001400", createdAt: "2027-01-05T13:58:10.000Z", completeSlot: null, pool: null, holders: 130, holdersSlot: "500004500", buyers: 140, ...over });

test("a row of the list: name or short mint, ticker, creation time in UTC, holders when measured, wallets that bought, state", () => {
  assert.deepEqual(listRowView(listCoin()), {
    mint: MINT, href: `/scan/${MINT}`, label: "sample coin 1", symbol: "SAMPLE1", created: "2027-01-05 13:58", createdIso: "2027-01-05T13:58:10.000Z",
    holders: "130", holdersAt: "slot 500,004,500", buyers: "140", state: "On the curve",
  });
  const bare = listRowView(listCoin({ name: null, symbol: null, holders: null, holdersSlot: null, buyers: 0 }));
  assert.deepEqual([bare.label, bare.symbol, bare.holders, bare.holdersAt, bare.buyers], ["2Dag…pnhW", null, "Not measured yet.", null, "0"]);
  // a holders figure is a snapshot's: it is printed only with the slot of that snapshot, never alone
  for (const holdersSlot of [null, "", "x", "-4"]) assert.deepEqual((({ holders, holdersAt }) => [holders, holdersAt])(listRowView(listCoin({ holdersSlot }))), ["Not measured yet.", null], String(holdersSlot));
  assert.match(readFileSync("lib/scan-read.ts", "utf8"), /h\.holders, h\.slot::text AS holders_slot/);
  assert.match(readFileSync("components/scan/ScanList.tsx", "utf8"), /\{row\.holders\}\{row\.holdersAt \? /);
  noFigure(bare.holders);
  assert.equal(listRowView(listCoin({ holders: 1234567 })).holders, "1,234,567");
  for (const bad of [Number.NaN, -1, 1.5]) assert.equal(listRowView(listCoin({ holders: bad, buyers: bad })).holders, "Not measured yet.");
  assert.equal(listRowView(listCoin({ buyers: Number.NaN })).buyers, "Not measured yet.");
  assert.deepEqual([listRowView(listCoin({ createdAt: "never" })).created, listRowView(listCoin({ createdAt: "never" })).createdIso], ["Not measured yet.", null]);
  assert.equal(stateWord({ completeSlot: null, pool: null }), "On the curve");
  assert.equal(stateWord({ completeSlot: "5", pool: null }), "Curve completed");
  assert.equal(stateWord({ completeSlot: "5", pool: A }), "Curve completed, pool created");
  assert.equal(scanCoinPath(MINT), `/scan/${MINT}`);
});

test("the list says one plain line instead of rows when it has none, and never a figure", () => {
  const list = (over: Partial<ScanList> = {}): ScanList => ({ state: "ok", rows: [], newer: null, older: null, readAt: null, network: "unrecorded", ...over });
  assert.equal(listMessage(list({ rows: [listCoin()] }), { filter: "all", dir: "first" }), null);
  assert.equal(listMessage(list(), { filter: "all", dir: "first" }), "No coin has been read yet.");
  assert.equal(listMessage(list(), { filter: "curve", dir: "first" }), "No coin read so far is in this list.");
  // a key past either end is not "the list is empty": the view shows the newest page instead (pastEnd), and the line itself says what is true
  const key = { slot: "1", mint: MINT };
  for (const dir of ["after", "before", "from"] as const) {
    assert.equal(listMessage(list(), { filter: "all", dir, cursor: key }), "There is nothing further that way in this list.");
    assert.equal(pastEnd(list(), { filter: "all", dir, cursor: key }), true);
    assert.equal(pastEnd(list({ rows: [listCoin()] }), { filter: "all", dir, cursor: key }), false);
    assert.equal(pastEnd(list({ state: "down" }), { filter: "all", dir, cursor: key }), false, "a failed read is not an end of the list");
  }
  assert.equal(pastEnd(list(), { filter: "curve", dir: "first" }), false);
  assert.match(readFileSync("components/scan/ScanList.tsx", "utf8"), /if \(pastEnd\(list, page\)\) \{\n    page = \{ filter: page\.filter, dir: "first" \};/);
  assert.equal(listMessage(list({ state: "off" }), { filter: "all", dir: "first" }), SCAN.off);
  assert.equal(listMessage(list({ state: "down", rows: [listCoin()] }), { filter: "all", dir: "first" }), SCAN.down);
  for (const line of [SCAN.empty, SCAN.emptyFilter, SCAN.pastEnd, SCAN.off, SCAN.down, SCAN.notRead, SCAN.reading]) noFigure(line);
});

test("paging keys: (creation slot, mint), read from the address and written back the same; junk is ignored", () => {
  const key = { slot: "500001400", mint: MINT };
  assert.equal(cursorText(key), `500001400.${MINT}`);
  assert.deepEqual(parseCursor(cursorText(key)), key);
  for (const bad of [undefined, null, 5, "", MINT, `x.${MINT}`, `-1.${MINT}`, `01.${MINT}`, `1.${MINT}0`, `1.short`, `1.${MINT}.2`, `1 .${MINT}`, `${"9".repeat(20)}.${MINT}`, ["1", MINT]]) assert.equal(parseCursor(bad), null, String(bad));
  // a slot the database's bigint cannot hold would fail the read and print "could not be read": it is no key at all
  for (const over of ["9".repeat(19), "9223372036854775808"]) assert.equal(parseCursor(`${over}.${MINT}`), null, over);
  assert.deepEqual(parseCursor(`9223372036854775807.${MINT}`), { slot: "9223372036854775807", mint: MINT });
  assert.deepEqual(parsePage({ after: `${"9".repeat(19)}.${MINT}` }), { filter: "all", dir: "first" });
  assert.deepEqual(SCAN_FILTERS, ["all", "curve", "completed"]);
  for (const v of [undefined, "", "ALL", "price", "top", ["curve"]]) assert.equal(parseFilter(v), "all");
  assert.deepEqual([parseFilter("curve"), parseFilter("completed")], ["curve", "completed"]);
  assert.deepEqual(parsePage({}), { filter: "all", dir: "first" });
  assert.deepEqual(parsePage({ show: "curve", after: cursorText(key) }), { filter: "curve", dir: "after", cursor: key });
  assert.deepEqual(parsePage({ before: cursorText(key) }), { filter: "all", dir: "before", cursor: key });
  assert.deepEqual(parsePage({ after: cursorText(key), before: cursorText(key) }).dir, "after");
  assert.deepEqual(parsePage({ show: "curve", from: cursorText(key) }), { filter: "curve", dir: "from", cursor: key });
  assert.deepEqual(parsePage({ before: cursorText(key), from: cursorText(key) }).dir, "before");
  assert.equal(listPath({ filter: "all", dir: "from", cursor: key }), `/scan?from=500001400.${MINT}`);
  assert.deepEqual(parsePage({ show: "completed", after: "junk", sort: "price" }), { filter: "completed", dir: "first" });
  assert.equal(listPath({ filter: "all", dir: "first" }), "/scan");
  assert.equal(listPath({ filter: "curve", dir: "first" }), "/scan?show=curve");
  assert.equal(listPath({ filter: "completed", dir: "after", cursor: key }), `/scan?show=completed&after=500001400.${MINT}`);
  assert.equal(listPath({ filter: "all", dir: "before", cursor: key }), `/scan?before=500001400.${MINT}`);
  for (const page of [{ filter: "curve", dir: "after", cursor: key }, { filter: "all", dir: "before", cursor: key }, { filter: "completed", dir: "first" }] as const) {
    assert.deepEqual(parsePage(Object.fromEntries(new URL(listPath(page), "https://x.test").searchParams)), page);
  }
  // the list has one order, by creation, and nothing in an address can ask for another
  const read = readFileSync("lib/scan-read.ts", "utf8");
  assert.match(read, /const NEWEST_FIRST = "ORDER BY c\.created_slot DESC, c\.mint ASC";/);
  assert.match(read, /const OLDEST_FIRST = "ORDER BY c\.created_slot ASC, c\.mint DESC";/);
  assert.ok(!/price|market_cap|quote_amount|token_amount/.test(read), "no figure of a trade is read, so none can be sorted by");
  // Every ORDER BY names its column through a table alias: a bare name would sort the text the SELECT prints ("95" above "900").
  const sql = read.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n").replaceAll("count(*)", "c.count_all");
  const orders = [...sql.matchAll(/ORDER BY ([^`"\n)]+?)(?= LIMIT|\)|"|`|$)/gm)].map((m) => m[1].trim());
  assert.ok(orders.length >= 8, `read ${orders.length} ORDER BY clauses`);
  // Each key starts with a plain bound on the creation slot, so the index is entered at the key and a deep page does not walk the whole list.
  assert.match(read, /const OLDER_THAN = "c\.created_slot <= \$2::bigint AND \(/);
  assert.match(read, /const NEWER_THAN = "c\.created_slot >= \$2::bigint AND \(/);
  assert.match(read, /const FROM_KEY = "c\.created_slot <= \$2::bigint AND \(/);
  assert.match(read, /const ABOVE_KEY = "c\.created_slot >= \$1::bigint AND \(/);
  assert.ok(!/AND \(c\.created_slot [<>] \$2::bigint OR/.test(read.replace(/c\.created_slot [<>]= \$\d::bigint AND \(c\.created_slot [<>] \$\d::bigint OR/g, "")), "a key without its bound");
  for (const order of orders) for (const term of order.split(",")) assert.match(term.trim(), /^[a-z]\.[a-z_]+(?: (?:ASC|DESC))?$/, `ORDER BY ${order}`);
});

test("paging: every coin is shown once, newest first, walking down the list and back up", () => {
  // 20 coins, newest first: by creation slot, then mint ascending (two share a slot)
  const all = Array.from({ length: 20 }, (_, i) => ({ createdSlot: String(1000 - Math.floor(i / 2)), mint: `${String.fromCharCode(65 + (i % 2))}${i}` }));
  const older = (c: { slot: string; mint: string }) => all.filter((r) => Number(r.createdSlot) < Number(c.slot) || (r.createdSlot === c.slot && r.mint > c.mint));
  const newer = (c: { slot: string; mint: string }) => all.filter((r) => Number(r.createdSlot) > Number(c.slot) || (r.createdSlot === c.slot && r.mint < c.mint)).reverse();
  const size = 8;
  const first = pageOf(all.slice(0, size + 1), "first", size);
  assert.deepEqual(first.rows, all.slice(0, 8));
  assert.deepEqual([first.newer, first.older], [null, { slot: all[7].createdSlot, mint: all[7].mint }]);
  const second = pageOf(older(first.older!).slice(0, size + 1), "after", size);
  assert.deepEqual(second.rows, all.slice(8, 16));
  assert.deepEqual(second.newer, { slot: all[8].createdSlot, mint: all[8].mint });
  const third = pageOf(older(second.older!).slice(0, size + 1), "after", size);
  assert.deepEqual(third.rows, all.slice(16));
  assert.equal(third.older, null, "the last page offers no older coins");
  // and back up
  const back = pageOf(newer(third.newer!).slice(0, size + 1), "before", size);
  assert.deepEqual(back.rows, all.slice(8, 16));
  assert.deepEqual([back.newer, back.older], [{ slot: all[8].createdSlot, mint: all[8].mint }, { slot: all[15].createdSlot, mint: all[15].mint }]);
  const top = pageOf(newer(back.newer!).slice(0, size + 1), "before", size);
  assert.deepEqual(top.rows, all.slice(0, 8));
  assert.equal(top.newer, null, "the first page offers no newer coins");
  // a key past either end: no rows, and no link to more
  assert.deepEqual(pageOf([], "after", size), { rows: [], newer: null, older: null });
  assert.deepEqual(pageOf([], "before", size), { rows: [], newer: null, older: null });
  assert.equal(PAGE_SIZE, 6);
});

// ---- one coin ---------------------------------------------------------------------------------------------------------
const coin = (over: Partial<ScanCoin> = {}): ScanCoin => ({ mint: MINT, name: "sample coin 1", symbol: "SAMPLE1", creator: A, createdSlot: "500001400", createdAt: "2027-01-05T13:58:10.000Z", createdSignature: SIG, completeSlot: null, pool: null, lastTradeSlot: "500004400", ...over });
const wallet = (address: string, over: Partial<ScanWallet> = {}): ScanWallet => ({ wallet: address, bought: `9000000${COIN}`, sold: "0", buys: 1, sells: 0, firstBuyOffset: "0", firstBuySignature: SIG, ...over });
const holders = (over: Partial<ScanHolders> = {}): ScanHolders => ({ slot: "500004500", takenAt: "2027-01-05T14:00:00.000Z", supply: SUPPLY, holders: 130, top: [{ wallet: A, amount: `8000000${COIN}` }, { wallet: B, amount: "500000" }], labelled: [], ...over });
/** A label's time before the sample snapshot's, and one after it. */
const BEFORE = "2027-01-05T13:00:00.000Z";
const AFTER = "2027-01-05T15:00:00.000Z";
const facts = (over: Partial<ScanCoinFacts> = {}): ScanCoinFacts => ({
  coin: coin(), holders: holders(),
  buyers: { total: 2, top: [wallet(A), wallet(B, { bought: `3000000${COIN}`, sold: `1000000${COIN}`, buys: 2, sells: 1, firstBuyOffset: "4" })] },
  launch: { total: 3, wallets: [wallet(A), wallet(B), wallet(C)], groupsTotal: 1, groups: [{ signature: SIG, size: 2, wallets: [A, B] }] },
  snipers: { total: 1, wallets: [wallet(B, { firstBuyOffset: "4" })] },
  labels: { onFile: 0, rows: [], held: [] }, readAt: READ, network: "localnet", ...over,
});

test("the coin's own facts: mint, creator, created slot and time, curve or pool state, newest trade", () => {
  const rows = Object.fromEntries(coinFactRows(coin()).map((r) => [r.key, r]));
  assert.deepEqual(Object.keys(rows), ["mint", "name", "symbol", "creator", "created", "state", "lastTrade"]);
  // the stranger's two texts are values under labels that say whose words they are; one that may not be printed has no row
  assert.deepEqual([rows.name.label, rows.name.value, rows.symbol.label, rows.symbol.value], ["Name its creator gave it", "sample coin 1", "Ticker its creator gave it", "SAMPLE1"]);
  assert.deepEqual(coinFactRows(coin({ name: null, symbol: null })).map((r) => r.key), ["mint", "creator", "created", "state", "lastTrade"]);
  assert.deepEqual([rows.mint.value, rows.mint.address, rows.creator.address], [MINT, MINT, A]);
  assert.deepEqual([rows.created.value, rows.created.tx], ["Slot 500,001,400, 2027-01-05 13:58 UTC", SIG]);
  assert.equal(rows.state.value, "On the bonding curve. No completion has been read.");
  assert.equal(rows.lastTrade.value, "Slot 500,004,400");
  const done = Object.fromEntries(coinFactRows(coin({ completeSlot: "500003900", pool: B, lastTradeSlot: null })).map((r) => [r.key, r]));
  assert.deepEqual(Object.keys(done), ["mint", "name", "symbol", "creator", "created", "state", "pool", "lastTrade"]);
  assert.equal(done.state.value, "The bonding curve completed in slot 500,003,900, and a pool was created.");
  assert.deepEqual([done.pool.value, done.pool.address, done.lastTrade.value], [B, B, "No trade read yet."]);
  assert.equal(coinFactRows(coin({ completeSlot: "500003900" }))[5].value, "The bonding curve completed in slot 500,003,900. No pool creation has been read.");
  assert.equal(coinFactRows(coin({ pool: B }))[5].value, "A pool was created. The completion slot was not read.");
  // what does not read is not printed as a figure
  const odd = Object.fromEntries(coinFactRows(coin({ createdSlot: "x", completeSlot: "y", lastTradeSlot: "z" })).map((r) => [r.key, r]));
  assert.deepEqual([odd.created.value, odd.created.tx, odd.state.value, odd.lastTrade.value], ["Not measured yet.", undefined, "Not measured yet.", "Not measured yet."]);
});

test("holders: the count and the largest holders of one snapshot, with its slot and time", () => {
  const view = holdersSection(holders());
  assert.equal(view.state, "measured");
  assert.deepEqual(view.head, { title: "Holders", rule: SECTIONS.holders.rule, wallets: WALLETS_LINE });
  if (view.state !== "measured") return;
  assert.equal(view.line, "Snapshot at slot 500,004,500, 2027-01-05 14:00 UTC. Shares are of the supply in that snapshot.");
  assert.equal(view.count, "130 wallets held more than zero.");
  assert.deepEqual(view.rows, [{ place: 1, wallet: A, held: "8,000,000", share: "0.8%" }, { place: 2, wallet: B, held: "under 1", share: "under 0.1%" }]);
  assert.equal(view.none, null);
  const lone = holdersSection(holders({ holders: 1, top: [] }));
  assert.deepEqual(lone.state === "measured" ? [lone.count, lone.rows, lone.none] : null, ["1 wallet held more than zero.", [], "No wallet held the coin in that snapshot."]);
  const full = holdersSection(holders({ top: Array.from({ length: LIST_CAP }, () => ({ wallet: A, amount: "1000000" })) }));
  assert.equal(full.state === "measured" ? full.rows.length : 0, 100);
});

test("holders not measured: one line and no figure, whatever was half there", () => {
  const cases: (ScanHolders | null)[] = [
    null, holders({ supply: "0" }), holders({ supply: "abc" }), holders({ takenAt: "never" }), holders({ slot: "" }), holders({ holders: -1 }), holders({ holders: Number.NaN }),
    holders({ top: null }), holders({ top: "[]" }), holders({ top: {} }), holders({ top: [{ wallet: "nope", amount: "5" }] }), holders({ top: [{ wallet: A, amount: 5 }] }), holders({ top: [{ wallet: A }] }), holders({ top: [null] }),
    holders({ top: Array.from({ length: LIST_CAP + 1 }, () => ({ wallet: A, amount: "1" })) }),
  ];
  for (const h of cases) {
    const view = holdersSection(h);
    assert.deepEqual(view, { head: sectionHead("holders"), state: "unmeasured", line: "Not measured yet." });
    if (view.state === "unmeasured") noFigure(view.line);
  }
});

test("buyers: the wallets that bought the most, in whole coins, with what each sold", () => {
  const view = buyersSection(facts());
  assert.equal(view.state, "measured");
  assert.equal(view.head.title, "Buyers");
  assert.equal(view.read, "Trades read up to slot 500,004,600, 2027-01-05 14:02 UTC.");
  if (view.state !== "measured") return;
  assert.equal(view.line, "2 wallets bought since creation.");
  assert.deepEqual(view.rows, [
    { wallet: A, bought: "9,000,000", sold: "0", buys: "1", sells: "0", offset: "0", tx: SIG },
    { wallet: B, bought: "3,000,000", sold: "1,000,000", buys: "2", sells: "1", offset: "4", tx: SIG },
  ]);
  assert.equal(view.note, null, "a list that holds every buyer is not called cut");
  // A count and a list that disagree were not read in one snapshot (a block landed between them). Neither is printed:
  // not "the first 2 of 140" over a list that is not cut, and not a list longer than its count.
  for (const total of [1, 3, 5, 140]) {
    const torn = buyersSection(facts({ buyers: { total, top: facts().buyers.top } }));
    assert.deepEqual([torn.state, torn.state === "unmeasured" ? torn.line : null], ["unmeasured", "Not measured yet."], String(total));
  }
  const capped = buyersSection(facts({ buyers: { total: 100, top: Array.from({ length: 100 }, () => wallet(A)) } }));
  assert.deepEqual(capped.state === "measured" ? [capped.rows.length, capped.note] : null, [100, null]);
  const none = buyersSection(facts({ buyers: { total: 0, top: [] } }));
  assert.deepEqual(none.state === "measured" ? [none.line, none.rows] : null, ["No wallet has bought since creation.", []]);
  // more rows than the cap are cut at the cap, and the page says so
  const many = buyersSection(facts({ buyers: { total: 140, top: Array.from({ length: 120 }, () => wallet(A)) } }));
  assert.deepEqual(many.state === "measured" ? [many.rows.length, many.note] : null, [100, "The first 100 of 140 are listed."]);
  assert.equal(FIRST_ROWS, 5);
});

test("buyers, bundled buys and snipers that do not read whole print no figure", () => {
  const broken: Partial<ScanCoinFacts>[] = [
    { buyers: { total: Number.NaN, top: [wallet(A)] } },
    { buyers: { total: 1, top: [wallet(A), wallet(B)] } },
    { buyers: { total: 5, top: [wallet("nope")] } },
    { buyers: { total: 5, top: [wallet(A, { bought: "1.5" })] } },
    { buyers: { total: 5, top: [wallet(A, { buys: -1 })] } },
  ];
  for (const over of broken) {
    const view = buyersSection(facts(over));
    assert.deepEqual([view.state, view.state === "unmeasured" ? view.line : null], ["unmeasured", "Not measured yet."]);
  }
  for (const launch of [
    { total: Number.NaN, wallets: [], groupsTotal: 0, groups: [] },
    { total: 1, wallets: [wallet(A), wallet(B)], groupsTotal: 0, groups: [] },
    { total: 2, wallets: [wallet(A), wallet(B, { firstBuyOffset: "3" })], groupsTotal: 0, groups: [] },
    { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 1, groups: [{ signature: SIG, size: 1, wallets: [A] }] },
    { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 0, groups: [{ signature: SIG, size: 2, wallets: [A, B] }] },
    { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 1, groups: [{ signature: SIG, size: 2, wallets: [A, "nope"] }] },
    { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 1, groups: [{ signature: "", size: 2, wallets: [A, B] }] },
  ]) {
    const view = bundledSection(facts({ launch }));
    assert.deepEqual([view.state, view.state === "unmeasured" ? view.line : null], ["unmeasured", "Not measured yet."]);
  }
  // a wallet outside slots 1 to 9 is never printed under the heading, whatever the read handed over
  for (const offset of ["0", "10", "250", null, "x"]) {
    const view = snipersSection(facts({ snipers: { total: 1, wallets: [wallet(B, { firstBuyOffset: offset })] } }));
    assert.equal(view.state, "unmeasured", String(offset));
  }
});

test("bundled buys: first buys in the creation slot, and each group of two or more in one transaction with its link", () => {
  const view = bundledSection(facts());
  assert.equal(view.state, "measured");
  assert.deepEqual(view.head, { title: "Bundled buys", rule: SECTIONS.bundled.rule, wallets: WALLETS_LINE });
  if (view.state !== "measured") return;
  assert.equal(view.line, "3 wallets first bought in the creation slot.");
  assert.deepEqual(view.rows.map((r) => [r.wallet, r.tx]), [[A, SIG], [B, SIG], [C, SIG]]);
  assert.deepEqual(view.groups, [{ tx: SIG, line: "2 wallets made their first buy in one transaction", wallets: [A, B], note: null }]);
  assert.deepEqual([view.groupsNone, view.groupsNote, view.note], [null, null, null]);
  const alone = bundledSection(facts({ launch: { total: 1, wallets: [wallet(A)], groupsTotal: 0, groups: [] } }));
  assert.deepEqual(alone.state === "measured" ? [alone.line, alone.groupsNone, alone.groups] : null, ["1 wallet first bought in the creation slot.", "No two of them made that first buy in one transaction.", []]);
  const none = bundledSection(facts({ launch: { total: 0, wallets: [], groupsTotal: 0, groups: [] } }));
  assert.deepEqual(none.state === "measured" ? [none.line, none.rows, none.groupsNone] : null, ["No wallet first bought in the creation slot.", [], null]);
  // cut only at the caps: 100 wallets of a group of 150, 20 groups of 30
  const big = { signature: SIG, size: 150, wallets: Array.from({ length: LIST_CAP }, () => A) };
  const cut = bundledSection(facts({ launch: { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 30, groups: Array.from({ length: GROUP_CAP }, () => big) } }));
  assert.deepEqual(cut.state === "measured" ? [cut.groups[0].note, cut.groupsNote] : null, ["The first 100 of 150 are listed.", "The first 20 of 30 are listed."]);
  assert.equal(GROUP_CAP, 20);
  // groups and their count, or a group and its size, that disagree: not one snapshot, so nothing is printed
  for (const launch of [
    { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 30, groups: [{ signature: SIG, size: 2, wallets: [A, B] }] },
    { total: 2, wallets: [wallet(A), wallet(B)], groupsTotal: 1, groups: [{ signature: SIG, size: 150, wallets: [A, B] }] },
    { total: 5, wallets: [wallet(A), wallet(B)], groupsTotal: 0, groups: [] },
  ]) assert.equal(bundledSection(facts({ launch })).state, "unmeasured");
});

test("snipers: first buys in slots 1 to 9 after creation, the same span the SDK counts", () => {
  const view = snipersSection(facts());
  assert.equal(view.state, "measured");
  assert.deepEqual(view.head, { title: "Snipers", rule: SECTIONS.snipers.rule, wallets: WALLETS_LINE });
  if (view.state !== "measured") return;
  assert.equal(view.line, "1 wallet first bought in slots 1 to 9 after the creation slot.");
  assert.deepEqual(view.rows.map((r) => [r.wallet, r.offset, r.tx]), [[B, "4", SIG]]);
  const none = snipersSection(facts({ snipers: { total: 0, wallets: [] } }));
  assert.equal(none.state === "measured" ? none.line : null, "No wallet first bought in slots 1 to 9 after the creation slot.");
  for (const edge of ["1", "9"]) assert.equal(snipersSection(facts({ snipers: { total: 1, wallets: [wallet(B, { firstBuyOffset: edge })] } })).state, "measured");
  const sdk = readFileSync("../../packages/sdk/src/constants.ts", "utf8");
  const constant = (name: string) => Number(new RegExp(`export const ${name} = (\\d+);`).exec(sdk)?.[1]);
  assert.deepEqual([SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET], [constant("LAUNCH_SLOT_SPAN"), constant("SNIPER_DISPLAY_SLOTS") - 1]);
  assert.deepEqual([SNIPER_FIRST_OFFSET, SNIPER_LAST_OFFSET], [1, 9]);
});

test("KOLs and whales, nothing on file: the marked slot, the snapshot's whales all the same, never a made-up name", () => {
  const none = kolSection(facts());
  assert.deepEqual(none.head, { title: "KOLs and whales", rule: SECTIONS.kols.rule, wallets: WALLETS_LINE });
  assert.equal(none.state, "read");
  if (none.state !== "read") return;
  assert.equal(none.slot, "KOL list to confirm. No KOL label is on file.");
  assert.deepEqual(none.bought, { title: "Labelled wallets that bought", rule: SCAN.kolBoughtRule, state: "slot" });
  // A holds 8,000,000 of 1,000,000,000: 0.8%, under the rule. No label is claimed missing: there is no list to miss from.
  assert.deepEqual(none.held, { state: "measured", line: "Snapshot at slot 500,004,500, 2027-01-05 14:00 UTC. Shares are of the supply in that snapshot.", labelled: null, whales: "No wallet held at least 1% of the supply in that snapshot.", rows: [], notes: [] });
  for (const n of [Number.NaN, -1]) { const v = kolSection(facts({ labels: { onFile: n, rows: [], held: [] } })); assert.equal(v.state === "read" ? v.slot : null, SCAN.kolSlot); }
  // a whale needs no label on file
  const whales = kolSection(facts({ holders: holders({ top: [{ wallet: A, amount: `30000000${COIN}` }, { wallet: B, amount: `10000000${COIN}` }, { wallet: C, amount: `9999999${COIN}` }] }) }));
  assert.ok(whales.state === "read" && whales.held.state === "measured");
  if (whales.state !== "read" || whales.held.state !== "measured") return;
  assert.equal(whales.slot, SCAN.kolSlot);
  assert.equal(whales.held.whales, "2 wallets held at least 1% of the supply in that snapshot.");
  assert.deepEqual(whales.held.rows, [
    { wallet: A, mark: "whale", label: null, held: "30,000,000", share: "3.0%" },
    { wallet: B, mark: "whale", label: null, held: "10,000,000", share: "1.0%" },
  ]);
  // no snapshot yet: one line and no figure, and the slot line stays
  const unread = kolSection(facts({ holders: null }));
  assert.deepEqual(unread.state === "read" ? [unread.slot, unread.held] : null, [SCAN.kolSlot, { state: "unmeasured", line: "Not measured yet." }]);
});

const label = (wallet: string, over: Partial<ScanLabel> = {}): ScanLabel => ({ wallet, name: "sample label", sourceUrl: "https://example.com/sample-label", sourceKind: "self", ...over });

test("KOLs and whales, from one snapshot: labelled wallets at any rank with their source, whales by the rule, both marks on a wallet that is both", () => {
  // A: 3% and labelled (both). B: 1.5%, no label (whale). C: labelled, far down the list (in `labelled`, not in `top`).
  const snapshot = holders({ top: [{ wallet: A, amount: `30000000${COIN}` }, { wallet: B, amount: `15000000${COIN}` }], labelled: [{ wallet: A, amount: `30000000${COIN}` }, { wallet: C, amount: "1500000" }] });
  const held = [label(A, { name: "provider name", sourceKind: "provider", sourceUrl: "https://example.com/lookup" }), label(C, { sourceKind: "list", sourceUrl: "https://example.com/list?page=2" })];
  const view = kolSection(facts({ holders: snapshot, labels: { onFile: 3, newestAt: BEFORE, rows: [], held } }));
  assert.ok(view.state === "read" && view.held.state === "measured");
  if (view.state !== "read" || view.held.state !== "measured") return;
  assert.equal(view.slot, null);
  assert.equal(view.note, "A label is what its source says about a wallet. It is not this site's statement.");
  assert.equal(view.held.line, "Snapshot at slot 500,004,500, 2027-01-05 14:00 UTC. Shares are of the supply in that snapshot.");
  assert.equal(view.held.labelled, "2 wallets with a label on file held the coin in that snapshot.");
  assert.equal(view.held.whales, "2 wallets held at least 1% of the supply in that snapshot.");
  assert.deepEqual(view.held.rows, [
    { wallet: A, mark: "label and whale", held: "30,000,000", share: "3.0%", label: { wallet: A, name: "provider name", mark: null, source: SCAN.sourceProvider, sourceUrl: "https://example.com/lookup", sourceHost: "example.com" } },
    { wallet: B, mark: "whale", held: "15,000,000", share: "1.5%", label: null },
    { wallet: C, mark: "label", held: "1", share: "under 0.1%", label: { wallet: C, name: "sample label", mark: null, source: "Source on file, recorded as a published list", sourceUrl: "https://example.com/list?page=2", sourceHost: "example.com" } },
  ]);
  assert.deepEqual(view.held.notes, []);
  // labels on file, none of them holding, no whale
  const quiet = kolSection(facts({ labels: { onFile: 3, newestAt: BEFORE, rows: [], held: [] } }));
  assert.deepEqual(quiet.state === "read" && quiet.held.state === "measured" ? [quiet.slot, quiet.held.labelled, quiet.held.whales, quiet.held.rows] : null,
    [null, "No labelled wallet held the coin in that snapshot.", "No wallet held at least 1% of the supply in that snapshot.", []]);
  // a label removed after the snapshot is not read, so its wallet is not printed as labelled (C drops out, A is a whale only)
  const removed = kolSection(facts({ holders: snapshot, labels: { onFile: 1, newestAt: BEFORE, rows: [], held: [] } }));
  assert.deepEqual(removed.state === "read" && removed.held.state === "measured" ? removed.held.rows.map((r) => [r.wallet, r.mark]) : null, [[A, "whale"], [B, "whale"]]);
  // a label added after the snapshot, on one of its 100 largest: a live label on a wallet that held the coin in it. The
  // snapshot could not look for it further down, and the view says that limit under the table.
  const late = kolSection(facts({ holders: holders({ top: [{ wallet: A, amount: `8000000${COIN}` }] }), labels: { onFile: 1, newestAt: AFTER, rows: [], held: [label(A)] } }));
  assert.deepEqual(late.state === "read" && late.held.state === "measured" ? late.held.rows.map((r) => [r.wallet, r.mark, r.share]) : null, [[A, "label", "0.8%"]]);
  assert.deepEqual(late.state === "read" && late.held.state === "measured" ? late.held.notes : null, [SCAN.labelsAfter]);
  assert.equal(SCAN.labelsAfter, "Labels added after this snapshot was taken were looked for among its 100 largest holders only: a labelled wallet further down is not listed until the coin is measured again.");
  // a label newer than the snapshot and no labelled wallet among the 100 largest: never "none held", which nobody measured
  for (const newestAt of [AFTER, null, undefined, "not a time"]) {
    const unseen = kolSection(facts({ labels: { onFile: 2, newestAt, rows: [], held: [] } }));
    assert.deepEqual(unseen.state === "read" && unseen.held.state === "measured" ? [unseen.held.labelled, unseen.held.notes] : null, ["No labelled wallet was found holding the coin in that snapshot.", [SCAN.labelsAfter]], String(newestAt));
  }
  // every label older than the snapshot: the plain sentence and no note; the same moment counts as on file
  for (const newestAt of [BEFORE, "2027-01-05T14:00:00.000Z"]) {
    const seen = kolSection(facts({ labels: { onFile: 2, newestAt, rows: [], held: [] } }));
    assert.deepEqual(seen.state === "read" && seen.held.state === "measured" ? [seen.held.labelled, seen.held.notes] : null, ["No labelled wallet held the coin in that snapshot.", []], newestAt);
  }
  // no label on file: no line about labels and no note, whatever the time says
  const bare = kolSection(facts({ labels: { onFile: 0, newestAt: AFTER, rows: [], held: [] } }));
  assert.deepEqual(bare.state === "read" && bare.held.state === "measured" ? [bare.held.labelled, bare.held.notes] : null, [null, []]);
  // one wallet's count
  const one = kolSection(facts({ holders: holders({ top: [{ wallet: A, amount: `10000000${COIN}` }], labelled: [{ wallet: A, amount: `10000000${COIN}` }] }), labels: { onFile: 1, newestAt: BEFORE, rows: [], held: [label(A)] } }));
  assert.deepEqual(one.state === "read" && one.held.state === "measured" ? [one.held.labelled, one.held.whales] : null, ["1 wallet with a label on file held the coin in that snapshot.", "1 wallet held at least 1% of the supply in that snapshot."]);
  // ties by address, largest first
  const tie = kolSection(facts({ holders: holders({ top: [{ wallet: B, amount: `20000000${COIN}` }, { wallet: A, amount: `20000000${COIN}` }, { wallet: C, amount: `40000000${COIN}` }] }) }));
  assert.deepEqual(tie.state === "read" && tie.held.state === "measured" ? tie.held.rows.map((r) => r.wallet) : null, [C, ...[A, B].sort()]);
});

test("KOLs and whales that do not read whole print no figure", () => {
  const good = { wallet: A, amount: `30000000${COIN}` };
  const unmeasured = { state: "unmeasured", line: "Not measured yet." };
  const heldOf = (h: Partial<ScanHolders>, held: ScanLabel[] = []) => { const v = kolSection(facts({ holders: holders(h), labels: { onFile: 1, newestAt: BEFORE, rows: [], held } })); return v.state === "read" ? v.held : null; };
  for (const bad of [
    { labelled: null }, { labelled: "[]" }, { labelled: [{ wallet: "nope", amount: "1" }] }, { labelled: [{ wallet: A, amount: "0" }] }, { labelled: [{ wallet: A, amount: 5 }] }, { labelled: [{ wallet: A }] }, { labelled: [null] },
    { labelled: [good, good] }, { labelled: Array.from({ length: LABELLED_CAP + 1 }, () => good) },
    // one wallet with two amounts: the two lists are not one read
    { top: [good], labelled: [{ wallet: A, amount: "1" }] }, { top: [good, good] },
    { top: "x" }, { top: [{ wallet: A, amount: "-1" }] }, { supply: "0" }, { supply: "x" }, { slot: "" }, { takenAt: "never" },
  ] as Partial<ScanHolders>[]) assert.deepEqual(heldOf(bad), unmeasured, JSON.stringify(bad).slice(0, 80));
  assert.equal(LABELLED_CAP, 500);
  // a full stored list may have been cut, and says so
  const full = heldOf({ top: [], labelled: Array.from({ length: LABELLED_CAP }, (_, i) => ({ wallet: [A, B, C][i] ?? MINT, amount: "1" })).slice(0, 3) });
  assert.equal(full?.state, "measured");
  const src = readFileSync("lib/scan.ts", "utf8");
  assert.match(src, /if \(labelled\.length >= LABELLED_CAP\) notes\.push\(SCAN\.labelledCut\(LABELLED_CAP\)\);/);
  assert.equal(SCAN.labelledCut(500), "A snapshot stores at most 500 labelled wallets, largest first, and this one is full: there may be more.");
  // a label without a public https source, or one that does not read, is not printed and not passed off as "none": the whole section says so
  for (const bad of [{ sourceUrl: "http://example.com/x" }, { sourceUrl: "javascript:alert(1)" }, { sourceUrl: "https://user:pw@example.com/" }, { sourceUrl: "https://exa mple.com" }, { sourceUrl: "" }, { name: "  " }, { name: "a\u202eb" }, { name: null }, { wallet: "nope" }] as Partial<ScanLabel>[]) {
    for (const where of ["rows", "held"] as const) {
      const labels = { onFile: 1, rows: [] as ScanLabel[], held: [] as ScanLabel[], [where]: [label(B, bad)] };
      assert.deepEqual(kolSection(facts({ labels })), { head: sectionHead("kols"), state: "unmeasured", line: "Not measured yet." }, `${where} ${JSON.stringify(bad)}`);
    }
  }
});

test("the whale rule is the SDK's, its share is printed in the rule's line, and a lower share says the list may be short", () => {
  const sdk = readFileSync("../../packages/sdk/src/labels.ts", "utf8");
  assert.equal(WHALE_SHARE_BPS, Number(/export const WHALE_SHARE_BPS = (\d+);/.exec(sdk)?.[1]));
  assert.equal(WHALE_SHARE_BPS, 100);
  assert.match(sdk, /return s > 0n && a > 0n && a \* 10_000n >= s \* BigInt\(bps\);/);
  assert.match(sdk, /bps \* topSize >= 10_000/);
  const supply = BigInt(SUPPLY);
  const one = supply / BigInt(100);
  assert.deepEqual([isWhale(one, supply), isWhale(one - BigInt(1), supply), isWhale(supply, supply), isWhale(BigInt(0), supply), isWhale(one, BigInt(0))], [true, false, true, false, false]);
  assert.deepEqual([isWhale(one / BigInt(2), supply, 50), isWhale(one, supply, 0), isWhale(one, supply, 10_001), isWhale(one, supply, 1.5)], [true, false, false, false]);
  assert.deepEqual([whalePercent(), whalePercent(50), whalePercent(250)], ["1%", "0.5%", "2.5%"]);
  assert.deepEqual([whaleRuleFitsTop(), whaleRuleFitsTop(99), whaleRuleFitsTop(50, 200)], [true, false, true]);
  // the share is said once, by the constant: in the rule, the two count lines and the caption
  for (const line of [SECTIONS.kols.rule, SCAN.heldWhales(2), SCAN.heldWhalesNone, SCAN.heldCaption]) assert.ok(line.includes(`at least ${whalePercent()} of`), line);
  assert.ok(!/\d\s?%/.test(readFileSync("lib/copy/scan.ts", "utf8").replace(/\/\/.*$/gm, "")), "no share typed by hand in the deck");
  // with a share under 1% the snapshot's 100 largest may not hold every whale, and the section says so
  const low = kolSection(facts({ holders: holders({ top: [{ wallet: A, amount: `6000000${COIN}` }] }) }), 50);
  assert.deepEqual(low.state === "read" && low.held.state === "measured" ? [low.held.rows.map((r) => r.mark), low.held.notes] : null, [["whale"], ["Whales are counted among the 100 largest holders only: with this share there may be more."]]);
  // the docs still say the threshold waits on the owner
  assert.match(readFileSync("../../docs/SCANNER.md", "utf8"), /threshold to confirm by the owner/);
});

test("labelled wallets that bought: a second fact under the heading, with its own rule and the point the trades were read up to", () => {
  const none = kolSection(facts({ labels: { onFile: 3, newestAt: BEFORE, rows: [], held: [] } }));
  assert.deepEqual(none.state === "read" ? none.bought : null, { title: "Labelled wallets that bought", rule: SCAN.kolBoughtRule, state: "none", line: "No labelled wallet has bought this coin.", read: readAtLine(READ) });
  // which wallets bought comes from the trades: both answers say up to where the trades were read
  assert.match(readAtLine(READ), /^Trades read up to slot /);
  const listed = kolSection(facts({ labels: { onFile: 2, newestAt: BEFORE, rows: [label(B), label(C, { sourceKind: "list", sourceUrl: "https://example.com/list?page=2" })], held: [] } }));
  assert.deepEqual(listed.state === "read" && listed.bought.state === "listed" ? [listed.bought.rows, listed.bought.read] : null, [[
    { wallet: B, name: "sample label", mark: null, source: "Source on file, recorded as a self-published page", sourceUrl: "https://example.com/sample-label", sourceHost: "example.com" },
    { wallet: C, name: "sample label", mark: null, source: "Source on file, recorded as a published list", sourceUrl: "https://example.com/list?page=2", sourceHost: "example.com" },
  ], readAtLine(READ)]);
  // the source line says what the record holds, never what a person did
  for (const line of [SCAN.sourceSelf, SCAN.sourceList, SCAN.sourceProvider]) assert.ok(/^(Source on file|Label from)/.test(line) && !/\bby\b|party|person|\bthey\b|\bhe\b|\bshe\b/i.test(line), line);
  // a provider's link is the lookup's page, which shows nothing about the one wallet: the line does not call it the label's source
  assert.equal(SCAN.sourceProvider, "Label from a data provider's lookup. The lookup's public page");
  assert.ok(!/public source/i.test([SCAN.kolBoughtRule, SCAN.kolCaption, SECTIONS.kols.rule, SCAN.colSource].join(" ")), "no line promises a source that can be checked for every label");
});

test("a provider's name for a wallet is a stranger's text: refused like a coin's name, and then the short address with the mark", () => {
  assert.ok(WORDS);
  assert.equal(LABEL_CAP, 40);
  assert.equal(shownLabel("sample provider name", WORDS), "sample provider name");
  assert.equal(shownLabel("x".repeat(60), WORDS), "x".repeat(40));
  assert.equal(shownLabel("sample name", null), null, "the house list could not be read: nothing passes");
  for (const stem of WORDS.stems.slice(0, 5)) assert.equal(shownLabel(`sample ${stem} name`, WORDS), null);
  for (const bad of ["visit example.com", "https://example.com/x", `s${String.fromCodePoint(0x430)}mple`, "", 5, null]) assert.equal(shownLabel(bad, WORDS), null, String(bad));
  // lib/scan-read.ts is where the list is read, so it is where a provider's name is checked; an operator's own text is not
  const read = readFileSync("lib/scan-read.ts", "utf8");
  assert.match(read, /name: sourceKind === "provider" \? shownLabel\(l\.display_name, list\) : l\.display_name/);
  // refused (null): the shortened address stands where the name would, with the mark "label", in both tables
  const refused = label(A, { name: null, sourceKind: "provider", sourceUrl: "https://example.com/lookup" });
  const view = kolSection(facts({ holders: holders({ labelled: [{ wallet: A, amount: `8000000${COIN}` }] }), labels: { onFile: 1, newestAt: BEFORE, rows: [refused], held: [refused] } }));
  assert.ok(view.state === "read" && view.held.state === "measured" && view.bought.state === "listed");
  if (view.state !== "read" || view.held.state !== "measured" || view.bought.state !== "listed") return;
  const line = { wallet: A, name: shortKey(A), mark: "label", source: SCAN.sourceProvider, sourceUrl: "https://example.com/lookup", sourceHost: "example.com" };
  assert.deepEqual(view.bought.rows, [line]);
  assert.deepEqual(view.held.rows, [{ wallet: A, mark: "label", label: line, held: "8,000,000", share: "0.8%" }]);
  // the page says whose statement a label is
  const coinView = readFileSync("components/scan/ScanCoin.tsx", "utf8");
  assert.match(coinView, /\{kols\.slot \? null : <p className=\{c\.faint\}>\{kols\.note\}<\/p>\}/);
  assert.match(coinView, /\{ text: r\.name, name: true, mark: r\.mark \}/);
  // in the list of holders the mark (label, whale, or both) stands under the name in the same cell
  assert.match(coinView, /\{ text: r\.label \? r\.label\.name : SCAN\.noLabel, name: true, mark: r\.mark \}/);
  assert.match(readFileSync("components/scan/ScanParts.tsx", "utf8"), /value\.mark \? <>\{value\.text\}<span className="sr-only">, <\/span><span className=\{c\.mark\}>\{value\.mark\}<\/span><\/> : value\.text/, "a hidden comma stands between a name and its mark");
});

// ---- the switch -------------------------------------------------------------------------------------------------------
test("the switch: off, both addresses are not-found pages and nothing on the site links to them", () => {
  assert.equal(resolveConfig({}).scanner, false);
  assert.equal(scanHomeLink(resolveConfig({}).scanner), null);
  assert.equal(scanHomeLink(resolveConfig({ NEXT_PUBLIC_SCANNER_ENABLED: "TRUE" }).scanner), null);
  assert.deepEqual(scanHomeLink(resolveConfig({ NEXT_PUBLIC_SCANNER_ENABLED: "true" }).scanner), { href: "/scan", label: "coin scanner" });
  // each page refuses before it reads anything: notFound() is the first statement of the page and of its metadata
  for (const file of ["app/(site)/scan/page.tsx", "app/(site)/scan/[mint]/page.tsx"]) {
    const code = readFileSync(file, "utf8");
    assert.match(code, /export default function \w+\([^)]*\) \{\n  if \(!CONFIG\.scanner\) notFound\(\);/, `${file}: the page`);
    assert.match(code, /generateMetadata\([^)]*\)[^{]*\{\n  if \(!CONFIG\.scanner\) return \{\};/, `${file}: its metadata`);
    assert.match(code, /robots/, `${file}: not indexed`);
    assert.ok(!/openGraph|twitter:/.test(code.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n")), `${file}: openGraph and twitter are inherited, share picture included`);
    // Next fills og:title and twitter:title from the page's title, so no title here may hold a stranger's text.
    assert.ok(!/coinLabel|\.name\b|\.symbol\b|shownName|shownSymbol/.test(code), `${file}: a coin's name or ticker in the page's metadata`);
  }
  // nothing outside the scanner's own files names its address, except home's one link, which goes through the switch
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!/^(scan|node_modules)$/.test(entry.name)) walk(p); continue; }
      if (!/\.(tsx?|mjs)$/.test(entry.name) || /lib\/(scan|scan-link|scan-read|copy\/scan)\.ts$/.test(p)) continue;
      const code = readFileSync(p, "utf8");
      if (/["'`]\/scan\b|SCAN_PATH|scanCoinPath|listPath/.test(code)) offenders.push(p);
      if (/scanHomeLink/.test(code)) assert.match(code, /scanHomeLink\(CONFIG\.scanner\)/, `${p}: the link is made by the switch`);
    }
  };
  for (const dir of ["app", "components", "lib"]) walk(dir);
  assert.deepEqual(offenders, []);
  assert.match(readFileSync("components/coin-showcase/CoinGrid.tsx", "utf8"), /\{scan \? /);
  assert.ok(!/scan/.test(readFileSync("app/sitemap.ts", "utf8")) && !/scan/i.test(readFileSync("next.config.ts", "utf8")));
});

// ---- the reads and the seed -------------------------------------------------------------------------------------------
test("the reads touch only the scanner's tables and wallet_labels, are cached under their own tag, and never read a chain", () => {
  const code = readFileSync("lib/scan-read.ts", "utf8");
  const tables = new Set([...code.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)/g)].map((m) => m[1]));
  assert.deepEqual([...tables].sort(), ["scan_coins", "scan_cursors", "scan_holders", "scan_wallets", "wallet_labels"]);
  assert.ok(!/@solana|@bop\/sdk|Connection|rpc|fetch\(/i.test(code), "no chain read and no fetch");
  assert.equal((code.match(/"use cache";/g) ?? []).length, 2);
  // one snapshot per view: every statement goes through the read-only transaction, none straight to the pool
  assert.match(code, /await q\("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"\);/);
  assert.equal((code.match(/await snapshot\(/g) ?? []).length, 2);
  assert.ok(!/\bquery\b/.test(code) && !/Promise\.all/.test(code), "a statement outside the snapshot");
  assert.match(code, /export const SCAN_TAG = "scan";/);
  assert.match(readFileSync("components/scan/actions.ts", "utf8"), /updateTag\("scan"\)/);
  assert.ok(!/removed_at IS NOT NULL/.test(code) && (code.match(/removed_at IS NULL/g) ?? []).length === 3, "a removed label is never read");
  assert.equal((code.match(/FROM\s+wallet_labels l/g) ?? []).length, 2);
  assert.ok((code.match(/l\.kind = 'kol' AND l\.removed_at IS NULL/g) ?? []).length === 2 && /WHERE kind = 'kol' AND removed_at IS NULL/.test(code), "every label read is of live labels of kind kol");
  // the labelled holders come out of the snapshot's own row, and their labels are read in the same snapshot
  assert.match(code, /SELECT slot::text AS slot, taken_at, supply::text AS supply, holders, top, labelled FROM scan_holders WHERE mint = \$1/);
  assert.match(code, /l\.address = ANY\(\$1::text\[\]\)/);
  const pulse = readFileSync("components/scan/ScanPulse.tsx", "utf8");
  assert.match(pulse, /document\.hidden/);
  assert.ok(!/WebSocket|EventSource/.test(pulse.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n")));
});

test("the seed script is for this machine only: any other database is refused before a connection is made", () => {
  const script = "scripts/seed-scan-demo.mjs";
  assert.ok(existsSync(script));
  for (const url of ["", "postgres://bop@db.example.com:5432/postgres", "postgres://bop@10.0.0.5/postgres", "postgres://bop@localhost.example.com/postgres", "not a url"]) {
    const run = spawnSync(process.execPath, [script], { env: { ...process.env, DATABASE_URL: url }, encoding: "utf8", timeout: 20_000 });
    assert.equal(run.status, 1, url);
    assert.match(run.stderr, /refused/);
  }
  const code = readFileSync(script, "utf8");
  assert.match(code, /LOCAL CHECKS ONLY/);
  assert.match(code, /sample coin/);
  // the network it writes on its cursor is a name of the scanner's, localnet unless asked; nothing in it is a real label or a real name
  assert.match(code, /const CLUSTERS = \["mainnet-beta", "devnet", "testnet", "localnet"\];/);
  assert.match(code, /SEED_SCAN_CLUSTER \?\? "localnet"/);
  assert.ok(!/helius/i.test(code), "the seed names no provider");
  for (const cluster of ["mainnet", "Devnet", "x"]) {
    const run = spawnSync(process.execPath, [script], { env: { ...process.env, DATABASE_URL: "postgres://bop@127.0.0.1:1/postgres", SEED_SCAN_CLUSTER: cluster }, encoding: "utf8", timeout: 20_000 });
    assert.equal(run.status, 1, cluster);
    assert.match(run.stderr, /refused\. SEED_SCAN_CLUSTER/);
  }
});

test("every scanner table sits in the box that scrolls sideways and says so, and a closed route dialog never leaves focus on the body", () => {
  // A table on a phone is wider than the dialog. The box around it scrolls, so the page never does, and it prints
  // one line while its table really is wider (ScrollBox measures that), so a column out of sight is never a secret.
  // the coin view writes no table of its own: each of its tables is ScanParts' Table, which folds after the first rows
  assert.ok(!/<table\b|<ScrollBox/.test(readFileSync("components/scan/ScanCoin.tsx", "utf8")));
  for (const file of ["components/scan/ScanList.tsx", "components/scan/ScanParts.tsx"]) {
    const code = readFileSync(file, "utf8");
    const tables = code.match(/<table\b/g)?.length ?? 0;
    assert.ok(tables > 0, file);
    assert.equal(code.match(/<ScrollBox label=\{[^}]+\} hint=\{SCAN\.wide\}>/g)?.length ?? 0, tables, file);
    assert.ok(!/role="region"/.test(code), `${file}: a table's box is ScrollBox, not a hand-made one`);
  }
  const box = readFileSync("components/scan/ScrollBox.tsx", "utf8");
  // a region with a name and a Tab stop only while the table is wider than the box (or not measured yet): a table that fits is announced once
  assert.match(box, /const scrolls = wide !== false;/);
  assert.match(box, /role=\{scrolls \? "region" : undefined\} aria-label=\{scrolls \? label : undefined\} tabIndex=\{scrolls \? 0 : undefined\}/);
  assert.match(box, /scrollWidth > el\.clientWidth/);
  assert.ok(ALL.includes(SCAN.wide));
  // The hidden label of a link inside a table is absolutely placed: the box must hold it, or it widens the dialog.
  assert.match(readFileSync("components/scan/scan.module.css", "utf8"), /\.box \{ position: relative;/);
  // The same for a hidden label anywhere else in a view: it must not lie below the dialog's own box.
  assert.match(readFileSync("components/scan/scan.module.css", "utf8"), /\.view \{ position: relative;/);
  // Coin view, back to the list, close: the link that opened the list is gone by then, so the panel's title takes focus.
  const route = readFileSync("components/ui/RouteDialog.tsx", "utf8");
  const back = route.indexOf("router.back()");
  assert.ok(back > 0 && route.indexOf("if (document.activeElement === document.body) go(current);", back) > back);
  assert.ok(!/else \{\s*router\.push/.test(route), "the focus rule covers both ways a route dialog closes");
});

// ---- found in review, 2026-12-08 --------------------------------------------------------------------------------------
// Letters that draw like a Latin letter, kept here as code points so this file holds no look-alike text: the test's
// own table, not the one lib/scan.ts folds by.
const CYRILLIC: Record<string, number> = { a: 0x430, c: 0x441, e: 0x435, i: 0x456, j: 0x458, k: 0x43a, o: 0x43e, p: 0x440, s: 0x455, x: 0x445, y: 0x443, d: 0x501, t: 0x442, r: 0x433, n: 0x43f, g: 0x261, h: 0x4bb };
const GREEK: Record<string, number> = { a: 0x3b1, o: 0x3bf, p: 0x3c1, i: 0x3b9, k: 0x3ba, t: 0x3c4, n: 0x3b7, e: 0x3b5, y: 0x3b3 };
const ACCENTS = [0x301, 0x300, 0x308, 0x302, 0x303, 0x323];
const STROKED: Record<string, number> = { o: 0xf8, d: 0x111, t: 0x167, i: 0x131, a: 0x251, g: 0x261, r: 0x280, n: 0x274 };

test("a look-alike letter or an accent does not get a word of the house list printed", () => {
  assert.ok(WORDS);
  let tried = 0;
  for (const stem of WORDS.stems) {
    for (let at = 0; at < stem.length; at += 1) {
      const swap = (text: string) => `${stem.slice(0, at)}${text}${stem.slice(at + 1)}`;
      const variants: string[] = [];
      for (const table of [CYRILLIC, GREEK, STROKED]) if (table[stem[at]]) variants.push(swap(String.fromCodePoint(table[stem[at]])));
      // an accent on the letter: as a combining mark, and as the one precomposed letter where there is one
      for (const mark of ACCENTS) variants.push(swap(`${stem[at]}${String.fromCodePoint(mark)}`), swap(`${stem[at]}${String.fromCodePoint(mark)}`.normalize("NFC")));
      for (const variant of variants) {
        tried += 1;
        const where = `${stem} with letter ${at + 1} as ${[...variant].map((ch) => ch.codePointAt(0)!.toString(16)).join(" ")}`;
        assert.equal(shownName(variant, WORDS), null, where);
        assert.equal(shownName(`sample ${variant} coin`, WORDS), null, where);
        assert.equal(shownSymbol(variant.toUpperCase(), WORDS), null, where);
      }
    }
    // every letter swapped at once (no Latin letter left to call it mixed): the fold itself must read it
    const all = [...stem].map((ch) => (CYRILLIC[ch] ? String.fromCodePoint(CYRILLIC[ch]) : ch)).join("");
    if (![...all].some((ch) => /[a-z]/.test(ch))) assert.equal(hasHouseWord(all, WORDS), true, `${stem}, every letter Cyrillic`);
    assert.equal(hasHouseWord([...stem].map((ch) => `${ch}${String.fromCodePoint(0x301)}`).join(""), WORDS), true, `${stem}, every letter accented`);
  }
  assert.ok(tried > 500, `tried ${tried} variants`);
  assert.equal(foldLookalikes(String.fromCodePoint(0x441, 0x43e, 0x456, 0x43f)), "coin");
  assert.equal(foldLookalikes("cafe\u0301 \u00e9"), "cafe e");
});

test("a name written like a disguise, or holding a link or a site's address, is not printed; ordinary names are", () => {
  assert.ok(WORDS);
  const cyr = (text: string) => [...text].map((ch) => (CYRILLIC[ch] ? String.fromCodePoint(CYRILLIC[ch]) : ch)).join("");
  // Latin mixed with another alphabet, and Latin letters that are not one of the 26 once accents are off
  for (const odd of [`s${cyr("a")}mple`, `sampl${String.fromCodePoint(GREEK.e)}`, `c${String.fromCodePoint(0xf8)}in`, `co${String.fromCodePoint(0x131)}n`, `${String.fromCodePoint(0x280)}ock`]) {
    assert.equal(looksDisguised(odd), true, odd);
    assert.equal(shownName(odd, WORDS), null, odd);
  }
  // ordinary: accents that come off, one alphabet alone, Han or kana beside Latin, digits, signs, emoji
  const kana = String.fromCodePoint(0x30b3, 0x30a4, 0x30f3);
  const whole = String.fromCodePoint(0x43c, 0x43e, 0x43d, 0x435, 0x442, 0x430);
  for (const fine of ["caf\u00e9 coin", "pi\u00f1a", "\u00fcber brick", whole, `${kana} coin`, `${String.fromCodePoint(0x5e01)} coin 2`, "brick \u{1f9f1}", "A+ & co (v2)", "100% brick"]) {
    assert.equal(looksDisguised(fine), false, fine);
    assert.equal(shownName(fine, WORDS), fine, fine);
  }
  for (const link of ["visit https://example.com now", "www.example.com", "example.com", "brick pump.fun coin", "Brick.Fun", "see EXAMPLE.IO/x"]) {
    assert.equal(holdsLink(link), true, link);
    assert.equal(shownName(link, WORDS), null, link);
  }
  for (const fine of ["v2.0 brick", "brick. by. brick", "no.1", "a.b"]) assert.equal(holdsLink(fine), false, fine);
});

test("a long dash in a stranger's name or a label is printed as a hyphen", () => {
  assert.ok(WORDS);
  for (const dash of [0x2012, 0x2013, 0x2014, 0x2015, 0x2212, 0x2e3a, 0x2e3b, 0xfe58]) {
    const name = `sample${String.fromCodePoint(dash)}coin`;
    assert.equal(shownName(name, WORDS), "sample-coin", dash.toString(16));
    assert.equal(shownSymbol(`A${String.fromCodePoint(dash)}B`, WORDS), "A-B", dash.toString(16));
    assert.equal(plainText(`sample ${String.fromCodePoint(dash)} label`, 40), "sample - label", dash.toString(16));
  }
});

test("a stranger's name is never the site's heading, first sentence or page title, and the deck builds no sentence around it", () => {
  const loud = "safe to buy, official";
  // the heading and the title are made of the site's words and the shortened mint, whatever the coin is called
  assert.equal(coinHeading(MINT), "Coin 2Dag…pnhW");
  assert.equal(coinPageTitle(MINT), "Coin 2Dag…pnhW, scanner facts");
  assert.ok(!coinHeading(MINT).includes(loud) && !coinPageTitle(MINT).includes(loud));
  const view = readFileSync("components/scan/ScanCoin.tsx", "utf8");
  assert.match(view, /title=\{coinHeading\(coin\.mint\)\}\n\s+lede=\{<LedeWithStatus lede=\{SCAN\.coinLede\}><Status scan=\{read\.facts\.network\} view="coin" \/><\/LedeWithStatus>\}/);
  assert.ok(!/coinLabel|coin\.name|coin\.symbol/.test(view), "the coin view prints the name and ticker only as rows of the facts");
  const page = readFileSync("app/(site)/scan/[mint]/page.tsx", "utf8");
  assert.match(page, /title: coinPageTitle\(read\.facts\.coin\.mint\)/);
  // the two texts reach the page only as the value of a labelled row, and the list's column says whose words they are
  const rows = coinFactRows(coin({ name: loud, symbol: "SAFE" }));
  assert.deepEqual(rows.filter((r) => r.value === loud || r.value === "SAFE").map((r) => r.label), ["Name its creator gave it", "Ticker its creator gave it"]);
  assert.equal(SCAN.colCoin, "Coin: its creator's name, or its mint");
  // no template of the deck takes a name or a ticker
  const deck = readFileSync("lib/copy/scan.ts", "utf8");
  assert.ok(!/\((?:name|symbol|ticker|label): string\)/.test(deck) && !("coinLedeTicker" in SCAN));
});

test("the list claims only what it prints, and a cap is worded as a cap", () => {
  assert.ok(!/printed with the rule/.test(SCAN.listLede), "the list prints no rule and does not say it does");
  assert.match(SCAN.listLede, /each coin's latest snapshot, read at the slot under the figure/);
  assert.match(SCAN.listLede, /counted since creation/);
  for (const line of [SCAN.holdersCaption, SCAN.buyersCaption]) assert.ok(/^Up to 100 /.test(line) && !/\bThe 100\b/i.test(line), line);
  assert.ok(/up to 100 of them/.test(SECTIONS.buyers.rule) && !/the 100 wallets/i.test(SECTIONS.buyers.rule));
  // the list's foot names the trades' read point, as the coin view does: it is not the slot of any holders figure
  assert.match(readFileSync("components/scan/ScanList.tsx", "utf8"), /\{readAtLine\(list\.readAt\)\} \{SCAN\.startNote\}/);
  assert.match(readAtLine(READ), /^Trades read up to slot /);
});

test("coins bought and sold under Bundled buys and Snipers are said to be totals since creation", () => {
  const view = readFileSync("components/scan/ScanCoin.tsx", "utf8");
  const section = (name: string) => view.slice(view.indexOf(`data-section="${name}"`), view.indexOf("</section>", view.indexOf(`data-section="${name}"`)));
  for (const name of ["bundled", "snipers"]) {
    const code = section(name);
    assert.ok(!/SCAN\.colBought\b|SCAN\.colSold\b/.test(code), `${name}: a bare "Coins bought" column`);
    assert.match(code, /SCAN\.colBoughtSince/);
    assert.match(code, /\{SCAN\.sinceNote\}/);
  }
  assert.deepEqual([SCAN.colBoughtSince, SCAN.colSoldSince], ["Coins bought since creation", "Coins sold since creation"]);
  assert.match(SCAN.sinceNote, /totals since creation\. The size of a first buy is not measured\./);
  for (const caption of [SCAN.bundledCaption, SCAN.snipersCaption]) assert.match(caption, /coins bought since creation$/);
});

test("where the read stands: the furthest slot of all sources, with the span no source read said beside it", () => {
  const at = "2027-01-05T14:02:33.000Z";
  assert.equal(standOf([]), null);
  assert.deepEqual(standOf([{ slot: "500004600", startSlot: "500000000", at }]), { slot: "500004600", at, unread: null });
  // one source stopped at 1,000; a second started at 9,000 and reached 9,500: slots 1,001 to 9,000 were read by neither
  const later = "2027-01-06T09:00:00.000Z";
  const gap = standOf([{ slot: "9500", startSlot: "9000", at: later }, { slot: "1000", startSlot: "10", at }]);
  assert.deepEqual(gap, { slot: "9500", at: later, unread: { from: "1001", to: "9000" } });
  assert.equal(readAtLine(gap), "Trades read up to slot 9,500, 2027-01-06 09:00 UTC. Not every slot from 1,001 to 9,000 was read: a coin created in an unread slot is not listed, and a trade made in one is in no figure.");
  // sources that overlap or touch leave no hole; a slot past 2^53 is still compared exactly
  assert.equal(standOf([{ slot: "1000", startSlot: "10", at }, { slot: "9500", startSlot: "1000", at: later }])?.unread, null);
  // three sources and two holes: one span from the first hole to the last, and the sentence does not claim all of it was unread
  assert.deepEqual(standOf([{ slot: "1000", startSlot: "0", at }, { slot: "3000", startSlot: "2000", at }, { slot: "9000", startSlot: "5000", at: later }])?.unread, { from: "1001", to: "5000" });
  assert.match(SCAN.unread("1,001", "5,000"), /^Not every slot from 1,001 to 5,000 was read/);
  assert.equal(standOf([{ slot: "1000", startSlot: "10", at }, { slot: "9500", startSlot: "400", at: later }])?.unread, null);
  assert.deepEqual(standOf([{ slot: "9007199254740993", startSlot: "1", at }, { slot: "9007199254740999", startSlot: "9007199254740994", at: later }])?.unread, { from: "9007199254740994", to: "9007199254740994" });
  // a cursor that does not read gives no read point at all, and neither does a span that does not read
  for (const bad of [{ slot: "x", startSlot: "1", at }, { slot: "5", startSlot: "9", at }, { slot: "5", startSlot: "1", at: "never" }]) assert.equal(standOf([{ slot: "9", startSlot: "1", at }, bad]), null);
  noFigure(readAtLine({ slot: "9500", at: later, unread: { from: "x", to: "9000" } }));
  assert.match(readFileSync("lib/scan-read.ts", "utf8"), /k\.start_slot::text AS start_slot, k\.updated_at, k\.cluster FROM scan_cursors k ORDER BY k\.start_slot, k\.source/);
});

test("a page turned back to the newest end that came back short is shown as its pinned page at once", () => {
  const one = [listCoin({ mint: A, createdSlot: "900" })];
  const list = (over: Partial<ScanList> = {}): ScanList => ({ state: "ok", rows: one, newer: null, older: { slot: "900", mint: A }, readAt: READ, network: "localnet", ...over });
  const back = { filter: "curve", dir: "before", cursor: { slot: "800", mint: B } } as const;
  // one coin created above a full page: "newer coins" would show a page of one row, and the pin would fill it a moment later
  assert.deepEqual(shortTop(list(), back), { filter: "curve", dir: "from", cursor: { slot: "900", mint: A } });
  // a full page, a page with more above it, any other kind of page, no rows and a failed read are left as they are
  assert.equal(shortTop(list(), back, 1), null);
  assert.equal(shortTop(list({ newer: { slot: "900", mint: A } }), back), null);
  assert.equal(shortTop(list(), { filter: "curve", dir: "first" }), null);
  assert.equal(shortTop(list(), { filter: "curve", dir: "after", cursor: { slot: "950", mint: C } }), null);
  assert.equal(shortTop(list({ rows: [] }), back), null);
  assert.equal(shortTop(list({ state: "down" }), back), null);
  const body = readFileSync("components/scan/ScanList.tsx", "utf8");
  assert.match(body, /const top = shortTop\(list, page\);/);
  assert.match(body, /const pin = top \?\? pinOf\(list, page\);/);
});

test("an open list stays on its rows: it is pinned to the coin it started at, and newer coins are a link", () => {
  const rows = [listCoin({ mint: A, createdSlot: "900" }), listCoin({ mint: B, createdSlot: "800" })];
  const list = (over: Partial<ScanList> = {}): ScanList => ({ state: "ok", rows, newer: null, older: null, readAt: READ, network: "localnet", ...over });
  const pinned = { filter: "curve", dir: "from", cursor: { slot: "900", mint: A } } as const;
  // the newest page, and a page reached by "newer coins" that has nothing newer, can grow at the top: both are pinned
  assert.deepEqual(pinOf(list(), { filter: "curve", dir: "first" }), pinned);
  assert.deepEqual(pinOf(list(), { filter: "curve", dir: "before", cursor: { slot: "700", mint: C } }), pinned);
  // pages that cannot grow, an empty list and a failed read are left as they are
  assert.equal(pinOf(list({ newer: { slot: "900", mint: A } }), { filter: "all", dir: "before", cursor: { slot: "700", mint: C } }), null);
  assert.equal(pinOf(list(), { filter: "all", dir: "after", cursor: { slot: "950", mint: C } }), null);
  assert.equal(pinOf(list(), pinned), null);
  assert.equal(pinOf(list({ rows: [] }), { filter: "all", dir: "first" }), null);
  assert.equal(pinOf(list({ state: "down" }), { filter: "all", dir: "first" }), null);
  // a pinned page: its rows, an older link when there are more, and a newer link only when a coin was created above it
  const all = Array.from({ length: 9 }, (_, i) => ({ createdSlot: String(900 - i), mint: `M${i}` }));
  const quiet = pageOf(all.slice(0, 7), "from", 6, false);
  assert.deepEqual([quiet.rows, quiet.newer, quiet.older], [all.slice(0, 6), null, { slot: "895", mint: "M5" }]);
  assert.deepEqual(pageOf(all.slice(0, 7), "from", 6, true).newer, { slot: "900", mint: "M0" });
  assert.deepEqual(pageOf(all.slice(0, 3), "from", 6, true).older, null);
  // the view goes to the pin before it asks for anything, so no fresh read of the newest page ever lands under the pointer
  const pulse = readFileSync("components/scan/ScanPulse.tsx", "utf8");
  const ask = pulse.slice(pulse.indexOf("const ask ="));
  assert.ok(ask.indexOf("router.replace(pin, { scroll: false })") > 0 && ask.indexOf("router.replace(pin, { scroll: false })") < ask.indexOf("freshenScan()"));
  assert.match(ask, /if \(pin\) \{[\s\S]*?return;\n      \}\n      const now/);
  assert.match(readFileSync("components/scan/ScanList.tsx", "utf8"), /<ScanPulse pin=\{pin \? listPath\(pin\) : undefined\} \/>/);
  assert.match(readFileSync("lib/scan-read.ts", "utf8"), /page\.dir === "from" \? await q<ListRow>\(`\$\{LIST_SELECT\} WHERE \$\{where\} AND \$\{FROM_KEY\} \$\{NEWEST_FIRST\} LIMIT \$1`/);
});

test("the pager keeps its three links in place, a page turn is announced, and focus comes back to the coin that was opened", () => {
  const view = readFileSync("components/scan/ScanList.tsx", "utf8");
  const pager = view.slice(view.indexOf("<nav className={c.pager}"), view.indexOf("</nav>", view.indexOf("<nav className={c.pager}")));
  // three links, none of them inside a condition: a link with nowhere to go is marked, not removed
  assert.equal((pager.match(/<TurnLink /g) ?? []).length, 3);
  assert.equal((pager.match(/ off=\{/g) ?? []).length, 3);
  assert.ok(!/\? <TurnLink|: null\}/.test(pager), "a pager link is rendered conditionally");
  const links = readFileSync("components/scan/ScanLinks.tsx", "utf8");
  assert.match(links, /aria-disabled=\{off \? "true" : undefined\}/);
  assert.match(links, /onClick=\{off \? \(event: MouseEvent<HTMLAnchorElement>\) => event\.preventDefault\(\) : undefined\}/);
  // the turn is said: a status line that is always there, holding the times of the first and last coin listed
  assert.match(view, /<p className="sr-only" role="status">\{pageStatus\(list\)\}<\/p>/);
  const list: ScanList = { state: "ok", rows: [listCoin(), listCoin({ mint: A, createdAt: "2027-01-05T13:10:00.000Z" })], newer: null, older: null, readAt: READ, network: "localnet" };
  assert.equal(pageStatus(list), "Listing coins created from 2027-01-05 13:10 to 2027-01-05 13:58 UTC.");
  assert.equal(pageStatus({ ...list, rows: [] }), null);
  assert.equal(pageStatus({ ...list, state: "down" }), null);
  // the coin that was opened is noted, and the list gives its row focus once when it shows again
  assert.match(links, /sessionStorage\.setItem\(OPENED, href\)/);
  assert.match(links, /sessionStorage\.removeItem\(OPENED\)/);
  assert.match(links, /link\.focus\(\)/);
  assert.match(view, /<ReturnFocus \/>/);
});

test("the coin view: an error state keeps asking, long lists fold, and the holders row is headed by its wallet", () => {
  const view = readFileSync("components/scan/ScanCoin.tsx", "utf8");
  // the pulse is in the error dialog and in the view, so a read that failed once heals without a reload
  assert.equal((view.match(/<ScanPulse \/>/g) ?? []).length, 2);
  assert.ok(view.indexOf("<ScanPulse />") < view.indexOf("const { coin } = read.facts;"), "the missing and down states refresh too");
  // groups, the wallets of each group and the label rows all show a first few and fold the rest
  assert.equal((view.match(/<Fold\b/g) ?? []).length, 2);
  assert.ok(!/g\.wallets\.map\(\(w\) => <li/.test(view) && !/kols\.rows\.map\(\(r\) => \(\s*<tr/.test(view));
  assert.match(view, /caption=\{SCAN\.kolCaption\}/);
  assert.match(view, /caption=\{SCAN\.heldCaption\}[\s\S]*?head=\{1\}/);
  // under the heading: the snapshot's line first, as the holders section has it, and the trades' read point under the second fact
  assert.match(view, /<p className=\{`\$\{c\.faint\} nums`\}>\{kols\.held\.line\}<\/p>/);
  assert.match(view, /<h4 className=\{c\.sub\}>\{kols\.bought\.title\}<\/h4>\s*<p className=\{c\.rule\}>\{kols\.bought\.rule\}<\/p>\s*<p className=\{`\$\{c\.faint\} nums`\}>\{kols\.bought\.read\}<\/p>/);
  const parts = readFileSync("components/scan/ScanParts.tsx", "utf8");
  assert.match(parts, /data-more=\{i >= FIRST_ROWS \? "" : undefined\}>\{item\.node\}<\/li>/);
  assert.match(parts, /\{items\.length > FIRST_ROWS \? <More count=\{items\.length\} \/> : null\}/);
  // each fold answers to its own checkbox only, so the wallets of a group can fold inside the list of groups
  assert.match(readFileSync("components/scan/scan.module.css", "utf8"), /\.fold:not\(:has\(> \.moreLabel > \.moreInput:checked\)\) > ul > \[data-more\] \{ display: none; \}/);
  // the holders table's first column is a place in the list: its row header is the wallet
  assert.match(parts, /j === head \? <th key=\{j\} scope="row"/);
  assert.match(view, /caption=\{SCAN\.holdersCaption\}[\s\S]*?head=\{1\}/);
});

test("home carries the scanner's address and two words only: not its deck, not its section builders", () => {
  const link = readFileSync("lib/scan-link.ts", "utf8");
  assert.ok(!/^\s*import\b|require\(/m.test(link), "lib/scan-link.ts imports nothing");
  const grid = readFileSync("components/coin-showcase/CoinGrid.tsx", "utf8");
  assert.match(grid, /import \{ scanHomeLink \} from "@\/lib\/scan-link";/);
  assert.ok(!/from "@\/lib\/scan"|from "@\/lib\/copy\/scan"|from "@\/lib\/scan-read"/.test(grid));
  assert.deepEqual([SCAN_PATH, SCAN_HOME_LABEL, SCAN.homeLink], ["/scan", "coin scanner", "coin scanner"]);
  // a stranger's long name wraps in its own cell, and the unused rule is gone
  const css = readFileSync("components/scan/scan.module.css", "utf8");
  assert.match(css, /\.table tbody \.name \{[^}]*white-space: normal; overflow-wrap: anywhere;/);
  // the ticker has a line of its own under the name in every row, inside the row's height; long headings keep to two lines on a phone
  assert.match(css, /\.table tbody \.coin \{ padding-block: 0; \}/);
  assert.match(css, /\.ticker \{ display: block;/);
  assert.match(css, /\.table thead \.long \{ min-width: 6\.5rem; \}/);
  assert.ok(!/\.clock\b/.test(css));
});
