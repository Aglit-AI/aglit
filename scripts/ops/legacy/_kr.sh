#!/bin/zsh
set -euo pipefail
kill 19931 19077 19503 2>/dev/null || true
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'kill 3588 3611 3634 2>/dev/null || true; rm -f /tmp/aglit-vm-tahoe-base-*.tvm; echo PROCS; ps aux | grep -E "[r]uby|[t]art" | head -10; echo TVM; ls /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm'
