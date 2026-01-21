#!/bin/bash
# Development script with tmux 4-panel layout
# Runs: Desktop | Public API
#       Web App | Mobile
#
# Logs are written to ~/Library/Application Support/Aglit AI (Dev)/logs/dev-*.log
# Use `pnpm run dev:logs` to view all logs for LLM analysis

set -e

SESSION_NAME="aglit-dev"
PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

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

# Ensure published agents are built before starting panes (desktop depends on the package)
cd "$PROJECT_ROOT"
echo "🔨 Publishing @aglit-ai/published-agents to local store..."
pnpm --filter @aglit-ai/published-agents run deploy:dev >/tmp/aglit-published-agents-build.log 2>&1 || {
  echo "❌ Failed to publish published agents. See /tmp/aglit-published-agents-build.log"
  cat /tmp/aglit-published-agents-build.log
  exit 1
}

# Start published-agents watch in background (auto-rebuilds on changes)
echo "👀 Starting published-agents watcher in background..."
mkdir -p "$LOG_DIR"
> "$LOG_DIR/dev-published-agents.log"
nohup pnpm --filter @aglit-ai/published-agents run dev >> "$LOG_DIR/dev-published-agents.log" 2>&1 &
PUBLISHED_AGENTS_PID=$!
echo "   PID: $PUBLISHED_AGENTS_PID (logs: $LOG_DIR/dev-published-agents.log)"

# Start SDK watch in background (auto-rebuilds on changes)
echo "👀 Starting SDK watcher in background..."
> "$LOG_DIR/dev-sdk.log"
nohup pnpm --filter @aglit-ai/sdk run dev >> "$LOG_DIR/dev-sdk.log" 2>&1 &
SDK_PID=$!
echo "   PID: $SDK_PID (logs: $LOG_DIR/dev-sdk.log)"

# Build SDK XPC binaries for local IPC stability
echo "🔧 Building SDK XPC binaries..."
(cd "$PROJECT_ROOT/packages/desktop-app/native/sdk-xpc-broker" && swift build -c release >/tmp/aglit-sdk-xpc-broker-build.log 2>&1) || {
  echo "❌ Failed to build sdk-xpc-broker. See /tmp/aglit-sdk-xpc-broker-build.log"
  cat /tmp/aglit-sdk-xpc-broker-build.log
  exit 1
}
(cd "$PROJECT_ROOT/packages/desktop-app/native/sdk-xpc-client" && swift build -c release >/tmp/aglit-sdk-xpc-client-build.log 2>&1) || {
  echo "❌ Failed to build sdk-xpc-client. See /tmp/aglit-sdk-xpc-client-build.log"
  cat /tmp/aglit-sdk-xpc-client-build.log
  exit 1
}
(cd "$PROJECT_ROOT/packages/desktop-app/native/screen-capture-helper" && swift build >/tmp/aglit-screen-capture-helper-build.log 2>&1) || {
  echo "❌ Failed to build screen-capture-helper. See /tmp/aglit-screen-capture-helper-build.log"
  cat /tmp/aglit-screen-capture-helper-build.log
  exit 1
}

# Create log directory
mkdir -p "$LOG_DIR"

# Kill existing session if it exists
tmux kill-session -t "$SESSION_NAME" 2>/dev/null || true

# Kill stale dev processes from previous sessions
pkill -9 -f "sync-.*-interface.js" 2>/dev/null || true
pkill -9 -f "aglit-ai.*vite" 2>/dev/null || true
pkill -9 -f "aglit-ai.*tsc.*--watch" 2>/dev/null || true
pkill -9 -f "aglit-ai.*nodemon" 2>/dev/null || true
pkill -9 -f "Electron" 2>/dev/null || true
pkill -9 -f "published-agents.*watch" 2>/dev/null || true
pkill -9 -f "@aglit-ai/sdk.*watch" 2>/dev/null || true

# Kill stale listeners on expected dev ports
kill_listening_port 49217
kill_listening_port 49218
kill_listening_port 49219
kill_listening_port 49221

# Clear old logs
> "$LOG_DIR/dev-desktop.log"
> "$LOG_DIR/dev-public-api.log"
> "$LOG_DIR/dev-web.log"
> "$LOG_DIR/dev-mobile.log"

# Create new tmux session with first pane (Desktop)
tmux new-session -d -s "$SESSION_NAME" -c "$PROJECT_ROOT"

# Rename first window
tmux rename-window -t "$SESSION_NAME" "dev"

# Split into 4 panes (2x2 grid)
tmux split-window -h -t "$SESSION_NAME"
tmux split-window -v -t "$SESSION_NAME:0.0"
tmux split-window -v -t "$SESSION_NAME:0.1"

# Make all panes equal size
tmux select-layout -t "$SESSION_NAME" tiled

# Enable logging for each pane (pipe-pane writes to file while showing in terminal)
tmux pipe-pane -t "$SESSION_NAME:0.0" -o "cat >> '$LOG_DIR/dev-desktop.log'"
tmux pipe-pane -t "$SESSION_NAME:0.1" -o "cat >> '$LOG_DIR/dev-public-api.log'"
tmux pipe-pane -t "$SESSION_NAME:0.2" -o "cat >> '$LOG_DIR/dev-web.log'"
tmux pipe-pane -t "$SESSION_NAME:0.3" -o "cat >> '$LOG_DIR/dev-mobile.log'"

# Send commands to each pane
# Pane 0 (top-left): Desktop (separate API with HMR + UI)
tmux send-keys -t "$SESSION_NAME:0.0" "cd '$PROJECT_ROOT' && echo '=== DESKTOP (API HMR) ===' && pnpm --filter @aglit-ai/desktop-app run dev:api:hmr:full" C-m

# Pane 1 (top-right): Public API
tmux send-keys -t "$SESSION_NAME:0.1" "cd '$PROJECT_ROOT' && echo '=== PUBLIC API ===' && pnpm --filter @aglit-ai/public-api run dev" C-m

# Pane 2 (bottom-left): Web App
tmux send-keys -t "$SESSION_NAME:0.2" "cd '$PROJECT_ROOT' && echo '=== WEB APP ===' && pnpm --filter @aglit-ai/web-app run dev" C-m

# Pane 3 (bottom-right): Mobile
tmux send-keys -t "$SESSION_NAME:0.3" "cd '$PROJECT_ROOT' && echo '=== MOBILE ===' && pnpm --filter @aglit-ai/mobile-app run dev" C-m

# Select pane 0 (desktop) as the active pane
tmux select-pane -t "$SESSION_NAME:0.0"

echo "Logs are being written to:"
echo "  $LOG_DIR/dev-desktop.log"
echo "  $LOG_DIR/dev-public-api.log"
echo "  $LOG_DIR/dev-web.log"
echo "  $LOG_DIR/dev-mobile.log"
echo "  $LOG_DIR/dev-published-agents.log (background watcher)"
echo "  $LOG_DIR/dev-sdk.log (background watcher)"
echo ""
echo "Use 'pnpm run dev:logs' to dump logs for LLM analysis"
echo ""

# Attach to the session
tmux attach-session -t "$SESSION_NAME"
