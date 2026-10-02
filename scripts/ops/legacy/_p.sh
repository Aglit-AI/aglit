#!/bin/zsh
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'ps aux | grep -E "[r]uby|[t]art" | head -15; echo TVM; ls -lh /tmp | grep tvm || echo no_tvm; echo TART; /usr/local/bin/tart list || true; echo DF; df -h / | tail -1'
