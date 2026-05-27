#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
install_dir="${AGLIT_CODEX_WRAPPER_INSTALL_DIR:-$HOME/.aglit-ai/bin}"
env_file="${AGLIT_CODEX_SIGNED_PROXY_ENV_FILE:-$repo_root/.env.development}"
config_file="$HOME/.aglit-ai/codex-proxy.env"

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
