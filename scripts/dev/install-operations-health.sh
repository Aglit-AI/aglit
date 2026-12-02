#!/bin/bash
# Keep sampling from this signed-in Mac even when the Console is closed.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
node="$HOME/.local/bin/node"
[ -x "$node" ] || node="$(command -v node)"
label=ai.aglit.development.operations-health
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$(dirname "$plist")"

/usr/bin/python3 - "$plist" "$label" "$root" "$node" <<'PLIST'
import os
import plistlib
import sys
import tempfile

plist, label, root, node = sys.argv[1:]
data = {
    "Label": label,
    "ProgramArguments": [node, os.path.join(root, "scripts/dev/record-operations-health.cjs")],
    "RunAtLoad": True,
    "StartInterval": 60,
}
with tempfile.NamedTemporaryFile(dir=os.path.dirname(plist), delete=False) as output:
    plistlib.dump(data, output)
os.replace(output.name, plist)
PLIST

if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
launchctl bootstrap "$domain" "$plist"
echo "Installed $label with a one-minute interval"
