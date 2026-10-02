#!/bin/zsh
set -euo pipefail
KEY_SRC="${0:A:h}/../../../packages/managed-devices/secrets/identities/591197d57223499c/app-rsa-key.pem"
HOST="allen@aglit.ai"
BYTES=$(wc -c < "$KEY_SRC" | tr -d ' ')
echo "SRC_BYTES=$BYTES"
scp -o BatchMode=yes -o ConnectTimeout=20 "$KEY_SRC" "$HOST:/tmp/brian-app-rsa-key.pem"
ssh -o BatchMode=yes -o ConnectTimeout=20 "$HOST" 'set -euo pipefail
chmod 600 /tmp/brian-app-rsa-key.pem
TART=/usr/local/bin/tart
$TART exec tahoe-base /bin/mkdir -p "/Users/admin/Library/Application Support/Aglit AI"
cat /tmp/brian-app-rsa-key.pem | $TART exec -i tahoe-base /bin/zsh -lc "cat > \"/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem\" && chmod 600 \"/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem\""
rm -f /tmp/brian-app-rsa-key.pem
echo GUEST_KEY
$TART exec tahoe-base /bin/zsh -lc "ls -l \"/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem\"; wc -c \"/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem\""
'
