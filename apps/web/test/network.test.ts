// W1: "devnet preview" is said only while the configured network really is devnet.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAINNET_APPROVAL_PHRASE, resolveConfig } from "../lib/config";
import { CLUSTER_NAME, EXPLORER_QUERY, MAINNET_WORDING_TO_CONFIRM, NETWORK, networkFromCluster, networkOf, networkWords, explorerQueryOf, explorerNameOf, notEnabledMessage, previewLabel, previewSentence, statusLabel, statusSentence, type Network } from "../lib/network";
import { SAY_DISCLOSURE, disclosureError } from "../lib/disclosure";
import { fileError } from "../lib/holders";
import { copyProblems } from "./copy-rules.test";

const say = (code: "preview_network", values: Record<string, string>) => SAY_DISCLOSURE[code](values, {} as Parameters<(typeof SAY_DISCLOSURE)["preview_network"]>[1]);
const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const net = (env: Record<string, string>) => networkOf(env.NEXT_PUBLIC_CLUSTER, resolveConfig(env).cluster);
const DEVNET = { NEXT_PUBLIC_CLUSTER: "devnet", NEXT_PUBLIC_RPC_URL: "https://api.devnet.solana.com", NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID: "11111111111111111111111111111111" };

test("the network the wording speaks of follows the configuration", () => {
  assert.equal(net({}), "devnet", "nothing configured: the preview this site has always been");
  assert.equal(net(DEVNET), "devnet");
  assert.equal(net({ ...DEVNET, NEXT_PUBLIC_RPC_URL: "not a url" }), "devnet", "a refused devnet build is still a devnet preview");
  assert.equal(net({ ...DEVNET, NEXT_PUBLIC_CLUSTER: "localnet", NEXT_PUBLIC_RPC_URL: "http://127.0.0.1:8899" }), "localnet");
  const main = { ...DEVNET, NEXT_PUBLIC_CLUSTER: "mainnet-beta", NEXT_PUBLIC_RPC_URL: "https://rpc.example.com" };
  assert.equal(net(main), "none", "mainnet without the approval phrase switches nothing on and names no network");
  assert.equal(net({ ...main, NEXT_PUBLIC_MAINNET_APPROVED: MAINNET_APPROVAL_PHRASE }), "mainnet-beta");
  assert.equal(net({ ...DEVNET, NEXT_PUBLIC_CLUSTER: "moon" }), "none");
  // this test run has no cluster configured
  assert.equal(NETWORK, process.env.NEXT_PUBLIC_CLUSTER ? NETWORK : "devnet");
});

test("devnet is named on devnet and nowhere else", () => {
  const all: Network[] = ["devnet", "localnet", "none", "mainnet-beta"];
  for (const n of all) {
    const said = [statusLabel(n), previewLabel(n) ?? "", previewSentence(n), notEnabledMessage(n), statusSentence(n), statusSentence(n, { lower: true })];
    for (const line of said) assert.equal(/devnet/i.test(line), n === "devnet", `${n}: ${line}`);
    // "test money" is a claim about the network, so it is made only where the money really is test money
    assert.equal(/test money/.test(previewSentence(n)), n === "devnet" || n === "localnet", n);
    assert.match(statusSentence(n), /Not affiliated with pump\.fun\.$/, "the notice is on every network");
    for (const line of said) assert.deepEqual(copyProblems(line), [], line);
  }
  // a devnet build reads exactly as it did before this change
  assert.equal(statusLabel("devnet"), "devnet preview");
  assert.equal(statusSentence("devnet"), "Devnet preview. Not affiliated with pump.fun.");
  assert.equal(statusSentence("devnet", { lower: true }), "devnet preview. not affiliated with pump.fun.");
  assert.equal(previewSentence("devnet"), "This is a devnet preview. The money here is test money.");
  assert.equal(notEnabledMessage("devnet"), "Launching is not switched on yet. This is a devnet preview: the vault program is still being tested.");
});

test("mainnet gets a fact and a marked slot, never an invented sentence", () => {
  assert.equal(statusLabel("mainnet-beta"), "mainnet");
  assert.equal(previewLabel("mainnet-beta"), null);
  assert.equal(statusSentence("mainnet-beta"), "Not affiliated with pump.fun.");
  assert.equal(previewSentence("mainnet-beta"), MAINNET_WORDING_TO_CONFIRM);
  assert.equal(notEnabledMessage("mainnet-beta"), "Launching is not switched on yet.");
  assert.equal(previewLabel("none"), "preview");
});

test("the fine print's network line follows the cluster it is given", () => {
  assert.equal(say("preview_network", { cluster: "devnet" }), "This is a devnet preview. The money here is test money.");
  assert.equal(say("preview_network", { cluster: "localnet" }), "This is a localnet preview. The money here is test money.");
  assert.equal(networkFromCluster("mainnet-beta"), "mainnet-beta");
  assert.equal(networkFromCluster(undefined), NETWORK);
});

test("no page or component writes the devnet label by hand", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx$/.test(e.name)) {
        fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          // the sentences kept in the questions file are devnet branches chosen by NETWORK; the sticker's text is shown by NETWORK too
          if (/devnet/i.test(line) && /devnet (preview|only)/i.test(line) && !/NETWORK === "devnet" \?/.test(line) && !/STICKER_PRESETS|^\s*devnet: \{/.test(line)) offenders.push(`${path.relative(web, p)}:${i + 1}`);
        });
      }
    }
  };
  for (const d of ["app", "components"]) walk(path.join(web, d));
  assert.deepEqual(offenders, []);
});

test("a build whose configuration was refused never falls back to calling itself devnet", () => {
  // nothing configured in this run: the name is the devnet preview the site has always been
  assert.equal(CLUSTER_NAME, NETWORK);
  assert.equal(disclosureError(null, "x").cluster, CLUSTER_NAME);
  assert.equal(fileError(null, "x").cluster, CLUSTER_NAME);
  // no file is excused: the explorer links take their network from lib/network.ts too
  const allowed = new Set<string>();
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !allowed.has(path.relative(web, p))) {
        fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (/\?\?\s*"devnet"/.test(line)) offenders.push(`${path.relative(web, p)}:${i + 1}`);
        });
      }
    }
  };
  for (const d of ["app", "components", "lib"]) walk(path.join(web, d));
  assert.deepEqual(offenders, []);
});

test("explorer links follow the build's network, and a build that names none never links to devnet", () => {
  assert.equal(explorerQueryOf("devnet", null), "?cluster=devnet");
  assert.equal(explorerQueryOf("mainnet-beta", "https://rpc.example.invalid"), "");
  assert.equal(explorerQueryOf("localnet", "http://127.0.0.1:18899"), "?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A18899");
  assert.equal(explorerQueryOf("localnet", null), "?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899");
  // refused mainnet, or a cluster this code does not know
  const refused = networkOf("mainnet-beta", null);
  assert.equal(refused, "none");
  assert.equal(explorerQueryOf(refused, null), "");
  assert.equal(/devnet/.test(explorerQueryOf(refused, "https://api.devnet.solana.com")), false);
  assert.equal(explorerNameOf("localnet"), "Solana Explorer, pointed at this computer");
  assert.equal(explorerNameOf(refused), "Solana Explorer");
  // in a sentence the build never prints "none"
  assert.equal(networkWords(refused), "this network");
  assert.equal(networkWords("devnet"), "devnet");
  // this run has nothing configured: the devnet preview, as always
  assert.equal(EXPLORER_QUERY, "?cluster=devnet");
});
