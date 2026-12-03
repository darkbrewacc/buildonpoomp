#!/usr/bin/env bash
# A5, the functional half: deploy the PRODUCTION build of bop_vault
# (target/deploy/bop_vault.so, built without the `short-timelocks` feature) on a
# local validator and check that its long time locks are the ones in force.
# Local only: nothing is sent to mainnet or devnet; every solana command names its own --url and --keypair, so no key or cluster from ~/.config/solana is used.
# The program is NOT rebuilt here: run scripts/test-vault.sh first.
#   SPIKE_RPC_PORT, SPIKE_LEDGER, SPIKE_VALIDATOR_EXTRA, SPIKE_VALIDATOR_LOG: as in scripts/test-vault.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PORT="${SPIKE_RPC_PORT:-8899}"
URL="http://127.0.0.1:$PORT"
VALIDATOR_LOG="${SPIKE_VALIDATOR_LOG:-$ROOT/.spike-validator.log}"
cd "$ROOT"
. "$HERE/lib/testbed.sh"
SO="$ROOT/target/deploy/bop_vault.so"
[ -f "$SO" ] || { echo "missing $SO: run scripts/test-vault.sh first" >&2; exit 1; }
# the same check docs/DEPLOY.md 4.3 asks for before a deploy: the production binary carries no test-build string
if grep -a -q "TEST BUILD" "$SO"; then echo "$SO is the TEST build (it contains \"TEST BUILD\"): rebuild with scripts/test-vault.sh" >&2; exit 1; fi
if ! grep -a -q "TEST BUILD" "$ROOT/target/deploy/bop_vault.test.so"; then echo "target/deploy/bop_vault.test.so does not contain \"TEST BUILD\": the two builds are mixed up" >&2; exit 1; fi
testbed_use_snapshot
testbed_require_free "$URL"
trap testbed_stop_validator EXIT
testbed_start_validator "$URL" "$VALIDATOR_LOG"
(
  cd "$ROOT/.keys"
  solana airdrop 100 "$(solana-keygen pubkey bop-admin.json)" --url "$URL" --keypair bop-admin.json >/dev/null
  solana program deploy --url "$URL" --keypair bop-admin.json --fee-payer bop-admin.json --upgrade-authority bop-admin.json \
    --program-id bop_vault-keypair.json "$SO"
)
cd "$ROOT/tests"
SPIKE_RPC="$URL" npx tsx --test --test-concurrency=1 prod/prod-locks.test.ts
