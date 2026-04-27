#!/usr/bin/env bash

set -euo pipefail

if [[ $# -lt 1 || $# -gt 3 ]]; then
  echo "Usage: $0 <remote-url-or-name> [remote-branch] [source-ref]" >&2
  echo "Example: $0 origin master" >&2
  exit 1
fi

REMOTE=${1}
REMOTE_BRANCH=${2:-master}
SOURCE_REF=${3:-master}

WORKDIR=$(mktemp -d)
cleanup() {
  rm -rf "$WORKDIR"
}
trap cleanup EXIT

if ! git rev-parse --verify "$SOURCE_REF" >/dev/null 2>&1; then
  echo "Source ref '$SOURCE_REF' not found" >&2
  exit 1
fi

git archive "$SOURCE_REF:packages/anthropic-aglit-workspace" | tar -x -C "$WORKDIR"

cd "$WORKDIR"
git init -b "$REMOTE_BRANCH"

git add .
git commit -m "chore(anthropic-workspace): publish workspace-only snapshot"

git remote add clean-workspace "$REMOTE"
git push --force clean-workspace "$REMOTE_BRANCH:$REMOTE_BRANCH"

echo "Pushed workspace-only snapshot to $REMOTE/$REMOTE_BRANCH"
