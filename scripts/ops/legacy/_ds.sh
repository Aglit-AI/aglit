#!/bin/zsh
set -euo pipefail
echo RELEASE
ls -ld /Users/admin/.aglit-ai/deploy/aglit-ai/release 2>/dev/null || echo no_release
ls -lt /Users/admin/.aglit-ai/deploy/aglit-ai/release 2>/dev/null | head -20
echo MAC
ls -ld /Users/admin/.aglit-ai/deploy/aglit-ai/release/mac* 2>/dev/null || true
find /Users/admin/.aglit-ai/deploy/aglit-ai/release -maxdepth 3 -name 'Aglit AI.app' -print 2>/dev/null | head
