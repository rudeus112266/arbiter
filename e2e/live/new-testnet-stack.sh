#!/bin/bash
# Creates a complete, isolated Arbiter stack on Stellar TESTNET from the
# current source: a brand-new platform key, its own test USDC, and a freshly
# deployed and initialised escrow contract. Uses none of your existing keys.
#
#   e2e/live/new-testnet-stack.sh /path/to/new.env
#
# The file it writes holds the platform secret: keep it out of git.
set -euo pipefail
umask 077
OUT=${1:?usage: new-testnet-stack.sh /path/to/new.env}
[ -e "$OUT" ] && { echo "$OUT already exists; not overwriting a key file" >&2; exit 1; }
cd "$(dirname "$0")/../.."

PUBLIC_RPC=https://soroban-testnet.stellar.org
export STELLAR_RPC_URL=${STELLAR_RPC_URL:-$PUBLIC_RPC} # override to reach testnet another way
export STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
TIMEOUT_LEDGERS=${TIMEOUT_LEDGERS:-100}

stellar contract build --package oracle-escrow --out-dir "${WASM_DIR:-target/testnet-stack}" >&2
WASM="${WASM_DIR:-target/testnet-stack}/oracle_escrow.wasm"

read -r SECRET ADDRESS < <(cd demo-agent && node -e "
  const k = require('@stellar/stellar-sdk').Keypair.random(); console.log(k.secret(), k.publicKey())")
curl -4 -fsS --retry 6 --retry-all-errors --retry-delay 2 --max-time 40 "https://friendbot.stellar.org/?addr=$ADDRESS" > /dev/null
export STELLAR_ACCOUNT=$SECRET # read by the CLI from the environment, so it is never on a command line

# The public testnet RPC drops connections now and then, sometimes after a
# transaction has already landed. So every step is "until the chain shows it's
# done, do it", with a time limit on each call, never a blind repeat.
limit() { perl -e 'alarm shift; exec @ARGV' 45 "$@"; }
ensure() { # ensure <name> <check function> <command...>
  local name=$1 check=$2 i; shift 2
  for i in 1 2 3 4 5; do
    "$check" > /dev/null 2>&1 && { echo "ok: $name" >&2; return 0; }
    limit "$@" >&2 || echo "$name: attempt $i got no confirmation" >&2
    sleep 2
  done
  "$check" > /dev/null
}

SAC=$(stellar contract id asset --asset "USDC:$ADDRESS")
SALT=$(openssl rand -hex 32)
CONTRACT=$(stellar contract id wasm --salt "$SALT")
sac_exists() { limit stellar contract invoke --id "$SAC" --send=no -- decimals; }
contract_exists() { limit stellar contract info interface --id "$CONTRACT"; }
initialised() { limit stellar contract invoke --id "$CONTRACT" --send=no -- get_timeout_ledgers | grep -qx "$TIMEOUT_LEDGERS"; }

ensure "test USDC" sac_exists stellar contract asset deploy --asset "USDC:$ADDRESS"
ensure "contract" contract_exists stellar contract deploy --wasm "$WASM" --salt "$SALT"
ensure "initialised" initialised stellar contract invoke --id "$CONTRACT" -- initialize \
  --admin "$ADDRESS" --token "$SAC" --platform "$ADDRESS" --timeout_ledgers "$TIMEOUT_LEDGERS"

cat > "$OUT" <<ENV
HORIZON_URL=https://horizon-testnet.stellar.org
SOROBAN_RPC_URL=$PUBLIC_RPC
NETWORK_PASSPHRASE="$STELLAR_NETWORK_PASSPHRASE"
USDC_SAC_ID=$SAC
USDC_ASSET_CODE=USDC
USDC_ASSET_ISSUER=$ADDRESS
ORACLE_CONTRACT_ID=$CONTRACT
PLATFORM_SECRET=$SECRET
PLATFORM_ADDRESS=$ADDRESS
TIMEOUT_LEDGERS=$TIMEOUT_LEDGERS
SESSION_SECRET=$(openssl rand -hex 32)
FAUCET_ENABLED=true
ENV
echo "contract $CONTRACT"
echo "platform $ADDRESS"
echo "wrote    $OUT"
