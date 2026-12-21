#!/bin/bash
# Install the two LaunchAgents that keep a second Dev computer on current source.
#
#   On the follower (for example Mike), run from its source folder:
#     bash scripts/dev/install-dev-follower.sh watcher "/Users/aglit/.aglit-ai/dev/local/Aglit Computer Use"
#   The follower starts its own loopback renderer and native source watcher.
#   The registered Dev profile supplies its API ports and shared public API.
#   Set AGLIT_LOCAL_DESKTOP_VITE_PORT to customize the renderer port.
#
#   On the canonical checkout (Agle):
#     bash scripts/dev/install-dev-follower.sh pusher aglit@mike.<tailnet>.ts.net /Users/aglit/aglit-ai-dev/monorepo
#   The pusher replicates the current working tree to that folder (push-dev-source.cjs).
#
# Both are KeepAlive services for the Dev environment only. Remove one with
#   launchctl bootout gui/$(id -u)/<label> && rm ~/Library/LaunchAgents/<label>.plist
set -euo pipefail
kind="${1:-}"
extra=()
root="$(cd "$(dirname "$0")/../.." && pwd)"
node="$(command -v node || true)"; [ -x "$HOME/.local/bin/node" ] && node="$HOME/.local/bin/node"
[ -x "$node" ] || { echo "node not found" >&2; exit 2; }
logs="$HOME/.aglit-ai/development/logs"; mkdir -p "$logs"; chmod 700 "$HOME/.aglit-ai/development" "$logs"
domain="gui/$(id -u)"
case "$kind" in
  watcher)
    profile_root="${2:?Use: watcher ABSOLUTE_DEV_ROOT [KEY=VALUE ...]}"
    shift 2; extra=("$@")
    [ -f "$profile_root/installation.json" ] || { echo "No Dev installation at $profile_root" >&2; exit 2; }
    label=ai.aglit.development.follower-runtime
    extra+=("AGLIT_DEV_COMPUTER_USE_ROOT=$profile_root")
    args=("$node" "$root/scripts/dev/dev-computer-use.cjs" --follower)
    ;;
  pusher)
    host="${2:?Use: pusher USER@HOST ABSOLUTE_FOLDER}"; dest="${3:?Use: pusher USER@HOST ABSOLUTE_FOLDER}"
    label="ai.aglit.development.follow-$(printf %s "$host" | sed -E 's/^[^@]*@//; s/\..*$//' | tr -cd 'a-z0-9-')"
    args=("$node" "$root/scripts/dev/push-dev-source.cjs" --host "$host" --dest "$dest" --working-tree --watch 10)
    ;;
  *) echo "Use: $0 watcher DEV_ROOT | pusher USER@HOST FOLDER" >&2; exit 2;;
esac
plist="$HOME/Library/LaunchAgents/$label.plist"
AGLIT_FOLLOWER_EXTRA_ENV="$(printf '%s\n' ${extra[@]+"${extra[@]}"})" /usr/bin/python3 - "$plist" "$label" "$root" "$logs" "$(dirname "$node")" "${args[@]}" <<'PY'
import plistlib, sys, os
plist, label, root, logs, node_dir, *args = sys.argv[1:]
extra = dict(row.split('=', 1) for row in os.environ.get('AGLIT_FOLLOWER_EXTRA_ENV', '').splitlines() if '=' in row)
value = {
    'Label': label, 'ProgramArguments': args, 'WorkingDirectory': root,
    'RunAtLoad': True, 'KeepAlive': True, 'ThrottleInterval': 15,
    'StandardOutPath': os.path.join(logs, label + '.log'),
    'StandardErrorPath': os.path.join(logs, label + '.error.log'),
    'EnvironmentVariables': {
        'PATH': os.pathsep.join([node_dir, os.path.expanduser('~/.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']),
        'HOME': os.path.expanduser('~'),
        **extra,
    },
}
temp = plist + '.tmp'
with open(temp, 'wb') as handle: plistlib.dump(value, handle)
os.chmod(temp, 0o600); os.replace(temp, plist)
PY
launchctl bootout "$domain/$label" 2>/dev/null || true
for _ in $(seq 1 20); do launchctl print "$domain/$label" >/dev/null 2>&1 || break; sleep 1; done
launchctl bootstrap "$domain" "$plist"
echo "Installed $label -> $plist (logs in $logs)"
