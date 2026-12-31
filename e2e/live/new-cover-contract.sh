#!/bin/bash
# Deploys and funds a claim-cover contract on Stellar TESTNET for an existing
# stack made by new-testnet-stack.sh, and appends its settings to that file.
#
#   e2e/live/new-cover-contract.sh /path/to/stack.env [pool in test USDC, default 300]
#
# The platform key becomes the judge, the approver AND the backer. Fine for test
# money; see docs/backed-claims.md for why real money needs them apart.
# COVER_DAYS and JUDGE_DAYS may be fractions, to watch a cover run out quickly.
set -euo pipefail
ENV_FILE=${1:?usage: new-cover-contract.sh /path/to/stack.env [pool]}
POOL=${2:-300}
cd "$(dirname "$0")/../.."
grep -q '^COVER_CONTRACT_ID=' "$ENV_FILE" && { echo "$ENV_FILE already has a cover contract" >&2; exit 1; }
set -a; . "$ENV_FILE"; set +a
[ "$NETWORK_PASSPHRASE" = "Test SDF Network ; September 2015" ] || { echo "testnet only" >&2; exit 1; }

export STELLAR_RPC_URL=${STELLAR_RPC_URL:-https://soroban-testnet.stellar.org}
export STELLAR_NETWORK_PASSPHRASE=$NETWORK_PASSPHRASE
export STELLAR_ACCOUNT=$PLATFORM_SECRET # from the environment, so it is never on a command line

WASM=${CLAIM_COVER_WASM:-target/testnet-stack/claim_cover.wasm} # set CLAIM_COVER_WASM to use a build you already have
[ -n "${CLAIM_COVER_WASM:-}" ] || stellar contract build --package claim-cover --out-dir target/testnet-stack >&2
TERMS=$(cd backend && node -e '
  const { Keypair } = require("@stellar/stellar-sdk");
  const me = Keypair.fromSecret(process.env.PLATFORM_SECRET);
  const secs = (days) => Math.round(Number(days) * 86400);
  console.log(JSON.stringify({
    judge: me.publicKey(), backer: me.publicKey(), approver: me.rawPublicKey().toString("hex"), token: process.env.USDC_SAC_ID,
    fee: "10000000", cover: "500000000", reward: "100000000", bond: "20000000",
    cover_secs: secs(process.env.COVER_DAYS || 30), judge_secs: secs(process.env.JUDGE_DAYS || 7), max_live_per_buyer: 3,
  }))')
SALT=$(openssl rand -hex 32)
CONTRACT=$(stellar contract id wasm --salt "$SALT")
exists() { stellar contract invoke --id "$CONTRACT" --send=no -- get_terms > /dev/null 2>&1; }
funded() { stellar contract invoke --id "$CONTRACT" --send=no -- get_pool 2>/dev/null | grep -q '"free":"[1-9]'; }

# The public RPC can lose a reply after a transaction landed, so look first.
for i in 1 2 3; do exists && break; stellar contract deploy --wasm "$WASM" --salt "$SALT" -- --terms "$TERMS" >&2 || sleep 3; done
exists
for i in 1 2 3; do funded && break; stellar contract invoke --id "$CONTRACT" -- fund --from "$PLATFORM_ADDRESS" --amount "${POOL}0000000" >&2 || sleep 3; done
funded
stellar contract invoke --id "$CONTRACT" --send=no -- get_pool >&2

printf 'COVER_ENABLED=true\nCOVER_CONTRACT_ID=%s\nADMIN_TOKEN=%s\n' "$CONTRACT" "${ADMIN_TOKEN:-$(openssl rand -hex 24)}" >> "$ENV_FILE"
echo "cover contract $CONTRACT, added to $ENV_FILE"
