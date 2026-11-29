#!/bin/bash
# Adopt current source into the original private Dev Computer Use app (macOS).
#
# The LaunchAgent watcher runs with followsNative=false, so native/API source
# changes are logged as "Explicit native reload required; running app preserved"
# and never reach the running app. This is the one supported way for an agent to
# adopt them (or to recover a Dev runtime that is wedged) without a human:
#   1. unload the watcher LaunchAgent and wait for it to exit;
#   2. run start-private-dev-runtime.cjs once, in the LaunchAgent's own saved
#      environment, with AGLIT_DEV_RELOAD_NATIVE_ONCE=1. That path keeps its
#      normal admission (active work, pending approvals, native guards);
#   3. always bootstrap the LaunchAgent again, even if step 2 failed.
# It keeps the original profile, enrollment, accounts and process ownership.
#
# --restart is for a runtime that cannot admit an in-place reload (for example its
# storage is failing, so native admission cannot read settings). It quits the
# original Dev app with SIGTERM, waits for its listeners to close, and starts the
# prepared generation with AGLIT_DEV_LAUNCH_PREPARED_ONCE=1. In-flight Dev work is
# interrupted, so use it only after a plain reload was refused.
#
# Usage: scripts/dev/reload-private-dev-runtime.sh [--restart]
# Output: ~/.aglit-ai/development/private-dev-runtime-reload.log (also printed).
set -u
mode=reload
[ "${1:-}" = --restart ] && mode=restart
label=ai.aglit.development.runtime
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
root="$(cd "$(dirname "$0")/../.." && pwd)"
log="$HOME/.aglit-ai/development/private-dev-runtime-reload.log"
lock="$HOME/.aglit-ai/development/private-dev-runtime-reload.lock"
mkdir -p "$(dirname "$log")"
[ -f "$plist" ] || { echo "No $plist: this device has no managed private Dev runtime." >&2; exit 2; }
# One reload at a time. mkdir is atomic; a lock whose owner is gone is reclaimed.
if ! mkdir "$lock" 2>/dev/null; then
  owner=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then
    echo "A Dev runtime reload is already running (pid $owner); see $log" >&2; exit 3
  fi
  rm -rf "$lock"; mkdir "$lock" || exit 3
fi
echo $$ > "$lock/pid"
exec > >(tee -a "$log") 2>&1
restore() {
  if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl bootstrap "$domain" "$plist"; echo "bootstrap rc=$?"
  fi
  rm -rf "$lock"
}
trap restore EXIT
echo "== $mode start $(date -u +%FT%TZ) pid $$"
launchctl bootout "$domain/$label" 2>/dev/null; echo "bootout rc=$?"
for _ in $(seq 1 90); do pgrep -f 'scripts/dev/start-private-dev-runtime.cjs' >/dev/null || break; sleep 1; done
if pgrep -f 'scripts/dev/start-private-dev-runtime.cjs' >/dev/null; then
  echo "The watcher did not exit within 90 s; leaving it running." >&2; exit 4
fi
envargs=()
while IFS= read -r -d '' entry; do envargs+=("$entry"); done < <(
  plutil -convert json -o - "$plist" | /usr/bin/python3 -c '
import json, sys
for key, value in json.load(sys.stdin).get("EnvironmentVariables", {}).items():
    sys.stdout.write(f"{key}={value}\0")')
node=$(plutil -convert json -o - "$plist" | /usr/bin/python3 -c '
import json, sys
args = json.load(sys.stdin).get("ProgramArguments", [])
print(next((a for a in args if a.endswith("/node")), ""))')
[ -x "$node" ] || node="$HOME/.local/bin/node"
cd "$root" || exit 5
profile_root="$HOME/.aglit-ai/pipeline/pdev/Aglit Computer Use"
request=AGLIT_DEV_RELOAD_NATIVE_ONCE=1
if [ "$mode" = restart ]; then
  request=AGLIT_DEV_LAUNCH_PREPARED_ONCE=1
  # The original app runs an app-bundle executable with the profile's source-app.
  app_pids=$(pgrep -f -- "/Contents/MacOS/[^/]+ $profile_root/source-app --computer-use\$" || true)
  if [ "$(printf '%s\n' "$app_pids" | grep -c .)" -gt 1 ]; then
    echo "More than one original Dev app process ($app_pids); leaving them running." >&2; exit 6
  fi
  app_pid=$app_pids
  if [ -n "$app_pid" ]; then
    echo "quitting original Dev app pid $app_pid"
    kill -TERM "$app_pid"
    for _ in $(seq 1 60); do kill -0 "$app_pid" 2>/dev/null || break; sleep 1; done
    if kill -0 "$app_pid" 2>/dev/null; then echo "Dev app did not exit within 60 s; leaving it running." >&2; exit 6; fi
  fi
  for _ in $(seq 1 30); do lsof -nP -iTCP:58818 -sTCP:LISTEN -t >/dev/null 2>&1 || break; sleep 1; done
fi
env -i HOME="$HOME" USER="$USER" PATH="/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin" \
  "${envargs[@]}" "$request" "$node" scripts/dev/start-private-dev-runtime.cjs
status=$?
echo "native $mode rc=$status $(date -u +%FT%TZ)"
if [ "$mode" = reload ] && [ "$status" != 0 ]; then
  echo "In-place reload did not complete; see the reason above. Do not use --restart while Dev work is active."
fi
launchctl bootstrap "$domain" "$plist"; echo "bootstrap rc=$?"
for _ in $(seq 1 60); do
  code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:58818/remote-access/api/health || true)
  [ "$code" = 200 ] && break; sleep 2
done
echo "runtime /remote-access/api/health: ${code:-none}"
watch="$HOME/.aglit-ai/pipeline/pdev/Aglit Computer Use/source-watch.json"
[ -f "$watch" ] && { echo "source-watch.json:"; cat "$watch"; echo; }
echo "== $mode done $(date -u +%FT%TZ)"
exit $status
