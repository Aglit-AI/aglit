#!/bin/zsh
ssh -o BatchMode=yes allen@aglit.ai 'rm -f /tmp/aglit-vm-tahoe-base-1788638877.tvm; ls /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm; test -s /usr/local/bin/tart && /usr/local/bin/tart --version'
wc -c /tmp/aglit-cf-r2-gsm.token
