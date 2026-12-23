#!/bin/bash
# Root LaunchDaemon during a scheduled maintenance window.
set -euo pipefail
case "$1" in dev|staging|production) ;; *) exit 2;; esac
cd "/Library/Aglitica/$1"
mkdir .maintenance
job="ai.aglit.aglitica.$1.bridge"
resume(){
  if [[ -e .stopped ]]; then
    launchctl bootstrap system "/Library/LaunchDaemons/$job.plist" && rm .stopped
  fi
  rm -f draining
  rmdir .maintenance
}
trap resume EXIT
touch draining
sleep 26
launchctl bootout "system/$job"
touch .stopped
sleep 3
operator/python3 -I operator/secure/disk.py backup
