#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Mainnet Bootstrap ──────────────────────────────────
#
# Deploys everything to Stellar mainnet:
#   1. PHANTOM SAC token
#   2. UltraHonk ZK verifier
#   3. Ed25519 session-key verifier
#   4. Phantom session policy
#   5. phantom_game contract
#   6. SAC admin → game contract
#
# Reads ADMIN_SECRET_KEY from .dev.vars.mainnet.
# The admin key is used as deployer, issuer, admin, AND resolver.
#
# Prerequisites:
#   - Stellar CLI installed
#   - Admin account funded with XLM on mainnet
#   - .dev.vars.mainnet has ADMIN_SECRET_KEY filled in
#
# Usage:
#   ./scripts/bootstrap-mainnet.sh

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

confirm_or_skip() {
  local prompt="$1"
  if [ "${PHANTOMCODE_FORCE:-0}" = "1" ]; then
    echo "$prompt yes (PHANTOMCODE_FORCE=1)"
    return 0
  fi

  read -p "$prompt" -n 1 -r
  echo
  [[ $REPLY =~ ^[Yy]$ ]]
}

# ── Network config ────────────────────────────────────────────────────

RPC_URL="https://rpc.lightsail.network"
NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015"
NETWORK_NAME="phantomcode-mainnet"

# Tier config (same as testnet)
SIGNUP_BONUS_AMOUNT="${SIGNUP_BONUS_AMOUNT:-10000000000}"   # 1,000 PHANTOM (7 decimals)
TIMEOUT_LEDGERS="${TIMEOUT_LEDGERS:-720}"                   # ~1 hour
INCLUSION_FEE="${INCLUSION_FEE:-1000000}"                  # 0.1 XLM for mainnet submissions

# ── Read admin secret from .dev.vars.mainnet ──────────────────────────

DEV_VARS="$ROOT_DIR/.dev.vars.mainnet"
if [ ! -f "$DEV_VARS" ]; then
  echo "ERROR: $DEV_VARS not found. Create it first."
  exit 1
fi

ADMIN_SECRET=$(grep '^ADMIN_SECRET_KEY=' "$DEV_VARS" | cut -d'=' -f2-)
if [ -z "$ADMIN_SECRET" ] || [ "$ADMIN_SECRET" = "FILL_ME_IN" ]; then
  echo "ERROR: ADMIN_SECRET_KEY not set in $DEV_VARS"
  exit 1
fi

echo "============================================"
echo "  PhantomCode — MAINNET Bootstrap"
echo "============================================"
echo ""
echo "  RPC:        $RPC_URL"
echo "  Network:    mainnet"
echo ""

# ── Step 0: Configure network & identity ──────────────────────────────

echo "Step 0: Configuring Stellar CLI..."

stellar network add --global "$NETWORK_NAME" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" 2>/dev/null || true

IDENTITY="phantomcode-mainnet-admin"
ISSUER_NAME="${ISSUER_NAME:-phantomcode-mainnet-issuer-$(date -u +%Y%m%d%H%M%S)}"

# Import the admin key (remove first if it already exists)
stellar keys rm --global "$IDENTITY" 2>/dev/null || true
echo "$ADMIN_SECRET" | stellar keys add --global "$IDENTITY" --secret-key

ADMIN_ADDRESS=$(stellar keys address "$IDENTITY")
echo "  Admin/Deployer/Resolver: $ADMIN_ADDRESS"
echo "  Planned issuer identity: $ISSUER_NAME"

# ── Balance check ─────────────────────────────────────────────────────

echo ""
echo "Checking account balance..."
BALANCE_JSON=$(stellar contract invoke \
  --id CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA \
  --source "$IDENTITY" \
  --network "$NETWORK_NAME" \
  -- balance --id "$ADMIN_ADDRESS" 2>&1 || echo "FAIL")

if [ "$BALANCE_JSON" = "FAIL" ]; then
  echo "WARNING: Could not check balance. Make sure the account is funded."
  echo ""
  if ! confirm_or_skip "Continue anyway? (y/N) "; then
    exit 1
  fi
else
  # Balance is in stroops (7 decimals for XLM)
  BALANCE_STROOPS=$(echo "$BALANCE_JSON" | tr -d '"')
  BALANCE_XLM=$(echo "scale=2; $BALANCE_STROOPS / 10000000" | bc 2>/dev/null || echo "$BALANCE_STROOPS stroops")
  echo "  Balance: $BALANCE_XLM XLM"
  if [ "$BALANCE_STROOPS" -lt 1000000000 ] 2>/dev/null; then
    echo "WARNING: Balance may be too low for deploying ~5 contracts."
    if ! confirm_or_skip "Continue? (y/N) "; then
      exit 1
    fi
  fi
fi

# ── Confirmation ──────────────────────────────────────────────────────

echo ""
echo "This will deploy contracts to MAINNET using real XLM."
if ! confirm_or_skip "Proceed? (y/N) "; then
  echo "Aborted."
  exit 0
fi

# ── Step 1: Create and fund fresh PHANTOM issuer ──────────────────────

echo ""
echo "Step 1: Creating fresh PHANTOM issuer..."

stellar keys generate --global "$ISSUER_NAME" 2>/dev/null || true
ISSUER_ADDRESS=$(stellar keys address "$ISSUER_NAME")
echo "  Issuer: $ISSUER_ADDRESS"

stellar tx new create-account \
  --source "$IDENTITY" \
  --destination "$ISSUER_ADDRESS" \
  --starting-balance 20000000 \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" 2>/dev/null || true

PHANTOM_ASSET="PHANTOM:$ISSUER_ADDRESS"

echo ""
echo "Step 2: Deploying PHANTOM SAC token..."

stellar contract asset deploy \
  --asset "$PHANTOM_ASSET" \
  --source "$ISSUER_NAME" \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" 2>/dev/null || true

PHANTOM_SAC_ID=$(stellar contract id asset \
  --asset "$PHANTOM_ASSET" \
  --network "$NETWORK_NAME" \
  2>&1 | tail -1)
echo "  PHANTOM Asset:  $PHANTOM_ASSET"
echo "  PHANTOM SAC:    $PHANTOM_SAC_ID"

# ── Step 3: Deploy UltraHonk ZK proof verifier ───────────────────────

echo ""
echo "Step 3: Building & deploying UltraHonk verifier..."

VERIFIER_DIR="$ROOT_DIR/contracts/ultrahonk_verifier"
cd "$VERIFIER_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

VERIFIER_WASM="$VERIFIER_DIR/target/wasm32-unknown-unknown/release/ultrahonk_verifier.wasm"
if stellar contract optimize --wasm "$VERIFIER_WASM" 2>/dev/null; then
  OPT="${VERIFIER_WASM%.wasm}.optimized.wasm"
  [ -f "$OPT" ] && VERIFIER_WASM="$OPT"
fi

VK_HEX=$(xxd -p "$ROOT_DIR/circuits/phantomcode/target/vk/vk" | tr -d '\n')
ULTRAHONK_VERIFIER_ID=$(stellar contract deploy \
  --wasm "$VERIFIER_WASM" \
  --source "$IDENTITY" \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" \
  -- --vk_bytes "$VK_HEX" \
  2>&1 | tail -1)
echo "  UltraHonk Verifier: $ULTRAHONK_VERIFIER_ID"

# ── Step 4: Deploy Ed25519 session-key verifier ──────────────────────

echo ""
echo "Step 4: Building & deploying Ed25519 verifier..."

ED25519_DIR="$ROOT_DIR/contracts/ed25519_verifier"
cd "$ED25519_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

ED25519_WASM="$ED25519_DIR/target/wasm32-unknown-unknown/release/ed25519_verifier.wasm"
if stellar contract optimize --wasm "$ED25519_WASM" 2>/dev/null; then
  OPT="${ED25519_WASM%.wasm}.optimized.wasm"
  [ -f "$OPT" ] && ED25519_WASM="$OPT"
fi

ED25519_VERIFIER_ID=$(stellar contract deploy \
  --wasm "$ED25519_WASM" \
  --source "$IDENTITY" \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" \
  2>&1 | tail -1)
echo "  Ed25519 Verifier: $ED25519_VERIFIER_ID"

# ── Step 5: Deploy Phantom session policy ─────────────────────────────

echo ""
echo "Step 5: Building & deploying session policy..."

SESSION_POLICY_DIR="$ROOT_DIR/contracts/phantom_session_policy"
cd "$SESSION_POLICY_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

SESSION_POLICY_WASM="$SESSION_POLICY_DIR/target/wasm32-unknown-unknown/release/phantom_session_policy.wasm"
if stellar contract optimize --wasm "$SESSION_POLICY_WASM" 2>/dev/null; then
  OPT="${SESSION_POLICY_WASM%.wasm}.optimized.wasm"
  [ -f "$OPT" ] && SESSION_POLICY_WASM="$OPT"
fi

SESSION_POLICY_CONTRACT_ID=$(stellar contract deploy \
  --wasm "$SESSION_POLICY_WASM" \
  --source "$IDENTITY" \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" \
  2>&1 | tail -1)
echo "  Session Policy: $SESSION_POLICY_CONTRACT_ID"

# ── Step 6: Deploy phantom_game contract ──────────────────────────────

echo ""
echo "Step 6: Building & deploying phantom_game..."

GAME_DIR="$ROOT_DIR/contracts/phantom_game"
cd "$GAME_DIR"
cargo build --release --target wasm32-unknown-unknown
cd "$ROOT_DIR"

GAME_WASM="$GAME_DIR/target/wasm32-unknown-unknown/release/phantom_game.wasm"
if stellar contract optimize --wasm "$GAME_WASM" 2>/dev/null; then
  OPT="${GAME_WASM%.wasm}.optimized.wasm"
  [ -f "$OPT" ] && GAME_WASM="$OPT"
fi

CONFIG_JSON=$(cat <<EOF
{
  "admin": "$ADMIN_ADDRESS",
  "resolver": "$ADMIN_ADDRESS",
  "token_id": "$PHANTOM_SAC_ID",
  "verifier_id": "$ULTRAHONK_VERIFIER_ID",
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

PHANTOM_CONTRACT_ID=$(stellar contract deploy \
  --wasm "$GAME_WASM" \
  --source "$IDENTITY" \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" \
  -- --config "$CONFIG_JSON" \
  2>&1 | tail -1)
echo "  Game Contract: $PHANTOM_CONTRACT_ID"

# ── Step 7: Set SAC admin to game contract ────────────────────────────

echo ""
echo "Step 7: Transferring SAC admin to game contract..."

stellar contract invoke \
  --id "$PHANTOM_SAC_ID" \
  --source "$ISSUER_NAME" \
  --inclusion-fee "$INCLUSION_FEE" \
  --network "$NETWORK_NAME" \
  -- set_admin \
  --new_admin "$PHANTOM_CONTRACT_ID"
echo "  SAC admin set to game contract"

# ── Step 8: Write env files ───────────────────────────────────────────

echo ""
echo "Step 8: Writing environment files..."

cat > "$ROOT_DIR/.env.mainnet" << EOF
# PhantomCode — Mainnet Configuration
# Generated by bootstrap-mainnet.sh at $(date -u +"%Y-%m-%dT%H:%M:%SZ")

# Network
VITE_STELLAR_NETWORK=mainnet
VITE_STELLAR_RPC_URL=$RPC_URL
VITE_STELLAR_NETWORK_PASSPHRASE=$NETWORK_PASSPHRASE

# Contracts
VITE_PHANTOM_CONTRACT_ID=$PHANTOM_CONTRACT_ID
VITE_PHANTOM_SAC_ID=$PHANTOM_SAC_ID
VITE_VERIFIER_CONTRACT_ID=$ULTRAHONK_VERIFIER_ID
VITE_SESSION_POLICY_CONTRACT_ID=$SESSION_POLICY_CONTRACT_ID

# PHANTOM Token
VITE_PHANTOM_ASSET=$PHANTOM_ASSET
VITE_PHANTOM_ISSUER_ADDRESS=$ISSUER_ADDRESS

# Smart Account Kit (mainnet)
VITE_ACCOUNT_WASM_HASH=a12e8fa9621efd20315753bd4007d974390e31fbcb4a7ddc4dd0a0dec728bf2e
VITE_WEBAUTHN_VERIFIER_ADDRESS=CBVR2HER46Y3R2WZAE6N4KPPBE2X3IZ7SVZ6JLSJVZIPLNVTTOFJP4LQ

# Ed25519 Session Key Verifier
VITE_ED25519_VERIFIER_ADDRESS=$ED25519_VERIFIER_ID

# Admin / Resolver
VITE_ADMIN_ADDRESS=$ADMIN_ADDRESS
VITE_RESOLVER_ADDRESS=$ADMIN_ADDRESS
EOF

echo "  .env.mainnet written"

# Preserve secrets already in .dev.vars.mainnet, update contract IDs
CHANNELS_API_KEY=$(grep '^CHANNELS_API_KEY=' "$DEV_VARS" | cut -d'=' -f2- || echo "")

cat > "$ROOT_DIR/.dev.vars.mainnet" << EOF
# PhantomCode — Worker Mainnet Variables
# Generated by bootstrap-mainnet.sh at $(date -u +"%Y-%m-%dT%H:%M:%SZ")

STELLAR_RPC_URL=$RPC_URL
STELLAR_NETWORK_PASSPHRASE=$NETWORK_PASSPHRASE

# Contracts
PHANTOM_CONTRACT_ID=$PHANTOM_CONTRACT_ID
PHANTOM_SAC_ID=$PHANTOM_SAC_ID
VERIFIER_CONTRACT_ID=$ULTRAHONK_VERIFIER_ID
SESSION_POLICY_CONTRACT_ID=$SESSION_POLICY_CONTRACT_ID
PHANTOM_ISSUER_ADDRESS=$ISSUER_ADDRESS

# Smart Account Kit (mainnet)
ACCOUNT_WASM_HASH=a12e8fa9621efd20315753bd4007d974390e31fbcb4a7ddc4dd0a0dec728bf2e
WEBAUTHN_VERIFIER_ADDRESS=CBVR2HER46Y3R2WZAE6N4KPPBE2X3IZ7SVZ6JLSJVZIPLNVTTOFJP4LQ

# Ed25519 Session Key Verifier
ED25519_VERIFIER_ADDRESS=$ED25519_VERIFIER_ID

# OZ Channels (mainnet)
CHANNELS_BASE_URL=https://channels.openzeppelin.com
CHANNELS_API_KEY=$CHANNELS_API_KEY

# Admin secret key for resolve_round
ADMIN_SECRET_KEY=$ADMIN_SECRET
EOF

echo "  .dev.vars.mainnet written"

echo ""
echo "Step 9: Verifying deployed contract..."
SOURCE="$IDENTITY" "$SCRIPT_DIR/verify-contract-deployment.sh" mainnet

# ── Done ──────────────────────────────────────────────────────────────

echo ""
echo "============================================"
echo "  MAINNET Bootstrap Complete!"
echo "============================================"
echo ""
echo "  Game Contract:      $PHANTOM_CONTRACT_ID"
echo "  PHANTOM SAC:        $PHANTOM_SAC_ID"
echo "  PHANTOM Asset:      $PHANTOM_ASSET"
echo "  UltraHonk Verifier: $ULTRAHONK_VERIFIER_ID"
echo "  Ed25519 Verifier:   $ED25519_VERIFIER_ID"
echo "  Session Policy:     $SESSION_POLICY_CONTRACT_ID"
echo "  Admin/Resolver:     $ADMIN_ADDRESS"
echo "  Issuer:             $ISSUER_ADDRESS"
echo ""
echo "Next steps:"
echo "  1. Review .env.mainnet and .dev.vars.mainnet"
echo "  2. Deploy the worker from generated env files: ./scripts/deploy-worker.sh mainnet"
echo "  3. Build/deploy the frontend bundle with the same worker command"
echo ""
