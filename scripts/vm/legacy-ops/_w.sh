#!/bin/zsh
set -euo pipefail
cd /Users/admin/Projects/aglit-ai
for i in {1..24}; do
  echo "=== poll $i $(date -u +%H:%M:%S) ==="
  zsh "$(dirname -- "$0")/_tt.sh" || true
  sleep 90
done
echo DONE_WATCH
