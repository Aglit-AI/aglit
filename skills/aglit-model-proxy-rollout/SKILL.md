---
name: aglit-model-proxy-rollout
description: Use when deploying, versioning, smoke-testing, or debugging the Aglit model proxy service, trusted worker signing, Codex CLI backend, missing chat model responses, proving a device is on the public proxy rather than grok.com, or refreshing expired Mike Grok auth.json.
---

# Aglit Model Proxy Rollout

Use this skill when chat responses are missing, model dispatch is frozen, trusted worker signing changed, or the model proxy needs deployment.

## Invariants

- Only one trusted worker keypair should be active at a time.
- Public API worker signer private key and model proxy trusted worker public key must match.
- Do not add multi-key fallback trust while debugging.
- Never return raw secrets, private keys, tokens, or reusable credentials.
- Version the model proxy deployment so a clean host can be provisioned predictably.
- Employee and manager inference uses the public Aglit model proxy. Session-config `aglit` / `public-model-proxy` is not proof. A Grok process talking to grok.com is a bypass.
- Mike Grok OAuth homes (`/Users/aglit/grok-shiki`, `/Users/aglit/.grok`) are the proxy's xAI credentials. Employee session `.grok-home` is the local CLI runtime. Do not mix them.
- Prefer `auth.x.ai` / `xai-` keys. grok.com consumer OIDC is rejected by `api.x.ai`.
- Full contract: `docs/model-proxy-inference-routing.md`.

## Health Checks

- Check model proxy `/health` and verify the trusted worker fingerprint.
- Check generic `/v1/models` separately from native Codex discovery. Through the live local signer, `/backend-api/codex/models?client_version=<installed CLI version>` must return a `models` array containing the active GPT models, not the generic `{object: "list", data: [...]}` envelope. Preserve the query string and native protocol through public routing. A 200 with the wrong envelope is a failure.
- For existing signer processes, verify the public worker compatibility route for `/api/models/v1/models?client_version=...`; ordinary `/v1/models` must remain unchanged. Prefer this live-compatible repair over interrupting healthy inference connections.
- Send a minimal `/v1/responses` smoke request and verify a deterministic response.
- Bootstrap preset acceptance must include a fresh profile: persist `remoteAccessDeviceId` with the endpoint settings, then refuse a different device ID on a repeat run without changing the file. Checking only a previously bound profile misses this boundary.
- For managed custom endpoint presets, verify native discovery with the installed Codex CLI version. The generic list advertised retired `gpt-5.5` during October 29 validation, while native discovery and inference accepted `gpt-6.1-sol`. Do not use generic GPT entries as the selectable catalog. The observed native catalog was 655,825 bytes; keep a bounded 1 MiB native read rather than applying the smaller generic-catalog limit.
- If chat UI is frozen, distinguish model proxy failure from remote auth/session failure and chat dispatch failure.
- For a live employee session, prove proxy use: `models_base_url` in session grok-home `config.toml`, `AGLIT_PUBLIC_API_ACCESS_TOKEN` present on the PID, `HOME` is that session grok-home, sockets are not grok.com `104.18.28.234`/`104.18.29.234`, routing log `hasModelProxyEnv: true`.
- Inspect Mike Grok `auth.json` JWT `exp` (issuer only). If expired, copy Dev-Box `~/.grok/auth.json` onto that home after backup; do not overwrite a fresher home; `chmod 600`; never print tokens.

## Deployment

- Use the repo deployment command/script for the current trusted worker host.
- Prefer Tailscale SSH to the trusted host.
- Verify host service version, package version, Node runtime, Codex CLI version, and service logs after deploy.
- Do not copy source or secrets to unrelated managed VMs.

## Failure Capture

- Request ID or timestamp.
- Model name and endpoint.
- HTTP status and sanitized response body.
- Proxy logs around request start/end.
- Public API worker logs around signed proxy dispatch.
- Trusted fingerprint from health output.
- For grok.com bypass: session router/transport, `models_base_url` present/absent, env key presence, destination hosts, `provider_locked_proxy_credential_missing` `unavailableReasons`.
- For Mike Grok OAuth: home path, issuer, JWT `exp`, whether a Dev-Box `~/.grok` copy was applied. Never dump `auth.json`.
