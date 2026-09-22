#!/usr/bin/env bash
# sync-windows.sh — Continuous one-way file sync from macOS to Windows dev machine.
#
# Uses fswatch to detect local changes and rsync over SSH to push them.
# Only syncs source files (excludes node_modules, dist, .git, native Swift builds, etc.).
#
# Usage:
#   pnpm run sync:windows                          # Watch only (no initial sync)
#   pnpm run sync:windows -- --rsync               # Run initial rsync then watch
#   scripts/sync/sync-windows.sh --initial-only    # Run one initial rsync and exit
#   WINDOWS_HOST=allens-windows pnpm run sync:windows  # Custom host
#   WINDOWS_DEST='D:\Projects\aglit-ai' pnpm run sync:windows  # Custom dest
#
# Prerequisites:
#   - fswatch: brew install fswatch
#   - SSH key configured for the Windows machine (ssh shiki@allens-windows)
#
# To set up SSH key (one time):
#   ssh-copy-id shiki@allens-windows

set -euo pipefail

# Parse command line arguments
INITIAL_SYNC="${INITIAL_SYNC:-0}"
INITIAL_ONLY="${INITIAL_ONLY:-0}"
for arg in "$@"; do
  case $arg in
    --rsync)
      INITIAL_SYNC=1
      ;;
    --initial-only)
      INITIAL_SYNC=1
      INITIAL_ONLY=1
      ;;
  esac
done

WINDOWS_HOST="${WINDOWS_HOST:-allens-windows}"
WINDOWS_USER="${WINDOWS_USER:-shiki}"
WINDOWS_DEST="${WINDOWS_DEST:-Projects/aglit-ai}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEBOUNCE_SECS="${DEBOUNCE_SECS:-0.5}"

# rsync destination — works with OpenSSH on Windows (ships with Windows 10+)
# The path uses forward slashes which rsync/OpenSSH handle correctly.
RSYNC_DEST="${WINDOWS_USER}@${WINDOWS_HOST}:${WINDOWS_DEST}/"

# Exclusions — match .gitignore + robocopy exclusions from provision.ps1
RSYNC_EXCLUDES=(
  # Version control & package managers
  --exclude='.git/'
  --exclude='node_modules/'
  --exclude='.pnpm-store/'

  # Build outputs
  --exclude='dist/'
  --exclude='dist-electron/'
  --exclude='dist-dev/'
  --exclude='dist-test/'
  --exclude='out/'
  --exclude='build/'
  --exclude='release/'
  --exclude='artifacts/'
  --exclude='coverage/'
  --exclude='cdktf.out/'

  # Native macOS builds (Swift packages, not useful on Windows)
  --exclude='packages/desktop-app/native/'
  --exclude='*.xcodeproj/'
  --exclude='*.xcworkspace/'
  --exclude='*.icns'
  --exclude='packages/desktop-app/resources/playwright-browsers/'

  # Large ML model files (macOS-specific MLX format)
  --exclude='*.safetensors'
  --exclude='*.gguf'
  --exclude='.ollama/'

  # Environment and secrets
  --exclude='.env.development'
  --exclude='.env.production'
  --exclude='.env.local'
  --exclude='.env*.local'
  --exclude='credentials.json'
  --exclude='oauth-tokens.json'
  --exclude='gha-creds-*.json'
  --exclude='*.keystore'
  --exclude='*.jks'
  --exclude='*.p12'
  --exclude='*.mobileprovision'
  --exclude='*.p8'

  # Databases
  --exclude='*.sqlite'
  --exclude='*.sqlite-shm'
  --exclude='*.sqlite-wal'

  # Caches and temp files
  --exclude='.DS_Store'
  --exclude='.deploy-state/'
  --exclude='*.tsbuildinfo'
  --exclude='.cache/'
  --exclude='__pycache__/'
  --exclude='.mypy_cache/'
  --exclude='.venv*/'
  --exclude='venv/'
  --exclude='env/'
  --exclude='ENV/'
  --exclude='.wrangler/'
  --exclude='*.log'
  --exclude='logs/'
  --exclude='tmp-*'
  --exclude='temp-*'
  --exclude='*.pid'

  # Generated files (rebuilt on Windows side)
  --exclude='packages/desktop-app/src/generated/'
  --exclude='packages/desktop-app/api/src/generated/'
  --exclude='packages/types/src/generated/'

  # VM artifacts (huge disk images)
  --exclude='scripts/vm/**/artifacts/'

  # Wrangler state
  --exclude='packages/public-api/.wrangler/'

  # Test artifacts
  --exclude='docs/remote-access/screenshots/'
  --exclude='docs/remote-access/*.html'
  --exclude='test-artifacts/'
  --exclude='test-results/'
  --exclude='playwright-report/'
)

# fswatch exclusions (patterns that trigger rebuilds)
FSWATCH_EXCLUDES=(
  --exclude='\.git'
  --exclude='node_modules'
  --exclude='\.DS_Store'
  --exclude='dist'
  --exclude='\.tsbuildinfo'
  --exclude='__pycache__'
  --exclude='\.sqlite'
  --exclude='\.log$'
  --exclude='artifacts'
)

log() {
  echo "[$(date +%H:%M:%S)] $*"
}

check_prereqs() {
  if [ "${INITIAL_ONLY}" != "1" ] && ! command -v fswatch &>/dev/null; then
    echo "Error: fswatch is not installed. Install with: brew install fswatch"
    exit 1
  fi
  if ! command -v rsync &>/dev/null; then
    echo "Error: rsync is not installed."
    exit 1
  fi
}

check_ssh() {
  log "Checking SSH connection to ${WINDOWS_USER}@${WINDOWS_HOST}..."
  if ! ssh -o ConnectTimeout=5 -o BatchMode=yes "${WINDOWS_USER}@${WINDOWS_HOST}" "echo ok" &>/dev/null; then
    echo "Error: Cannot SSH to ${WINDOWS_USER}@${WINDOWS_HOST}"
    echo ""
    echo "Make sure:"
    echo "  1. The Windows machine is reachable: ping ${WINDOWS_HOST}"
    echo "  2. OpenSSH Server is enabled on Windows (Settings > Apps > Optional Features > OpenSSH Server)"
    echo "  3. SSH key is set up: ssh-copy-id ${WINDOWS_USER}@${WINDOWS_HOST}"
    echo ""
    echo "To test manually: ssh ${WINDOWS_USER}@${WINDOWS_HOST}"
    exit 1
  fi
  log "SSH connection OK."
}

do_sync() {
  if ! ssh -o BatchMode=yes "${WINDOWS_USER}@${WINDOWS_HOST}" "where rsync" &>/dev/null; then
    log "Remote rsync is unavailable; using the filtered tar-over-SSH fallback."
    ssh -o BatchMode=yes "${WINDOWS_USER}@${WINDOWS_HOST}" \
      "powershell -NoProfile -Command \"New-Item -ItemType Directory -Force -Path '${WINDOWS_DEST}' | Out-Null; tar.exe -xzf - -C '${WINDOWS_DEST}'\"" < <(
        cd "${REPO_ROOT}"
        git ls-files -co --exclude-standard -z | tar --null -T - -czf -
      )
    return $?
  fi
  # Note: --delete omitted because macOS openrsync (protocol 29) has
  # compatibility issues with cwrsync (protocol 32) when using --delete.
  # Files removed locally won't be removed on Windows; run a manual
  # rsync --delete from a machine with GNU rsync if needed.
  rsync -az \
    "${RSYNC_EXCLUDES[@]}" \
    "${REPO_ROOT}/" \
    "${RSYNC_DEST}" 2>&1
  return $?
}

# --- Main ---

check_prereqs
check_ssh

if [ "${INITIAL_SYNC}" = "1" ]; then
  log "Running initial full sync to ${WINDOWS_HOST}..."
  if do_sync; then
    log "Initial sync complete."
  else
    log "Warning: Initial sync had errors (exit code $?)."
  fi
fi

if [ "${INITIAL_ONLY}" = "1" ]; then
  exit 0
fi

log "Watching for changes in ${REPO_ROOT}..."
log "Syncing to ${WINDOWS_USER}@${WINDOWS_HOST}:${WINDOWS_DEST}"
log "Press Ctrl+C to stop."
echo ""

# fswatch in batch mode — collects changes over the debounce window, then fires once.
fswatch -o -l "$DEBOUNCE_SECS" \
  "${FSWATCH_EXCLUDES[@]}" \
  "$REPO_ROOT" | while read -r _num_events; do
    log "Changes detected, syncing..."
    if do_sync; then
      log "Sync complete."
    else
      log "Warning: Sync had errors (exit code $?)."
    fi
  done
