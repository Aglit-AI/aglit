#!/bin/zsh
set -euo pipefail
TOKEN=$(tr -d '\n' < /tmp/aglit-cf-r2-gsm.token)
URL='https://api.cloudflare.com/client/v4/accounts/8ccd8a0c0c37fbe50594937c55680004/r2/buckets/aglit-vm-images/objects/demo/mac/tahoe-base.tvm.manifest.json'
curl -sS -o /tmp/aglit-r2-manifest.out -w 'local_manifest_http=%{http_code} bytes=%{size_download} time=%{time_total}\n' -H "Authorization: Bearer ${TOKEN}" "$URL"
head -c 80 /tmp/aglit-r2-manifest.out; echo
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'echo cf; curl -sS -o /dev/null -w "brian_cf_http=%{http_code} time=%{time_total}\n" --max-time 20 https://api.cloudflare.com/; echo kill; kill 3704 3743 2>/dev/null || true; rm -f /tmp/aglit-vm-tahoe-base-*.tvm; echo PROCS; ps aux | grep -E "[r]uby" | grep -v grep | head -5 || echo no_ruby; echo TVM; ls /tmp/aglit-vm-tahoe-base-*.tvm 2>/dev/null || echo no_tvm'
