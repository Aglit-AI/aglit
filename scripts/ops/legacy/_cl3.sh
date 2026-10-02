#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'rm -f /tmp/aglit-vm-tahoe-base-1788644642.tvm; ls /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm'
