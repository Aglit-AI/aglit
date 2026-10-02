#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/../../.."
for i in {1..24}; do
  echo "=== poll $i $(date -u +%H:%M:%S) ==="
  zsh scripts/ops/legacy/_tt.sh || true
  sleep 90
done
echo DONE_WATCH
