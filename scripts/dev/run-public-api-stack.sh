#!/bin/bash

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

export MODEL_PROXY_BACKEND="${MODEL_PROXY_BACKEND:-codex}"
export MODEL_PROXY_PORT="${MODEL_PROXY_PORT:-49280}"
export MODEL_PROXY_HOST="${MODEL_PROXY_HOST:-127.0.0.1}"
export NX_DAEMON="${NX_DAEMON:-false}"
export VITE_CJS_IGNORE_WARNING="${VITE_CJS_IGNORE_WARNING:-true}"
export AGLIT_PUBLIC_API_DEV_LOW_RESOURCE="${AGLIT_PUBLIC_API_DEV_LOW_RESOURCE:-1}"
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

is_port_listening() {
  lsof -tiTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

is_public_api_stack_healthy() {
  is_port_listening "$PUBLIC_API_PORT" &&
    is_port_listening "$SUBDOMAIN_HOST_PROXY_PORT" &&
    is_port_listening "$SUBDOMAIN_WORKER_PORT"
}

is_requested_stack_healthy() {
  is_public_api_stack_healthy || return 1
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

if is_requested_stack_healthy; then
  echo "Reusing healthy shared local Public API stack."
  exit 0
fi

acquire_dev_stack_lock
trap release_dev_stack_lock EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

if [[ "$AGLIT_DEV_NODE_OLD_SPACE_MB" != "0" && "${NODE_OPTIONS:-}" != *"--max-old-space-size="* ]]; then
  export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=$AGLIT_DEV_NODE_OLD_SPACE_MB"
fi

NICE_PREFIX=()
if [[ "${AGLIT_PUBLIC_API_DEV_LOW_RESOURCE}" == "1" ]] && command -v nice >/dev/null 2>&1; then
  NICE_PREFIX=(nice -n "${AGLIT_DEV_NICE:-10}")
fi

cd "$PROJECT_ROOT"

public_api_healthy=0
model_proxy_healthy=0
if is_public_api_stack_healthy; then
  public_api_healthy=1
fi
if is_port_listening "$MODEL_PROXY_PORT"; then
  model_proxy_healthy=1
fi

if [[ "${AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY:-1}" != "1" ]]; then
  "${NICE_PREFIX[@]}" pnpm --filter @aglit-ai/public-api run dev
elif [[ "$public_api_healthy" == "1" && "$model_proxy_healthy" != "1" ]]; then
  echo "Reusing the shared Public API workers and starting only the missing model proxy."
  "${NICE_PREFIX[@]}" pnpm exec tsx packages/model-proxy-service/src/server.ts
elif [[ "$public_api_healthy" != "1" && "$model_proxy_healthy" == "1" ]]; then
  echo "Reusing the shared model proxy and starting only the missing Public API workers."
  "${NICE_PREFIX[@]}" pnpm --filter @aglit-ai/public-api run dev
else
  # Wrangler can be selected as the memory-pressure victim while Vite and Electron are all
  # warming up together. Keep the dev stack self-healing instead of leaving app.localhost's
  # host proxy alive in front of a dead Public API worker.
  "${NICE_PREFIX[@]}" pnpm exec concurrently -k --restart-tries 3 --restart-after 2000 \
    -n model-proxy,public-api -c yellow,cyan \
    "pnpm exec tsx packages/model-proxy-service/src/server.ts" \
    "pnpm --filter @aglit-ai/public-api run dev"
fi
