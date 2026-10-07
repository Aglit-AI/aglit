#!/bin/zsh
ssh -o BatchMode=yes -o ConnectTimeout=15 allen@aglit.ai 'ps aux | grep -E "[r]uby|[n]et/http" | head; ls -lh /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null | tail; df -h / | tail -1'
