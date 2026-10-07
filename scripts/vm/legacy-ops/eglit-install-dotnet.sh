#!/bin/zsh
set -euo pipefail
export DOTNET_ROOT="$HOME/.dotnet"
export PATH="$DOTNET_ROOT:$PATH"
if [[ ! -x "$DOTNET_ROOT/dotnet" ]]; then
  echo 'INSTALLING_DOTNET_SDK_8'
  curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
  bash /tmp/dotnet-install.sh --channel 8.0 --install-dir "$DOTNET_ROOT"
fi
echo 'DOTNET_SDKS:'
"$DOTNET_ROOT/dotnet" --list-sdks
cd /Users/admin/Projects/aglit-ai/packages/desktop-app
node scripts/build-windows-input-helper.js
ls -l dist-electron/desktop-app/native/WindowsInputHelper.exe
echo 'HELPER_BUILD_OK'
