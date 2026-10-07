#!/bin/zsh
ssh -o BatchMode=yes allen@aglit.ai 'kill 3282 2>/dev/null || true; rm -f /tmp/aglit-vm-tahoe-base-1788539213.tvm /tmp/aglit-vm-tahoe-base-1788637122.tvm /tmp/aglit-vm-tahoe-base-1788638007.tvm; ls -lh /tmp/aglit-vm-tahoe-base-*.tvm; ps -p 3354 -o pid,etime,pcpu,pmem,command; df -h / | tail -1'
