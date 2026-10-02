#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai '/usr/local/bin/tart get tahoe-base --format json; echo ---; /usr/local/bin/tart exec tahoe-base whoami; echo ---; /usr/local/bin/tart exec tahoe-base ls -l "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" 2>/dev/null || echo no_app'
