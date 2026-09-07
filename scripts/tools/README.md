# Tool Wrappers

## Codex Through Aglit Model Proxy

Use the repo-tracked installer when local Codex traffic should go through the signed Aglit model proxy.

On macOS/Linux:

```sh
scripts/install/install-codex-proxy-wrapper.sh
```

On Windows:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\install\install-codex-proxy-wrapper.ps1
```

The macOS/Linux installer writes durable local files instead of symlinks, so `codex` keeps working after the setup package or repo checkout moves:

- wrapper: `~/.aglit-ai/bin/codex`
- signed proxy helper: `~/.aglit-ai/bin/aglit-codex-signed-proxy`
- standalone Codex CLI: `~/.aglit-ai/codex-cli/bin/codex`
- real-Codex shim: `~/.aglit-ai/bin/codex-real`

It also writes:

- `~/.aglit-ai/codex-proxy.env`, pointing at the durable local proxy secrets file
- `~/.aglit-ai/codex-proxy-secrets.env`, containing only proxy-related keys imported from the package `.env.development`
- `~/.codex/config.toml`, with `model_provider = "aglit"` and an `Aglit` provider targeting the local signed proxy

The installer updates `~/.zprofile` and `~/.zshrc` so the local wrapper is first in `PATH`, sets `AGLIT_CODEX_SIGNED_PROXY_BIN`, and sets a dummy Codex API token value used only to satisfy Codex provider configuration.

On macOS, the installer also writes and starts a LaunchAgent at `~/Library/LaunchAgents/ai.aglit.codex-signed-proxy.plist` so the local signed proxy stays available on `127.0.0.1:49281`. The proxy health endpoint reports the upstream model endpoint, normally Mike's certificate-backed `https://mike.tailnet.ts.net` endpoint. The internal plain-HTTP service port is not a supported client target.

Configuration is read from the environment, then `~/.aglit-ai/codex-proxy.env`, then the durable secrets file referenced by that config. The signing key must be available as `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`. Re-run the installer after rotating package credentials to refresh the durable local secrets file.

Useful overrides:

```sh
export AGLIT_REAL_CODEX=/path/to/the/real/codex
export AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=/path/to/aglit-ai/.env.development
export AGLIT_CODEX_SIGNED_PROXY_SECRETS_FILE="$HOME/.aglit-ai/codex-proxy-secrets.env"
export AGLIT_CODEX_INSTALL_REAL_CLI=0
export AGLIT_CODEX_FORCE_INSTALL_REAL_CLI=1
export AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID="$(hostname)"
export AGLIT_CODEX_SIGNED_PROXY_SESSION_ID=optional-session-id
export AGLIT_CODEX_WRAPPER_DEBUG=1
```

Set `AGLIT_CODEX_INSTALL_SHELL_PROFILE=0` to skip shell profile updates. Set `AGLIT_CODEX_INSTALL_LAUNCH_AGENT=0` to skip macOS LaunchAgent setup when testing an install in a temporary home directory. Set `AGLIT_CODEX_INSTALL_HOMEBREW_SHIM=1` only when you intentionally want `/opt/homebrew/bin/codex` to delegate to the installed Aglit wrapper for existing shell hash compatibility.

The signed proxy forwards attribution metadata to Mike for quota debugging: `AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID`, `AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST`, `AGLIT_CODEX_SIGNED_PROXY_WORKSPACE_ID`, and `AGLIT_CODEX_SIGNED_PROXY_SESSION_ID`.

Upstream Codex account selection happens in the model proxy service. Responses requests use the client's `prompt_cache_key` for deterministic account affinity, falling back to the session header supplied by `AGLIT_CODEX_SIGNED_PROXY_SESSION_ID`; without either key, selection is round-robin. A missing session header alone does not imply round-robin routing when a cache key is present. Different keys can use different accounts simultaneously, so multiple accounts draining is expected. Unavailable accounts are skipped in pool order. See the [model proxy service README](../../packages/model-proxy-service/README.md) for selection and cooldown details.
