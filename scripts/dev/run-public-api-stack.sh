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

if [[ "$AGLIT_DEV_NODE_OLD_SPACE_MB" != "0" && "${NODE_OPTIONS:-}" != *"--max-old-space-size="* ]]; then
  export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=$AGLIT_DEV_NODE_OLD_SPACE_MB"
fi

NICE_PREFIX=()
if [[ "${AGLIT_PUBLIC_API_DEV_LOW_RESOURCE}" == "1" ]] && command -v nice >/dev/null 2>&1; then
  NICE_PREFIX=(nice -n "${AGLIT_DEV_NICE:-10}")
fi

cd "$PROJECT_ROOT"

if [[ "${AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY:-1}" == "1" ]]; then
  # Wrangler can be selected as the memory-pressure victim while Vite and Electron are all
  # warming up together. Keep the dev stack self-healing instead of leaving app.localhost's
  # host proxy alive in front of a dead Public API worker.
  "${NICE_PREFIX[@]}" pnpm exec concurrently -k --restart-tries 3 --restart-after 2000 \
    -n model-proxy,public-api -c yellow,cyan \
    "pnpm exec tsx packages/model-proxy-service/src/server.ts" \
    "pnpm --filter @aglit-ai/public-api run dev"
else
  "${NICE_PREFIX[@]}" pnpm --filter @aglit-ai/public-api run dev
fi
