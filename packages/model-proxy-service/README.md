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
- `MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY`: base64 DER or PEM public key that must match the public API `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`.

All paths are proxied as-is. For example, a public request to `/api/models/v1/responses` reaches this service as `/v1/responses`, then forwards to `${MODEL_PROXY_UPSTREAM_BASE_URL}/v1/responses`.

The service verifies every non-health request with one configured public API worker public key. `/health` reports that trusted public key fingerprint, not the raw key material, so deploys can verify that the public API signer and model proxy verifier match.

## Deploying Mike

Use the versioned deploy command:

```bash
SSHPASS='...' pnpm --filter @aglit-ai/model-proxy-service run deploy:mike -- \
  --trusted-worker-public-key-file /path/to/public-key.b64
```

The command builds locally, uploads a versioned release under `~/aglit-model-proxy-service/releases/`, installs the pinned `@openai/codex` dependency into that release, ensures the pinned Node runtime is present under `~/aglit-model-proxy-service/runtimes/`, updates the `current` symlink, rewrites the launchd service, restarts only `ai.aglit.model-proxy`, and verifies `/health`.
