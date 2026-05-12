#!/bin/bash

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

export MODEL_PROXY_BACKEND="${MODEL_PROXY_BACKEND:-codex}"
export MODEL_PROXY_PORT="${MODEL_PROXY_PORT:-49280}"
export MODEL_PROXY_HOST="${MODEL_PROXY_HOST:-127.0.0.1}"

cd "$PROJECT_ROOT"

pnpm exec concurrently -k -n model-proxy,public-api -c yellow,cyan \
  "pnpm exec tsx packages/model-proxy-service/src/server.ts" \
  "pnpm --filter @aglit-ai/public-api run dev"
