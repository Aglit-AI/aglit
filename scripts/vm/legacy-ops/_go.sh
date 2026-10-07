#!/bin/zsh
set -euo pipefail
cd /Users/admin/Projects/aglit-ai
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'kill 3804 2>/dev/null || true; setopt NULL_GLOB 2>/dev/null || true; rm -f /tmp/aglit-vm-tahoe-base-*.tvm; echo cleared'
if [[ ! -s /tmp/aglit-cf-r2-gsm.token ]]; then
  echo 'missing gsm token file'
  exit 1
fi
export CLOUDFLARE_API_TOKEN="$(tr -d '\n' < /tmp/aglit-cf-r2-gsm.token)"
echo "TOKEN_LEN=${#CLOUDFLARE_API_TOKEN}"
exec node packages/vms/scripts/vm-images.mjs restore --device mac --target-host brian.tailnet.ts.net --target-path Projects/aglit-mac/tahoe-base --replace --bootstrap --via-r2 --target-only
