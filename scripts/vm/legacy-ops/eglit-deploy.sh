#!/bin/zsh
set -euo pipefail
cd /Users/admin/Projects/aglit-ai
HELPER='/Users/admin/Projects/aglit-ai/packages/desktop-app/dist-electron/desktop-app/native/WindowsInputHelper.exe'
if [[ ! -f "$HELPER" ]]; then
  echo 'HELPER_MISSING'
  exit 2
fi
echo "HELPER_OK $(ls -l "$HELPER")"
echo 'DEPLOY_TARGET=ecc0ab8810cb1ebf Eglit'
pnpm --filter @aglit-ai/desktop-app run deploy:managed:fast -- --managed-device ecc0ab8810cb1ebf --allow-disruptive-windows-cutover
echo "DEPLOY_EXIT:$?"
