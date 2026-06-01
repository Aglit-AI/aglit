# Tool Wrappers

## Codex Through Aglit Model Proxy

Use the repo-tracked Codex wrapper when local Codex traffic should go through the signed Aglit model proxy.

Install symlinks into the local PATH shim directory:

```sh
scripts/install/install-codex-proxy-wrapper.sh
```

On Windows, install a `codex.cmd` shim into `%USERPROFILE%\bin`:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\install\install-codex-proxy-wrapper.ps1
```

Ensure the shim directory appears before the real Codex install directory:

```sh
export PATH="$HOME/.aglit-ai/bin:$PATH"
rehash
```

The installer creates symlinks only. The wrapper and signed proxy helper remain sourced from this repo:

- `scripts/tools/codex-proxy-wrapper.zsh`
- `scripts/tools/aglit-codex-signed-proxy.js`

On macOS, the installer also writes and starts a LaunchAgent at
`~/Library/LaunchAgents/ai.aglit.codex-signed-proxy.plist` so the local
signed proxy stays available on `127.0.0.1:49281`. The proxy health endpoint
reports the upstream model endpoint, normally `https://models.aglit.ai`.

Configuration is read from the environment, then `~/.aglit-ai/codex-proxy.env`, then the repo `.env.development`. The signing key must be available as `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`.

Useful overrides:

```sh
export AGLIT_REAL_CODEX=/opt/homebrew/bin/codex
export AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=/path/to/aglit-ai/.env.development
export AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID="$(hostname)"
export AGLIT_CODEX_SIGNED_PROXY_SESSION_ID=optional-session-id
export AGLIT_CODEX_WRAPPER_DEBUG=1
```

The signed proxy forwards attribution metadata to Mike for quota debugging:
`AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID`, `AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST`,
`AGLIT_CODEX_SIGNED_PROXY_WORKSPACE_ID`, and
`AGLIT_CODEX_SIGNED_PROXY_SESSION_ID`.
