#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Upgrade Existing Contract In Place ────────────────
#
# Builds the current phantom_game WASM, uploads it to the target network,
# and invokes the contract's native Soroban `upgrade` entrypoint.
#
# Usage:
#   ./scripts/upgrade-contract.sh
#
# Optional environment variables:
#   CONTRACT_ID   - override target contract ID
#   CLI_NETWORK   - stellar CLI network name/alias (default: "testnet")
#   SOURCE        - stellar CLI identity to sign the upgrade (default: "deployer")
#
# Notes:
#   - The target contract must already expose `upgrade(new_wasm_hash)`.
#   - The signer must match the on-chain `config.admin`.
#   - Contract ID stays the same; only the wasm executable changes.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
GAME_DIR="$ROOT_DIR/contracts/phantom_game"

resolve_contract_id() {
  if [ -n "${CONTRACT_ID:-}" ]; then
    printf "%s" "$CONTRACT_ID"
    return
  fi

  for file in "$ROOT_DIR/.env.local" "$ROOT_DIR/.dev.vars"; do
    if [ -f "$file" ]; then
      local match
      match=$(grep -E '^(VITE_)?PHANTOM_CONTRACT_ID=' "$file" | tail -1 | cut -d'=' -f2- || true)
      if [ -n "$match" ]; then
        printf "%s" "$match"
        return
      fi
    fi
  done

  echo "ERROR: CONTRACT_ID is not set and no PHANTOM_CONTRACT_ID was found in .env.local/.dev.vars" >&2
  exit 1
}

TARGET_CONTRACT_ID="$(resolve_contract_id)"
CLI_NETWORK="${CLI_NETWORK:-testnet}"
SOURCE="${SOURCE:-${STELLAR_DEPLOYER:-deployer}}"

echo "============================================"
echo "  PhantomCode — Contract Upgrade"
echo "============================================"
echo "  Contract: $TARGET_CONTRACT_ID"
echo "  Network:  $CLI_NETWORK"
echo "  Source:   $SOURCE"

echo ""
echo "Building phantom_game..."
cd "$GAME_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

WASM_PATH="$GAME_DIR/target/wasm32-unknown-unknown/release/phantom_game.wasm"
if [ ! -f "$WASM_PATH" ]; then
  echo "ERROR: WASM not found at $WASM_PATH" >&2
  exit 1
fi

if stellar contract optimize --wasm "$WASM_PATH" 2>/dev/null; then
  OPT_PATH="${WASM_PATH%.wasm}.optimized.wasm"
  if [ -f "$OPT_PATH" ]; then
    WASM_PATH="$OPT_PATH"
    echo "Using optimized WASM"
  fi
fi

echo ""
echo "Uploading new WASM..."
WASM_HASH=$(stellar contract upload \
  --wasm "$WASM_PATH" \
  --source "$SOURCE" \
  --network "$CLI_NETWORK" \
  2>&1 | tail -1)
echo "  Wasm hash: $WASM_HASH"

echo ""
echo "Invoking upgrade..."
stellar contract invoke \
  --id "$TARGET_CONTRACT_ID" \
  --source "$SOURCE" \
  --network "$CLI_NETWORK" \
  -- \
  upgrade \
  --new_wasm_hash "$WASM_HASH"

echo ""
echo "Verifying version..."
VERSION=$(stellar contract invoke \
  --id "$TARGET_CONTRACT_ID" \
  --source "$SOURCE" \
  --network "$CLI_NETWORK" \
  -- version \
  2>&1 | tail -1)

echo "Upgrade complete"
echo "  Contract: $TARGET_CONTRACT_ID"
echo "  Wasm hash: $WASM_HASH"
echo "  Version: $VERSION"
