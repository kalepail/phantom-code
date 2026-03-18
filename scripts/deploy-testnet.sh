#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Deploy Contract to Testnet ─────────────────────────
#
# Builds and deploys the phantom_game contract to Stellar Testnet.
#
# Prerequisites:
#   - Stellar CLI installed: cargo install --locked stellar-cli --features opt
#   - Testnet identity configured: stellar keys generate --global deployer --network testnet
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

echo "=== PhantomCode — Contract Deployment ==="

# Generate deployer identity if needed
if ! stellar keys address "$DEPLOYER" 2>/dev/null; then
  echo "Creating deployer identity..."
  stellar keys generate --global "$DEPLOYER" --network "$NETWORK"
  echo "Funding deployer from friendbot..."
  stellar keys fund "$DEPLOYER" --network "$NETWORK"
fi

DEPLOYER_ADDRESS=$(stellar keys address "$DEPLOYER")
echo "Deployer: $DEPLOYER_ADDRESS"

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
CONTRACT_ID=$(stellar contract deploy \
  --wasm "$WASM_PATH" \
  --source "$DEPLOYER" \
  --network "$NETWORK" \
  2>&1)

echo "Contract deployed: $CONTRACT_ID"
echo "$CONTRACT_ID"
