#!/bin/bash
# Development starter script for Aglit AI monorepo
# Runs the dev script only on root, skipping workspaces

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

# Kill stale dev processes from previous sessions
pkill -9 -f "sync-.*-interface.js" 2>/dev/null || true
pkill -9 -f "aglit-ai.*vite" 2>/dev/null || true
pkill -9 -f "aglit-ai.*tsc.*--watch" 2>/dev/null || true
pkill -9 -f "aglit-ai.*nodemon" 2>/dev/null || true

exec pnpm run dev -- "$@"
