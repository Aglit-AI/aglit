#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai '/usr/local/bin/tart get tahoe-base --format json; echo ---WHOAMI---; /usr/local/bin/tart exec tahoe-base whoami; echo ---KEY---; /usr/local/bin/tart exec tahoe-base ls -l "/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem" 2>/dev/null || echo NO_GUEST_KEY; echo ---APP---; /usr/local/bin/tart exec tahoe-base ls -d "/Applications/Aglit AI.app" 2>/dev/null || echo NO_APP'
