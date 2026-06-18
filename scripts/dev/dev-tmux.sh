#!/bin/bash
# Development script with tmux layout
# Runs by default: Desktop | Web App.
# Set AGLIT_DEV_WITH_PUBLIC_API=1 / AGLIT_DEV_WITH_MOBILE=1 for staging-like full stack,
# and AGLIT_DEV_BOOT_MOBILE_SIMULATOR=1 to also boot the mobile simulator/emulator.
#
# Logs are written to ~/Library/Application Support/Aglit AI (Dev)/logs/dev-*.log
# Use `pnpm run dev:logs` to view all logs for LLM analysis

set -e

SESSION_NAME="aglit-dev"
PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export TERM="${TERM:-xterm-256color}"
export SERVER_PORT="${SERVER_PORT:-49217}"
export REMOTE_ACCESS_SERVER_PORT="${REMOTE_ACCESS_SERVER_PORT:-49218}"
export REMOTE_CHAT_PORT="${REMOTE_CHAT_PORT:-49219}"
export REMOTE_WEBHOOK_PORT="${REMOTE_WEBHOOK_PORT:-49220}"
export ELECTRON_BRIDGE_PORT="${ELECTRON_BRIDGE_PORT:-49221}"
export MODEL_PROXY_PORT="${MODEL_PROXY_PORT:-49280}"
export VITE_REMOTE_ACCESS_SERVER_PORT="${VITE_REMOTE_ACCESS_SERVER_PORT:-49218}"
export AGLIT_DEV_WITH_WEB="${AGLIT_DEV_WITH_WEB:-1}"
export AGLIT_DEV_WITH_PUBLIC_API="${AGLIT_DEV_WITH_PUBLIC_API:-0}"
export AGLIT_DEV_WITH_MOBILE="${AGLIT_DEV_WITH_MOBILE:-0}"
export AGLIT_DEV_BOOT_MOBILE_SIMULATOR="${AGLIT_DEV_BOOT_MOBILE_SIMULATOR:-0}"
export AGLIT_DEV_WATCH_WORKSPACES="${AGLIT_DEV_WATCH_WORKSPACES:-0}"
export AGLIT_DEV_WATCH_INTERFACES="${AGLIT_DEV_WATCH_INTERFACES:-0}"
export AGLIT_DEV_WATCH_PUBLIC_CHAT="${AGLIT_DEV_WATCH_PUBLIC_CHAT:-0}"
export AGLIT_SKIP_GCP_SETUP="${AGLIT_SKIP_GCP_SETUP:-1}"
export AGLIT_SKIP_GCP_CHECK="${AGLIT_SKIP_GCP_CHECK:-1}"

if [[ "$OSTYPE" == "darwin"* && "${AGLIT_SKIP_LEAN_VM}" != "1" && "${AGLIT_LEAN_VM_PREFLIGHT_DONE}" != "1" ]]; then
  node "$PROJECT_ROOT/scripts/dev/run-lean-vm-preflight.js" || true
fi
export AGLIT_LEAN_VM_PREFLIGHT_DONE=1

# Run GCP setup/check before tmux so prompts stay in the main terminal
if [[ "${AGLIT_SKIP_GCP_SETUP}" != "1" ]]; then
  node "$PROJECT_ROOT/scripts/install/ensure-gcloud.js" || true
fi
# Do not auto-download secrets on every dev boot: it can overwrite local rotations/edits.
# Instead, check and let the user explicitly resolve (or rely on git hooks on pull).
if [[ "${AGLIT_SKIP_GCP_CHECK}" != "1" ]]; then
  node "$PROJECT_ROOT/scripts/dev/env-manager.js" check dev || true
fi

# Ensure stale dev ports are cleared before boot
kill_listening_port() {
  local port="$1"
  local pids
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$pids" ]]; then
    echo "⚠️  Killing process(es) on port $port: $pids"
    kill $pids 2>/dev/null || true
    sleep 0.2
    pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$pids" ]]; then
      echo "⚠️  Forcing process(es) off port $port: $pids"
      kill -9 $pids 2>/dev/null || true
    fi
  fi
}

# Use Electron's standard userData path for dev
if [[ "$OSTYPE" == "darwin"* ]]; then
  LOG_DIR="$HOME/Library/Application Support/Aglit AI (Dev)/logs"
elif [[ "$OSTYPE" == "msys" || "$OSTYPE" == "win32" ]]; then
  LOG_DIR="$APPDATA/Aglit AI (Dev)/logs"
else
  LOG_DIR="$HOME/.config/Aglit AI (Dev)/logs"
fi

# Ensure default-workspace is built before starting panes (desktop depends on the package)
cd "$PROJECT_ROOT"
echo "🔨 Building @aglit-ai/default-workspace defaults..."
pnpm --filter @aglit-ai/default-workspace run build:dev >/tmp/aglit-default-workspace-build.log 2>&1 || {
  echo "❌ Failed to build default-workspace. See /tmp/aglit-default-workspace-build.log"
  cat /tmp/aglit-default-workspace-build.log
  exit 1
}

mkdir -p "$LOG_DIR"

# Build native helpers only when needed so stale build cache issues do not block all panes.
echo "🔧 Ensuring native desktop helpers are available..."

# Track build failures
BUILD_FAILED=0

# Start all helper builds in parallel through the desktop package scripts so they can skip
# rebuilds when the existing binaries are still valid.
(cd "$PROJECT_ROOT" && pnpm --filter @aglit-ai/desktop-app run build:sdk-xpc-broker -- --dev >/tmp/aglit-sdk-xpc-broker-build.log 2>&1) &
XPC_BROKER_PID=$!

(cd "$PROJECT_ROOT" && pnpm --filter @aglit-ai/desktop-app run build:sdk-xpc-client -- --dev >/tmp/aglit-sdk-xpc-client-build.log 2>&1) &
XPC_CLIENT_PID=$!

(cd "$PROJECT_ROOT" && pnpm --filter @aglit-ai/desktop-app run build:screen-capture-helper -- --dev >/tmp/aglit-screen-capture-helper-build.log 2>&1) &
SCREEN_CAPTURE_PID=$!

# Wait for all builds and check for failures
wait $XPC_BROKER_PID || {
  echo "❌ Failed to build sdk-xpc-broker. See /tmp/aglit-sdk-xpc-broker-build.log"
  cat /tmp/aglit-sdk-xpc-broker-build.log
  BUILD_FAILED=1
}

wait $XPC_CLIENT_PID || {
  echo "❌ Failed to build sdk-xpc-client. See /tmp/aglit-sdk-xpc-client-build.log"
  cat /tmp/aglit-sdk-xpc-client-build.log
  BUILD_FAILED=1
}

wait $SCREEN_CAPTURE_PID || {
  echo "❌ Failed to build screen-capture-helper. See /tmp/aglit-screen-capture-helper-build.log"
  cat /tmp/aglit-screen-capture-helper-build.log
  BUILD_FAILED=1
}

if [[ "$BUILD_FAILED" == "1" ]]; then
  exit 1
fi
echo "✅ All native binaries built successfully"

# Create log directory
mkdir -p "$LOG_DIR"

if tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
  if [[ "${AGLIT_DEV_RESTART:-0}" == "1" ]]; then
    tmux kill-session -t "$SESSION_NAME" 2>/dev/null || true
  else
    echo "Reusing existing tmux dev session: $SESSION_NAME"
    echo "Attach with: tmux attach -t $SESSION_NAME"
    exit 0
  fi
fi

# Kill stale dev processes from previous sessions
pkill -9 -f "sync-.*-interface.js" 2>/dev/null || true
pkill -9 -f "aglit-ai.*vite" 2>/dev/null || true
pkill -9 -f "aglit-ai.*tsc.*--watch" 2>/dev/null || true
pkill -9 -f "aglit-ai.*nodemon" 2>/dev/null || true
pkill -9 -f "Electron" 2>/dev/null || true
pkill -9 -f "@aglit-ai/model-proxy-service" 2>/dev/null || true
pkill -9 -f "packages/model-proxy-service" 2>/dev/null || true
pkill -9 -f "default-workspace.*watch" 2>/dev/null || true
pkill -9 -f "@aglit-ai/default-workspace" 2>/dev/null || true
pkill -9 -f "@aglit-ai/sdk.*watch" 2>/dev/null || true
pkill -9 -f "@aglit-ai/sdk run dev" 2>/dev/null || true

# Kill stale listeners on expected dev ports
kill_listening_port 49217
kill_listening_port 49218
kill_listening_port 49219
kill_listening_port 49221
kill_listening_port 49280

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

# Platform detection for mobile simulator
# Mac: iOS only, Windows: Android only
if [[ "$OSTYPE" == "darwin"* ]]; then
  MOBILE_PLATFORM="ios"
elif [[ "$OSTYPE" == "msys" || "$OSTYPE" == "win32" ]]; then
  MOBILE_PLATFORM="android"
else
  # Linux: default to Android
  MOBILE_PLATFORM="android"
fi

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
# Pane 0 (top-left): Desktop (Electron + API + UI)
tmux send-keys -t "$SESSION_NAME:0.0" "cd '$PROJECT_ROOT' && echo '=== DESKTOP ===' && AGLIT_LEAN_VM_PREFLIGHT_DONE=1 pnpm --filter @aglit-ai/desktop-app run dev" C-m

# Pane 1 (top-right): Public API + Model Proxy (opt-in)
if [[ "$AGLIT_DEV_WITH_PUBLIC_API" == "1" ]]; then
  tmux send-keys -t "$SESSION_NAME:0.1" "cd '$PROJECT_ROOT' && echo '=== PUBLIC API + MODEL PROXY ===' && bash '$PROJECT_ROOT/scripts/dev/run-public-api-stack.sh'" C-m
else
  tmux send-keys -t "$SESSION_NAME:0.1" "cd '$PROJECT_ROOT' && echo '=== PUBLIC API DISABLED (set AGLIT_DEV_WITH_PUBLIC_API=1 to enable) ==='" C-m
fi

# Pane 2 (bottom-left): Web App
if [[ "$AGLIT_DEV_WITH_WEB" == "1" ]]; then
  tmux send-keys -t "$SESSION_NAME:0.2" "cd '$PROJECT_ROOT' && echo '=== WEB APP ===' && pnpm --filter @aglit-ai/web-app run dev" C-m
else
  tmux send-keys -t "$SESSION_NAME:0.2" "cd '$PROJECT_ROOT' && echo '=== WEB APP DISABLED (set AGLIT_DEV_WITH_WEB=1 to enable) ==='" C-m
fi

# Pane 3 (bottom-right): Mobile (platform-specific, opt-in)
if [[ "$AGLIT_DEV_WITH_MOBILE" != "1" ]]; then
  tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE DISABLED (set AGLIT_DEV_WITH_MOBILE=1 to enable) ==='" C-m
elif [[ "$MOBILE_PLATFORM" == "ios" ]]; then
  if [[ "$AGLIT_DEV_BOOT_MOBILE_SIMULATOR" == "1" ]]; then
    tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE (iOS simulator) ===' && pnpm --filter @aglit-ai/mobile-app run dev -- --skip-build" C-m
  else
    tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE (Metro only; set AGLIT_DEV_BOOT_MOBILE_SIMULATOR=1 for simulator) ===' && pnpm --filter @aglit-ai/mobile-app run dev:metro-only" C-m
  fi
else
  if [[ "$AGLIT_DEV_BOOT_MOBILE_SIMULATOR" == "1" ]]; then
    tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE (Android emulator) ===' && pnpm --filter @aglit-ai/mobile-app run dev -- --android" C-m
  else
    tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE (Metro only; set AGLIT_DEV_BOOT_MOBILE_SIMULATOR=1 for emulator) ===' && pnpm --filter @aglit-ai/mobile-app run dev:metro-only" C-m
  fi
fi

# Select pane 0 (desktop) as the active pane
tmux select-pane -t "$SESSION_NAME:0.0"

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
elif [[ "$AGLIT_DEV_BOOT_MOBILE_SIMULATOR" != "1" ]]; then
  echo "  $LOG_DIR/dev-mobile.log (Metro only; simulator disabled unless AGLIT_DEV_BOOT_MOBILE_SIMULATOR=1)"
elif [[ "$MOBILE_PLATFORM" == "ios" ]]; then
  echo "  $LOG_DIR/dev-mobile.log"
else
  echo "  $LOG_DIR/dev-mobile-android.log"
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
