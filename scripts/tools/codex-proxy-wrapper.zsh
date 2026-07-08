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
    "$HOME/.aglit-ai/codex-cli/bin/codex"
    /opt/homebrew/Caskroom/codex/*/codex-aarch64-apple-darwin
    /opt/homebrew/Caskroom/codex/*/codex-x86_64-apple-darwin
    /usr/local/Caskroom/codex/*/codex-aarch64-apple-darwin
    /usr/local/Caskroom/codex/*/codex-x86_64-apple-darwin
    /opt/homebrew/bin/codex
    /usr/local/bin/codex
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
SIGNED_PROXY_BASE_URL="http://${SIGNED_PROXY_HOST}:${SIGNED_PROXY_PORT}/v1"
SIGNED_PROXY_HEALTH_URL="http://${SIGNED_PROXY_HOST}:${SIGNED_PROXY_PORT}/health"
SIGNED_PROXY_LOG="${AGLIT_CODEX_SIGNED_PROXY_LOG:-/tmp/aglit-codex-signed-proxy.log}"

if [[ "${AGLIT_CODEX_WRAPPER_DEBUG:-}" == "1" ]]; then
  print -r -- "Aglit Codex wrapper:"
  print -r -- "  real codex: $REAL_CODEX"
  print -r -- "  signed proxy: $SIGNED_PROXY"
  print -r -- "  base URL: $SIGNED_PROXY_BASE_URL"
fi

CONFIG_ARGS=(
  -c 'model_provider="aglit"'
  -c 'model_providers.aglit.name="Aglit"'
  -c "model_providers.aglit.base_url=\"${SIGNED_PROXY_BASE_URL}\""
  -c 'model_providers.aglit.wire_api="responses"'
  -c 'model_providers.aglit.env_key="AGLIT_PROXY_DUMMY_TOKEN"'
  -c 'model_providers.aglit.requires_openai_auth=false'
  -c 'model_providers.aglit.supports_websockets=true'
)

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

exec "$REAL_CODEX" "${CONFIG_ARGS[@]}" "$@"
