#!/bin/bash

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

export MODEL_PROXY_BACKEND="${MODEL_PROXY_BACKEND:-codex}"
export MODEL_PROXY_PORT="${MODEL_PROXY_PORT:-49280}"
export MODEL_PROXY_HOST="${MODEL_PROXY_HOST:-127.0.0.1}"
export NX_DAEMON="${NX_DAEMON:-false}"
# Keep Wrangler esbuild workers from using every VM core during local development.
export GOMAXPROCS="${AGLIT_PUBLIC_API_DEV_GO_MAX_PROCS:-${GOMAXPROCS:-1}}"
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

# Exit 0 only when the worker answers. A process that accepts and stays silent
# is wedged (exit 10), which must not count as a shared stack other agents can use.
listener_answers() {
  node "$PROJECT_ROOT/scripts/dev/listener-health.js" \
    --host 127.0.0.1 \
    --port "$1" \
    --path /health \
    --timeout-ms "${AGLIT_DEV_LISTENER_PROBE_MS:-2500}" >/dev/null
}

is_public_api_stack_healthy() {
  is_port_listening "$PUBLIC_API_PORT" &&
    is_port_listening "$SUBDOMAIN_HOST_PROXY_PORT" &&
    is_port_listening "$SUBDOMAIN_WORKER_PORT" &&
    listener_answers "$PUBLIC_API_PORT" &&
    listener_answers "$SUBDOMAIN_WORKER_PORT"
}

public_api_owner_command_ok() {
  local pid="$1"
  local command=""
  command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  [[ "$command" == *"dev-local.js"* ]]
}

recycle_wedged_public_api_owner() {
  local lock_file="$PROJECT_ROOT/.dev-locks/public-api-dev.lock.json"
  local lock_pid="" started_at="" strikes="${1:-0}"
  if [[ ! -f "$lock_file" ]]; then
    return 0
  fi
  lock_pid="$(node -e 'const fs=require("fs"); const lock=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if (Number.isInteger(lock.pid)) process.stdout.write(String(lock.pid));' "$lock_file" 2>/dev/null || true)"
  started_at="$(node -e 'const fs=require("fs"); const lock=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); process.stdout.write(String(lock.startedAt || ""));' "$lock_file" 2>/dev/null || true)"
  if [[ ! "$lock_pid" =~ ^[0-9]+$ ]]; then
    return 0
  fi
  local pid_alive=0 command_ok=0
  if kill -0 "$lock_pid" 2>/dev/null; then pid_alive=1; fi
  if public_api_owner_command_ok "$lock_pid"; then command_ok=1; fi
  if ! node -e 'const {decideOwnerRecycle}=require(process.argv[1]); process.exit(decideOwnerRecycle({startedAt:process.argv[2], now:Date.now(), wedgeStrikes:Number(process.argv[3]), pidAlive:process.argv[4]==="1", commandOk:process.argv[5]==="1"})?0:1)' \
    "$PROJECT_ROOT/scripts/dev/listener-health.js" "$started_at" "$strikes" "$pid_alive" "$command_ok"; then
    return 0
  fi
  echo "Public API dev owner pid ${lock_pid} is accepting connections without answering /health. Recycling that owner so the shared stack can come back."
  kill -TERM "$lock_pid" 2>/dev/null || true
  local wait_index=0
  while kill -0 "$lock_pid" 2>/dev/null && (( wait_index < 10 )); do
    sleep 0.5
    wait_index=$((wait_index + 1))
  done
  if kill -0 "$lock_pid" 2>/dev/null; then
    kill -KILL "$lock_pid" 2>/dev/null || true
  fi
}

# Orphaned workerd can keep the port after its owner exits. Only stop a listener
# whose command is this repo's workerd or wrangler, and only when no owner remains.
recycle_orphaned_repo_listener() {
  local port="$1" pid="" command=""
  if [[ -f "$PROJECT_ROOT/.dev-locks/public-api-dev.lock.json" ]]; then
    return 0
  fi
  pid="$(lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | head -n 1 || true)"
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    return 0
  fi
  command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if [[ "$command" != *"workerd"* && "$command" != *"wrangler"* ]]; then
    return 0
  fi
  if [[ "$command" != *"aglit-ai"* ]]; then
    return 0
  fi
  echo "Recycling orphaned ${command%% *} listener pid ${pid} on port ${port}."
  kill -TERM "$pid" 2>/dev/null || true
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
    # A launcher can exit between mkdir and publishing owner-pid. Do not wait forever
    # on that abandoned empty directory. Give a new owner time to publish its PID;
    # rmdir still refuses removal if an owner file appears during this check.
    if [[ ! -e "$DEV_STACK_LOCK_OWNER" ]] && node -e '
      const fs = require("fs");
      try { process.exit(Date.now() - fs.statSync(process.argv[1]).mtimeMs >= 30000 ? 0 : 1); }
      catch { process.exit(1); }
    ' "$DEV_STACK_LOCK_DIR" && rmdir "$DEV_STACK_LOCK_DIR" 2>/dev/null; then
      continue
    fi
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
  local wedge_strikes=0
  while true; do
    # Reuse an already-running sibling; acquire it only after its listeners disappear.
    if [[ "$service" == "public-api" ]]; then
      if is_public_api_stack_healthy; then
        wedge_strikes=0
        sleep 2
        continue
      fi
      if is_port_listening "$PUBLIC_API_PORT" || is_port_listening "$SUBDOMAIN_WORKER_PORT"; then
        wedge_strikes=$((wedge_strikes + 1))
        # The dev-local owner recycles one wedged worker first. This loop replaces
        # the owner only after repeated failed answers, and only when the lock pid
        # is that dev-local process.
        recycle_wedged_public_api_owner "$wedge_strikes"
        if (( wedge_strikes >= 3 )); then
          recycle_orphaned_repo_listener "$PUBLIC_API_PORT"
          recycle_orphaned_repo_listener "$SUBDOMAIN_WORKER_PORT"
        fi
        sleep 5
        continue
      fi
      wedge_strikes=0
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
