#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=15 allen@aglit.ai 'ls -l /usr/local/bin/tart /Applications/tart.app/Contents/MacOS/tart; echo PATH=$PATH'
