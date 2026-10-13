#!/bin/bash
set -euo pipefail

# Compatibility entry point. Publication requires an explicit --publish argument.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/chrome-extension-release.cjs" "$@"
