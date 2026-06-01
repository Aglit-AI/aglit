#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
install_dir="${AGLIT_CODEX_WRAPPER_INSTALL_DIR:-$HOME/.aglit-ai/bin}"
env_file="${AGLIT_CODEX_SIGNED_PROXY_ENV_FILE:-$repo_root/.env.development}"
config_file="$HOME/.aglit-ai/codex-proxy.env"
launch_agent_label="ai.aglit.codex-signed-proxy"
launch_agent_dir="$HOME/Library/LaunchAgents"
launch_agent_plist="$launch_agent_dir/$launch_agent_label.plist"

wrapper_source="$repo_root/scripts/tools/codex-proxy-wrapper.zsh"
proxy_source="$repo_root/scripts/tools/aglit-codex-signed-proxy.js"
wrapper_target="$install_dir/codex"
proxy_target="$install_dir/aglit-codex-signed-proxy"

mkdir -p "$install_dir" "$(dirname "$config_file")"

ln -sfn "$wrapper_source" "$wrapper_target"
ln -sfn "$proxy_source" "$proxy_target"
chmod +x "$wrapper_source" "$proxy_source"

if [[ ! -f "$config_file" ]] || ! grep -q '^AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=' "$config_file"; then
  {
    echo "# Local pointer only. Wrapper/helper source stays in the repo."
    echo "AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=$env_file"
  } >"$config_file"
fi

if [[ "$(uname -s)" == "Darwin" ]] && command -v launchctl >/dev/null 2>&1; then
  node_path="$(command -v node || true)"
  if [[ -z "$node_path" ]]; then
    node_path="/usr/bin/env"
    node_args='<string>node</string>'
  else
    node_args=''
  fi

  mkdir -p "$launch_agent_dir"
  cat >"$launch_agent_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$launch_agent_label</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>WorkingDirectory</key>
  <string>$repo_root</string>
  <key>ProgramArguments</key>
  <array>
    <string>$node_path</string>
    $node_args
    <string>$proxy_target</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$HOME</string>
    <key>PATH</key>
    <string>$install_dir:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>/tmp/aglit-codex-signed-proxy.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/aglit-codex-signed-proxy.err.log</string>
</dict>
</plist>
PLIST

  plutil -lint "$launch_agent_plist" >/dev/null
  launchctl bootout "gui/$(id -u)/$launch_agent_label" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$launch_agent_plist"
  launchctl kickstart -k "gui/$(id -u)/$launch_agent_label" >/dev/null 2>&1 || true
fi

cat <<EOF
Installed Codex proxy wrapper symlinks:
  $wrapper_target -> $wrapper_source
  $proxy_target -> $proxy_source

Config pointer:
  $config_file

Ensure this appears before the real Codex install directory in PATH:
  export PATH="$install_dir:\$PATH"

Override the real Codex binary if needed:
  export AGLIT_REAL_CODEX=/opt/homebrew/bin/codex
EOF

if [[ "$(uname -s)" == "Darwin" ]]; then
  cat <<EOF

Local signed proxy LaunchAgent:
  $launch_agent_plist
EOF
fi
