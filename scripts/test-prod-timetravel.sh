#!/usr/bin/env bash
# A5, the time-travel half: the PRODUCTION build of bop_vault (target/deploy/bop_vault.so,
# no `short-timelocks`) with its real locks waited out: 24 hours, 48 hours, 3 days and
# 14 days of chain time. tests/prod/prod-timetravel.test.ts runs in five phases; between
# two phases this script stops the local validator and starts it again on the same ledger
# with --warp-slot, which moves its clock (0.3 seconds of chain time per warped slot).
# No test dependency is added: this is solana-test-validator alone.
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
if grep -a -q "TEST BUILD" "$SO"; then echo "$SO is the TEST build (it contains \"TEST BUILD\"): rebuild with scripts/test-vault.sh" >&2; exit 1; fi
testbed_use_snapshot
# the launches in phase 1 need the same patched snapshot and extra accounts as the version 2 tests
if [ -n "${SPIKE_REUSE_PATCHED:-}" ] && [ -d "$HERE/spike/fixtures/patched-admin/accounts" ] && [ -d "$HERE/spike/fixtures/v2-extra" ]; then
  export SPIKE_FIXTURES="$HERE/spike/fixtures/patched-admin"
  export SPIKE_EXTRA_ACCOUNTS="$HERE/spike/fixtures/v2-extra"
else
  testbed_patched_fixtures
fi
testbed_require_free "$URL"
STATE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/bop-a5.XXXXXX")"
export A5_STATE="$STATE_DIR/state.json"
BASE_EXTRA="${SPIKE_VALIDATOR_EXTRA:-}"
cleanup() {
  testbed_stop_validator
  rm -rf "$STATE_DIR"
}
trap cleanup EXIT
# 14 days and a margin is about 4.1 million warped slots: one epoch must hold them all, because the
# clock's 0.3 seconds a slot is counted from the start of the epoch
export SPIKE_VALIDATOR_EXTRA="$BASE_EXTRA --slots-per-epoch 20000000"
testbed_start_validator "$URL" "$VALIDATOR_LOG"
(
  cd "$ROOT/.keys"
  solana airdrop 100 "$(solana-keygen pubkey bop-admin.json)" --url "$URL" --keypair bop-admin.json >/dev/null
  solana program deploy --url "$URL" --keypair bop-admin.json --fee-payer bop-admin.json --upgrade-authority bop-admin.json \
    --program-id bop_vault-keypair.json "$SO"
)
run_phase() {
  echo "=== A5 time travel: phase $1 ==="
  (cd "$ROOT/tests" && A5_PHASE="$1" SPIKE_RPC="$URL" npx tsx --test --test-concurrency=1 prod/prod-timetravel.test.ts)
}
run_phase 1
for phase in 2 3 4 5; do
  SLOT="$(node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (!Number.isInteger(s.warpSlot) || s.warpSlot <= 0) process.exit(1); console.log(s.warpSlot)' "$A5_STATE")"
  # stop, keep the ledger, and wait until the node is really gone before the same ledger is opened again
  bash "$HERE/spike/stop-validator.sh" || true
  GONE=""
  for _ in $(seq 1 60); do
    if ! solana cluster-version --url "$URL" >/dev/null 2>&1; then GONE=1; break; fi
    sleep 1
  done
  [ -n "$GONE" ] || { echo "the validator at $URL did not stop within 60 seconds" >&2; exit 1; }
  sleep 3
  echo "=== A5 time travel: warp to slot $SLOT ==="
  export SPIKE_KEEP_LEDGER=1
  export SPIKE_VALIDATOR_EXTRA="$BASE_EXTRA --warp-slot $SLOT"
  testbed_start_validator "$URL" "$VALIDATOR_LOG"
  run_phase "$phase"
done
echo "A5 time travel: all five phases passed on the production build"
