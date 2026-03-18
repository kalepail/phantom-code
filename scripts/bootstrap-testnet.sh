#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Testnet Bootstrap ──────────────────────────────────
#
# Full testnet setup: creates a PHANTOM SAC token, deploys the
# phantom_game contract, initializes it, seeds the vault, and
# outputs all addresses/IDs needed by the frontend and worker.
#
# Prerequisites:
#   - Stellar CLI installed
#   - Optional env vars (defaults provided):
#       STELLAR_DEPLOYER      - CLI identity name (default: "deployer")
#       INITIAL_VAULT_AMOUNT  - Initial vault seed in stroops (default: 100_000_000_000 = 10,000 PHANTOM)
#       SIGNUP_BONUS_AMOUNT   - Signup bonus in stroops (default: 10_000_000_000 = 1,000 PHANTOM)
#
# Usage:
#   ./scripts/bootstrap-testnet.sh
#
# Environment variables for Smart Account Kit (optional, written to .env):
#   ACCOUNT_WASM_HASH
#   WEBAUTHN_VERIFIER_ADDRESS

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
NETWORK="testnet"
DEPLOYER="${STELLAR_DEPLOYER:-deployer}"

# Token and vault config
INITIAL_VAULT_AMOUNT="${INITIAL_VAULT_AMOUNT:-100000000000}"  # 10,000 PHANTOM (7 decimals)
SIGNUP_BONUS_AMOUNT="${SIGNUP_BONUS_AMOUNT:-10000000000}"     # 1,000 PHANTOM (7 decimals)
MAX_EXPOSURE_BP="${MAX_EXPOSURE_BP:-500}"                     # 5%
TIMEOUT_LEDGERS="${TIMEOUT_LEDGERS:-720}"                    # ~1 hour

echo "============================================"
echo "  PhantomCode — Testnet Bootstrap"
echo "============================================"

# ── Step 1: Deployer identity ────────────────────────────────────────

if ! stellar keys address "$DEPLOYER" 2>/dev/null; then
  echo ""
  echo "Step 1: Creating deployer identity..."
  stellar keys generate --global "$DEPLOYER" --network "$NETWORK"
  stellar keys fund "$DEPLOYER" --network "$NETWORK"
  echo "  Deployer created and funded"
else
  echo ""
  echo "Step 1: Deployer identity exists"
fi

DEPLOYER_ADDRESS=$(stellar keys address "$DEPLOYER")
echo "  Address: $DEPLOYER_ADDRESS"

# Fund if needed (friendbot is idempotent)
stellar keys fund "$DEPLOYER" --network "$NETWORK" 2>/dev/null || true

# ── Step 2: Create PHANTOM token ────────────────────────────────────

echo ""
echo "Step 2: Creating PHANTOM SAC token..."

# We need a separate issuer for the classic asset.
# Check if we already have one stored.
ISSUER_NAME="${DEPLOYER}-phantom-issuer"
if ! stellar keys address "$ISSUER_NAME" 2>/dev/null; then
  stellar keys generate --global "$ISSUER_NAME" --network "$NETWORK"
  stellar keys fund "$ISSUER_NAME" --network "$NETWORK"
fi
ISSUER_ADDRESS=$(stellar keys address "$ISSUER_NAME")
echo "  Issuer: $ISSUER_ADDRESS"

# Deploy the SAC wrapper for PHANTOM:ISSUER
PHANTOM_ASSET="PHANTOM:$ISSUER_ADDRESS"
stellar contract asset deploy \
  --asset "$PHANTOM_ASSET" \
  --source "$ISSUER_NAME" \
  --network "$NETWORK" 2>/dev/null || true

PHANTOM_SAC_ID=$(stellar contract id asset \
  --asset "$PHANTOM_ASSET" \
  --network "$NETWORK" \
  2>&1 | tail -1)
echo "  PHANTOM SAC: $PHANTOM_SAC_ID"

# ── Step 3: Deploy phantom_game contract ─────────────────────────────

echo ""
echo "Step 3: Deploying phantom_game contract..."
PHANTOM_CONTRACT_ID=$("$SCRIPT_DIR/deploy-testnet.sh" 2>&1 | tail -1)
echo "  Contract: $PHANTOM_CONTRACT_ID"

# ── Step 3b: Deploy UltraHonk ZK proof verifier ──────────────────────

echo ""
echo "Step 3b: Deploying UltraHonk verifier contract..."
VERIFIER_DIR="$ROOT_DIR/contracts/ultrahonk_verifier"
cd "$VERIFIER_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

VERIFIER_WASM="$VERIFIER_DIR/target/wasm32-unknown-unknown/release/ultrahonk_verifier.wasm"
if stellar contract optimize --wasm "$VERIFIER_WASM" 2>/dev/null; then
  OPT_VERIFIER="${VERIFIER_WASM%.wasm}.optimized.wasm"
  if [ -f "$OPT_VERIFIER" ]; then
    VERIFIER_WASM="$OPT_VERIFIER"
  fi
fi

# Deploy with the circuit verification key (constructor arg)
VK_HEX=$(xxd -p "$ROOT_DIR/circuits/phantomcode/target/vk/vk" | tr -d '\n')
ULTRAHONK_VERIFIER_ID=$(stellar contract deploy \
  --wasm "$VERIFIER_WASM" \
  --source "$DEPLOYER" \
  --network "$NETWORK" \
  -- --vk_bytes "$VK_HEX" \
  2>&1 | tail -1)
echo "  UltraHonk Verifier: $ULTRAHONK_VERIFIER_ID"

# ── Step 3c: Deploy ed25519 verifier contract ──────────────────────

echo ""
echo "Step 3c: Deploying ed25519 verifier contract..."
ED25519_DIR="$ROOT_DIR/contracts/ed25519_verifier"
cd "$ED25519_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

ED25519_WASM="$ED25519_DIR/target/wasm32-unknown-unknown/release/ed25519_verifier.wasm"
if stellar contract optimize --wasm "$ED25519_WASM" 2>/dev/null; then
  OPT_ED25519="${ED25519_WASM%.wasm}.optimized.wasm"
  if [ -f "$OPT_ED25519" ]; then
    ED25519_WASM="$OPT_ED25519"
  fi
fi

ED25519_VERIFIER_ID=$(stellar contract deploy \
  --wasm "$ED25519_WASM" \
  --source "$DEPLOYER" \
  --network "$NETWORK" \
  2>&1 | tail -1)
echo "  Ed25519 Verifier: $ED25519_VERIFIER_ID"

# ── Step 4: Set SAC admin to the game contract ──────────────────────
# The game contract needs to be the SAC admin so it can mint signup bonuses.
# We do this by calling set_admin on the SAC from the issuer account.

echo ""
echo "Step 4: Setting SAC admin to game contract..."
stellar contract invoke \
  --id "$PHANTOM_SAC_ID" \
  --source "$ISSUER_NAME" \
  --network "$NETWORK" \
  -- set_admin \
  --new_admin "$PHANTOM_CONTRACT_ID"
echo "  SAC admin set to game contract"

# ── Step 5: Initialize contract ─────────────────────────────────────

echo ""
echo "Step 5: Initializing contract..."

# Use the UltraHonk verifier deployed in step 3b, or override via env var.
VERIFIER_ID="${VERIFIER_CONTRACT_ID:-$ULTRAHONK_VERIFIER_ID}"

stellar contract invoke \
  --id "$PHANTOM_CONTRACT_ID" \
  --source "$DEPLOYER" \
  --network "$NETWORK" \
  -- initialize \
  --config "{
    \"admin\": \"$DEPLOYER_ADDRESS\",
    \"token_id\": \"$PHANTOM_SAC_ID\",
    \"verifier_id\": \"$VERIFIER_ID\",
    \"max_exposure_bp\": $MAX_EXPOSURE_BP,
    \"timeout_ledgers\": $TIMEOUT_LEDGERS,
    \"abandon_fee_bp\": 500,
    \"signup_bonus_amount\": \"$SIGNUP_BONUS_AMOUNT\",
    \"tier_novice\": {
      \"max_guesses\": 10,
      \"min_wager\": \"100000000\",
      \"max_wager\": \"100000000\",
      \"base_multiplier\": 200
    },
    \"tier_standard\": {
      \"max_guesses\": 7,
      \"min_wager\": \"500000000\",
      \"max_wager\": \"500000000\",
      \"base_multiplier\": 500
    },
    \"tier_expert\": {
      \"max_guesses\": 5,
      \"min_wager\": \"2000000000\",
      \"max_wager\": \"2000000000\",
      \"base_multiplier\": 1000
    }
  }"
echo "  Contract initialized"

# ── Step 6: (Vault seeding no longer needed — payouts are minted) ──

# ── Step 7: Write .env files ─────────────────────────────────────────

echo ""
echo "Step 7: Writing environment files..."

cat > "$ROOT_DIR/.env.testnet" << EOF
# PhantomCode — Testnet Configuration
# Generated by bootstrap-testnet.sh at $(date -u +"%Y-%m-%dT%H:%M:%SZ")

# Network
VITE_STELLAR_NETWORK=testnet
VITE_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
VITE_STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015

# Contracts
VITE_PHANTOM_CONTRACT_ID=$PHANTOM_CONTRACT_ID
VITE_PHANTOM_SAC_ID=$PHANTOM_SAC_ID
VITE_VERIFIER_CONTRACT_ID=$VERIFIER_ID

# PHANTOM Token
VITE_PHANTOM_ASSET=$PHANTOM_ASSET

# Smart Account Kit (set these manually)
VITE_ACCOUNT_WASM_HASH=${ACCOUNT_WASM_HASH:-}
VITE_WEBAUTHN_VERIFIER_ADDRESS=${WEBAUTHN_VERIFIER_ADDRESS:-}

# Ed25519 Session Key Verifier
VITE_ED25519_VERIFIER_ADDRESS=$ED25519_VERIFIER_ID

# Deployer (admin)
VITE_ADMIN_ADDRESS=$DEPLOYER_ADDRESS
EOF

echo "  .env.testnet written"

# Worker vars
cat > "$ROOT_DIR/.dev.vars.testnet" << EOF
# PhantomCode — Worker Testnet Variables
# Generated by bootstrap-testnet.sh at $(date -u +"%Y-%m-%dT%H:%M:%SZ")

STELLAR_RPC_URL=https://soroban-testnet.stellar.org
STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
PHANTOM_CONTRACT_ID=$PHANTOM_CONTRACT_ID
PHANTOM_SAC_ID=$PHANTOM_SAC_ID
ACCOUNT_WASM_HASH=${ACCOUNT_WASM_HASH:-}
WEBAUTHN_VERIFIER_ADDRESS=${WEBAUTHN_VERIFIER_ADDRESS:-}
ED25519_VERIFIER_ADDRESS=$ED25519_VERIFIER_ID
EOF

echo "  .dev.vars.testnet written"

# Copy to active env if no existing .env.local
if [ ! -f "$ROOT_DIR/.env.local" ]; then
  cp "$ROOT_DIR/.env.testnet" "$ROOT_DIR/.env.local"
  echo "  .env.local created (copy of .env.testnet)"
fi

if [ ! -f "$ROOT_DIR/.dev.vars" ]; then
  cp "$ROOT_DIR/.dev.vars.testnet" "$ROOT_DIR/.dev.vars"
  echo "  .dev.vars created (copy of .dev.vars.testnet)"
fi

# ── Done ─────────────────────────────────────────────────────────────

echo ""
echo "============================================"
echo "  Testnet Bootstrap Complete!"
echo "============================================"
echo ""
echo "  Contract:         $PHANTOM_CONTRACT_ID"
echo "  PHANTOM SAC:      $PHANTOM_SAC_ID"
echo "  PHANTOM Asset:    $PHANTOM_ASSET"
echo "  Admin:            $DEPLOYER_ADDRESS"
echo "  UltraHonk Verifier: $ULTRAHONK_VERIFIER_ID"
echo "  Ed25519 Verifier: $ED25519_VERIFIER_ID"
echo "  Verifier (cfg):   $VERIFIER_ID"
echo ""
echo "  Frontend env: .env.testnet"
echo "  Worker env:   .dev.vars.testnet"
echo ""
echo "Next steps:"
echo "  1. Copy .env.testnet to .env.local and .dev.vars.testnet to .dev.vars"
echo "  2. Set VITE_ACCOUNT_WASM_HASH and VITE_WEBAUTHN_VERIFIER_ADDRESS (Smart Account Kit)"
echo "  3. Start dev: pnpm dev"
echo ""
