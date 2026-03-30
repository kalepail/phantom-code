#!/usr/bin/env bash
set -euo pipefail

# ── PhantomCode — Verify Fresh Contract Deployment ────────────────────
#
# Confirms that a deployed phantom_game contract is the expected
# upgradeable generation and that its on-chain config matches the
# generated env files.
#
# Usage:
#   ./scripts/verify-contract-deployment.sh mainnet
#   ./scripts/verify-contract-deployment.sh testnet
#
# Optional environment variables:
#   SOURCE   - Stellar CLI identity used for read-only invokes

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
NETWORK="${1:-}"

if [ -z "$NETWORK" ]; then
  echo "Usage: $0 <mainnet|testnet>" >&2
  exit 1
fi

case "$NETWORK" in
  mainnet)
    ENV_FILE="$ROOT_DIR/.env.mainnet"
    CLI_NETWORK="phantomcode-mainnet"
    SOURCE="${SOURCE:-phantomcode-mainnet-admin}"
    ;;
  testnet)
    ENV_FILE="$ROOT_DIR/.env.testnet"
    CLI_NETWORK="testnet"
    SOURCE="${SOURCE:-${STELLAR_DEPLOYER:-deployer}}"
    ;;
  *)
    echo "Unsupported network: $NETWORK" >&2
    exit 1
    ;;
esac

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: Missing env file: $ENV_FILE" >&2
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

PHANTOM_CONTRACT_ID="$(read_env_value "$ENV_FILE" VITE_PHANTOM_CONTRACT_ID)"
PHANTOM_SAC_ID="$(read_env_value "$ENV_FILE" VITE_PHANTOM_SAC_ID)"
VERIFIER_CONTRACT_ID="$(read_env_value "$ENV_FILE" VITE_VERIFIER_CONTRACT_ID)"
ADMIN_ADDRESS="$(read_env_value "$ENV_FILE" VITE_ADMIN_ADDRESS)"
RESOLVER_ADDRESS="$(read_env_value "$ENV_FILE" VITE_RESOLVER_ADDRESS)"

echo "============================================"
echo "  PhantomCode — Contract Verification"
echo "============================================"
echo "  Network:  $NETWORK"
echo "  Source:   $SOURCE"
echo "  Contract: $PHANTOM_CONTRACT_ID"

VERSION_OUTPUT=$(stellar contract invoke \
  --id "$PHANTOM_CONTRACT_ID" \
  --source "$SOURCE" \
  --network "$CLI_NETWORK" \
  -- version 2>&1 | tail -1)
VERSION_VALUE="$(printf "%s" "$VERSION_OUTPUT" | tr -d '"')"

if [ "$VERSION_VALUE" != "2" ]; then
  echo "ERROR: Expected contract version 2, got: $VERSION_OUTPUT" >&2
  exit 1
fi
echo "  Version check passed"

CONFIG_OUTPUT=$(stellar contract invoke \
  --id "$PHANTOM_CONTRACT_ID" \
  --source "$SOURCE" \
  --network "$CLI_NETWORK" \
  -- get_config 2>&1)

for expected in "$ADMIN_ADDRESS" "$RESOLVER_ADDRESS" "$PHANTOM_SAC_ID" "$VERIFIER_CONTRACT_ID"; do
  if ! printf "%s" "$CONFIG_OUTPUT" | grep -Fq "$expected"; then
    echo "ERROR: get_config output did not contain expected value: $expected" >&2
    exit 1
  fi
done
echo "  Config check passed"

echo "Verification complete"
