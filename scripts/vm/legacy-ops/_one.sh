#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'ps aux | grep "[r]uby -" || true; keep=$(ps aux | awk "/[r]uby -/ {print \$2; exit}"); echo KEEP=$keep; for p in $(ps aux | awk "/[r]uby -/ {print \$2}"); do if [ "$p" != "$keep" ]; then echo KILL $p; kill $p || true; fi; done; sleep 1; echo AFTER; ps aux | grep "[r]uby -" || echo none'
