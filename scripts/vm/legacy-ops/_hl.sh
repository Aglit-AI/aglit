#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'TART=/usr/local/bin/tart
echo TART_LIST
$TART list
echo TART_GET
$TART get tahoe-base --format json
echo GUEST
$TART exec tahoe-base /bin/zsh -lc "echo WHO; whoami; echo APP; ls -ld /Applications/Aglit\\ AI.app; echo SIGN; codesign -dv --verbose=2 /Applications/Aglit\\ AI.app 2>&1 | head -25; echo KEY; ls -l \\\"/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem\\\"; echo PROC; ps aux | grep -i \\\"[A]glit\\ AI\\\" | head -10"
'
