#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Deploy Worker From Generated Env Files ──────────────
#
# Uses the generated .env.<network> and .dev.vars.<network> files as the
# source of truth for Cloudflare Worker runtime configuration, so the
# deployed worker always matches the fresh contract stack.
#
# Usage:
#   ./scripts/deploy-worker.sh mainnet
#   ./scripts/deploy-worker.sh mainnet --dry-run
#
# Notes:
#   - Non-secret worker vars are passed via repeated --var flags.
#   - CHANNELS_API_KEY and ADMIN_SECRET_KEY are uploaded via --secrets-file.
#   - wrangler.jsonc intentionally no longer hardcodes contract IDs.
#   - The script builds first, then deploys the generated Worker artifact.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
NETWORK="${1:-mainnet}"
DRY_RUN="${2:-}"

case "$NETWORK" in
  mainnet)
    FRONTEND_ENV_FILE="$ROOT_DIR/.env.mainnet"
    WORKER_ENV_FILE="$ROOT_DIR/.dev.vars.mainnet"
    W_WORKER_NAME="phantomcode"
    ;;
  testnet)
    FRONTEND_ENV_FILE="$ROOT_DIR/.env.testnet"
    WORKER_ENV_FILE="$ROOT_DIR/.dev.vars.testnet"
    W_WORKER_NAME="phantomcode-testnet"
    ;;
  *)
    echo "Unsupported network: $NETWORK" >&2
    exit 1
    ;;
esac

if [ ! -f "$FRONTEND_ENV_FILE" ]; then
  echo "ERROR: Missing frontend env file: $FRONTEND_ENV_FILE" >&2
  exit 1
fi
if [ ! -f "$WORKER_ENV_FILE" ]; then
  echo "ERROR: Missing worker env file: $WORKER_ENV_FILE" >&2
  exit 1
fi

read_env_value() {
  local file="$1"
  local key="$2"
  local value
  value=$(grep -E "^${key}=" "$file" | tail -1 | cut -d'=' -f2- || true)
  if [ -z "$value" ]; then
    echo "ERROR: Missing ${key} in ${file}" >&2
    exit 1
  fi
  printf "%s" "$value"
}

read_env_value_optional() {
  local file="$1"
  local key="$2"
  grep -E "^${key}=" "$file" | tail -1 | cut -d'=' -f2- || true
}

STELLAR_RPC_URL="$(read_env_value "$WORKER_ENV_FILE" STELLAR_RPC_URL)"
STELLAR_NETWORK_PASSPHRASE="$(read_env_value "$WORKER_ENV_FILE" STELLAR_NETWORK_PASSPHRASE)"
PHANTOM_CONTRACT_ID="$(read_env_value "$WORKER_ENV_FILE" PHANTOM_CONTRACT_ID)"
PHANTOM_SAC_ID="$(read_env_value "$WORKER_ENV_FILE" PHANTOM_SAC_ID)"
VERIFIER_CONTRACT_ID="$(read_env_value "$WORKER_ENV_FILE" VERIFIER_CONTRACT_ID)"
SESSION_POLICY_CONTRACT_ID="$(read_env_value "$WORKER_ENV_FILE" SESSION_POLICY_CONTRACT_ID)"
ACCOUNT_WASM_HASH="$(read_env_value_optional "$WORKER_ENV_FILE" ACCOUNT_WASM_HASH)"
WEBAUTHN_VERIFIER_ADDRESS="$(read_env_value_optional "$WORKER_ENV_FILE" WEBAUTHN_VERIFIER_ADDRESS)"
ED25519_VERIFIER_ADDRESS="$(read_env_value "$WORKER_ENV_FILE" ED25519_VERIFIER_ADDRESS)"
CHANNELS_BASE_URL="$(read_env_value "$WORKER_ENV_FILE" CHANNELS_BASE_URL)"
CHANNELS_API_KEY="$(read_env_value_optional "$WORKER_ENV_FILE" CHANNELS_API_KEY)"
ADMIN_SECRET_KEY="$(read_env_value_optional "$WORKER_ENV_FILE" ADMIN_SECRET_KEY)"

if [ "$DRY_RUN" = "--dry-run" ]; then
  if [ -z "$CHANNELS_API_KEY" ]; then
    CHANNELS_API_KEY="dry-run-placeholder"
  fi
  if [ -z "$ADMIN_SECRET_KEY" ]; then
    ADMIN_SECRET_KEY="dry-run-placeholder"
  fi
  ARGS+=(--dry-run)
fi

for required_secret in CHANNELS_API_KEY ADMIN_SECRET_KEY; do
  case "$required_secret" in
    CHANNELS_API_KEY)
      value="$CHANNELS_API_KEY"
      ;;
    ADMIN_SECRET_KEY)
      value="$ADMIN_SECRET_KEY"
      ;;
  esac
  if [ -z "$value" ] || [ "$value" = "FILL_ME_IN" ]; then
    echo "ERROR: ${required_secret} must be set in ${WORKER_ENV_FILE}" >&2
    exit 1
  fi
done

SECRETS_FILE="$(mktemp)"
trap 'rm -f "$SECRETS_FILE"' EXIT
cat > "$SECRETS_FILE" <<EOF
CHANNELS_API_KEY=$CHANNELS_API_KEY
ADMIN_SECRET_KEY=$ADMIN_SECRET_KEY
EOF

echo "============================================"
echo "  PhantomCode — Worker Deploy"
echo "============================================"
echo "  Network:  $NETWORK"
echo "  Worker:   $W_WORKER_NAME"
echo "  Contract: $PHANTOM_CONTRACT_ID"

cd "$ROOT_DIR"
echo ""
echo "Building production bundle..."
npm run build

GENERATED_CONFIG="$ROOT_DIR/dist/phantomcode/wrangler.json"
GENERATED_ENTRY="$ROOT_DIR/dist/phantomcode/index.js"
if [ ! -f "$GENERATED_CONFIG" ] || [ ! -f "$GENERATED_ENTRY" ]; then
  echo "ERROR: Generated worker artifact missing. Expected $GENERATED_CONFIG and $GENERATED_ENTRY" >&2
  exit 1
fi

ARGS=(
  deploy "$GENERATED_ENTRY"
  --config "$GENERATED_CONFIG"
  --cwd "$ROOT_DIR/dist/phantomcode"
  --name "$W_WORKER_NAME"
  --var "STELLAR_RPC_URL:$STELLAR_RPC_URL"
  --var "STELLAR_NETWORK_PASSPHRASE:$STELLAR_NETWORK_PASSPHRASE"
  --var "PHANTOM_CONTRACT_ID:$PHANTOM_CONTRACT_ID"
  --var "PHANTOM_SAC_ID:$PHANTOM_SAC_ID"
  --var "VERIFIER_CONTRACT_ID:$VERIFIER_CONTRACT_ID"
  --var "SESSION_POLICY_CONTRACT_ID:$SESSION_POLICY_CONTRACT_ID"
  --var "ACCOUNT_WASM_HASH:$ACCOUNT_WASM_HASH"
  --var "WEBAUTHN_VERIFIER_ADDRESS:$WEBAUTHN_VERIFIER_ADDRESS"
  --var "ED25519_VERIFIER_ADDRESS:$ED25519_VERIFIER_ADDRESS"
  --var "CHANNELS_BASE_URL:$CHANNELS_BASE_URL"
  --secrets-file "$SECRETS_FILE"
  --message "phantomcode ${NETWORK} deploy for ${PHANTOM_CONTRACT_ID}"
)

npx wrangler "${ARGS[@]}"
