#!/bin/zsh
set -euo pipefail
cd /Users/admin/Projects/aglit-ai
echo STARTED $$
nohup zsh "$(dirname -- "$0")/_dep.sh" >/tmp/brian-deploy.log 2>&1 &
echo BG $!
