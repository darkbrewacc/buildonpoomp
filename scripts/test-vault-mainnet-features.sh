#!/usr/bin/env bash
# A7: the Anchor suite on a local validator that has mainnet's inactive feature
# gates turned off (solana-test-validator switches every gate it knows on by
# default, so a plain run can pass on rules mainnet does not have yet), and a
# measurement against mainnet's limit of 64 accounts per transaction of every
# transaction sent through tests/helpers.ts (`send` and `sendV0WithLookupTable`:
# launches, buybacks, migrations). Transactions a test sends by itself are NOT
# measured: the SDK-built cranks of tests/crank.test.ts, tests/p0-quotes.test.ts,
# `observeFor` and `sendPlain` in tests/v2-helpers.ts, tests/probe-helpers.ts.
# The validator refuses more than 64 accounts with the gate off, so an overrun
# there fails its test all the same; it is only not in the measured maximum.
# Local only. The list of gates is scripts/a7/mainnet-inactive-features.txt.
# Takes the same variables as scripts/test-vault.sh (SKIP_BUILD, TEST_GROUPS,
# V2_FILES, SPIKE_RPC_PORT, ...). MEASURE_OUT names the measurement file
# (default .a7-tx-accounts.jsonl in the repo, rewritten on every run).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
LIST="${A7_FEATURE_LIST:-$HERE/a7/mainnet-inactive-features.txt}"
OUT="${MEASURE_OUT:-$ROOT/.a7-tx-accounts.jsonl}"
FLAGS=""
N=0
while read -r id; do
  case "$id" in ""|\#*) continue ;; esac
  FLAGS="$FLAGS --deactivate-feature $id"
  N=$((N + 1))
done < "$LIST" || { echo "A7: cannot read $LIST" >&2; exit 2; }
# a lane that switched nothing off is an ordinary run with a misleading name
if [ "$N" -eq 0 ]; then echo "A7: $LIST names no feature gate: refusing to run a lane that deactivates nothing" >&2; exit 2; fi
echo "A7: $N feature gates deactivated on the local validator"
: > "$OUT"
export SPIKE_VALIDATOR_EXTRA="${SPIKE_VALIDATOR_EXTRA:-} $FLAGS"
export MEASURE_TX_ACCOUNTS="$OUT"
RC=0
bash "$HERE/test-vault.sh" || RC=$?
node -e '
const fs = require("fs");
const rows = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
if (rows.length === 0) { console.log("A7: no transaction was measured"); process.exit(1); }
const top = [...rows].sort((a, b) => b.accounts - a.accounts).slice(0, 8);
console.log(`A7: ${rows.length} confirmed transactions measured. Limit on mainnet: 64 accounts per transaction.`);
for (const r of top) console.log(`  ${r.accounts} accounts, ${r.bytes} bytes, ${r.cu} compute units: ${[...new Set(r.instructions)].join(", ") || "(no named instruction)"}`);
const max = top[0].accounts;
console.log(max <= 64 ? `A7: the largest transaction loads ${max} accounts, ${64 - max} under the limit` : `A7: PROBLEM: a transaction loads ${max} accounts, over the limit of 64`);
process.exit(max <= 64 ? 0 : 1);
' "$OUT" || RC=1
exit "$RC"
