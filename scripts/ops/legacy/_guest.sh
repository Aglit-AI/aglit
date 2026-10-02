#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai '/usr/local/bin/tart list; echo ---; /usr/local/bin/tart exec tahoe-base /bin/sh -lc "whoami; ls -ld /Applications/Aglit\\ AI.app; ls -l \\"$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem\\" 2>/dev/null || echo no_key"'
