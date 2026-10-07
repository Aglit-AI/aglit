#!/usr/bin/env bash

# Capture screenshots of Firefox and a native X11 app inside a Linux container.
set -euo pipefail

ENGINE="${CONTAINER_ENGINE:-}"
if [[ -z "${ENGINE}" ]]; then
  if command -v podman >/dev/null 2>&1; then
    ENGINE="podman"
  elif command -v docker >/dev/null 2>&1; then
    ENGINE="docker"
  else
    echo "❌ Neither podman nor docker is available. Install one or set CONTAINER_ENGINE." >&2
    exit 1
  fi
fi

IMAGE="${LINUX_GUI_IMAGE:-docker.io/library/node:20-bullseye}"
ARTIFACT_DIR="${LINUX_GUI_ARTIFACT_DIR:-agents/artifacts/linux-gui}"
HOST_ARTIFACT_DIR="$(pwd)/${ARTIFACT_DIR}"
mkdir -p "${HOST_ARTIFACT_DIR}"

CONTAINER_COMMAND=$(cat <<'EOF'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update >/dev/null
apt-get install -y \
  firefox-esr \
  xvfb \
  xterm \
  imagemagick \
  xfce4 \
  xfce4-goodies \
  dbus-x11 \
  xdotool \
  >/dev/null

ARTIFACT_DIR="${ARTIFACT_DIR:-/workspace/linux-artifacts}"
mkdir -p "${ARTIFACT_DIR}"

echo "🌐 Capturing Firefox screenshot..."
firefox-esr --headless --window-size=1280,720 \
  --screenshot "${ARTIFACT_DIR}/firefox.png" \
  https://example.com >/dev/null 2>&1

echo "🪟 Launching Xvfb for native app..."
Xvfb :99 -screen 0 1280x720x24 >/dev/null 2>&1 &
XVFB_PID=$!
export DISPLAY=:99
sleep 2

echo "📟 Opening xterm..."
xterm -geometry 100x30+50+50 -e "bash -lc 'echo Native Linux app demo; echo; ls; sleep 8'" &
XTERM_PID=$!
sleep 4

echo "📸 Capturing X11 desktop screenshot..."
import -window root "${ARTIFACT_DIR}/xterm.png"

kill "${XTERM_PID}" >/dev/null 2>&1 || true
kill "${XVFB_PID}" >/dev/null 2>&1 || true

echo "🖥️ Launching XFCE desktop..."
Xvfb :100 -screen 0 1366x768x24 >/dev/null 2>&1 &
DESKTOP_XVFB=$!
export DISPLAY=:100
sleep 4
dbus-launch --exit-with-session startxfce4 >/tmp/xfce.log 2>&1 &
XFCE_SESSION=$!
sleep 15

echo "🤖 Running simple automation (open application menu)..."
xdotool key super
sleep 3

echo "📸 Capturing XFCE desktop screenshot..."
import -window root "${ARTIFACT_DIR}/desktop.png"

kill "${XFCE_SESSION}" >/dev/null 2>&1 || true
kill "${DESKTOP_XVFB}" >/dev/null 2>&1 || true
EOF
)

echo "🖼️ Generating Linux GUI screenshots via ${ENGINE} (${IMAGE})..."
"${ENGINE}" run --rm \
  -v "${HOST_ARTIFACT_DIR}:/workspace/linux-artifacts" \
  -w /workspace \
  "${IMAGE}" \
  bash -euo pipefail -c "ARTIFACT_DIR=/workspace/linux-artifacts ${CONTAINER_COMMAND}"

echo "✅ Screenshots saved to ${HOST_ARTIFACT_DIR}"
