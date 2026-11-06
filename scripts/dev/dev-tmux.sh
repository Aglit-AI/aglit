#!/bin/bash
# Development script with tmux layout
# Runs by default: Desktop | Public API | Web App.
# Set AGLIT_DEV_WITH_PUBLIC_API=0 for a lean session that cannot verify remote-scoped flows;
# set AGLIT_DEV_WITH_MOBILE=1 to add Metro.
# Mobile opt-in starts Metro only. Native iOS launch is physical-device-only.
#
# Logs are written to ~/Library/Application Support/Aglit AI (Dev)/logs/dev-*.log
# Use `pnpm run dev:logs` to view all logs for LLM analysis

set -e

SESSION_NAME="aglit-dev"
PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export TERM="${TERM:-xterm-256color}"
# Isolated Electron stays off the packaged supervisor ports (49117 and 49217 + n*20).
# Hosted console.aglit.app and its publisher wake requests use the local dev runtime.
# Honor an explicitly configured origin before falling back to isolated 55218.
export AGLIT_DEV_WITH_ELECTRON="${AGLIT_DEV_ELECTRON_ENABLED:-1}"
if [[ "$(uname -s)" == "Darwin" ]]; then
  export AGLIT_SKIP_LEAN_VM="1"
fi
default_local_remote_access_origin="http://127.0.0.1:55218"
if [[ -z "${AGLIT_DEV_LOCAL_REMOTE_ACCESS_ORIGIN:-}" ]]; then
  if [[ -n "${AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN:-}" ]]; then
    AGLIT_DEV_LOCAL_REMOTE_ACCESS_ORIGIN="$AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN"
  elif [[ -n "${AGLIT_LOCAL_REMOTE_ACCESS_PORT:-}" ]]; then
    AGLIT_DEV_LOCAL_REMOTE_ACCESS_ORIGIN="http://127.0.0.1:${AGLIT_LOCAL_REMOTE_ACCESS_PORT}"
  fi
fi
export SERVER_PORT="${AGLIT_DEV_SERVER_PORT:-55217}"
export REMOTE_CHAT_PORT="${AGLIT_DEV_REMOTE_CHAT_PORT:-55219}"
export REMOTE_WEBHOOK_PORT="${AGLIT_DEV_REMOTE_WEBHOOK_PORT:-55220}"
export ELECTRON_BRIDGE_PORT="${AGLIT_DEV_ELECTRON_BRIDGE_PORT:-55221}"
export MODEL_PROXY_PORT="${AGLIT_DEV_MODEL_PROXY_PORT:-55280}"
local_remote_access_config="$({ node -e '
  const value = process.argv[1];
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error(`Expected an HTTP(S) origin, received: ${value}`);
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  process.stdout.write(`${url.origin}\t${port}`);
' "${AGLIT_DEV_LOCAL_REMOTE_ACCESS_ORIGIN:-$default_local_remote_access_origin}"; } 2>&1)" || {
  echo "Invalid AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN: $local_remote_access_config" >&2
  exit 1
}
IFS=$'\t' read -r AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN REMOTE_ACCESS_SERVER_PORT <<< "$local_remote_access_config"
export AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN REMOTE_ACCESS_SERVER_PORT
# Compatibility variables are derived from the canonical origin only at child-process boundaries.
export AGLIT_LOCAL_REMOTE_ACCESS_PORT="$REMOTE_ACCESS_SERVER_PORT"
export VITE_REMOTE_ACCESS_SERVER_PORT="$REMOTE_ACCESS_SERVER_PORT"
# The canonical local stack is isolated unless the caller explicitly opts into the packaged
# data owner. Export the default before dotenv-backed child processes start so a platform env
# file cannot silently switch a 55218 launch into shared-data mode and reject its own origin.
export AGLIT_DEV_USE_PACKAGED_USER_DATA="${AGLIT_DEV_USE_PACKAGED_USER_DATA:-0}"
export AGLIT_DEV_WITH_WEB="${AGLIT_DEV_WITH_WEB:-0}"
export AGLIT_DEV_WITH_PUBLIC_API="${AGLIT_DEV_WITH_PUBLIC_API:-1}"
export AGLIT_DEV_WITH_MOBILE="${AGLIT_DEV_WITH_MOBILE:-0}"
# Physical-phone-only development: do not inherit a stale simulator opt-in.
export AGLIT_DEV_BOOT_MOBILE_SIMULATOR="0"
export AGLIT_DEV_WATCH_WORKSPACES="${AGLIT_DEV_WATCH_WORKSPACES:-0}"
export AGLIT_DEV_WATCH_INTERFACES="${AGLIT_DEV_WATCH_INTERFACES:-0}"
export AGLIT_DEV_WATCH_PUBLIC_CHAT="${AGLIT_DEV_WATCH_PUBLIC_CHAT:-0}"
export AGLIT_DEV_BUILD_NATIVE_HELPERS="${AGLIT_DEV_BUILD_NATIVE_HELPERS:-0}"
export AGLIT_SKIP_GCP_SETUP="${AGLIT_SKIP_GCP_SETUP:-1}"
export AGLIT_SKIP_GCP_CHECK="${AGLIT_SKIP_GCP_CHECK:-1}"
export AGLIT_DEV_NODE_OLD_SPACE_MB="${AGLIT_DEV_NODE_OLD_SPACE_MB:-1536}"
export AGLIT_LOW_RESOURCE_ALWAYS_YIELD="${AGLIT_LOW_RESOURCE_ALWAYS_YIELD:-0}"
export AGLIT_LOW_RESOURCE_NICE="${AGLIT_LOW_RESOURCE_NICE:-18}"
export AGLIT_LOW_RESOURCE_HIGH_RUN_MS="${AGLIT_LOW_RESOURCE_HIGH_RUN_MS:-350}"
export AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS="${AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS:-3000}"
export AGLIT_LOW_RESOURCE_EXTREME_RUN_MS="${AGLIT_LOW_RESOURCE_EXTREME_RUN_MS:-250}"
export AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS="${AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS:-5000}"

append_node_old_space_limit() {
  local limit_mb="$1"
  if [[ -z "$limit_mb" || "$limit_mb" == "0" ]]; then
    return
  fi
  if [[ "${NODE_OPTIONS:-}" != *"--max-old-space-size="* ]]; then
    export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=$limit_mb"
  fi
}

append_node_old_space_limit "$AGLIT_DEV_NODE_OLD_SPACE_MB"

# Local dev uses isolated settings, but a managed demo VM must retain the same per-device remote
# access policy as its packaged bridge. Read the checked-in managed-device registry using the
# packaged VM's stable device id and pass only the 2FA policy into the dev API. Do not enable the
# managed lifecycle flags here: the packaged app remains the control bridge and tunnel owner.
managed_dev_policy="$(node "$PROJECT_ROOT/scripts/dev/resolve-managed-device-dev-policy.js" 2>/dev/null || true)"
if [[ -n "$managed_dev_policy" ]]; then
  IFS=$'\t' read -r managed_dev_device_id managed_dev_require_two_factor <<< "$managed_dev_policy"
  if [[ -n "$managed_dev_device_id" && "$managed_dev_require_two_factor" =~ ^[01]$ ]]; then
    export AGLIT_MANAGED_REQUIRE_TWO_FACTOR="$managed_dev_require_two_factor"
  fi
fi

is_port_listening() {
  lsof -tiTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

kill_listening_port() {
  local port="$1"
  local pids
  if [[ -z "$port" ]]; then
    return 0
  fi
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$pids" ]]; then
    echo "⚠️  Killing process(es) on port $port: $pids"
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
    sleep 0.2
    pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$pids" ]]; then
      echo "⚠️  Forcing process(es) off port $port: $pids"
      # shellcheck disable=SC2086
      kill -9 $pids 2>/dev/null || true
    fi
  fi
}

cleanup_opt_out_services() {
  if [[ "$AGLIT_DEV_WITH_PUBLIC_API" != "1" ]]; then
    kill_listening_port 8787
    kill_listening_port 8788
    kill_listening_port 8789
  fi
  # Mobile is opt-in for startup, not ownership of an independently running Metro.
}

desktop_pane_command() {
  local native_environment
  printf -v native_environment 'AGLIT_MAC_STORE_SOURCE_REQUEST=%q AGLIT_SKIP_LEAN_VM=%q AGLIT_DEV_WITH_ELECTRON=%q AGLIT_MAC_STORE_DEVELOPMENT_APP=%q AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID=%q' \
    "${AGLIT_MAC_STORE_SOURCE_REQUEST:-}" "${AGLIT_SKIP_LEAN_VM:-}" "${AGLIT_DEV_WITH_ELECTRON:-1}" \
    "${AGLIT_MAC_STORE_DEVELOPMENT_APP:-}" "${AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID:-}"
  printf '%s' "cd '$PROJECT_ROOT' && echo '=== DESKTOP ===' && $native_environment AGLIT_DEV_WITH_PUBLIC_API=0 pnpm --dir '$PROJECT_ROOT/packages/desktop-app' run dev:lean"
}

desktop_vite_recovery_command() {
  printf '%s' "cd '$PROJECT_ROOT' && echo '=== DESKTOP VITE ===' && node '$PROJECT_ROOT/scripts/dev/keep-desktop-vite.js'"
}

local_dev_keeper_command() {
  printf '%s' "cd '$PROJECT_ROOT' && echo '=== LOCAL DEV KEEPER ===' && node '$PROJECT_ROOT/scripts/dev/keep-local-dev.js'"
}

public_api_pane_command() {
  printf '%s' "cd '$PROJECT_ROOT' && echo '=== PUBLIC API + MODEL PROXY ===' && AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN='$AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN' bash '$PROJECT_ROOT/scripts/dev/run-public-api-stack.sh'"
}

web_app_pane_command() {
  printf '%s' "cd '$PROJECT_ROOT' && echo '=== WEB APP ===' && pnpm --filter @aglit-ai/web-app run dev:app:local"
}

ensure_local_https_dev() {
  if [[ "$AGLIT_DEV_WITH_PUBLIC_API" != "1" ]]; then
    return 0
  fi
  node "$PROJECT_ROOT/scripts/dev/ensure-local-aglit-dev.js" || true
}

start_recovery_window() {
  local name="$1"
  local cmd="$2"
  echo "Starting $name in a recovery tmux window..."
  tmux new-window -t "$SESSION_NAME" -n "$name" -c "$PROJECT_ROOT" "$cmd"
}

local_remote_access_origin_matches() {
  local expected="AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN:$AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN"
  if ! pgrep -fl 'infra/scripts/dev-local.js' >/dev/null 2>&1; then
    return 0
  fi
  pgrep -fl "$expected" >/dev/null 2>&1
}

is_requested_dev_stack_healthy() {
  is_port_listening 5174 || return 1
  if [[ "${AGLIT_DEV_WITH_ELECTRON:-1}" != "0" ]]; then
    is_port_listening "$SERVER_PORT" || return 1
  fi
  if [[ "$AGLIT_DEV_WITH_PUBLIC_API" == "1" ]]; then
    is_port_listening 8787 || return 1
    is_port_listening 8788 || return 1
    is_port_listening 8789 || return 1
    node "$PROJECT_ROOT/scripts/dev/listener-health.js" --port 8787 --path /health --timeout-ms "${AGLIT_DEV_LISTENER_PROBE_MS:-2500}" >/dev/null || return 1
    node "$PROJECT_ROOT/scripts/dev/listener-health.js" --port 8789 --path /health --timeout-ms "${AGLIT_DEV_LISTENER_PROBE_MS:-2500}" >/dev/null || return 1
    is_port_listening "$REMOTE_ACCESS_SERVER_PORT" || return 1
    node "$PROJECT_ROOT/scripts/dev/listener-health.js" --port "$REMOTE_ACCESS_SERVER_PORT" --path /health --timeout-ms "${AGLIT_DEV_LISTENER_PROBE_MS:-2500}" >/dev/null || return 1
    local_remote_access_origin_matches || return 1
    if [[ "$OSTYPE" == darwin* ]]; then
      is_port_listening 443 || return 1
    fi
  fi
  if [[ "$AGLIT_DEV_WITH_WEB" == "1" ]]; then
    is_port_listening 6173 || return 1
  fi
  return 0
}

recover_dev_session_services() {
  ensure_local_https_dev
  if ! pgrep -f 'scripts/dev/keep-local-dev.js' >/dev/null 2>&1; then
    start_recovery_window "local-dev-keeper" "$(local_dev_keeper_command)"
  fi
  if ! is_port_listening 5174; then
    start_recovery_window "desktop-vite" "$(desktop_vite_recovery_command)"
  fi
  if [[ "$AGLIT_DEV_WITH_PUBLIC_API" == "1" ]] && {
    ! is_port_listening 8787 ||
      ! is_port_listening 8788 ||
      ! is_port_listening 8789 ||
      ! is_port_listening "$REMOTE_ACCESS_SERVER_PORT" ||
      ! local_remote_access_origin_matches;
  }; then
    tmux set-environment -g AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN "$AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN" 2>/dev/null || true
    start_recovery_window "public-api" "$(public_api_pane_command)"
  fi
  if [[ "$AGLIT_DEV_WITH_WEB" == "1" ]] && ! is_port_listening 6173; then
    start_recovery_window "web-app" "$(web_app_pane_command)"
  fi
}

reuse_or_wait_for_dev_session() {
  if ! tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
    return 1
  fi

  ensure_local_https_dev
  if [[ "$AGLIT_DEV_WITH_PUBLIC_API" == "1" ]] && is_port_listening 8787; then
    if ! node "$PROJECT_ROOT/scripts/dev/listener-health.js" --port 8787 --path /health --timeout-ms "${AGLIT_DEV_LISTENER_PROBE_MS:-2500}" >/dev/null; then
      echo "Shared public API on 8787 is accepting connections without answering. Leaving the single owner to recycle it; not starting another stack."
    fi
  fi
  if ! is_requested_dev_stack_healthy; then
    echo "Existing tmux dev session is missing services; recovering in place..."
    recover_dev_session_services
    local second=0
    while (( second < 25 )); do
      if is_requested_dev_stack_healthy; then
        break
      fi
      sleep 1
      second=$((second + 1))
    done
    if ! is_requested_dev_stack_healthy; then
      echo "Existing session is still starting; attaching without replacing it."
    fi
  fi

  echo "Existing tmux dev session owns the workspace: $SESSION_NAME"
  echo "This new startup attempt will exit without replacing any process."
  if [[ -n "${TMUX:-}" ]]; then
    tmux switch-client -t "$SESSION_NAME" 2>/dev/null || true
  elif [[ -t 0 && -t 1 ]]; then
    release_dev_start_lock
    exec tmux attach-session -t "$SESSION_NAME"
  else
    echo "Attach with: tmux attach -t $SESSION_NAME"
  fi
  return 0
}

DEV_START_LOCK_DIR="${TMPDIR:-/tmp}/aglit-ai-dev-start.lock"
DEV_START_LOCK_OWNER="$DEV_START_LOCK_DIR/owner-pid"
DEV_START_LOCK_OWNED=0

release_dev_start_lock() {
  if [[ "$DEV_START_LOCK_OWNED" != "1" ]]; then
    return
  fi
  local recorded_owner=""
  recorded_owner="$(cat "$DEV_START_LOCK_OWNER" 2>/dev/null || true)"
  if [[ "$recorded_owner" == "$$" ]]; then
    rm -f "$DEV_START_LOCK_OWNER"
    rmdir "$DEV_START_LOCK_DIR" 2>/dev/null || true
  fi
  DEV_START_LOCK_OWNED=0
}

acquire_dev_start_lock() {
  local wait_seconds="${AGLIT_DEV_START_LOCK_WAIT_SECONDS:-180}"
  local second=0
  while (( second < wait_seconds )); do
    if mkdir "$DEV_START_LOCK_DIR" 2>/dev/null; then
      printf '%s\n' "$$" > "$DEV_START_LOCK_OWNER"
      DEV_START_LOCK_OWNED=1
      return 0
    fi

    local owner_pid=""
    owner_pid="$(cat "$DEV_START_LOCK_OWNER" 2>/dev/null || true)"
    if [[ "$owner_pid" =~ ^[0-9]+$ ]] && ! kill -0 "$owner_pid" 2>/dev/null; then
      rm -f "$DEV_START_LOCK_OWNER"
      rmdir "$DEV_START_LOCK_DIR" 2>/dev/null || true
      continue
    fi

    # The first caller may have created the shared tmux session while this caller
    # was contending for the startup lock. Session ownership is absolute: reuse it
    # immediately even while its services are still booting.
    if reuse_or_wait_for_dev_session; then
      exit 0
    fi

    if is_requested_dev_stack_healthy; then
      echo "Reusing healthy tmux dev session: $SESSION_NAME"
      echo "Attach with: tmux attach -t $SESSION_NAME"
      exit 0
    fi

    if (( second == 0 )); then
      echo "Another dev startup owns the shared stack; waiting instead of restarting its services..."
    fi
    sleep 1
    second=$((second + 1))
  done

  echo "The shared dev startup lock did not become healthy within ${wait_seconds}s." >&2
  exit 1
}

# Absolute fast path: an existing tmux session always owns local dev, regardless
# of requested services, health, age, or restart flags. Do this before acquiring
# the startup mutex so concurrent callers never wait behind an existing owner.
if reuse_or_wait_for_dev_session; then
  exit 0
fi

acquire_dev_start_lock
trap release_dev_start_lock EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# Close the race where another caller creates the session immediately before this
# caller acquires the startup lock.
if reuse_or_wait_for_dev_session; then
  exit 0
fi

# Check local credentials before tmux so Keychain prompts stay in the main terminal.
# Do not auto-download secrets on every dev boot: it can overwrite local rotations/edits.
# Instead, check and let the user explicitly resolve (or rely on git hooks on pull).
if [[ "${AGLIT_SKIP_GCP_CHECK}" != "1" ]]; then
  node "$PROJECT_ROOT/scripts/dev/env-manager.js" check dev || true
fi

trap release_dev_start_lock EXIT

# Use Electron's standard userData path for dev
if [[ "$OSTYPE" == "darwin"* ]]; then
  LOG_DIR="$HOME/Library/Application Support/Aglit AI (Dev)/logs"
elif [[ "$OSTYPE" == "msys" || "$OSTYPE" == "win32" ]]; then
  LOG_DIR="$APPDATA/Aglit AI (Dev)/logs"
else
  LOG_DIR="$HOME/.config/Aglit AI (Dev)/logs"
fi

mkdir -p "$LOG_DIR"

# Build native helpers only when needed so stale build cache issues do not block all panes.
echo "🔧 Ensuring native desktop helpers are available..."

# Track build failures
BUILD_FAILED=0

run_helper_build() {
  local label="$1"
  local log_file="$2"
  shift 2
  (cd "$PROJECT_ROOT" && "$@" >"$log_file" 2>&1) || {
    echo "❌ Failed to build $label. See $log_file"
    cat "$log_file"
    BUILD_FAILED=1
  }
}

if [[ "${AGLIT_DEV_BUILD_NATIVE_HELPERS}" != "1" ]]; then
  echo "⏭️  Skipping native helper builds. Set AGLIT_DEV_BUILD_NATIVE_HELPERS=1 when editing native helpers."
elif [[ "${AGLIT_DEV_PARALLEL_HELPER_BUILDS:-0}" == "1" ]]; then
  run_helper_build "sdk-xpc-broker" /tmp/aglit-sdk-xpc-broker-build.log pnpm --filter @aglit-ai/desktop-app run build:sdk-xpc-broker -- --dev &
  XPC_BROKER_PID=$!
  run_helper_build "sdk-xpc-client" /tmp/aglit-sdk-xpc-client-build.log pnpm --filter @aglit-ai/desktop-app run build:sdk-xpc-client -- --dev &
  XPC_CLIENT_PID=$!
  run_helper_build "screen-capture-helper" /tmp/aglit-screen-capture-helper-build.log pnpm --filter @aglit-ai/desktop-app run build:screen-capture-helper -- --dev &
  SCREEN_CAPTURE_PID=$!
  wait $XPC_BROKER_PID || BUILD_FAILED=1
  wait $XPC_CLIENT_PID || BUILD_FAILED=1
  wait $SCREEN_CAPTURE_PID || BUILD_FAILED=1
else
  run_helper_build "sdk-xpc-broker" /tmp/aglit-sdk-xpc-broker-build.log pnpm --filter @aglit-ai/desktop-app run build:sdk-xpc-broker -- --dev
  run_helper_build "sdk-xpc-client" /tmp/aglit-sdk-xpc-client-build.log pnpm --filter @aglit-ai/desktop-app run build:sdk-xpc-client -- --dev
  run_helper_build "screen-capture-helper" /tmp/aglit-screen-capture-helper-build.log pnpm --filter @aglit-ai/desktop-app run build:screen-capture-helper -- --dev
fi

if [[ "$BUILD_FAILED" == "1" ]]; then
  exit 1
fi
echo "✅ All native binaries built successfully"

# Create log directory
mkdir -p "$LOG_DIR"

if tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
  echo "Existing tmux dev session owns the workspace: $SESSION_NAME"
  echo "Refusing to replace it. Attach with: tmux attach -t $SESSION_NAME"
  exit 0
fi

# Lean startup never claims existing process ownership from a name or port.
# Reuse the tmux owner above; otherwise require an unoccupied desktop stack.
if [[ "${AGLIT_DEV_LEAN:-0}" == "1" ]]; then
  for port in 5174 "$SERVER_PORT" "$REMOTE_ACCESS_SERVER_PORT" "$REMOTE_CHAT_PORT" "$ELECTRON_BRIDGE_PORT" "$MODEL_PROXY_PORT"; do
    if is_port_listening "$port"; then
      echo "Lean dev refused: port $port already has an owner. Reuse or ask that owner to stop it; no processes were killed." >&2
      exit 1
    fi
  done
else
# Kill stale dev processes from previous sessions
pkill -9 -f "sync-.*-interface.js" 2>/dev/null || true
pkill -9 -f "aglit-ai.*vite" 2>/dev/null || true
pkill -9 -f "aglit-ai.*tsc.*--watch" 2>/dev/null || true
pkill -9 -f "aglit-ai.*nodemon" 2>/dev/null || true
# Never use a blanket Electron kill here: production managed generations run
# alongside local dev on canary VMs. Only reap Electron processes whose command
# line identifies the repository's dev bundle/build output.
pkill -9 -f "$PROJECT_ROOT/packages/desktop-app/.cache/dev-electron-dist" 2>/dev/null || true
pkill -9 -f "$PROJECT_ROOT/packages/desktop-app/dist-dev-electron" 2>/dev/null || true
pkill -9 -f "@aglit-ai/model-proxy-service" 2>/dev/null || true
pkill -9 -f "packages/model-proxy-service" 2>/dev/null || true
pkill -9 -f "@aglit-ai/sdk.*watch" 2>/dev/null || true
pkill -9 -f "@aglit-ai/sdk run dev" 2>/dev/null || true

# Kill stale listeners on expected dev ports
kill_listening_port "$SERVER_PORT"
kill_listening_port "$REMOTE_ACCESS_SERVER_PORT"
kill_listening_port "$REMOTE_CHAT_PORT"
kill_listening_port "$ELECTRON_BRIDGE_PORT"
kill_listening_port "$MODEL_PROXY_PORT"

cleanup_opt_out_services

fi

# Clear old logs
> "$LOG_DIR/dev-desktop.log"
> "$LOG_DIR/dev-public-api.log"
> "$LOG_DIR/dev-web.log"
> "$LOG_DIR/dev-mobile.log"
> "$LOG_DIR/dev-mobile-android.log"

# Create new tmux session with first pane (Desktop)
tmux new-session -d -s "$SESSION_NAME" -c "$PROJECT_ROOT"
# Keep session alive when detached so `Ctrl+B d` works as documented.
tmux set-option -t "$SESSION_NAME" destroy-unattached off

# A long-lived tmux server may retain the packaged managed app's LaunchAgent
# environment. Never pass those lifecycle flags into ordinary local Electron dev;
# managed-runtime emulation is explicitly opt-in via AGLIT_DEV_MANAGED_RUNTIME=1.
if [[ "${AGLIT_DEV_MANAGED_RUNTIME:-0}" != "1" ]]; then
  for env_name in \
    AGLIT_MANAGED_DEVICE AGLIT_MANAGED_START_HIDDEN AGLIT_MANAGED_CREATE_LOCAL_WINDOW \
    AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN AGLIT_SKIP_LOCAL_WINDOW \
    AGLIT_SUPERVISED_GENERATION AGLIT_RUNTIME_SUPERVISOR \
    AGLIT_RUNTIME_MODE AGLIT_RUNTIME_ROOT AGLIT_RUNTIME_CHANNEL \
    AGLIT_DEPLOY_GENERATION_ID AGLIT_IS_PACKAGED \
    AGLIT_ELECTRON_USER_DATA_PATH AGLIT_USER_DATA_PATH \
    AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT \
    AGLIT_DISABLE_STANDALONE_SERVER_AUTOSTART AGLIT_SKIP_STARTUP_RUNTIME_ENSURE \
    AGLIT_SDK_HTTP_BASE_URL; do
    unset "$env_name"
    tmux set-environment -gu "$env_name" 2>/dev/null || true
  done
fi

# A long-lived tmux server keeps the environment from when it was first created. Explicitly
# refresh dev routing variables so a recreated session cannot fall back to packaged production
# ports and collide with the managed app.
for env_name in \
  SERVER_PORT AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN REMOTE_ACCESS_SERVER_PORT REMOTE_CHAT_PORT REMOTE_WEBHOOK_PORT \
  ELECTRON_BRIDGE_PORT MODEL_PROXY_PORT VITE_REMOTE_ACCESS_SERVER_PORT \
  AGLIT_MANAGED_REQUIRE_TWO_FACTOR; do
  if [[ -z "${!env_name+x}" ]]; then
    tmux set-environment -gu "$env_name" 2>/dev/null || true
    continue
  fi
  tmux set-environment -g "$env_name" "${!env_name}"
done

# Native development admission belongs to this session, not a stale tmux server
# or another session. Empty values intentionally mask any global request path.
for env_name in AGLIT_MAC_STORE_SOURCE_REQUEST AGLIT_SKIP_LEAN_VM AGLIT_DEV_WITH_ELECTRON AGLIT_MAC_STORE_DEVELOPMENT_APP AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID; do
  tmux set-environment -t "$SESSION_NAME" "$env_name" "${!env_name:-}"
done

# Rename first window
tmux rename-window -t "$SESSION_NAME" "dev"

# Enable mouse support for click-to-focus, scroll, and resize.
tmux set -g mouse on
# Ensure tmux copy-mode writes directly to the host clipboard.
if command -v pbcopy >/dev/null 2>&1; then
  tmux set-option -g copy-command "pbcopy"
elif command -v clip.exe >/dev/null 2>&1; then
  tmux set-option -g copy-command "clip.exe"
elif command -v wl-copy >/dev/null 2>&1; then
  tmux set-option -g copy-command "wl-copy"
elif command -v xclip >/dev/null 2>&1; then
  tmux set-option -g copy-command "xclip -selection clipboard -in"
fi

# Split into 4 panes (2x2 grid)
tmux split-window -h -t "$SESSION_NAME"
tmux split-window -v -t "$SESSION_NAME:0.0"
tmux split-window -v -t "$SESSION_NAME:0.1"

# Make all panes equal size
tmux select-layout -t "$SESSION_NAME" tiled

# Enable logging for each pane with rotation to avoid unbounded log growth.
PIPE_ROTATE="node '$PROJECT_ROOT/scripts/dev/pipe-with-rotation.js'"
tmux pipe-pane -t "$SESSION_NAME:0.0" -o "$PIPE_ROTATE '$LOG_DIR/dev-desktop.log'"
tmux pipe-pane -t "$SESSION_NAME:0.1" -o "$PIPE_ROTATE '$LOG_DIR/dev-public-api.log'"
tmux pipe-pane -t "$SESSION_NAME:0.2" -o "$PIPE_ROTATE '$LOG_DIR/dev-web.log'"
if [[ "$MOBILE_PLATFORM" == "ios" ]]; then
  tmux pipe-pane -t "$SESSION_NAME:0.3" -o "$PIPE_ROTATE '$LOG_DIR/dev-mobile.log'"
else
  tmux pipe-pane -t "$SESSION_NAME:0.3" -o "$PIPE_ROTATE '$LOG_DIR/dev-mobile-android.log'"
fi

# Send commands to each pane
# Pane 0 (top-left): Desktop (Electron + API + UI). The dedicated pane below is the sole
# Public API owner; starting it again inside desktop dev makes both workers kill/restart each other.
ensure_local_https_dev
tmux send-keys -t "$SESSION_NAME:0.0" "$(desktop_pane_command)" C-m

# Pane 1 (top-right): Public API + Model Proxy (opt-in)
if [[ "$AGLIT_DEV_WITH_PUBLIC_API" == "1" ]]; then
  tmux send-keys -t "$SESSION_NAME:0.1" "$(public_api_pane_command)" C-m
else
  tmux send-keys -t "$SESSION_NAME:0.1" "cd '$PROJECT_ROOT' && echo '=== PUBLIC API DISABLED (set AGLIT_DEV_WITH_PUBLIC_API=1 to enable) ==='" C-m
fi

# Pane 2 (bottom-left): Web App
if [[ "$AGLIT_DEV_WITH_WEB" == "1" ]]; then
  tmux send-keys -t "$SESSION_NAME:0.2" "$(web_app_pane_command)" C-m
else
  tmux send-keys -t "$SESSION_NAME:0.2" "cd '$PROJECT_ROOT' && echo '=== WEB APP DISABLED (set AGLIT_DEV_WITH_WEB=1 to enable) ==='" C-m
fi

# Pane 3 (bottom-right): Mobile (platform-specific, opt-in)
if [[ "$AGLIT_DEV_WITH_MOBILE" != "1" ]]; then
  tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE DISABLED (set AGLIT_DEV_WITH_MOBILE=1 to enable) ==='" C-m
else
  tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE (Metro only; iOS uses physical iPhone) ===' && AGLIT_METRO_MAX_WORKERS=1 EXPO_NO_TELEMETRY=1 pnpm --filter @aglit-ai/mobile-app run dev:metro-only" C-m
fi

# Select pane 0 (desktop) as the active pane
tmux select-pane -t "$SESSION_NAME:0.0"

# The shared services now own their tmux panes. Release the startup mutex before an
# interactive caller attaches so other agents can immediately reuse the healthy session.
release_dev_start_lock

echo "Logs are being written to:"
echo "  $LOG_DIR/dev-desktop.log"
if [[ "$AGLIT_DEV_WITH_PUBLIC_API" == "1" ]]; then
  echo "  $LOG_DIR/dev-public-api.log"
else
  echo "  $LOG_DIR/dev-public-api.log (disabled unless AGLIT_DEV_WITH_PUBLIC_API=1)"
fi
echo "  $LOG_DIR/dev-web.log"
if [[ "$AGLIT_DEV_WITH_MOBILE" != "1" ]]; then
  echo "  $LOG_DIR/dev-mobile.log (disabled unless AGLIT_DEV_WITH_MOBILE=1)"
else
  echo "  $LOG_DIR/dev-mobile.log (Metro only; iOS uses physical iPhone)"
fi
echo ""
echo "Use 'pnpm run dev:logs' to dump logs for LLM analysis"
echo ""

# Attach to the session only when running in an interactive TTY.
if [[ -t 0 && -t 1 ]]; then
  if tput clear >/dev/null 2>&1; then
    tmux attach-session -t "$SESSION_NAME"
  else
    echo "⚠️ Terminal does not support clear; tmux session started."
    echo "Run: TERM=xterm-256color tmux attach -t $SESSION_NAME"
  fi
else
  echo "ℹ️ Non-interactive shell detected; tmux session started without attach."
  echo "Run: tmux attach -t $SESSION_NAME"
fi
