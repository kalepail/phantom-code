#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
BASE_URL="${BASE_URL:-http://localhost:5173}"
BASE_PORT="$(
  node -e 'const url = new URL(process.argv[1]); process.stdout.write(url.port || (url.protocol === "https:" ? "443" : "80"));' \
    "$BASE_URL"
)"
OUTPUT_DIR="${AGENT_BROWSER_OUTPUT_DIR:-$ROOT_DIR/test-results/e2e-smoke}"
DEV_SERVER_LOG="$OUTPUT_DIR/dev-server.log"
DEV_SERVER_PID=""
STARTED_DEV_SERVER=0
SKIP_DEV_SERVER="${SKIP_DEV_SERVER:-0}"

cleanup() {
  if [ "$STARTED_DEV_SERVER" -eq 1 ] && [ -n "$DEV_SERVER_PID" ]; then
    kill "$DEV_SERVER_PID" >/dev/null 2>&1 || true
    wait "$DEV_SERVER_PID" 2>/dev/null || true
  fi
}

wait_for_ready() {
  local attempts="${1:-60}"
  for _ in $(seq 1 "$attempts"); do
    if curl -sf "$BASE_URL" >/dev/null 2>&1; then
      return 0
    fi

    if [ "$STARTED_DEV_SERVER" -eq 1 ] && ! kill -0 "$DEV_SERVER_PID" >/dev/null 2>&1; then
      return 1
    fi

    sleep 2
  done

  return 1
}

show_listener() {
  lsof -nP -iTCP:"$BASE_PORT" -sTCP:LISTEN 2>/dev/null || true
}

trap cleanup EXIT

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"

if [ "${1:-}" = "--" ]; then
  shift
fi

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  node "$SCRIPT_DIR/e2e-smoke.mjs" "$@"
  exit 0
fi

if [ "$SKIP_DEV_SERVER" = "1" ]; then
  echo "Using externally managed dev server at $BASE_URL"
elif curl -sf "$BASE_URL" >/dev/null 2>&1; then
  echo "Using existing dev server at $BASE_URL"
else
  if show_listener | grep -q .; then
    echo "Port $BASE_PORT is already in use, but $BASE_URL is not responding." >&2
    show_listener >&2
    exit 1
  fi

  echo "Starting dev server at $BASE_URL"
  (
    cd "$ROOT_DIR"
    pnpm dev
  ) >"$DEV_SERVER_LOG" 2>&1 &
  DEV_SERVER_PID="$!"
  STARTED_DEV_SERVER=1

  if ! wait_for_ready 60; then
    echo "Dev server did not become ready. See $DEV_SERVER_LOG" >&2
    if [ -f "$DEV_SERVER_LOG" ]; then
      tail -n 200 "$DEV_SERVER_LOG" >&2
    fi
    exit 1
  fi
fi

cd "$ROOT_DIR"
node "$SCRIPT_DIR/e2e-smoke.mjs" \
  --base-url "$BASE_URL" \
  --output-dir "$OUTPUT_DIR" \
  "$@"
