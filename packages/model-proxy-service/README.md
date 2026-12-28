# Model proxying

Current product contract: [Model proxying and device inference](../../docs/model-proxy-inference-routing.md).

Agents select the actual provider/model and optionally **Use model proxy**.
The user dialog owns Model proxying, connected accounts and account pools.
For named providers, the account host issues current access credentials over
the authorized E2E device channel; the requesting device runs Codex and LiteLLM.
Refresh credentials stay on the account host. Custom endpoints retain inference
forwarding through their original device's private encrypted tunnel.
The one server-side inference path is the operator-granted **Aglit Account Pool**
for a team (`team-v1` dispatches, `MODEL_PROXY_TEAM_POOL_IDS`,
`MODEL_PROXY_TEAM_USAGE_PATH`); see the contract's "Aglit Account Pool" section. A single
hosting device remains supported. No Aglit provider choice or public inference
fallback belongs in that UI or dispatch path.

The shared account-pool policy lives in `runtime-api/provider/account-pool.cjs`;
`desktop-app/api/src/services/provider/team-model-account-pool.ts` applies it to native account
connections. The model connection service enforces publication and the explicit
`provider-credential` / `private-endpoint` transport metadata. Native account
adapters in this package retain provider-specific catalog, OAuth and refresh
logic; they are not an alternative agent loop.

## Legacy installed-service operations

The remaining instructions below describe the deployed gateway and its
release/recovery tooling. Apart from the explicit team-granted Aglit Account Pool,
they do not define current model selection and must not be used to restore an
inference fallback. Existing installed services are
not changed without a separately authorized release.


Small device-hosted proxy for provider-compatible model endpoints.

The public API owns auth, allowlisting, and quota. This service runs on a trusted device selected by its owner, verifies public API dispatches signed by `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`, and forwards the raw provider-native request to a local upstream.

## Customer-local account scope (opt-in)

The existing public `/api/models/...` API and signed gateway remain the only harness inference route; this adds no HTTP route or manual client contract. A public API allowlist record with `modelAccountPoolId: "local:<userId>"` currently causes the gateway to sign v2 dispatches binding the authenticated user id and pool id to the request signature. Managed/default pools continue to use v1 unchanged. The local proxy now **rejects v1/v2 local dispatches**, including those signed with the committed fleet key. A private guest-to-host transport that issues v3 dispatches is still required; do not enable the local pool based on the public gateway's v2 signature alone.
Set `localModelAccountRequired: true` on the allowlist record for an unmanaged host/user. An absent, unknown, or mismatched local pool is rejected by the gateway before v1 signing, rather than falling back to the managed `default` pool. An unmanaged host must first obtain its own registered device identity and authenticated user token through the normal public API enrollment; it must not copy a managed fleet private key. The host proxy needs only the pinned public gateway signing key. The host enrollment and encrypted credential-vault materialization are separate integration responsibilities and are not implemented by this service.
For an individual owner, use the allowlist key `model-user:<authenticatedUserId>` with `{ "userId": "<authenticatedUserId>", "email": "<authenticatedEmail>", "company": { "id": "...", "name": "..." }, "tier": "business", "modelAccountPoolId": "local:<authenticatedUserId>", "localModelAccountRequired": true }`. The gateway checks the user id and email against the authenticated principal; if a device id is present, its device allowlist must also include the same company. A malformed owner record is denied, not replaced by a company/default pool. Managed allowlist records remain unchanged.

`MODEL_PROXY_LOCAL_ACCOUNT_OWNERS_JSON` maps authenticated user ids to `{ "codex": { "account-id": "/private/codex-home" }, "grok": { "account-id": "/private/grok-home" } }`. It contains paths, never tokens. Add any number of distinct accounts per provider. Each local home must resolve to an owner-owned directory inaccessible to group/others and contain an owner-owned `auth.json` inaccessible to group/others. Invalid/missing homes and credentials shared across owners fail closed; Windows local-account routing currently fails closed because Node's POSIX mode bits cannot attest Windows ACL ownership. The host account manager must protect credentials and supply this registry atomically; the proxy does not create OAuth sessions or fall back to a personal login, managed home, API key, GLM, or generic upstream. Do not enable a `local:` pool until that host storage and ACL path is available.

`MODEL_PROXY_LOCAL_CODEX_MODELS` is a comma-separated list of enabled Codex model ids; it defaults to `gpt-6-astra`, matching the current workspace policy. The host should pass the supported explicit overrides from its current policy so existing session choices remain available. Only those ids and the implemented Grok model ids (`grok-4.6`, `grok-4.5`) are routed for local accounts; unavailable provider homes and unknown models fail closed. Local GET requests, including `/v1/models`, are unavailable until the host defines an explicitly authorized metadata contract. Anthropic is not offered because there is no tested local Anthropic backend. Account affinity and auth/quota cooldown continue to use the existing provider-specific rotation, restricted to the granted account.

The host must inject `localSignerPublicKey` (a device-local SPKI DER base64 or PEM key, distinct from the committed fleet worker key) and `resolveLocalSessionGrant(grantId)` into `createModelProxyServer`. The host owns grant issuance, revocation, and protected signer custody; the proxy does not accept a grant supplied by the requester as authority. The resolver must return a backend-authoritative `{ ownerId, sessionId, provider, accountId, model, expiresAt }` or null for revoked/unknown grants. Expiry is Unix milliseconds and must be within five minutes of the current time. Every local inference POST requires signed v3 headers including `x-aglit-authenticated-user-id`, `x-aglit-model-account-pool-id: local:<ownerId>`, `x-aglit-session-id`, and `x-aglit-local-grant-id`. The v3 RSA-SHA256 canonical dispatch extends v2's six standard lines plus JSON-encoded owner/pool lines with `localGrantId=<JSON string>` and `localSessionId=<JSON string>` in that order. Body SHA-256 binds the requested model; the proxy compares it to the grant, restricts routing to exactly its provider/account, and rejects repeated grant/nonce pairs. Revocation takes effect on the next request by returning null from the resolver; it does not terminate an already-open stream, so the host must abort that connection if immediate mid-stream cutoff is required. The host can import `buildLocalModelDispatchSigningInput` and `LocalModelSessionGrant` from the dependency-light `src/local-model-dispatch-contract.ts` to share the v3 canonical string, unsigned headers, and grant shape; it must sign the canonical string with its protected local private key and append `x-aglit-request-signature`. Grant IDs and signed headers alone do not provision accounts. The local v3 signer is exclusive to local dispatch; v1 signed public gateway and managed paths remain unchanged. No customer credential or auth directory is sent by the public API. This is an unmounted host integration contract, not a deployment instruction.
`src/local-account-vault.ts` is a device-local storage primitive, not an active registry. It requires an externally provisioned 256-bit protected key and stores credentials with AES-256-GCM, binding the authenticated owner id, provider, opaque account id, and backend-registered models as associated data. Root and owner directories must be owner-owned and private, with no symlink; Windows fails closed until ACL ownership can be attested. The proxy does not generate or persist a vault key or connect these records to inference. Until OS-protected key provisioning, isolated provider login, and inference grant/transport are implemented, setup remains unavailable and knowing a vault reference never grants access.

The unmounted local-host-only enrollment contract is `GET/POST /local-model-accounts` in `packages/types/schema/runtime-api.openapi.yaml`. Its router factory, `createLocalModelAccountsRouter`, lives in `packages/desktop-app/api/src/routers/local-model-accounts-router.ts`. The host must mount it **only on the local main API**, never the remote-access proxy or public API. It requires a loopback socket, the private local SDK authorization header, and an active OAuth bearer session whose `req.userId` equals `req.userSession.user.id`; a signed remote-worker email alone cannot enroll. POST accepts only `{ provider: 'codex' | 'grok', loginSessionId: UUID }`, passes the verified owner to an injected single-use provider-login consumer and protected vault, and returns only `{ id: UUID, provider, models }`. No caller-supplied email, owner, account ID, credential, or model list is accepted. The host must inject a login consumer that binds the login session to that owner/provider and consumes it once, and a vault backed by an OS-protected key and protected account homes. These dependencies are not provisioned here; do not mount the router with dummy credentials or expose a setup submit control. Guest-to-host private inference transport and a revocable, backend-bound owner/session/account/model grant are still required before any signed local stream can be claimed. The local v3 verifier rejects fleet-worker signatures and requires the independent signer and revocable grant resolver.

Local pools reject Responses delta transport before cache decode; send the complete signed request body so an unverified cache key cannot access another owner's cached input.

```mermaid
sequenceDiagram
  participant Harness
  participant Gateway as Authenticated public gateway
  participant Proxy as Customer-local proxy
  participant Store as Protected owner homes
  participant Provider as Codex or Grok backend
  Harness->>Gateway: Existing /api/models request
  Gateway->>Gateway: Authenticate and resolve local:<userId> allowlist
  Gateway-->>Proxy: v2 local dispatch rejected until private host transport exists
  Proxy->>Proxy: Require device-local v3 signature and backend grant
  Proxy->>Store: Select only granted owner's protected account
  Store-->>Proxy: Account credential
  Proxy->>Provider: Route only granted model and account
  Provider-->>Harness: Stream through proxy and gateway
```

## Run

```sh
MODEL_PROXY_UPSTREAM_BASE_URL=http://127.0.0.1:11434 pnpm --filter @aglit-ai/model-proxy-service run dev
```

Useful environment variables:

- `MODEL_PROXY_PORT`: listen port, default `49280`.
- `MODEL_PROXY_HTTP2_PORT`: direct cleartext HTTP/2 listener, default `49282`. The Tailnet encrypts this hop.
- `MODEL_PROXY_HOST`: listen host, default `127.0.0.1`.
- `MODEL_PROXY_UPSTREAM_BASE_URL`: required provider-compatible upstream base URL.
- `MODEL_PROXY_UPSTREAM_AUTHORIZATION`: optional upstream `Authorization` value for local testing or non-OAuth API-key upstreams.
- `MODEL_PROXY_BACKEND`: set to `codex` to forward `/v1/responses` and `/v1/models` to the ChatGPT Codex backend using `MODEL_PROXY_CODEX_HOME`.
- `MODEL_PROXY_CODEX_HOME`: Codex auth directory for the service host, default `~/.codex`.
- `MODEL_PROXY_CODEX_HOMES`: optional path-list of Codex auth directories. Responses requests use deterministic session affinity across distinct accounts, with round-robin selection when no affinity key is available; quota-exhausted or unusable homes are skipped until their cooldown expires.
- `MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON`: optional JSON object mapping Codex account ids to auth directories. Account ids should be the account email, for example `{"person@example.com":"/Users/aglit/.codex-person"}`.
- `MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON`: optional JSON object mapping pool ids to account email arrays, for example `{"default":["person@example.com"],"demo":["demo@example.com"]}`. Unknown or missing pools fall back to `default`, which is synthesized from `MODEL_PROXY_CODEX_HOMES` when no JSON pool is configured.
- `MODEL_PROXY_GROK_HOME`: Grok/xAI auth directory for the service host, default `~/.grok`. The proxy reads `auth.json` (`key` / `refresh_token`) and can refresh the OIDC token against `auth.x.ai`.
- `MODEL_PROXY_GROK_HOMES`: optional path-list of Grok auth directories. Grok accounts are listed first in `/status` pool account ids, ahead of Codex homes. These files are the proxy's xAI credentials. They are not employee session `.grok-home` directories and must not be copied onto other devices.
- `MODEL_PROXY_TEAM_GROK_HOMES_JSON`: optional map from signed team-pool IDs to arrays of `{ "home": "<protected existing Grok CLI home>", "accountId": "<opaque account ID>" }`. The account ID is the lowercase SHA-256 of the JSON array `[issuer, subject]` from the signed-in account's provider claims. Do not put account emails or tokens in this setting. A home reserved by this map is not available through the legacy Grok pool, and a different account signing into that home does not inherit a grant. Only models already granted by the gateway may use this route. The map does not discover accounts or grant catalog access on its own.
- `MODEL_PROXY_GROK_API_KEY` or `XAI_API_KEY`: optional xAI API key used when `auth.json` is absent. When both an API key and `auth.json` exist, the API key still wins; `auth.json` selection prefers `auth.x.ai` issuers and `xai-` keys over grok.com consumer OIDC.
- If a configured Grok home JWT is expired, copy a live **auth.x.ai** `auth.json` from the Dev-Box operator `~/.grok` onto that expired home only: backup `auth.json.bak-<date>-expired`, `chmod 600`, do not overwrite a home whose `exp` is later, and never print tokens. grok.com consumer OIDC is rejected by `api.x.ai`. Employee laptops stay on the public proxy via `AGLIT_PUBLIC_API_ACCESS_TOKEN` and `models_base_url`; they do not get a personal grok.com login as recovery. Contract: [Model proxy inference routing](../../docs/model-proxy-inference-routing.md).
- `MODEL_PROXY_GROK_API_BASE_URL`: xAI API base URL, default `https://api.x.ai/v1`.
- `MODEL_PROXY_GLM_FALLBACK_SPEND_LIMIT_USD`: Cloudflare GLM spend cap, default `1000`. Combined with the fixed GLM expiry date.
- `MODEL_PROXY_GLM_FALLBACK_SPEND_PATH`: JSON file that persists observed GLM spend, default `~/.aglit-ai/runtime/model-proxy-glm-spend.json`.
Requests whose `model` starts with `grok-` are forwarded to xAI. Codex/GPT models stay on the Codex backend and its account rotation. Codex quota, auth, and protocol failures are not rewritten onto Grok or GLM, and a session previously stuck on either is not kept there. Grok auth prefers `auth.x.ai` / `xai-` API keys over grok.com consumer OIDC. An explicit `glm-5.3-flash-cloudflare` request can still use the temporary Cloudflare GLM Flash route. That route is blocked after **2026-10-26T07:36:51.101Z** or **$1000** of observed Workers AI spend, whichever comes first.
- `MODEL_PROXY_CODEX_BACKEND_BASE_URL`: optional Codex backend base URL override for tests, default `https://chatgpt.com/backend-api/codex`.
- `MODEL_PROXY_CODEX_REFRESH_TOKEN_URL`: optional Codex OAuth refresh endpoint override for tests.
- `MODEL_PROXY_CODEX_REFRESH_TIMEOUT_MS`: optional timeout for Codex auth refresh attempts, default `30000`.
- `MODEL_PROXY_CODEX_REFRESH_PROBE_ENABLED`: set to `1` only for manual auth repair. When unset, failed direct token refresh marks that Codex home unusable and rotates instead of running a quota-consuming `codex exec` probe.
- `MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION`: set to `1` to retry the same inbound request against another Codex home after a quota or rate-limit response. The default is off so each inbound model request produces at most one upstream Codex inference attempt.
- `MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER`: defaults to `0`, preserving requested `service_tier: "priority"` or `service_tier: "fast"` for every Codex account route. Set to `1` for an explicit emergency disable: the proxy removes those tiers and uses normal speed in the CLI fallback. This policy does not change models, reasoning, credentials, or account pools. Request logs include `serviceTierRewrite` for auditing; upstream eligibility determines the actual tier.
- `MODEL_PROXY_RESPONSES_STATEFUL_REWRITE`: experimental and disabled by default. The current ChatGPT Codex backend requires `store: false` and rejects `previous_response_id`, so this must remain off for this backend. If a future compatible Responses backend is used, setting this to `1` enables account-isolated exact-prefix continuation with a transparent full-transcript fallback.
- `MODEL_PROXY_CODEX_RESPONSES_COMPACT_THRESHOLD_TOKENS`: optional positive token threshold for Responses automatic context management. When set, the proxy adds `context_management: [{"type":"compaction","compact_threshold":...}]` only when the client did not already supply context management. Leave this unset for the ChatGPT Codex Lite backend used by this instance: that backend rejects server-side compaction with `unsupported_value`.
- Signed HTTP/2 device proxies automatically send only the appended Responses `input[]` items after the first request for a `prompt_cache_key`. The proxy reconstructs and verifies the exact full request required by ChatGPT. Cache misses transparently retry one signed full body; request logs compare `transportBodyByteLength` with `bodyByteLength` and report `responsesTransportMode`.
- `MODEL_PROXY_HOURLY_TOKEN_LIMIT`: optional local hourly token limit. When set, `/status` reports observed rolling hourly token usage and remaining tokens for the current proxy process.
- `MODEL_PROXY_WEEKLY_TOKEN_LIMIT`: optional local weekly token limit. When set, `/status` reports observed rolling weekly token usage and remaining tokens for the current proxy process.
- `MODEL_PROXY_REQUEST_LOG_PATH`: optional JSONL request log path. When set, each completed model request is appended as metadata only; raw request bodies, prompts, and tokens are not written.
- `MODEL_PROXY_REQUEST_LOG_MAX_BYTES`: optional per-file JSONL rotation threshold, default `52428800`.
- `MODEL_PROXY_REQUEST_LOG_MAX_FILES`: optional number of rotated JSONL files to keep, default `5`.
- `MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY`: base64 DER or PEM public key that must match the public API `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY`.

All paths are proxied as-is. For example, a public request to `/api/models/v1/responses` reaches this service as `/v1/responses`, then forwards to `${MODEL_PROXY_UPSTREAM_BASE_URL}/v1/responses`.

When `MODEL_PROXY_BACKEND=codex`, the service reads `tokens.access_token` from `MODEL_PROXY_CODEX_HOME/auth.json`. If the access token is expired or the Codex backend returns `401`, the proxy uses the stored `tokens.refresh_token` to refresh the auth file, then retries the original request once. If direct refresh fails, it marks that home unusable and rotates. A minimal `codex exec` auth-repair probe is available only when `MODEL_PROXY_CODEX_REFRESH_PROBE_ENABLED=1` because the probe can consume model quota.

New Aglit pool chats receive an independent seed at session creation. The broker uses a chat-specific `aglit-chat-v1-` key for pooled requests. For new Responses chats, native and proxy routers choose the eligible login with the fewest recently accepted requests and pending first choices. The seed breaks ties. Duplicate routes to an identified login share a score. An explicit account, known conversation assignment or stateful continuation takes precedence. Unknown stateful team continuations fail closed. Earlier chat seeds keep the original hash policy.

Load is local to each routing process and pool. A pending choice expires after two minutes. A successful request replaces it with one accepted request, including follow-up traffic. Activity and successful pins are in memory. After restart, a new-policy chat without a surviving pin can select a different account on a full-history request. Quota cooldowns are enforced even when every login is cooling down.

For a redacted readback, filter the serving process log for `[ModelAccountPool] accepted requests`. At most once per minute on successful traffic, the router reports a random pool label and anonymous account slots with counts from the current and preceding nine minute buckets. Slots are meaningful only within one pool label. These measure accepted requests, not tokens, quota remaining or completed chats. An absent slot does not establish eligibility. Do not combine slot numbers across workers.

For legacy clients and chats without a seed, the following rules still apply. If `MODEL_PROXY_CODEX_HOMES` is configured, the service treats those auth directories as the default ordered pool. Account selection for POST `/v1/responses` and `/backend-api/codex/responses` uses `prompt_cache_key` first, then the signed `x-aglit-session-id` header when no cache key is available. The proxy hashes the pool id and the prefixed affinity key with SHA-256, then takes the first unsigned 32-bit big-endian value modulo the resolved pool size. Requests with the same key start on the same account while the pool contents and order remain unchanged. Different cache keys within one chat can select different accounts because the cache key takes precedence over the session header. Requests without an affinity key, including other routes, use round-robin selection.

Multiple accounts can therefore consume quota simultaneously as different sessions run. Selection does not compare remaining quota, equalize token consumption, or exhaust one account before using another. Similar usage across accounts can result from the assigned workloads even though individual keys remain stable. Explicit quota and authentication failures place only the failing home on cooldown. On subsequent requests, keys assigned to a cooling-down home use the same affinity hash modulo the available-home count to choose among healthy accounts, preventing all fallback traffic from concentrating on the next account. Assignments whose preferred home is healthy stay unchanged. The request that first discovers a failure still retries through the ordered pool; if all homes are unavailable, the existing cooldown error path applies. Network failures and non-authentication client errors do not poison a home. After cooldown recovery, a key can return to its originally assigned account; changing the resolved pool can also change assignments.

Configured homes are resolved to their underlying account identity before a pool is used. Missing directories are skipped, and duplicate homes for the same account collapse to one entry. When duplicate credentials exist, the proxy prefers a credential with a refresh token and then the access token with the later expiry. This prevents copied auth directories from making one account occupy multiple slots in a pool.

Explicit authentication failures—including `refresh_token_reused`, `invalid_grant`, expired/revoked tokens, and HTTP `401`—mark only that credential home temporarily unusable and rotate to the next distinct account. Both Responses API and native Codex relay requests use this auth-failure rotation path.

The public API may send `x-aglit-model-account-pool-id` on signed model dispatches. In Codex backend mode, the proxy resolves that pool id locally through `MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON` and `MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON`; the public API never sends account emails or auth directory paths to the proxy. If no pool is specified, or if a specified pool is unknown, the proxy uses the `default` pool. `GET /status?poolId=<pool>` returns the selected pool metadata and an aggregate view of the pool's account status while keeping the active account status at `account.normalized` for compatibility.

The service verifies every non-health request with one configured public API worker public key. `/health` reports that trusted public key fingerprint, not the raw key material, so deploys can verify that the public API signer and model proxy verifier match. `/status` is signed like model requests because it exposes account and usage information. Model dispatch uses the same `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY` as remote worker identity; do not add a separate model-proxy signer unless the verifier is rotated at the same time.

`GET /status` returns:

- `account`: upstream `/status` data when available. For `MODEL_PROXY_BACKEND=codex`, this is fetched from the active Codex backend account status route using the active Codex auth token. The response includes the upstream payload plus best-effort normalized hourly, weekly, and credit fields.
- `observedUsage.hourly` and `observedUsage.weekly`: rolling in-memory usage observed by this proxy process from Responses API usage payloads. `remaining` is populated when the matching local token limit env var is configured.
- `codex`: Codex home pool, `session_affinity` selection strategy (with round-robin fallback), and temporary quota/auth cooldown state when Codex backend mode is enabled.

Each completed request emits a `model_proxy_request` JSON log. For `/v1/responses`, the log includes request and response byte counts plus parsed Responses API usage when the upstream response exposes it:

- `usage.inputTokens`
- `usage.outputTokens`
- `usage.totalTokens`
- `usage.cachedInputTokens`
- `usage.reasoningOutputTokens`

Signed callers can also provide attribution headers for investigation and aggregation: `x-aglit-device-id`, `x-aglit-device-host`, `x-aglit-workspace-id`, and `x-aglit-session-id`. These are logged by the proxy and stripped before forwarding upstream.

Summarize a service log by device, user, and model:

```sh
pnpm --filter @aglit-ai/model-proxy-service run summarize:usage -- --since-minutes 30 < service.log
```

## Deploying a configured instance

Use the versioned deploy command:

```bash
SSHPASS='...' pnpm --filter @aglit-ai/model-proxy-service run deploy -- \
  --trusted-worker-public-key-file /path/to/public-key.b64
```

The command builds locally, uploads a versioned release, installs the pinned Codex and Node runtimes, writes the selected launchd service, and verifies `/health`. Use an unused directory, label, and ports with `--new-instance-only`. Replacing an existing process requires the explicit maintenance flag `--allow-disruptive-cutover`; an unflagged in-place deployment is rejected.

For an explicitly authorized in-place maintenance deployment, omitted account-pool settings are inherited from the selected launchd service. A new instance needs those settings supplied explicitly. `MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER` defaults to `0`, and omitted task reasoning defaults to `low` without forcing an override on explicit task reasoning.

### Parallel rollout without interrupting existing streams

The first migration from a process without graceful shutdown support must leave that process running. Use the existing deploy script with a separate `MODEL_PROXY_MIKE_SERVICE_DIR`, `MODEL_PROXY_MIKE_LAUNCHD_LABEL`, `MODEL_PROXY_PORT`, and `MODEL_PROXY_HTTP2_PORT`, plus `--new-instance-only`. The flag checks that the directory/label are unused and both listeners are free before uploading. Supply the existing trusted worker public key and account-pool settings explicitly because a new label has no prior plist to inherit. Normal in-place deployment still replaces the selected process and is unsuitable for this migration.

Promote that candidate with the same script's `--promote-existing` action. Supply its `MODEL_PROXY_PORT`, `CLOUDFLARE_ACCOUNT_ID`, `MODEL_PROXY_CLOUDFLARE_TUNNEL_ID`, `CLOUDFLARE_API_TOKEN`, and the existing `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY` through the deployment environment. The action checks the signer fingerprint and model policy, rejects an unsigned request, verifies a real signed response, updates only the matching model hostname's tunnel origin, and verifies the public origin and response. It restores the prior tunnel configuration if post-promotion verification fails. Neither promotion nor routing rollback stops a model process or the tunnel connector. Direct HTTP/2 clients are retained on their existing listener and must be migrated separately.

Deployment cleanup is limited to the selected service directory. It must never stop virtual machines, remove VM disks, or truncate unrelated host logs to make room for a release. Insufficient disk space is a deployment failure requiring recovery, not permission to interrupt another workload.

Validate a signed streaming request and an unsigned rejection on the candidate before switching the remotely managed Cloudflare tunnel ingress to its HTTP listener. Keep the connector and previous proxy alive. Direct HTTP/2 callers bypass that tunnel: point new clients at the candidate HTTP/2 listener and retain old clients until their existing streams/sessions naturally finish. An ingress switch alone does not migrate those direct clients. Do not stop the old process until both public and direct callers have retired it; a timeout is a rollout blocker, never permission to terminate a stream.

```mermaid
sequenceDiagram
    participant Deploy
    participant Old as Existing proxy
    participant New as Candidate proxy
    participant Ingress as Cloudflare connector
    participant Direct as Direct HTTP/2 client
    Deploy->>New: Start separate label and listeners
    Deploy->>New: Verify signed stream and unsigned rejection
    Deploy->>Ingress: Update ingress origin for new requests
    Ingress->>New: New requests
    Old-->>Ingress: Existing streams finish
    Direct->>Old: Existing sessions remain connected
    Direct->>New: New client configuration selects candidate
    Deploy->>Old: Retire only after callers and streams finish
```

Deployment host, user and service directory must be configured with `MODEL_PROXY_DEPLOY_HOST`, `MODEL_PROXY_DEPLOY_USER` and `MODEL_PROXY_DEPLOY_SERVICE_DIR`. Preserve active streams when changing the selected instance.

Migration proof: source-backed local signed Astra/medium/priority streaming and unsigned `401` passed; candidate HTTP and HTTP/2 and both stable HTTPS paths passed. The old signed stream started at `2026-09-07T22:11:57.500Z` completed after the Tailscale handler switch (`responseCompleted: true`, 210 SSE events). A new stable-path diagnostic at `22:12:28.173Z` completed on private-relay with Astra/medium/priority. These were explicit diagnostics attributed to an existing task, not proof that the task's autonomous workload had migrated. Existing direct clients must retire naturally before removing the original process.

Shell-wrapper installations require an explicit `MODEL_WORKER_BASE_URL` (or `AGLIT_CODEX_MODEL_WORKER_BASE_URL`). Configure the original authenticated proxy endpoint; there is no machine-specific default.

Changing installer defaults does not migrate running local signers. The wrapper reuses a healthy signer, and the installer restarts its LaunchAgent with `bootout` / `kickstart -k`; the signer has no graceful drain or live configuration reload. Do not rerun that restart path while it serves active sessions. The existing local signer on `49281` and its old upstream must remain running until their callers have naturally retired. Installer configuration changes and diagnostic streams alone are not proof of autonomous task migration.

Task reasoning defaults to `low` when absent. Explicit adapter/task effort is preserved. `MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT` is unset (`none` in managed deployment) by default; an explicit operator override still forces that value. Managed deployments default to normal speed. Verify the running service and a real streamed response before claiming these defaults are deployed.


## Package build and deployment

`pnpm run build` compiles the shared native vault prerequisite and the service,
then records the exact source commit and compiled file hashes in
`dist/build-source.json`. The shared vault remains a native-only package export;
the deployed bundle installs its compiled bytes through a local file dependency.
Host UI/default build and deployment commands are unchanged.

`pnpm run deploy` verifies those bytes against the clean source checkout, resolves
the current models.aglit.ai tunnel route and its configured original launchd settings,
and starts a separate candidate on unused listeners. If the current serving source
and all compiled bytes already match, it reuses that instance and verifies the
public response without creating a candidate or changing routing. It uses the existing machine
Cloudflare credential resolver and reads only the worker signer from the original
operator `.env.production` in place (or `MODEL_PROXY_SIGNER_ENV_FILE`). It copies
no credentials. Existing account homes, pools and model policy are retained.

The existing promotion command verifies source-bearing health, signed discovery,
an unsigned rejection and an actual signed model response before changing only
the public tunnel origin. It checks the public source and model response after
the switch and restores routing if that verification fails. Older proxy processes
and direct HTTP/2 clients remain running. A failed or uncertain deployment needs
inspection before retry; it does not authorize restarting the old process.

Package admission measures free bytes on the configured original physical host, using three times
its serving payload (at least 1 GB staging) plus a 1 GB reserve. The roughly 317 MiB
package therefore needs about 2 GB, rather than an unrelated 27 GB build reserve.
Existing retained instances do not prevent an otherwise admitted release.

After signed public verification succeeds, the package records promotion in its
existing release manifest and attempts bounded retention. It keeps the current
and previous instances and all original, foreign, uncertain or older servers
without graceful-drain support. Eligible older package servers disable restart,
close HTTP/1 listeners and HTTP/2 sessions on SIGTERM, and finish active work
naturally. There is no forced termination timeout. Unfinished drains, unknown
custody or native holders defer removal without failing or replaying deployment.
This bounds drain-capable generations; preexisting non-draining instances remain
held for separate authorized retirement, without a daemon or cleanup scheduler.
