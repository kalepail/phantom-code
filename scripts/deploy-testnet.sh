#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Deploy Contract to Testnet ─────────────────────────
#
# Builds and deploys the phantom_game contract to Stellar Testnet using
# constructor-based configuration.
#
# Prerequisites:
#   - Stellar CLI installed: cargo install --locked stellar-cli --features opt
#   - Testnet identity configured: stellar keys generate --global deployer --network testnet
#   - Environment variables:
#       PHANTOM_SAC_ID         - PHANTOM SAC contract ID
#       VERIFIER_ID            - UltraHonk verifier contract ID
#
# Usage:
#   ./scripts/deploy-testnet.sh
#
# Outputs the deployed contract ID on the last line (for scripting).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
CONTRACTS_DIR="$ROOT_DIR/contracts/phantom_game"
NETWORK="testnet"
DEPLOYER="${STELLAR_DEPLOYER:-deployer}"
PHANTOM_SAC_ID="${PHANTOM_SAC_ID:-}"
VERIFIER_ID="${VERIFIER_ID:-${VERIFIER_CONTRACT_ID:-}}"
RESOLVER_ADDRESS="${RESOLVER_ADDRESS:-}"
SIGNUP_BONUS_AMOUNT="${SIGNUP_BONUS_AMOUNT:-10000000000}"  # 1,000 PHANTOM (7 decimals)
TIMEOUT_LEDGERS="${TIMEOUT_LEDGERS:-720}"                  # ~1 hour

echo "=== PhantomCode — Contract Deployment ==="

if [ -z "$PHANTOM_SAC_ID" ] || [ -z "$VERIFIER_ID" ]; then
  echo "ERROR: PHANTOM_SAC_ID and VERIFIER_ID must be set for constructor-based deployment"
  exit 1
fi

# Generate deployer identity if needed
if ! stellar keys address "$DEPLOYER" 2>/dev/null; then
  echo "Creating deployer identity..."
  stellar keys generate --global "$DEPLOYER" --network "$NETWORK"
  echo "Funding deployer from friendbot..."
  stellar keys fund "$DEPLOYER" --network "$NETWORK"
fi

DEPLOYER_ADDRESS=$(stellar keys address "$DEPLOYER")
if [ -z "$RESOLVER_ADDRESS" ]; then
  RESOLVER_ADDRESS="$DEPLOYER_ADDRESS"
fi
echo "Deployer: $DEPLOYER_ADDRESS"
echo "Resolver: $RESOLVER_ADDRESS"

# Build the contract
echo ""
echo "Building contract..."
cd "$CONTRACTS_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

WASM_PATH="$CONTRACTS_DIR/target/wasm32-unknown-unknown/release/phantom_game.wasm"

if [ ! -f "$WASM_PATH" ]; then
  echo "ERROR: WASM not found at $WASM_PATH"
  exit 1
fi

# Optimize WASM if possible
if stellar contract optimize --wasm "$WASM_PATH" 2>/dev/null; then
  OPT_PATH="${WASM_PATH%.wasm}.optimized.wasm"
  if [ -f "$OPT_PATH" ]; then
    WASM_PATH="$OPT_PATH"
    echo "Using optimized WASM"
  fi
fi

# Deploy
echo ""
echo "Deploying contract..."
CONFIG_JSON=$(cat <<EOF
{
  "admin": "$DEPLOYER_ADDRESS",
  "resolver": "$RESOLVER_ADDRESS",
  "token_id": "$PHANTOM_SAC_ID",
  "verifier_id": "$VERIFIER_ID",
  "timeout_ledgers": $TIMEOUT_LEDGERS,
  "abandon_fee_bp": 500,
  "signup_bonus_amount": "$SIGNUP_BONUS_AMOUNT",
  "tier_novice": {
    "max_guesses": 10,
    "min_wager": "100000000",
    "max_wager": "100000000",
    "base_multiplier": 200
  },
  "tier_standard": {
    "max_guesses": 7,
    "min_wager": "500000000",
    "max_wager": "500000000",
    "base_multiplier": 500
  },
  "tier_expert": {
    "max_guesses": 5,
    "min_wager": "2000000000",
    "max_wager": "2000000000",
    "base_multiplier": 1000
  }
}
EOF
)

CONTRACT_ID=$(stellar contract deploy \
  --wasm "$WASM_PATH" \
  --source "$DEPLOYER" \
  --network "$NETWORK" \
  -- --config "$CONFIG_JSON" \
  2>&1)

echo "Contract deployed: $CONTRACT_ID"
echo "$CONTRACT_ID"
