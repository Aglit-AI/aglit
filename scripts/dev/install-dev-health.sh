#!/bin/bash
# Install the LaunchAgent that runs the Dev health check on the canonical Dev computer
# every 5 minutes: scripts/dev/dev-health.cjs --scheduled (repair what it can, tell the
# team through a Staging chat when a failure persists, probe chats at most every 30 min).
# Remove with: launchctl bootout gui/$(id -u)/ai.aglit.development.health && rm ~/Library/LaunchAgents/ai.aglit.development.health.plist
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
node="$HOME/.local/bin/node"; [ -x "$node" ] || node="$(command -v node)"
label=ai.aglit.development.health
logs="$HOME/.aglit-ai/development/logs"; mkdir -p "$logs"; chmod 700 "$logs"
plist="$HOME/Library/LaunchAgents/$label.plist"
/usr/bin/python3 - "$plist" "$label" "$root" "$logs" "$node" <<'PY'
import plistlib, sys, os
plist, label, root, logs, node = sys.argv[1:]
value = {
    'Label': label, 'ProgramArguments': [node, os.path.join(root, 'scripts/dev/dev-health.cjs'), '--scheduled'],
    'WorkingDirectory': root, 'RunAtLoad': True, 'StartInterval': 300,
    'StandardOutPath': os.path.join(logs, label + '.log'), 'StandardErrorPath': os.path.join(logs, label + '.error.log'),
    'EnvironmentVariables': {'HOME': os.path.expanduser('~'),
        'PATH': os.pathsep.join([os.path.dirname(node), os.path.expanduser('~/.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])},
}
temp = plist + '.tmp'
with open(temp, 'wb') as handle: plistlib.dump(value, handle)
os.chmod(temp, 0o600); os.replace(temp, plist)
PY
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
for _ in $(seq 1 20); do launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1 || break; sleep 1; done
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "Installed $label (every 5 min; log $logs/$label.log; last result ~/.aglit-ai/development/dev-health.json)"
