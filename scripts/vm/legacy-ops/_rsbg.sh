#!/bin/zsh
set -euo pipefail
cd /Users/admin/Projects/aglit-ai
nohup zsh "$(dirname -- "$0")/_rs.sh" >/tmp/brian-restore.log 2>&1 &
echo STARTED $!
