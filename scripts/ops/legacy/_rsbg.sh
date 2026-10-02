#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/../../.."
nohup zsh scripts/ops/legacy/_rs.sh >/tmp/brian-restore.log 2>&1 &
echo STARTED $!
