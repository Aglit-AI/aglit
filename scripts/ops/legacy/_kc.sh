#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai '/usr/local/bin/tart exec tahoe-base ls -l /Users/admin/Library/Application\ Support/Aglit\ AI/app-rsa-key.pem'
