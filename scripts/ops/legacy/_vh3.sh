#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai '/usr/local/bin/tart get tahoe-base --format json; echo ---; /usr/local/bin/tart exec tahoe-base whoami; echo ---FP---; /usr/local/bin/tart exec tahoe-base openssl pkey -in "/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem" -pubout -outform DER 2>/dev/null | shasum -a 256; echo ---HEALTH---; /usr/local/bin/tart exec tahoe-base python3 -c "import json,urllib.request; d=json.load(urllib.request.urlopen(\"http://127.0.0.1:49118/health\", timeout=8)); print(d.get(\"status\"), d.get(\"server\"), (d.get(\"upstreamHealth\") or {}).get(\"runtime\") or d.get(\"runtime\") or {})"'
echo ---ALIAS---
curl -sS -o /tmp/brian-alias.body -w "http_code=%{http_code}\n" --max-time 20 "https://console.aglit.ai/devices/591197d57223499c/workspaces/5c380cb04542b8c3a1d56ae108cd7c7d" || true
head -c 400 /tmp/brian-alias.body; echo
