#!/bin/zsh
set -euo pipefail
scp -o BatchMode=yes -o ConnectTimeout=20 /tmp/aglit-cf-r2-gsm.token allen@aglit.ai:/tmp/aglit-cf-r2-gsm.token
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'TOKEN=$(tr -d "\n" < /tmp/aglit-cf-r2-gsm.token); rm -f /tmp/aglit-cf-r2-gsm.token; curl -sS -o /tmp/aglit-chunk0.bin -w "brian_chunk0_http=%{http_code} bytes=%{size_download} speed=%{speed_download} time=%{time_total}\n" --max-time 90 -H "Authorization: Bearer ${TOKEN}" "https://api.cloudflare.com/client/v4/accounts/8ccd8a0c0c37fbe50594937c55680004/r2/buckets/aglit-vm-images/objects/demo/mac/tahoe-base.tvm.parts/000000"; ls -lh /tmp/aglit-chunk0.bin; rm -f /tmp/aglit-chunk0.bin'
