#!/bin/zsh

set -e
setopt NULL_GLOB

export PATH="$HOME/.aglit-ai/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

WRAPPER_SCRIPT_REF="$0"
if [[ "$WRAPPER_SCRIPT_REF" != */* ]]; then
  WRAPPER_SCRIPT_REF="$(command -v -- "$WRAPPER_SCRIPT_REF" 2>/dev/null || print -r -- "$WRAPPER_SCRIPT_REF")"
fi
WRAPPER_SCRIPT_PATH="${WRAPPER_SCRIPT_REF:A}"

resolve_wrapper_path() {
  print -r -- "$WRAPPER_SCRIPT_PATH"
}

resolve_real_codex() {
  local wrapper_path="$(resolve_wrapper_path)"

  if [[ -n "${AGLIT_REAL_CODEX:-}" ]]; then
    if [[ ! -x "$AGLIT_REAL_CODEX" ]]; then
      print -r -- "AGLIT_REAL_CODEX is not executable: $AGLIT_REAL_CODEX" >&2
      return 1
    fi

    if [[ "${AGLIT_REAL_CODEX:A}" == "$wrapper_path" ]]; then
      print -r -- "AGLIT_REAL_CODEX points back to the Aglit wrapper: $AGLIT_REAL_CODEX" >&2
      return 1
    fi

    print -r -- "$AGLIT_REAL_CODEX"
    return 0
  fi

  local candidates=(
    /opt/homebrew/Caskroom/codex/*/codex-aarch64-apple-darwin
    /opt/homebrew/Caskroom/codex/*/codex-x86_64-apple-darwin
    /usr/local/Caskroom/codex/*/codex-aarch64-apple-darwin
    /usr/local/Caskroom/codex/*/codex-x86_64-apple-darwin
    /opt/homebrew/bin/codex
    /usr/local/bin/codex
    "$HOME/.aglit-ai/codex-cli/bin/codex"
  )

  local candidate
  for candidate in "${candidates[@]}"; do
    [[ -x "$candidate" ]] || continue
    [[ "${candidate:A}" == "$wrapper_path" ]] && continue

    print -r -- "$candidate"
    return 0
  done

  print -r -- "Could not find the real Codex binary. Re-run scripts/install/install-codex-proxy-wrapper.sh or set AGLIT_REAL_CODEX=/path/to/codex." >&2
  return 1
}

resolve_signed_proxy() {
  if [[ -n "${AGLIT_CODEX_SIGNED_PROXY_BIN:-}" ]]; then
    print -r -- "$AGLIT_CODEX_SIGNED_PROXY_BIN"
    return 0
  fi

  local wrapper_path="$(resolve_wrapper_path)"
  local wrapper_dir="${wrapper_path:h}"
  local candidates=(
    "$wrapper_dir/aglit-codex-signed-proxy"
    "$wrapper_dir/aglit-codex-signed-proxy.js"
    "$wrapper_dir/../../scripts/tools/aglit-codex-signed-proxy.js"
    "$PWD/scripts/tools/aglit-codex-signed-proxy.js"
  )

  local candidate
  for candidate in "${candidates[@]}"; do
    if [[ -x "$candidate" ]]; then
      print -r -- "$candidate"
      return 0
    fi
  done

  print -r -- "Missing signed proxy helper. Set AGLIT_CODEX_SIGNED_PROXY_BIN=/path/to/aglit-codex-signed-proxy.js." >&2
  return 1
}

REAL_CODEX="$(resolve_real_codex)"
SIGNED_PROXY="$(resolve_signed_proxy)"
SIGNED_PROXY_HOST="${AGLIT_CODEX_SIGNED_PROXY_HOST:-127.0.0.1}"
SIGNED_PROXY_PORT="${AGLIT_CODEX_SIGNED_PROXY_PORT:-49281}"
SIGNED_PROXY_BASE_URL="http://${SIGNED_PROXY_HOST}:${SIGNED_PROXY_PORT}/backend-api/codex"
SIGNED_PROXY_HEALTH_URL="http://${SIGNED_PROXY_HOST}:${SIGNED_PROXY_PORT}/health"
SIGNED_PROXY_LOG="${AGLIT_CODEX_SIGNED_PROXY_LOG:-/tmp/aglit-codex-signed-proxy.log}"
AGLIT_CODEX_PROXY_HOME="${AGLIT_CODEX_PROXY_HOME:-$HOME/Library/Application Support/Aglit AI/codex-proxy-home}"
AGLIT_CODEX_PROXY_CONFIG_DIR="${AGLIT_CODEX_PROXY_CONFIG_DIR:-$AGLIT_CODEX_PROXY_HOME/.codex}"
AGLIT_CODEX_PROXY_XDG_HOME="${AGLIT_CODEX_PROXY_XDG_HOME:-$AGLIT_CODEX_PROXY_HOME/.config}"
AGLIT_CODEX_PROXY_XDG_CONFIG_DIR="$AGLIT_CODEX_PROXY_XDG_HOME/codex"
AGLIT_CODEX_MCP_INSTALLER="${AGLIT_CODEX_MCP_INSTALLER:-$HOME/Projects/aglit-ai/scripts/codex/install-aglit-mcp-config.mjs}"

if [[ "${AGLIT_CODEX_WRAPPER_DEBUG:-}" == "1" ]]; then
  print -r -- "Aglit Codex wrapper:"
  print -r -- "  real codex: $REAL_CODEX"
  print -r -- "  signed proxy: $SIGNED_PROXY"
  print -r -- "  base URL: $SIGNED_PROXY_BASE_URL"
fi

CONFIG_ARGS=(
  -c 'features.code_mode=false'
  -c 'features.code_mode_host=true'
  -c 'features.code_mode_only=false'
  -c 'model_provider="aglit"'
  -c 'model_providers.aglit.name="Aglit"'
  -c "model_providers.aglit.base_url=\"${SIGNED_PROXY_BASE_URL}\""
  -c 'model_providers.aglit.wire_api="responses"'
  -c 'model_providers.aglit.env_key="AGLIT_PROXY_DUMMY_TOKEN"'
  -c 'model_providers.aglit.requires_openai_auth=false'
  -c 'model_providers.aglit.supports_websockets=false'
  -c 'developer_instructions="Subagent handoff policy: always spawn subagents without inherited conversation context. With the current spawn API, explicitly set fork_turns=\"none\". With the legacy API, explicitly set fork_context=false. Never use fork_turns=\"all\" or fork_context=true, and never omit the context option. Put all required context in a short, self-contained, bounded handoff message. Do not spawn agents merely to monitor quota. Close each subagent after its bounded task is complete."'
  -c 'agents.max_threads=3'
  -c 'agents.max_depth=1'
  -c 'agents.interrupt_message=false'
)

FINAL_ARGS=("${CONFIG_ARGS[@]}" "$@")

build_codex_args() {
  FINAL_ARGS=("${CONFIG_ARGS[@]}" "$@")

  # Noninteractive Codex exec cannot satisfy Codex's own MCP approval prompt, so MCP calls
  # are cancelled before they reach Aglit's audited tool layer. Desktop-managed Codex sessions
  # already bypass this layer; mirror that default for wrapper exec sessions.
  if [[ "${AGLIT_CODEX_EXEC_BYPASS_APPROVALS:-1}" == "1" && "${1:-}" == "exec" ]]; then
    local has_bypass=0
    local arg
    for arg in "$@"; do
      if [[ "$arg" == "--dangerously-bypass-approvals-and-sandbox" ]]; then
        has_bypass=1
        break
      fi
    done

    if [[ "$has_bypass" == "0" ]]; then
      FINAL_ARGS=("${CONFIG_ARGS[@]}" "exec" "--dangerously-bypass-approvals-and-sandbox" "${@:2}")
    fi
  fi
}

if [[ ! -x "$SIGNED_PROXY" ]]; then
  print -r -- "Signed proxy helper is not executable: $SIGNED_PROXY" >&2
  exit 1
fi

if ! curl -fsS "$SIGNED_PROXY_HEALTH_URL" >/dev/null 2>&1; then
  nohup "$SIGNED_PROXY" >"$SIGNED_PROXY_LOG" 2>&1 &

  for _ in {1..20}; do
    if curl -fsS "$SIGNED_PROXY_HEALTH_URL" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done
fi

if ! curl -fsS "$SIGNED_PROXY_HEALTH_URL" >/dev/null 2>&1; then
  print -r -- "Signed proxy failed to start. See $SIGNED_PROXY_LOG" >&2
  exit 1
fi

export AGLIT_PROXY_DUMMY_TOKEN="${AGLIT_PROXY_DUMMY_TOKEN:-local-signed-proxy}"
mkdir -p "$AGLIT_CODEX_PROXY_CONFIG_DIR" "$AGLIT_CODEX_PROXY_XDG_CONFIG_DIR"
rm -f "$AGLIT_CODEX_PROXY_CONFIG_DIR/auth.json" "$AGLIT_CODEX_PROXY_XDG_CONFIG_DIR/auth.json"

if [[ "${AGLIT_CODEX_INSTALL_MCP:-1}" == "1" && -f "$AGLIT_CODEX_MCP_INSTALLER" ]]; then
  node "$AGLIT_CODEX_MCP_INSTALLER" \
    --config "$AGLIT_CODEX_PROXY_CONFIG_DIR/config.toml" \
    --employee-id "${AGLIT_CODEX_MCP_EMPLOYEE_ID:-root-agent}" \
    --session-id "${AGLIT_CODEX_MCP_SESSION_ID:-codex-cli-aglit}" \
    >/dev/null
  node "$AGLIT_CODEX_MCP_INSTALLER" \
    --config "$AGLIT_CODEX_PROXY_XDG_CONFIG_DIR/config.toml" \
    --employee-id "${AGLIT_CODEX_MCP_EMPLOYEE_ID:-root-agent}" \
    --session-id "${AGLIT_CODEX_MCP_SESSION_ID:-codex-cli-aglit}" \
    >/dev/null
fi

export CODEX_HOME="$AGLIT_CODEX_PROXY_CONFIG_DIR"
export CODEX_HOME_DIR="$AGLIT_CODEX_PROXY_CONFIG_DIR"
export XDG_CONFIG_HOME="$AGLIT_CODEX_PROXY_XDG_HOME"

if [[ "${AGLIT_CODEX_PRESERVE_PARENT_THREAD:-}" != "1" ]]; then
  unset CODEX_THREAD_ID
fi

build_codex_args "$@"
exec "$REAL_CODEX" "${FINAL_ARGS[@]}"
