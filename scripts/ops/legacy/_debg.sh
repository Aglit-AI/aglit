#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/../../.."
echo STARTED $$
nohup zsh scripts/ops/legacy/_dep.sh >/tmp/brian-deploy.log 2>&1 &
echo BG $!
