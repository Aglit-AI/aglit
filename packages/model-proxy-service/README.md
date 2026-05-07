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

All paths are proxied as-is. For example, a public request to `/api/models/v1/responses` reaches this service as `/v1/responses`, then forwards to `${MODEL_PROXY_UPSTREAM_BASE_URL}/v1/responses`.

The service verifies every non-health request with the built-in Aglit worker public key. Callers do not configure a proxy public key or shared secret.
