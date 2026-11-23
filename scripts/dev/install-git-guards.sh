#!/bin/sh
# Install the shared-checkout Git guards into this clone (idempotent).
# Run once in every checkout that more than one agent edits.
# Policy: docs/agent-guidance/shared-checkout-concurrency.md
set -eu
root=$(git rev-parse --show-toplevel)
if hooks_path=$(git config --get core.hooksPath); then
  echo "core.hooksPath is set to $hooks_path; link $root/scripts/git-hooks/reference-transaction there instead." >&2
  exit 1
fi
hooks=$(git rev-parse --git-path hooks)
case "$hooks" in /*) ;; *) hooks="$root/$hooks" ;; esac
mkdir -p "$hooks"
target="$hooks/reference-transaction"
if [ -e "$target" ] && [ ! -L "$target" ]; then
  echo "$target already exists and is not ours; merge it by hand." >&2
  exit 1
fi
ln -sfn "$root/scripts/git-hooks/reference-transaction" "$target"
chmod +x "$root/scripts/git-hooks/reference-transaction"
echo "Installed $target -> scripts/git-hooks/reference-transaction"
