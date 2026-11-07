#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
install_dir="${AGLIT_CODEX_WRAPPER_INSTALL_DIR:-$HOME/.aglit-ai/bin}"
config_dir="$HOME/.aglit-ai"
config_file="$config_dir/codex-proxy.env"
secrets_file="${AGLIT_CODEX_SIGNED_PROXY_SECRETS_FILE:-$config_dir/codex-proxy-secrets.env}"
env_source="${AGLIT_CODEX_SIGNED_PROXY_ENV_FILE:-$repo_root/.env.development}"
codex_config_dir="${CODEX_HOME:-$HOME/.codex}"
codex_config_file="$codex_config_dir/config.toml"
codex_cli_prefix="$config_dir/codex-cli"
real_codex_target="$codex_cli_prefix/bin/codex"
launch_agent_label="ai.aglit.codex-signed-proxy"
launch_agent_dir="$HOME/Library/LaunchAgents"
launch_agent_plist="$launch_agent_dir/$launch_agent_label.plist"

wrapper_source="$repo_root/scripts/tools/codex-proxy-wrapper.zsh"
proxy_source="$repo_root/scripts/tools/aglit-codex-signed-proxy.js"
wrapper_target="$install_dir/codex"
real_codex_shim_target="$install_dir/codex-real"
proxy_target="$install_dir/aglit-codex-signed-proxy"
signer_only="${AGLIT_CODEX_INSTALL_SIGNER_ONLY:-0}"

mkdir -p "$install_dir" "$config_dir"
if [[ "$signer_only" != "1" ]]; then
  mkdir -p "$codex_config_dir"
  rm -f "$wrapper_target" "$real_codex_shim_target"
  install -m 755 "$wrapper_source" "$wrapper_target"
fi
rm -f "$proxy_target"
install -m 755 "$proxy_source" "$proxy_target"

import_proxy_secrets() {
  [[ "${AGLIT_CODEX_PROXY_SKIP_SECRET_IMPORT:-}" == "1" ]] && return 0
  [[ -f "$env_source" ]] || return 0

  local tmp_file
  tmp_file="$(mktemp)"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)= ]]; then
      case "${BASH_REMATCH[1]}" in
        AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE|AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY|MODEL_WORKER_BASE_URL|AGLIT_EMAIL|AGLIT_WORKSPACE_ID|AGLIT_REMOTE_ACCESS_DEVICE_ID|AGLIT_MANAGED_DEVICE_ID|AGLIT_CODEX_SIGNED_PROXY_COMPANY_ID|AGLIT_CODEX_SIGNED_PROXY_COMPANY_TIER|AGLIT_CODEX_SIGNED_PROXY_CONNECT_TIMEOUT_MS|AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST|AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID|AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2|AGLIT_CODEX_SIGNED_PROXY_HOST|AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST|AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT|AGLIT_CODEX_SIGNED_PROXY_HTTP2_ISOLATED_UPLOAD_BYTES|AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT|AGLIT_CODEX_SIGNED_PROXY_MAX_CONCURRENT_STREAMS|AGLIT_CODEX_SIGNED_PROXY_MAX_QUEUED_REQUESTS|AGLIT_CODEX_SIGNED_PROXY_PORT|AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS|AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL|AGLIT_CODEX_SIGNED_PROXY_WORKER_ID)
          printf '%s\n' "$line" >>"$tmp_file"
          ;;
      esac
    fi
  done <"$env_source"

  if [[ -s "$tmp_file" ]]; then
    {
      echo "# Durable local Codex proxy secrets imported by install-codex-proxy-wrapper.sh."
      echo "# Do not commit this file. Re-run the installer to refresh from the package env."
      cat "$tmp_file"
    } >"$secrets_file"
    chmod 600 "$secrets_file"
  fi
  rm -f "$tmp_file"
}

write_proxy_config() {
  local default_model_worker_base_url="${AGLIT_CODEX_MODEL_WORKER_BASE_URL:-}"
  if [[ -z "${MODEL_WORKER_BASE_URL:-$default_model_worker_base_url}" ]]; then
    echo "Configure MODEL_WORKER_BASE_URL before installing the proxy wrapper." >&2
    return 1
  fi
  local config_tmp
  config_tmp="$(mktemp "$config_file.XXXXXX")"
  {
    echo "# Durable local pointer used by the Aglit Codex signed proxy helper."
    echo "AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=$secrets_file"
    echo "MODEL_WORKER_BASE_URL=${MODEL_WORKER_BASE_URL:-$default_model_worker_base_url}"
    echo "AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE=${AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE:-managed-device}"
    echo "AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2=${AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2:-1}"
    [[ -n "${AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST:-}" ]] && echo "AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST=$AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST"
    [[ -n "${AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT:-}" ]] && echo "AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT=$AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT"
    [[ -n "${AGLIT_CODEX_SIGNED_PROXY_HTTP2_ISOLATED_UPLOAD_BYTES:-}" ]] && echo "AGLIT_CODEX_SIGNED_PROXY_HTTP2_ISOLATED_UPLOAD_BYTES=$AGLIT_CODEX_SIGNED_PROXY_HTTP2_ISOLATED_UPLOAD_BYTES"
    [[ -n "${AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT:-}" ]] && echo "AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT=$AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT"
    [[ -n "${AGLIT_CODEX_SIGNED_PROXY_CONNECT_TIMEOUT_MS:-}" ]] && echo "AGLIT_CODEX_SIGNED_PROXY_CONNECT_TIMEOUT_MS=$AGLIT_CODEX_SIGNED_PROXY_CONNECT_TIMEOUT_MS"
    echo "AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS=${AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS:-120000}"
  } >"$config_tmp"
  chmod 600 "$config_tmp"
  mv -f "$config_tmp" "$config_file"
}

configure_codex_toml() {
  local tmp_file
  tmp_file="$(mktemp)"

  if [[ -f "$codex_config_file" ]]; then
    awk '
      /^model_provider[[:space:]]*=/ { next }
      /^\[model_providers\.aglit\][[:space:]]*$/ { skip = 1; next }
      /^\[/ { skip = 0 }
      skip { next }
      { print }
    ' "$codex_config_file" >"$tmp_file"
  else
    : >"$tmp_file"
  fi

  {
    cat "$tmp_file"
    printf '\nmodel_provider = "aglit"\n\n'
    printf '[model_providers.aglit]\n'
    printf 'name = "Aglit"\n'
    printf 'base_url = "http://%s:%s/backend-api/codex"\n' "${AGLIT_CODEX_SIGNED_PROXY_HOST:-127.0.0.1}" "${AGLIT_CODEX_SIGNED_PROXY_PORT:-49281}"
    printf 'wire_api = "responses"\n'
    printf 'env_key = "AGLIT_PROXY_DUMMY_TOKEN"\n'
    printf 'requires_openai_auth = false\n'
    printf 'supports_websockets = false\n'
  } >"$codex_config_file"

  rm -f "$tmp_file"
}

resolve_npm_bin() {
  local candidate
  for candidate in "${NPM_BIN:-}" "$(command -v npm 2>/dev/null || true)" /opt/homebrew/bin/npm /usr/local/bin/npm; do
    [[ -n "$candidate" && -x "$candidate" ]] || continue
    printf '%s\n' "$candidate"
    return 0
  done
  return 1
}

resolve_codex_cli_version() {
  local package_file="$repo_root/packages/model-proxy-service/package.json"
  local raw
  raw="$(sed -nE 's/.*"@openai\/codex"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$package_file" | head -1 | sed -E 's/^[^0-9]*//')"
  if [[ -n "$raw" ]]; then
    printf '%s\n' "$raw"
  else
    printf '0.144.0\n'
  fi
}

install_real_codex_cli() {
  [[ "${AGLIT_CODEX_INSTALL_REAL_CLI:-1}" != "0" ]] || return 0
  [[ -x "$real_codex_target" && "${AGLIT_CODEX_FORCE_INSTALL_REAL_CLI:-}" != "1" ]] && return 0

  local npm_bin codex_version
  npm_bin="$(resolve_npm_bin || true)"
  if [[ -z "$npm_bin" ]]; then
    echo "Warning: npm was not found; skipping standalone @openai/codex install." >&2
    return 0
  fi

  codex_version="$(resolve_codex_cli_version)"
  mkdir -p "$codex_cli_prefix"
  PATH="$(dirname "$npm_bin"):$PATH" "$npm_bin" install --global --prefix "$codex_cli_prefix" "@openai/codex@$codex_version"
}

write_real_codex_shim() {
  cat >"$real_codex_shim_target" <<SHIM
#!/usr/bin/env bash
export PATH="$HOME/.aglit-ai/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
exec "$real_codex_target" "\$@"
SHIM
  chmod +x "$real_codex_shim_target"
}

append_shell_profile_block() {
  local profile_file="$1"
  local marker_start="# >>> aglit codex proxy wrapper >>>"
  local marker_end="# <<< aglit codex proxy wrapper <<<"

  mkdir -p "$(dirname "$profile_file")"
  touch "$profile_file"
  if grep -Fq "$marker_start" "$profile_file"; then
    return 0
  fi

  cat >>"$profile_file" <<PROFILE

$marker_start
export PATH="$install_dir:\$PATH"
export AGLIT_CODEX_SIGNED_PROXY_BIN="$proxy_target"
export AGLIT_PROXY_DUMMY_TOKEN="\${AGLIT_PROXY_DUMMY_TOKEN:-local-signed-proxy}"
$marker_end
PROFILE
}

install_optional_homebrew_shim() {
  [[ "${AGLIT_CODEX_INSTALL_HOMEBREW_SHIM:-}" == "1" ]] || return 0
  [[ "$(uname -s)" == "Darwin" ]] || return 0

  local shim_path="/opt/homebrew/bin/codex"
  local real_codex=""
  local candidate
  for candidate in /opt/homebrew/Caskroom/codex/*/codex-aarch64-apple-darwin /opt/homebrew/Caskroom/codex/*/codex-x86_64-apple-darwin "$real_codex_target"; do
    if [[ -x "$candidate" ]]; then
      real_codex="$candidate"
      break
    fi
  done
  [[ -n "$real_codex" ]] || return 0

  cat >"$shim_path" <<SHIM
#!/usr/bin/env bash
export AGLIT_REAL_CODEX="$real_codex"
export AGLIT_CODEX_SIGNED_PROXY_BIN="$proxy_target"
export AGLIT_PROXY_DUMMY_TOKEN="\${AGLIT_PROXY_DUMMY_TOKEN:-local-signed-proxy}"
exec "$wrapper_target" "\$@"
SHIM
  chmod +x "$shim_path"
}

import_proxy_secrets
write_proxy_config
if [[ "$signer_only" != "1" ]]; then
  configure_codex_toml
  install_real_codex_cli
  write_real_codex_shim
fi

if [[ "$signer_only" != "1" && "${AGLIT_CODEX_INSTALL_SHELL_PROFILE:-1}" != "0" ]]; then
  append_shell_profile_block "$HOME/.zprofile"
  append_shell_profile_block "$HOME/.zshrc"
  append_shell_profile_block "$HOME/.profile"
  append_shell_profile_block "$HOME/.bashrc"
fi

if [[ "$signer_only" != "1" ]]; then
  install_optional_homebrew_shim
fi

if [[ "${AGLIT_CODEX_INSTALL_LAUNCH_AGENT:-1}" != "0" && "$(uname -s)" == "Darwin" ]] && command -v launchctl >/dev/null 2>&1; then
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
  <string>$install_dir</string>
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
    <string>$install_dir:$codex_cli_prefix/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>/tmp/aglit-codex-signed-proxy.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/aglit-codex-signed-proxy.err.log</string>
</dict>
</plist>
PLIST

  plutil -lint "$launch_agent_plist" >/dev/null

  launch_agent_domain="gui/$(id -u)"
  launch_agent_service="$launch_agent_domain/$launch_agent_label"
  # Preserve active streams. New signers watch config; legacy signers require
  # a separately coordinated initial replacement after all streams finish.
  bootstrap_ok=0
  if launchctl print "$launch_agent_service" >/dev/null 2>&1; then
    bootstrap_ok=1
    echo "Preserving loaded signer; binary/plist changes apply on next start."
  fi
  for attempt in 1 2 3; do
    [[ "$bootstrap_ok" == "1" ]] && break
    if launchctl bootstrap "$launch_agent_domain" "$launch_agent_plist"; then
      bootstrap_ok=1
      break
    fi
    sleep "$attempt"
  done

  if [[ "$bootstrap_ok" != "1" ]]; then
    if launchctl print "$launch_agent_service" >/dev/null 2>&1; then
      echo "Warning: launchctl bootstrap failed, but $launch_agent_label is already loaded; preserving existing service." >&2
    else
      echo "Error: failed to bootstrap $launch_agent_label; proxy was not loaded." >&2
      exit 1
    fi
  fi

  launchctl kickstart "$launch_agent_service" >/dev/null 2>&1 || true

  for attempt in 1 2 3 4 5; do
    if curl -fsS --max-time 2 "http://${AGLIT_CODEX_SIGNED_PROXY_HOST:-127.0.0.1}:${AGLIT_CODEX_SIGNED_PROXY_PORT:-49281}/health" >/dev/null; then
      break
    fi
    if [[ "$attempt" == "5" ]]; then
      echo "Error: $launch_agent_label loaded but did not become healthy on port ${AGLIT_CODEX_SIGNED_PROXY_PORT:-49281}." >&2
      exit 1
    fi
    sleep 1
  done
fi

if [[ "$signer_only" == "1" ]]; then
  echo "Installed managed model signer: $proxy_target"
  echo "Existing Codex CLI, provider configuration, and shell profiles preserved."
  exit 0
fi

cat <<STATUS
Installed durable Codex proxy wrapper files:
  $wrapper_target
  $proxy_target

Config and secrets:
  $config_file
  $secrets_file

Codex config:
  $codex_config_file

Standalone Codex CLI:
  $real_codex_target
  $real_codex_shim_target

Shell startup files were updated unless AGLIT_CODEX_INSTALL_SHELL_PROFILE=0.
Rehash or open a new shell if your current shell cached another codex path.

Override the real Codex binary only if auto-detection fails:
  export AGLIT_REAL_CODEX=/path/to/codex
STATUS

if [[ "$(uname -s)" == "Darwin" ]]; then
  cat <<STATUS

Local signed proxy LaunchAgent:
  $launch_agent_plist
STATUS
fi
