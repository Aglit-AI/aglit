---
name: aglit-model-proxy-rollout
description: Use when deploying, versioning, smoke-testing, or debugging the Aglit model proxy service, trusted worker signing, Codex CLI backend, missing chat model responses, proving a device is on the public proxy rather than grok.com, or refreshing expired Mike Grok auth.json.
---

# Aglit Model Proxy Rollout

Use this skill when chat responses are missing, model dispatch is frozen, trusted worker signing changed, or the model proxy needs deployment.

## Current model proxying architecture

Read [the current routing contract](../../docs/model-proxy-inference-routing.md)
before diagnosing a response failure. The user dialog owns **Model proxying**;
agent/chat settings select a real provider/model plus `useModelProxy`. “Aglit”
is migration metadata, not a selectable provider. Named providers share current
access credentials through the authenticated E2E channel and run inference on
the requesting device. Custom endpoints preserve private tunnel forwarding.
Account pools retain multiple explicitly connected accounts. Do not repair this
path by minting a legacy worker model-proxy token or restoring public inference
fallback. The signer/worker procedures below apply only to separately authorized
legacy installed-service operations, not the current device inference path.

## Device account acceptance

Keep account-host availability independent of the requester’s Python runtime.
Require the pinned LiteLLM environment where inference executes. A successful
transport smoke is not proof of native account registration or cross-device
pooling. Exercise explicit account import, retained pool membership, revision
checked publication, the root assistant’s real provider and `useModelProxy`,
and owner revocation before qualifying the installed route. A generic
`discovery-unavailable` may hide a missing packaged SQLite model-store module;
check the native CLI error and the actual packaged worker before retrying login.

## Invariants

- Only one trusted worker keypair should be active at a time.
- Public API worker signer private key and model proxy trusted worker public key must match.
- Do not add multi-key fallback trust while debugging.
- Never return raw secrets, private keys, tokens, or reusable credentials.
- Version the model proxy deployment so a clean host can be provisioned predictably.
- Honor the explicitly selected model connection. Never silently replace an unavailable local account with the public Aglit model proxy, another model, or another transport. Public/shared routing requires an explicit selection and approved access; device enrollment is not a selection. For a deliberately selected public proxy, session-config `aglit` / `public-model-proxy` is not proof: verify the actual endpoint. A Grok process talking to grok.com instead of that selected proxy is a bypass.
- Mike Grok OAuth homes (`/Users/aglit/grok-shiki`, `/Users/aglit/.grok`) are the proxy's xAI credentials. Employee session `.grok-home` is the local CLI runtime. Do not mix them.
- Prefer `auth.x.ai` / `xai-` keys. grok.com consumer OIDC is rejected by `api.x.ai`.
- Full contract: `docs/model-proxy-inference-routing.md`.

## Health Checks

- Check model proxy `/health` and verify the trusted worker fingerprint.
- Check generic `/v1/models` separately from native Codex discovery. Through the live local signer, `/backend-api/codex/models?client_version=<installed CLI version>` must return a `models` array containing the active GPT models, not the generic `{object: "list", data: [...]}` envelope. Preserve the query string and native protocol through public routing. A 200 with the wrong envelope is a failure.
- For existing signer processes, verify the public worker compatibility route for `/api/models/v1/models?client_version=...`; ordinary `/v1/models` must remain unchanged. Prefer this live-compatible repair over interrupting healthy inference connections.
- Send a minimal `/v1/responses` smoke request and verify a deterministic response.
- For Grok subscriber OAuth, test actual inference and a tool-result roundtrip against the admitted CLI endpoint. A successful `/models` catalog can mask HTTP 426 on inference when `x-grok-client-version` is missing. Preserve the vendor client identifier/version headers in native configuration, never model-request input.
- Copilot Free includes CLI access. An unrelated `gh` OAuth token returning HTTP 403 does not prove a paid plan is required; use normal Copilot CLI device authorization. Current CLI config is JSONC with `lastLoggedInUser`/`loggedInUsers`, and its secret remains in native credential storage. Do not trigger Keychain reads from passive discovery or repeatedly retry an OS consent prompt; healthy short-lived tokens should reuse the native cache.
- The shared Copilot path uses its own native GitHub device grant, not a CLI Keychain import. Check policy metadata, legacy chat support when endpoint metadata is absent, and the default model against real inference; listing a model does not establish access. Copilot Free `gpt-4.1` passed SDK text, flat/namespaced tool roundtrips and a Codex CLI smoke. Keep login/network retries bounded and never start fresh OAuth merely because restoring a saved account hit a network/catalog failure.
- Keep SDK transport proof distinct from native UI registration, Codex harness and cross-device acceptance. Muse device login/catalog may succeed while inference returns HTTP 402; preserve the billing gate and report it rather than calling the provider working end to end.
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

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
