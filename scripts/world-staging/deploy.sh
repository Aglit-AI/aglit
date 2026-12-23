#!/bin/bash
# In the existing private host runtime, with the World LaunchAgent installed.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
job=gui/$(id -u)/ai.aglit.world-staging
test -f current.gz && test -x boot || exit 1
mkdir .deploy-lock
trap 'rmdir .deploy-lock' EXIT
if [[ ${1:-} == rollback ]]; then
  gzip -t previous.gz
  cp previous.gz candidate.gz
  mv candidate.gz current.gz
else
  shasum -a 256 -c "$src/runtime.sha256"
  bash "$src/pack.sh" "$@"
fi
restart(){
  launchctl kickstart -k "$job" || return 1
  for i in {1..15}; do
    sleep 1
    if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:58182/health; then return 0; fi
  done
  return 1
}
if ! restart; then
  echo "Health failed. Restoring previous image." >&2
  cp previous.gz candidate.gz
  mv candidate.gz current.gz
  restart
  exit 1
fi
