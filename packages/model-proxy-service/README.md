# Aglit Model Proxy Service

Small device-hosted proxy for provider-compatible model endpoints.

The public API owns auth, allowlisting, and quota. This service runs on a trusted device such as Mike, verifies public API dispatches signed by `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`, and forwards the raw provider-native request to a local upstream.

## Run

```sh
MODEL_PROXY_UPSTREAM_BASE_URL=http://127.0.0.1:11434 pnpm --filter @aglit-ai/model-proxy-service run dev
```

Useful environment variables:

- `MODEL_PROXY_PORT`: listen port, default `49280`.
- `MODEL_PROXY_HOST`: listen host, default `127.0.0.1`.
- `MODEL_PROXY_UPSTREAM_BASE_URL`: required provider-compatible upstream base URL.
- `MODEL_PROXY_UPSTREAM_AUTHORIZATION`: optional upstream `Authorization` value for local testing or non-OAuth API-key upstreams.
- `MODEL_PROXY_BACKEND`: set to `codex` to forward `/v1/responses` and `/v1/models` to the ChatGPT Codex backend using `MODEL_PROXY_CODEX_HOME`.
- `MODEL_PROXY_CODEX_HOME`: Codex auth directory for the service host, default `~/.codex`.
- `MODEL_PROXY_CODEX_HOMES`: optional path-list of Codex auth directories. When set, the proxy starts on the first home and rotates to the next one after a quota-exhaustion response from the Codex backend.
- `MODEL_PROXY_CODEX_BACKEND_BASE_URL`: optional Codex backend base URL override for tests, default `https://chatgpt.com/backend-api/codex`.
- `MODEL_PROXY_CODEX_REFRESH_TOKEN_URL`: optional Codex OAuth refresh endpoint override for tests.
- `MODEL_PROXY_CODEX_REFRESH_TIMEOUT_MS`: optional timeout for Codex auth refresh attempts, default `30000`.
- `MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY`: base64 DER or PEM public key that must match the public API `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`.

All paths are proxied as-is. For example, a public request to `/api/models/v1/responses` reaches this service as `/v1/responses`, then forwards to `${MODEL_PROXY_UPSTREAM_BASE_URL}/v1/responses`.

When `MODEL_PROXY_BACKEND=codex`, the service reads `tokens.access_token` from `MODEL_PROXY_CODEX_HOME/auth.json`. If the access token is expired or the Codex backend returns `401`, the proxy uses the stored `tokens.refresh_token` to refresh the auth file, then retries the original request once. If direct refresh fails, it falls back to a minimal `codex exec` probe so the pinned CLI can repair auth when possible.

If `MODEL_PROXY_CODEX_HOMES` is configured, the service treats those auth directories as an ordered pool. It keeps one active home at a time and rotates to the next home only when the Codex backend responds with a quota-exhaustion style error such as `insufficient_quota`. It does not rotate on generic auth failures, network failures, or transient upstream errors.

The service verifies every non-health request with one configured public API worker public key. `/health` reports that trusted public key fingerprint, not the raw key material, so deploys can verify that the public API signer and model proxy verifier match. Model dispatch uses the same `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY` as remote worker identity; do not add a separate model-proxy signer unless the verifier is rotated at the same time.

## Deploying Mike

Use the versioned deploy command:

```bash
SSHPASS='...' pnpm --filter @aglit-ai/model-proxy-service run deploy:mike -- \
  --trusted-worker-public-key-file /path/to/public-key.b64
```

The command builds locally, uploads a versioned release under `~/aglit-model-proxy-service/releases/`, installs the pinned `@openai/codex` dependency into that release, ensures the pinned Node runtime is present under `~/aglit-model-proxy-service/runtimes/`, updates the `current` symlink, rewrites the launchd service, restarts only `ai.aglit.model-proxy`, and verifies `/health`.
