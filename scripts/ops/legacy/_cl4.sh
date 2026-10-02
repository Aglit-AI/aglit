#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'ps aux | grep -E "[r]uby" | grep -v grep || echo no_ruby; ls -lh /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm; rm -f /tmp/aglit-vm-tahoe-base-1788646300.tvm /tmp/aglit-vm-tahoe-base-1788646368.tvm; ls /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo cleaned'
