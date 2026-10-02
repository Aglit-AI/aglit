#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes allen@aglit.ai 'grep -q /usr/local/bin ~/.zshenv 2>/dev/null || echo "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" >> ~/.zshenv; echo PATH_LINE; grep PATH ~/.zshenv; /usr/local/bin/tart --version; /usr/local/bin/tart list'
