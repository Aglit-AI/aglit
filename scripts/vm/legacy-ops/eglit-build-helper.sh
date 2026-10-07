#!/bin/zsh
set -euo pipefail
HOST='allen@aglit.ai'
REMOTE_DIR='C:/Users/shiki/tmp-windows-input-helper'
LOCAL_SRC='/Users/admin/Projects/aglit-ai/packages/desktop-app/native/windows-input-helper'
LOCAL_OUT='/Users/admin/Projects/aglit-ai/packages/desktop-app/dist-electron/desktop-app/native'
EXE_NAME='WindowsInputHelper.exe'

echo 'PROBE_HOST'
ssh -o BatchMode=yes -o ConnectTimeout=12 "$HOST" 'powershell -NoProfile -Command "Write-Output (\"USER=\" + $env:USERNAME); $d = (Get-Command dotnet -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source); if ($d) { Write-Output (\"DOTNET=\" + $d) } else { Write-Output \"DOTNET=missing\" }; if (Test-Path \"C:\\Program Files\\dotnet\\dotnet.exe\") { Write-Output \"DOTNET_PF=yes\" }"'
