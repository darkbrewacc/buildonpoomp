// The safety score's facts statement (lib/scan-read.ts, FACTS_SQL, spec S3.4), the market cap and the price reads, and
// the picture route's whole path, on a throwaway PostgreSQL: a database of its own, migrated through every migration
// and seeded twice by scripts/seed-scan-demo.mjs. The statement's answer is checked against a reference built here from
// plain reads of the same tables, coin by coin, and against the seed's planned scores. Skipped without
// TEST_DATABASE_URL: run it with `PGPORT_TEST=<free port> bash scripts/with-test-db.sh npm --prefix apps/web test`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { transformSync } from "esbuild";
import pg from "pg";
import { PublicKey } from "@solana/web3.js";
import { factsParams, scoreRead, type ScanScoreFacts, type Scoring, type ScoreRead } from "../lib/scan";

const ADMIN = process.env.TEST_DATABASE_URL;
const skip = ADMIN ? false : "TEST_DATABASE_URL is not set (scripts/with-test-db.sh sets it)";
const NAME = `scan_facts_${process.pid}`;
const URL_OF = (admin: string) => {
  const u = new URL(admin);
  u.pathname = `/${NAME}`;
  return u.toString();
};

type Row = Record<string, unknown>;
type Sql = { CAP_SQL: string; CAP_JOIN: string; PRICE_SQL: string; FACTS_SQL: string; factsOf: (r: Row) => ScanScoreFacts };
/** The statements as lib/scan-read.ts has them (that module is server-only and cached by Next, so its text is taken here). */
function statements(): Sql {
  const src = readFileSync("lib/scan-read.ts", "utf8");
  const start = src.indexOf("const CAP_SQL = ");
  const marker = "otherCoins: r.other_coins === null ? null : Number(r.other_coins),\n});";
  const end = src.indexOf(marker, start);
  assert.ok(start > 0 && end > start, "the statements are where this test looks for them");
  const js = transformSync(src.slice(start, end + marker.length), { loader: "ts" }).code;
  return new Function(`${js}\nreturn { CAP_SQL, CAP_JOIN, PRICE_SQL, FACTS_SQL, factsOf };`)() as Sql;
}

let sdk: typeof import("@bop/sdk");
let scoring: Scoring;
let sql: Sql;
let db: pg.Client;
before(async () => {
  if (skip) return;
  sdk = await import("@bop/sdk");
  const program = new PublicKey((sdk.BOP_VAULT_IDL_JSON as { address: string }).address);
  scoring = {
    safetyScore: sdk.safetyScore, checks: sdk.SAFETY_CHECKS, earlySlots: sdk.SAFETY_EARLY_SLOTS, mayhemAgent: sdk.MAYHEM_AGENT,
    launchedHere: (creator, mint) => sdk.inboxPda(program, new PublicKey(mint)).toBase58() === creator,
  };
  sql = statements();
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  const env = { ...process.env, DATABASE_URL: URL_OF(ADMIN as string) };
  const migrate = spawnSync(process.execPath, [path.resolve("../../packages/db/migrate.ts")], { env, encoding: "utf8" });
  assert.equal(migrate.status, 0, migrate.stderr);
  for (const run of [1, 2]) {
    const seed = spawnSync(process.execPath, ["scripts/seed-scan-demo.mjs"], { env, encoding: "utf8" });
    assert.equal(seed.status, 0, `seed run ${run}: ${seed.stderr}`);
  }
  db = new pg.Client({ connectionString: URL_OF(ADMIN as string) });
  await db.connect();
});
after(async () => {
  if (skip) return;
  await db?.end();
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.end();
});

// ---- a reference from plain reads (spec S3.3 and S3.4 in words) -------------------------------------------------------
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const AMOUNT = /^[0-9]{1,30}$/;
type Entry = { wallet: unknown; amount: unknown };
const reads = (e: Entry | null): e is { wallet: string; amount: string } =>
  !!e && typeof e === "object" && typeof e.wallet === "string" && ADDRESS.test(e.wallet) && typeof e.amount === "string" && AMOUNT.test(e.amount) && BigInt(e.amount) > BigInt(0);
/** The first reading entry of each address, in list order; and how many entries do not read. */
function listOf(value: unknown): { firsts: [string, string][]; bad: number } {
  const list = Array.isArray(value) ? (value as (Entry | null)[]) : [];
  const seen = new Set<string>();
  const firsts: [string, string][] = [];
  let bad = 0;
  for (const e of list) {
    if (!reads(e)) { bad += 1; continue; }
    if (seen.has(e.wallet)) continue;
    seen.add(e.wallet);
    firsts.push([e.wallet, e.amount]);
  }
  return { firsts, bad };
}
async function reference(q: pg.Client, mint: string): Promise<ScoreRead> {
  const [c] = (await q.query("SELECT * FROM scan_coins WHERE mint = $1", [mint])).rows;
  const [h] = (await q.query("SELECT slot::text AS slot, supply::text AS supply, top, early, early_capped FROM scan_holders WHERE mint = $1", [mint])).rows;
  const early = listOf(h?.early);
  const top = listOf(h?.top);
  const heldOf = (wallet: string | null) => {
    if (wallet === null) return "0";
    return early.firsts.find(([w]) => w === wallet)?.[1] ?? top.firsts.find(([w]) => w === wallet)?.[1] ?? "0";
  };
  const sender: string | null = c.creator_sender;
  const others = early.firsts.filter(([w]) => w !== c.creator && w !== sender && w !== sdk.MAYHEM_AGENT).reduce((s, [, a]) => s + BigInt(a), BigInt(0));
  const wallets = (await q.query(
    `SELECT wallet, first_buy_offset::int AS o, first_buy_signature AS s, first_buy_tx_index AS t, first_buy_fee_payer AS p, first_buy_amount::text AS a FROM scan_wallets
      WHERE mint = $1 AND first_buy_offset >= 0 AND first_buy_offset < $2`, [mint, sdk.SAFETY_EARLY_SLOTS])).rows
    .filter((w) => w.wallet !== c.creator && w.wallet !== sender)
    .sort((x, y) => x.o - y.o || (x.wallet < y.wallet ? -1 : x.wallet > y.wallet ? 1 : 0));
  const same = sender !== null
    ? (await q.query("SELECT count(*)::int AS n FROM scan_coins WHERE creator_sender = $1 AND mint <> $2", [sender, mint])).rows[0].n
    : (await q.query("SELECT count(*)::int AS n FROM scan_coins WHERE creator = $1 AND mint <> $2", [c.creator, mint])).rows[0].n;
  const facts: ScanScoreFacts = {
    mint, creator: c.creator, sender, createdSignature: c.created_signature, createdTxIndex: c.created_tx_index,
    snapshot: h !== undefined, earlyNull: h !== undefined && h.early === null, earlyCapped: h?.early_capped === true, bad: early.bad + top.bad,
    snapshotSlot: h?.slot ?? null, supply: h?.supply ?? null, creatorHeld: heldOf(c.creator), senderHeld: heldOf(sender), earlyOthersHeld: String(others),
    otherTop: top.firsts, otherCoins: Math.min(same, sdk.SAFETY_CHECKS.otherCoins.countedUpTo),
    earlyBuys: wallets.map((w) => [w.wallet, w.o, w.s, w.t, w.p, w.a, heldOf(w.wallet)]),
  };
  return scoreRead(facts, scoring);
}
const viaSql = async (q: pg.Client, mints: string[]) => {
  const rows = (await q.query(sql.FACTS_SQL, factsParams(mints, scoring))).rows as Row[];
  return new Map(rows.map((r) => [r.mint as string, scoreRead(sql.factsOf(r), scoring)]));
};
const summary = (r: ScoreRead | undefined) => (r === undefined ? "missing" : r.state === "unscored" ? `unscored ${r.why}` : `${r.result.score}${r.result.low ? " low" : ""}`);

// ---- the seed ---------------------------------------------------------------------------------------------------------
const PLANNED: Record<string, string> = {
  "sample clean coin": "100", "sample creator holds": "85", "sample early hold": "85", "sample other holders": "85", "sample in creation": "85", "sample right behind": "85",
  "sample shared buy": "85", "sample one payer": "95", "sample other coins": "95", "sample launched here": "100", "sample low creator": "15 low", "sample low in creation": "45 low",
  "sample low large holder": "45 low", "sample coin 1": "80", "sample coin 6": "100", "sample coin 8": "unscored partial", "sample partial coin": "unscored partial",
};
test("on the seed, one statement for every coin gives the reference's score for each, and the scores the seed plans", { skip }, async () => {
  const coins = (await db.query("SELECT mint, name FROM scan_coins ORDER BY created_slot DESC, mint")).rows as { mint: string; name: string }[];
  assert.equal(coins.length, 39);
  const got = await viaSql(db, coins.map((c) => c.mint));
  assert.equal(got.size, coins.length);
  for (const c of coins) {
    const want = await reference(db, c.mint);
    assert.deepEqual(got.get(c.mint), want, `coin ${c.mint}`);
    const planned = PLANNED[c.name];
    assert.equal(summary(got.get(c.mint)), planned ?? "unscored snapshot", `coin ${c.mint}`);
  }
  // each scored coin of the seed fires the check it is named for
  const top = (name: string) => {
    const r = got.get(coins.find((c) => c.name === name)!.mint);
    return r?.state === "scored" ? r.result.checks.filter((k) => k.points > 0).map((k) => k.id).join(",") : "";
  };
  assert.equal(top("sample creator holds"), "creatorHolds");
  assert.equal(top("sample early hold"), "earlyHold");
  assert.equal(top("sample other holders"), "otherHolders");
  assert.equal(top("sample in creation"), "creatorTx");
  assert.equal(top("sample right behind"), "rightBehind");
  assert.equal(top("sample shared buy"), "sharedTx");
  assert.equal(top("sample one payer"), "onePayer");
  assert.equal(top("sample other coins"), "otherCoins");
  assert.equal(top("sample low creator"), "creatorHolds,earlyHold");
  // a mint the records do not hold gives no row
  assert.equal((await viaSql(db, ["11111111111111111111111111111111"])).size, 0);
});

/** Runs `work` in a transaction that is rolled back, so the seed stays as it is for the next test. */
async function inside<T>(work: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    return await work();
  } finally {
    await db.query("ROLLBACK");
  }
}
const mintOf = async (name: string) => ((await db.query("SELECT mint FROM scan_coins WHERE name = $1", [name])).rows[0] as { mint: string }).mint;

test("odd snapshots: a repeated holder counts once, an entry that does not read or a cut list gives no score, the Mayhem agent takes no points, other coins count to the cap", { skip }, async () => {
  const clean = await mintOf("sample clean coin");
  const check = async (label: string, want: string) => {
    const got = (await viaSql(db, [clean])).get(clean);
    assert.deepEqual(got, await reference(db, clean), label);
    assert.equal(summary(got), want, label);
    return got;
  };
  const pct = (n: number) => String(BigInt("10000000000000") * BigInt(n));
  await inside(async () => {
    // the largest holder listed again further down with more: the first entry counts
    await db.query("UPDATE scan_holders SET top = top || jsonb_build_array(jsonb_build_object('wallet', top -> 0 ->> 'wallet', 'amount', $2::text)) WHERE mint = $1", [clean, pct(60)]);
    await check("repeated holder", "100");
  });
  for (const [label, entry] of [
    ["zero amount", { wallet: sdk.MAYHEM_AGENT, amount: "0" }], ["amount not whole", { wallet: sdk.MAYHEM_AGENT, amount: "1.5" }], ["amount a number", { wallet: sdk.MAYHEM_AGENT, amount: 5 }],
    ["address too short", { wallet: "abc", amount: "5" }], ["address with 0", { wallet: `0${sdk.MAYHEM_AGENT.slice(1)}`, amount: "5" }], ["no address", { amount: "5" }],
  ] as const) {
    await inside(async () => {
      await db.query("UPDATE scan_holders SET top = top || jsonb_build_array($2::jsonb) WHERE mint = $1", [clean, JSON.stringify(entry)]);
      await check(label, "unscored partial");
    });
  }
  await inside(async () => {
    await db.query("UPDATE scan_holders SET early_capped = true WHERE mint = $1", [clean]);
    await check("early list cut", "unscored partial");
  });
  await inside(async () => {
    await db.query("UPDATE scan_holders SET early = NULL WHERE mint = $1", [clean]);
    await check("early wallets not looked for", "unscored snapshot");
  });
  await inside(async () => {
    await db.query("DELETE FROM scan_holders WHERE mint = $1", [clean]);
    await check("no snapshot", "unscored snapshot");
  });
  // a list that is not a list cannot be stored (scan_holders checks both are arrays); the statement reads one as empty all the same
  await inside(async () => {
    // the Mayhem agent holding half the supply, early and among the largest: no check counts it
    const agent = JSON.stringify([{ wallet: sdk.MAYHEM_AGENT, amount: pct(50) }]);
    await db.query("UPDATE scan_holders SET early = early || $2::jsonb, top = $2::jsonb || top WHERE mint = $1", [clean, agent]);
    await check("Mayhem agent", "100");
  });
  await inside(async () => {
    // 25 other coins sent by the same wallet: counted to 21, which reads "more than 20"
    const [{ sender }] = (await db.query("SELECT creator_sender AS sender FROM scan_coins WHERE mint = $1", [clean])).rows;
    await db.query("UPDATE scan_coins SET creator_sender = $1 WHERE mint IN (SELECT mint FROM scan_coins WHERE mint <> $2 ORDER BY mint LIMIT 25)", [sender, clean]);
    const got = await check("25 other coins", "85");
    const k = got?.state === "scored" ? got.result.checks.find((x) => x.id === "otherCoins") : undefined;
    assert.deepEqual(k?.figure, { coins: 21, capped: true });
  });
  await inside(async () => {
    // the creation sent by the creator itself, and no sender stored at all: other coins are then the creator's
    await db.query("UPDATE scan_coins SET creator_sender = creator WHERE mint = $1", [clean]);
    await check("sender is the creator", "100");
    await db.query("UPDATE scan_coins SET creator_sender = NULL WHERE mint = $1", [clean]);
    await check("no sender", "100");
  });
  await inside(async () => {
    await db.query("UPDATE scan_coins SET created_tx_index = NULL WHERE mint = $1", [clean]);
    await check("no place in its block", "unscored partial");
  });
});

// ---- the market cap and the price -------------------------------------------------------------------------------------
test("the market cap: a curve's from its reserves, a completed coin's from its newest kept trade, else not measured", { skip }, async () => {
  const rows = (await db.query(`SELECT c.mint, c.name, c.complete_slot, c.pool, c.virtual_token_reserves::text AS vt, c.virtual_quote_reserves::text AS vq, ${sql.CAP_SQL} AS cap FROM scan_coins c ${sql.CAP_JOIN}`)).rows;
  assert.equal(rows.length, 39);
  let completed = 0;
  for (const r of rows) {
    if (r.complete_slot === null && r.pool === null) {
      const want = r.vt !== null && BigInt(r.vt) > BigInt(0) && r.vq !== null ? String((BigInt(r.vq) * BigInt("1000000000000000")) / BigInt(r.vt)) : null;
      assert.equal(r.cap, want, r.mint);
    } else {
      completed += 1;
      const [t] = (await db.query("SELECT market_cap_after::text AS cap FROM scan_trades WHERE mint = $1 ORDER BY slot DESC, tx_index DESC NULLS LAST, event_index DESC LIMIT 1", [r.mint])).rows;
      assert.equal(r.cap, t?.cap ?? null, r.mint);
    }
  }
  assert.ok(completed >= 2);
  assert.equal(rows.find((r) => r.name === "sample pool coin")?.cap, "412500000000");
  assert.equal(rows.find((r) => r.name === "sample coin 2")?.cap, null, "completed with no trade kept");
  // two trades in one newer slot: the later transaction in the block wins, whatever each event's place in its own
  // transaction (event_index counts from 0 inside each transaction)
  await inside(async () => {
    const copy = `INSERT INTO scan_trades SELECT (jsonb_populate_record(t, jsonb_build_object('signature', $2::text, 'slot', $3::bigint, 'tx_index', $4::int, 'event_index', $5::int, 'market_cap_after', $6::numeric))).*
      FROM scan_trades t WHERE t.mint = $1 ORDER BY t.slot DESC LIMIT 1`;
    const pool = rows.find((r) => r.name === "sample pool coin");
    const [{ top }] = (await db.query("SELECT max(slot)::bigint AS top FROM scan_trades WHERE mint = $1", [pool.mint])).rows;
    const slot = String(BigInt(top) + BigInt(10));
    await db.query(copy, [pool.mint, "capTestEarlierTxInBlock", slot, 3, 1, "111"]);
    await db.query(copy, [pool.mint, "capTestLaterTxInBlock", slot, 7, 0, "222"]);
    const [{ cap }] = (await db.query(`SELECT ${sql.CAP_SQL} AS cap FROM scan_coins c ${sql.CAP_JOIN} WHERE c.mint = $1`, [pool.mint])).rows;
    assert.equal(cap, "222");
  });
});

test("the price: only Pyth's, read on mainnet, published within the limit before the read", { skip }, async () => {
  const { PRICE_MAX_AGE_SECS, QUOTE_WSOL } = await import("../lib/scan");
  const read = async () => (await db.query(sql.PRICE_SQL, [QUOTE_WSOL, PRICE_MAX_AGE_SECS])).rows as { price: string | null; expo: number | null; listed_at: Date }[];
  const seeded = await read();
  assert.equal(seeded.length, 1, "one row whatever is stored");
  assert.equal(seeded[0].price, null, "the seed's price is read on localnet");
  await inside(async () => {
    await db.query("UPDATE scan_quote_prices SET cluster = 'mainnet-beta', publish_time = now() - interval '299 seconds' WHERE quote_mint = $1", [QUOTE_WSOL]);
    const [fresh] = await read();
    assert.equal(fresh.price, "10000000000");
    assert.equal(fresh.expo, -8);
    await db.query("UPDATE scan_quote_prices SET publish_time = now() - interval '301 seconds' WHERE quote_mint = $1", [QUOTE_WSOL]);
    assert.equal((await read())[0].price, null, "too old");
    await db.query("UPDATE scan_quote_prices SET publish_time = now(), cluster = 'devnet' WHERE quote_mint = $1", [QUOTE_WSOL]);
    assert.equal((await read())[0].price, null, "devnet");
  });
  await inside(async () => {
    await db.query("DELETE FROM scan_quote_prices");
    assert.equal((await read())[0].price, null);
  });
});

// ---- the picture route, end to end ------------------------------------------------------------------------------------
test("the picture route serves a coin's picture from the fixture gateway as a cached WebP, and 304 for its ETag", { skip }, async () => {
  const fx = (await import(path.resolve("scripts/fixture-ipfs.mjs"))) as {
    buildCatalog(): Promise<{ meta: { png: string }; pictures: { png: string } }>;
    serveFixture(c: unknown, o: { port: number }): Promise<{ port: number; close(): Promise<void> }>;
  };
  const catalog = await fx.buildCatalog();
  const server = await fx.serveFixture(catalog, { port: 0 });
  const saved = { db: process.env.DATABASE_URL, gw: process.env.SCAN_IPFS_GATEWAY, hide: process.env.SCAN_HIDE_PICTURES };
  process.env.DATABASE_URL = URL_OF(ADMIN as string);
  process.env.SCAN_IPFS_GATEWAY = `http://127.0.0.1:${server.port}`;
  delete process.env.SCAN_HIDE_PICTURES;
  delete globalThis.__bopScanPictures;
  try {
    const req = createRequire(path.resolve("test/scan-facts.test.ts"));
    const so = req.resolve("server-only");
    req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as unknown as NodeJS.Module;
    const route = (await import("../app/api/scan/image/[mint]/route")) as { GET(r: Request, c: { params: Promise<{ mint: string }> }): Promise<Response> };
    const { CONFIG } = await import("../lib/config");
    const was = CONFIG.scanner;
    CONFIG.scanner = true;
    try {
      const [{ mint }] = (await db.query("SELECT mint FROM scan_coins WHERE uri = $1 ORDER BY mint LIMIT 1", [`ipfs://${catalog.meta.png}`])).rows;
      const get = (headers: Record<string, string> = {}) => route.GET(new Request(`http://127.0.0.1/api/scan/image/${mint}`, { headers }), { params: Promise.resolve({ mint }) });
      const res = await get();
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/webp");
      assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(res.headers.get("etag"), `"${catalog.pictures.png}"`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(res.headers.get("content-length"), String(bytes.length));
      assert.equal(bytes.subarray(8, 12).toString("latin1"), "WEBP");
      const again = await get({ "if-none-match": `W/"${catalog.pictures.png}", "other"` });
      assert.equal(again.status, 304);
      assert.equal(await again.text(), "");
      // a coin whose metadata is not on IPFS, and a mint with no coin: the same transparent pixel, cached 5 minutes, no
      // ETag, so the tile's letters show and the browser logs no failed load (the route's header comment)
      const [{ mint: other }] = (await db.query("SELECT mint FROM scan_coins WHERE uri = 'https://example.com/sample.json' LIMIT 1")).rows;
      for (const mint of [other, "11111111111111111111111111111111"]) {
        const none = await route.GET(new Request("http://127.0.0.1/"), { params: Promise.resolve({ mint }) });
        assert.equal(none.status, 200);
        assert.equal(none.headers.get("content-type"), "image/webp");
        assert.equal(none.headers.get("cache-control"), "public, max-age=300");
        assert.equal(none.headers.get("etag"), null);
        assert.equal(Buffer.from(await none.arrayBuffer()).subarray(8, 12).toString("latin1"), "WEBP");
      }
    } finally {
      CONFIG.scanner = was;
    }
  } finally {
    await globalThis.__bopPool?.end();
    delete globalThis.__bopPool;
    delete globalThis.__bopScanPictures;
    await server.close();
    for (const [k, v] of [["DATABASE_URL", saved.db], ["SCAN_IPFS_GATEWAY", saved.gw], ["SCAN_HIDE_PICTURES", saved.hide]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
