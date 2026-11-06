#!/bin/bash
# Development starter script for Aglit AI monorepo
# Runs the dev script only on root, skipping workspaces

# Start in this checkout; process cleanup must target an explicitly owned process.
cd "$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)" || exit 1

exec pnpm run dev:root
