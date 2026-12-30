#!/bin/bash
# Root LaunchDaemon during a scheduled maintenance window.
set -euo pipefail
case "$1" in dev|staging|production) ;; *) exit 2;; esac
cd "/Library/Aglitica/$1"
mkdir .maintenance
trap 'rmdir .maintenance' EXIT
operator/python3 -I operator/secure/release.py "$1" daily
