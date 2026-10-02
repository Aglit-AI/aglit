#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'ps aux | awk "/[r]uby -/ {print \$2}" | while read p; do echo KILL $p; kill $p || true; done; sleep 1; rm -f /tmp/aglit-vm-tahoe-base-*.tvm; echo AFTER; ps aux | grep "[r]uby -" || echo no_ruby; ls /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm'
