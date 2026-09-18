#!/bin/bash

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

export MODEL_PROXY_BACKEND="${MODEL_PROXY_BACKEND:-codex}"
export MODEL_PROXY_PORT="${MODEL_PROXY_PORT:-49280}"
export MODEL_PROXY_HOST="${MODEL_PROXY_HOST:-127.0.0.1}"
export NX_DAEMON="${NX_DAEMON:-false}"
export VITE_CJS_IGNORE_WARNING="${VITE_CJS_IGNORE_WARNING:-true}"
export AGLIT_DEV_NODE_OLD_SPACE_MB="${AGLIT_DEV_NODE_OLD_SPACE_MB:-1536}"
# The canonical `pnpm run dev` stack owns the shared localhost Public API ports. Ad-hoc
# production-backed Wrangler probes may reuse them only when this stack is not running.
export AGLIT_PUBLIC_API_DEV_PRIORITY="${AGLIT_PUBLIC_API_DEV_PRIORITY:-100}"

PUBLIC_API_PORT="${AGLIT_LOCAL_PUBLIC_API_PORT:-${PUBLIC_API_PORT:-8787}}"
SUBDOMAIN_HOST_PROXY_PORT="${AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT:-8788}"
SUBDOMAIN_WORKER_PORT="${AGLIT_LOCAL_SUBDOMAIN_UPSTREAM_PORT:-8789}"
DEV_STACK_LOCK_DIR="${TMPDIR:-/tmp}/aglit-ai-public-api-dev.lock"
DEV_STACK_LOCK_OWNER="$DEV_STACK_LOCK_DIR/owner-pid"
DEV_STACK_LOCK_OWNED=0
# Optional explicit physical-device ingress; never open a default listener.
DEVICE_PROXY_CONFIG="$(node "$PROJECT_ROOT/scripts/dev/local-aglit-dev-device-proxy-config.js")"
DEVICE_PROXY_ENABLED=0
DEVICE_PROXY_ONLY=0
case "${1:-}" in
  '') ;;
  --device-proxy-only) DEVICE_PROXY_ONLY=1 ;;
  *) echo 'Unknown Public API stack option' >&2; exit 1 ;;
esac
if (( $# > 1 )); then echo 'Unexpected Public API stack arguments' >&2; exit 1; fi
if [[ "$DEVICE_PROXY_CONFIG" != "disabled" ]]; then
  read -r DEVICE_PROXY_HOST DEVICE_PROXY_PORT DEVICE_PROXY_PEER DEVICE_PROXY_UPSTREAM <<< "$DEVICE_PROXY_CONFIG"
  DEVICE_PROXY_ENABLED=1
fi
if [[ "$DEVICE_PROXY_ONLY" == "1" ]]; then
  if [[ "$DEVICE_PROXY_ENABLED" != "1" ]]; then echo 'Proxy-only supervisor requires explicit device ingress configuration' >&2; exit 1; fi
  DEV_STACK_LOCK_DIR="${TMPDIR:-/tmp}/aglit-ai-device-proxy-${DEVICE_PROXY_PORT}.lock"
  DEV_STACK_LOCK_OWNER="$DEV_STACK_LOCK_DIR/owner-pid"
fi

is_port_listening() {
  lsof -tiTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

is_public_api_stack_healthy() {
  is_port_listening "$PUBLIC_API_PORT" &&
    is_port_listening "$SUBDOMAIN_HOST_PROXY_PORT" &&
    is_port_listening "$SUBDOMAIN_WORKER_PORT"
}

is_requested_stack_healthy() {
  if [[ "$DEVICE_PROXY_ONLY" == "1" ]]; then
    node "$PROJECT_ROOT/scripts/dev/local-aglit-dev-device-proxy-config.js" --check
    return $?
  fi
  is_public_api_stack_healthy || return 1
  if [[ "$DEVICE_PROXY_ENABLED" == "1" ]]; then
    node "$PROJECT_ROOT/scripts/dev/local-aglit-dev-device-proxy-config.js" --check || return 1
  fi
  if [[ "${AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY:-1}" == "1" ]]; then
    is_port_listening "$MODEL_PROXY_PORT" || return 1
  fi
}

release_dev_stack_lock() {
  if [[ "$DEV_STACK_LOCK_OWNED" != "1" ]]; then
    return
  fi
  local recorded_owner=""
  recorded_owner="$(cat "$DEV_STACK_LOCK_OWNER" 2>/dev/null || true)"
  if [[ "$recorded_owner" == "$$" ]]; then
    rm -f "$DEV_STACK_LOCK_OWNER"
    rmdir "$DEV_STACK_LOCK_DIR" 2>/dev/null || true
  fi
  DEV_STACK_LOCK_OWNED=0
}

acquire_dev_stack_lock() {
  local wait_seconds="${AGLIT_PUBLIC_API_DEV_LOCK_WAIT_SECONDS:-180}"
  local second=0
  while (( second < wait_seconds )); do
    if mkdir "$DEV_STACK_LOCK_DIR" 2>/dev/null; then
      printf '%s\n' "$$" > "$DEV_STACK_LOCK_OWNER"
      DEV_STACK_LOCK_OWNED=1
      return 0
    fi

    local owner_pid=""
    owner_pid="$(cat "$DEV_STACK_LOCK_OWNER" 2>/dev/null || true)"
    if [[ "$owner_pid" =~ ^[0-9]+$ ]] && ! kill -0 "$owner_pid" 2>/dev/null; then
      rm -f "$DEV_STACK_LOCK_OWNER"
      rmdir "$DEV_STACK_LOCK_DIR" 2>/dev/null || true
      continue
    fi

    if is_requested_stack_healthy; then
      echo "Reusing shared local Public API stack (owner PID ${owner_pid:-unknown})."
      exit 0
    fi

    if (( second == 0 )); then
      echo "Shared local Public API stack is starting; waiting for its owner instead of launching duplicates..."
    fi
    sleep 1
    second=$((second + 1))
  done

  echo "Shared local Public API stack owner did not become healthy within ${wait_seconds}s; refusing to launch a duplicate." >&2
  exit 1
}

# A healthy stack without a launcher still needs an owner to notice later worker loss.
# Lock contention reuses the existing supervisor; a newly acquired owner monitors services.
acquire_dev_stack_lock
trap release_dev_stack_lock EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

if [[ "$AGLIT_DEV_NODE_OLD_SPACE_MB" != "0" && "${NODE_OPTIONS:-}" != *"--max-old-space-size="* ]]; then
  export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=$AGLIT_DEV_NODE_OLD_SPACE_MB"
fi

cd "$PROJECT_ROOT"

# Each service has its own recovery loop. Losing the public owner must not kill the
# model proxy (and active providers), or leave a live wrapper holding an idle lock.
stop_owned_tree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    stop_owned_tree "$child"
  done
  kill -TERM "$pid" 2>/dev/null || true
}

supervise_service() {
  local service="$1" child_pid="" status=0
  shift
  trap 'if [[ -n "$child_pid" ]]; then stop_owned_tree "$child_pid"; wait "$child_pid" 2>/dev/null || true; fi; exit 0' INT TERM HUP
  while true; do
    # Reuse an already-running sibling; acquire it only after its listeners disappear.
    if [[ "$service" == "public-api" ]]; then
      if is_public_api_stack_healthy; then sleep 2; continue; fi
      # A live dev-local owner handles worker exits itself. Never compete with warmup.
      if node -e 'const fs=require("fs");try {const lock=JSON.parse(fs.readFileSync(".dev-locks/public-api-dev.lock.json","utf8"));process.kill(lock.pid,0)} catch {process.exit(1)}'; then
        sleep 2
        continue
      fi
    elif [[ "$service" == "device-proxy" ]]; then
      # A foreign listener is never silently adopted as a trusted ingress.
      if is_port_listening "$DEVICE_PROXY_PORT"; then
        echo "Device proxy port is already occupied; refusing to adopt its owner." >&2
        exit 1
      fi
    elif is_port_listening "$MODEL_PROXY_PORT"; then
      sleep 2
      continue
    fi
    echo "[$(date -u +%FT%TZ)] Starting missing $service service."
    "$@" &
    child_pid=$!
    status=0
    wait "$child_pid" || status=$?
    child_pid=""
    echo "[$(date -u +%FT%TZ)] $service exited ($status); retrying in 2s." >&2
    sleep 2
  done
}

supervisor_pids=()
stop_stack() {
  trap '' INT TERM HUP
  for pid in "${supervisor_pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  for pid in "${supervisor_pids[@]}"; do wait "$pid" 2>/dev/null || true; done
}
trap 'stop_stack; exit 130' INT
trap 'stop_stack; exit 143' TERM HUP

if [[ "$DEVICE_PROXY_ONLY" != "1" ]]; then
  supervise_service public-api pnpm --filter @aglit-ai/public-api run dev &
  supervisor_pids+=("$!")
fi
if [[ "$DEVICE_PROXY_ONLY" != "1" && "${AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY:-1}" == "1" ]]; then
  supervise_service model-proxy pnpm exec tsx packages/model-proxy-service/src/server.ts &
  supervisor_pids+=("$!")
fi
if [[ "$DEVICE_PROXY_ENABLED" == "1" ]]; then
  supervise_service device-proxy node scripts/dev/local-aglit-dev-device-proxy.js "$DEVICE_PROXY_HOST" "$DEVICE_PROXY_PORT" "$DEVICE_PROXY_PEER" "$DEVICE_PROXY_UPSTREAM" &
  supervisor_pids+=("$!")
fi

wait
