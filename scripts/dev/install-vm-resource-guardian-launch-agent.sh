#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
label="ai.aglit.vm-resource-guardian"
plist_dir="$HOME/Library/LaunchAgents"
plist_path="$plist_dir/$label.plist"
node_bin="$(command -v node)"
uid="$(id -u)"

stop_existing_guardians() {
  pkill -f "$project_root/scripts/dev/vm-resource-guardian.js" 2>/dev/null || true
  pkill -f "node scripts/dev/vm-resource-guardian.js" 2>/dev/null || true
}

usage() {
  cat <<'EOF'
Usage: scripts/dev/install-vm-resource-guardian-launch-agent.sh [--uninstall]

Installs a per-user launchd agent that keeps Aglit app, desktop stream, and
desktop-control processes responsive while lowering and time-slicing heavy repo
work inside the VM.
EOF
}

uninstall=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --uninstall)
      uninstall=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$uninstall" -eq 1 ]; then
  launchctl bootout "gui/$uid/$label" 2>/dev/null || true
  rm -f "$plist_path"
  stop_existing_guardians
  echo "Uninstalled $label"
  exit 0
fi

mkdir -p "$plist_dir"
cat > "$plist_path" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$node_bin</string>
    <string>$project_root/scripts/dev/vm-resource-guardian.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$project_root</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>/tmp/aglit-vm-resource-guardian.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/aglit-vm-resource-guardian.err.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AGLIT_VM_GUARDIAN_PROJECT_ROOT</key>
    <string>$project_root</string>
    <key>AGLIT_VM_GUARDIAN_THROTTLE</key>
    <string>0</string>
    <key>AGLIT_VM_GUARDIAN_INTERVAL_MS</key>
    <string>5000</string>
    <key>AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE</key>
    <string>20</string>
    <key>AGLIT_VM_GUARDIAN_SHUTDOWN_SIMULATORS</key>
    <string>0</string>
  </dict>
</dict>
</plist>
EOF

launchctl bootout "gui/$uid/$label" 2>/dev/null || true
stop_existing_guardians
launchctl bootstrap "gui/$uid" "$plist_path"
launchctl kickstart -k "gui/$uid/$label"
echo "Installed and started $label"
echo "Logs: /tmp/aglit-vm-resource-guardian.log"
