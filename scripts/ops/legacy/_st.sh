#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'ps aux | grep -E "[r]uby|[t]art" | head -20; echo TVM; ls -lh /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || true; echo TART; /usr/local/bin/tart list || true; echo PATHS; ls -ld ~/Projects/aglit-mac/tahoe-base ~/.tart/vms/tahoe-base 2>/dev/null || true; echo DF; df -h / | tail -1'
