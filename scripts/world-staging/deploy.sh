#!/bin/bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
case "${1:-}" in
  dev|staging|production) exec /bin/bash "/Library/Aglitica/$1/operator/secure/deploy.sh" "$@" ;;
esac
# The existing one-argument caller is restricted to the private installation.
test "$#" -eq 1 && test "$PWD" = "$HOME/.aglit-world-staging" || exit 2
mkdir .deploy-lock
trap 'rmdir .deploy-lock' EXIT
python3 -I "$src/legacy.py" "$1"
