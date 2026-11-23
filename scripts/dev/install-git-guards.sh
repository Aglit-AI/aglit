#!/bin/sh
# Install the shared-checkout Git guards into this clone (idempotent):
# reference-transaction (no stale checkout moves) and commit-msg (review guide).
# Run once in every checkout that more than one agent edits.
# Policy: docs/agent-guidance/shared-checkout-concurrency.md
set -eu
root=$(git rev-parse --show-toplevel)
if hooks_path=$(git config --get core.hooksPath); then
  echo "core.hooksPath is set to $hooks_path; link the hooks in $root/scripts/git-hooks there instead." >&2
  exit 1
fi
hooks=$(git rev-parse --git-path hooks)
case "$hooks" in /*) ;; *) hooks="$root/$hooks" ;; esac
mkdir -p "$hooks"
for hook in reference-transaction commit-msg; do
  target="$hooks/$hook"
  if [ -e "$target" ] && [ ! -L "$target" ]; then
    echo "$target already exists and is not ours; merge it by hand." >&2
    exit 1
  fi
  ln -sfn "$root/scripts/git-hooks/$hook" "$target"
  chmod +x "$root/scripts/git-hooks/$hook"
  echo "Installed $target -> scripts/git-hooks/$hook"
done
