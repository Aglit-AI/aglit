#!/bin/bash
set -euo pipefail
# No fallback to the user LaunchAgent or any other environment.
case "${1:-}" in dev|staging|production) ;; *) echo 'Explicit target required' >&2; exit 2;; esac
cd "/Library/Aglitica/$1"
if [[ ${2:-} == close ]]; then
  rm -f enabled
  touch disabled
  exit
fi
mkdir .maintenance
trap 'rmdir .maintenance' EXIT
exec_path=/Library/Aglitica/$1/operator
"$exec_path/python3" -I "$exec_path/secure/release.py" "$@"
