#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'echo TARTBIN; ls -l /usr/local/bin/tart ~/.local/bin/tart /opt/homebrew/bin/tart 2>/dev/null || true; command -v tart || true; echo RUBY; ps aux | grep "[r]uby" | grep -v UIKit | head -5; echo TVM; ls -lh /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm'
