#!/bin/zsh
set -euo pipefail
cd /Users/admin/Projects/aglit-ai
ssh -o BatchMode=yes allen@aglit.ai 'grep -q /usr/local/bin ~/.zshenv 2>/dev/null || echo "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" >> ~/.zshenv'
if [[ ! -s /tmp/aglit-cf-r2-gsm.token ]]; then
  echo 'missing gsm token file'
  exit 1
fi
export CLOUDFLARE_API_TOKEN="$(tr -d '\n' < /tmp/aglit-cf-r2-gsm.token)"
echo "TOKEN_LEN=${#CLOUDFLARE_API_TOKEN}"
exec node packages/vms/scripts/vm-images.mjs restore --device mac --target-host brian.tailnet.ts.net --target-path Projects/aglit-mac/tahoe-base --replace --bootstrap --via-r2 --target-only
