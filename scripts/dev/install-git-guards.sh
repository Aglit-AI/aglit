#!/bin/sh
# Install the shared-checkout Git guards into this clone (idempotent):
# reference-transaction (no stale checkout moves), commit-msg (review guide),
# prepare-commit-msg (chat session trailer) and pre-push (merge guards on pushes
# to master, session trailers on commit-tree pushes).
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
for hook in reference-transaction commit-msg prepare-commit-msg pre-push; do
  target="$hooks/$hook"
  [ -f "$root/scripts/git-hooks/$hook" ] || { echo "skipped $hook: this checkout has no scripts/git-hooks/$hook yet" >&2; continue; }
  # A plain copy of our own hook (installed before this checkout had the file) is replaced.
  if [ -e "$target" ] && [ ! -L "$target" ] && ! cmp -s "$target" "$root/scripts/git-hooks/$hook"; then
    echo "$target already exists and is not ours; merge it by hand." >&2
    exit 1
  fi
  ln -sfn "$root/scripts/git-hooks/$hook" "$target"
  chmod +x "$root/scripts/git-hooks/$hook"
  echo "Installed $target -> scripts/git-hooks/$hook"
done
