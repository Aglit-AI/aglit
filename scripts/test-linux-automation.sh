#!/usr/bin/env bash

# Run the Linux desktop-automation smoke test inside a clean container.
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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

IMAGE="${LINUX_AUTOMATION_IMAGE:-docker.io/library/node:20-bullseye}"
TEMP_PARENT="$(mktemp -d)"
trap 'rm -rf "${TEMP_PARENT}"' EXIT

WORK_DIR="${TEMP_PARENT}/workspace"
mkdir -p "${WORK_DIR}"

echo "📦 Copying repository into ${WORK_DIR}..."
(cd "${REPO_ROOT}" && tar -cf - \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude 'release' \
  --exclude '.pnpm-store' \
  .) | (cd "${WORK_DIR}" && tar -xf -)

CONTAINER_COMMAND=$(cat <<'EOF'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update >/dev/null
apt-get install -y \
  build-essential \
  python3 \
  pkg-config \
  libx11-dev \
  libxext-dev \
  libxtst-dev \
  libpng-dev \
  libpng++-dev \
  libxi-dev \
  wmctrl \
  x11-apps \
  >/dev/null
RUNTIME_DIR=/workspace/.linux-smoke
mkdir -p "${RUNTIME_DIR}"
cat > "${RUNTIME_DIR}/package.json" <<'PKG'
{
  "name": "linux-automation-smoke",
  "private": true
}
PKG
npm install --prefix "${RUNTIME_DIR}" --no-save @hurdlegroup/robotjs >/dev/null
export NODE_PATH="${RUNTIME_DIR}/node_modules"
node scripts/linux-automation-smoke.js
EOF
)

echo "🐧 Running Linux automation smoke test inside ${ENGINE} (${IMAGE})..."
"${ENGINE}" run --rm \
  -v "${WORK_DIR}:/workspace" \
  -w /workspace \
  "${IMAGE}" \
  bash -euo pipefail -c "${CONTAINER_COMMAND}"

echo "✅ Linux automation smoke test finished successfully."
