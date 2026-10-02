#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai '/usr/local/bin/tart exec tahoe-base openssl pkey -in "/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem" -pubout -outform DER 2>/dev/null | shasum -a 256; echo ---HEALTH---; /usr/local/bin/tart exec tahoe-base curl -fsS --max-time 8 http://127.0.0.1:49118/health; echo; echo ---PS---; /usr/local/bin/tart exec tahoe-base pgrep -lf "Aglit AI" || echo NO_APP_PROCESS'
