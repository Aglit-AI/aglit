# Model proxy inference routing

Status: current contract. This is the product PRD for “is this session using the
Aglit provider?” Every managed device (Agle, Mike, Miki, Milly, Brian, Eglit,
Iris) must satisfy it. Session labels and a running Grok/Codex process are not
proof.

Related: [Codex native session lifecycle](./codex-native-session-lifecycle.md),
[Temporary GLM fallback](./glm-temporary-fallback.md),
[Model proxy service](../packages/model-proxy-service/README.md),
`skills/aglit-model-proxy-rollout/SKILL.md`.

## Managed custom endpoint configuration

Managed devices expose an **Aglit Model Proxy** preset through the existing
Custom Endpoint configuration and agent provider selector. The authenticated,
device-scoped `GET /system/model-endpoints` route verifies the configured local
signer's managed identity before discovering models. Unmanaged devices receive
an empty preset list; failed verification/discovery returns unavailable.

Managed Mac and Windows bootstrap scripts seed this preset into the registered
runtime profile using the shared public `scripts/deploy/managed-model-provider.json`.
Mac seeding follows the existing original-device signer preflight. Windows native
and VM setup preserve their existing key enrollment and signer startup path. The
preset contains no key, bearer token or authorization header; `chatProvider: aglit`
keeps inference on that signer. Bootstrap preserves unrelated settings, endpoint
registrations and an existing Aglit model choice. New or previously non-Aglit
selections use the backend's `default` model sentinel. Seeding metadata does not
establish app, gateway or Console readiness.

The preset uses the existing endpoint registry (`customEndpoints` and
`chatEndpointId`) and saves `chatProvider: aglit`. Inference therefore retains
the existing signed transport rather than the custom Ollama bridge. The browser
receives the public endpoint URL and model metadata, with no signer URL, key,
bearer token or generated signature. Existing provider selections remain until
the user chooses and saves the preset.

GPT choices come from native Codex discovery with the installed CLI package
version, restricted to models the runtime supports. The generic OpenAI catalog
supplies other providers; it must not reintroduce retired GPT names. Native
catalog reads allow at most 1 MiB (the observed catalog was 655,825 bytes), while
health and generic discovery retain the smaller 256 KiB bound. Both discovery
and a completed inference request are required when validating this path.

## Required path

### Packaged Codex launch gate (October 10, 2026)

The October 10 native-launch optimization resolved an Electron ASAR member as a
regular executable. Electron's filesystem API accepted the path, but OS process
creation returned `ENOTDIR` before any model request. This affected Mike and Agle;
successful proxy health and model discovery did not establish agent readiness.
The deployed runtime at `8a75c8537` contained the faulty resolver introduced in
`53b530ac3`. The resolver correction is `533c15d5e`.

Managed Mac deployment now bundles `codex-native-preflight.js` alongside the
runtime, using the same `resolveCodexNativeCommand` implementation. Before
promotion, packaged Electron resolves the candidate's archived CLI and executes
the selected command with `--version`. Full bundles, sealed runtime deltas,
reused sealed payloads, and both guest transports reject a missing probe or
failed launch. The guest check also covers deltas assembled on the target.
The probe runs with an empty temporary home and a minimal child environment;
it reads no provider credentials, attaches no native thread, and spends no
inference quota. It proves executable launch only; authorized rollout must still
verify a fresh chat response and the exact active generation.

All employee and manager inference uses the authenticated Aglit public model
proxy. The desktop Grok or Codex CLI is a local runtime. It is not allowed to
call grok.com, api.x.ai, or ChatGPT with a personal OAuth file as a recovery
path.

```mermaid
sequenceDiagram
    participant Session as Employee or manager session
    participant Adapter as Desktop Grok or Codex adapter
    participant Token as Public API access token
    participant Ingress as models.aglit.ai
    participant Mike as Mike model proxy
    participant Upstream as Codex, xAI, or GLM
    Session->>Adapter: Locked router aglit, transport public-model-proxy
    Adapter->>Token: Require AGLIT_PUBLIC_API_ACCESS_TOKEN
    Adapter->>Adapter: Write models_base_url and isolate GROK_HOME or Codex home
    Adapter->>Ingress: Signed or bearer-authenticated model request
    Ingress->>Mike: Trusted worker dispatch
    Mike->>Upstream: Assigned Codex, Grok, or GLM peer for that session
    Note over Adapter: grok.com sockets or missing models_base_url are a bypass
```

`providerRouter: "aglit"` means Codex and Grok always go through the Aglit
model proxy. Managed laptops use the device-signed local signer
(`AGLIT_LOCAL_MODEL_PROXY_BASE_URL`); a human `AGLIT_PUBLIC_API_ACCESS_TOKEN`
is not required. Do not spawn grok.com or native ChatGPT because a prefer-local
flag or public token was missing.

Codex and GPT requests stay on Codex. Quota, auth, and protocol failures rotate
Codex homes only. The gateway does not rewrite those requests onto `grok-4.6`
or `glm-5.3-flash-cloudflare`, and it does not keep a session on Grok or GLM
after an earlier fallback. A request reaches the Grok homes only when its model
starts with `grok-`. GLM is used only when the request names
`glm-5.3-flash-cloudflare`.

## Pipeline service management

`model-proxy-service` has its own package flow in the shared Pipeline UI. Its
production resource is fixed to the original registered Mike host and the
existing `models.aglit.ai` tunnel. The normal transition switch, QA/time steps,
operator authentication, build lease, history and automatic deployment policy
apply. A source observer reports sanitized health for the tunnel's actual Mike
origin, including the retained release/version and source commit when recorded.
An unavailable route or stale observation is shown as unknown; a healthy legacy
release without a source manifest never acquires an invented commit.

The native release lane uses only the service source and its runtime import
closure. `modelProxyCompilerRoot` must point to an existing completed native
dependency root with the exact TypeScript version in the selected lockfile;
`runnerDependencyRoot` is the fallback only when it meets that same contract.
Its protected completion receipt must match that root’s original owner and actual
Git HEAD; the configured root is included in existing tooling retention pins.
The compiler reads that provisioned root without modifying it. No full workspace
dependency install is performed. The ordinary Pipeline allocation/reserve gates
remain in force.

Deployment calls the existing Mike adapter with an unused service directory,
launchd label and listener pair. It inherits the active service's account-pool
paths and GLM sidecar references on Mike, retaining the existing worker signer.
Candidate admission binds the listening PID to the exact loaded launchd selector,
Node executable and unchanged source entry/manifest. Native child authorization
is refreshed before activation and immediately before routing writes, after the
serving-process check. After candidate health and signed inference checks, the existing promotion path
changes the tunnel origin and verifies a signed public response. Candidate and
public admission separately require native Codex discovery with the admitted CLI
version query and active GPT models, plus the unchanged generic `/v1/models`
list envelope. Previous model
processes, active streams and direct HTTP/2 clients remain on their original
processes. Pipeline records source-bound native promotion evidence; it does not
stop old instances or treat service health as a managed-device chat proof.

```mermaid
flowchart LR
  UI[Pipeline model proxy package] --> Policy[Existing production policy and lease]
  Policy --> Compile[Native service import closure]
  Compile --> Candidate[Isolated candidate on original Mike]
  Candidate --> Signed[Existing signed inference verification]
  Signed --> Tunnel[Promote existing model tunnel origin]
  Tunnel --> Receipt[Source-bound native release receipt]
  Observer[Read-only native origin and public health] --> UI
```

## Gateway request memory

The public Worker authenticates a managed model request from its original bytes
and passes the same buffer to model dispatch. It must not clone the request into
a string or cache the conversation on the Hono context for the lifetime of SSE.
Compatibility filtering scans JSON bytes and decodes only the top-level tools;
conversation history, images and tool outputs remain byte-for-byte unchanged.
The sanitized bytes are hashed and signed before forwarding. POSTs remain
non-replayable; the local body reference is released when upstream headers arrive.
Responses pass through as streams without buffering successful generation.

Cloudflare analytics status `exceededMemory` distinguishes this failure from CPU
or account quota exhaustion. Error rates for the whole API Worker are not model
turn failure rates; correlate session logs and Cloudflare rays as well.

## Correlating an interrupted response stream

The standalone signer emits `signed_proxy_request_started` for each signed
Responses attempt and one `signed_proxy_stream_ended` for the forwarded request.
Join its `requestNonce` with the Worker's `signedRequestNonce` dispatch log, then
use `dispatchId` to inspect the gateway. HTTP2 cache retries have distinct nonces
under the same local `traceId`; the terminal event contains the final nonce.

Diagnostics retain validated UUID session/turn identifiers when supplied, the
validated Cloudflare ray, HTTP status, an encoding category, bounded content
length, byte counts, elapsed time, and fixed error/outcome categories. They never
retain bodies, credentials, arbitrary headers, URLs, or raw error messages.
HTTP1 response byte counts describe bytes delivered by fetch after decoding;
HTTP2 counts describe received stream bytes. `completed` means transport EOF,
not proof of a successful model terminal event; inspect status and native sampling
completion separately. Missing IDs remain null. Failures before request forwarding
and missing historical metadata cannot be reconstructed by this instrumentation.

Client closure, an upstream idle timeout, and an upstream stream exception are
separate outcomes. A Cloudflare `clientDisconnected` aggregate alone does not
identify the model request or prove which hop caused the native retry. Running
signer adoption, Worker adoption, and a matched real incident remain required
before claiming production correlation or sustained recovery.

## Proof that a device is on the proxy

The local signer health endpoint reports its loaded `authMode`, `deviceId`, and
`authenticatedPreflightVersion: 1`. Managed rollout must check this live contract,
not merely the installed executable. Earlier signers synthesized a local 204 for
preflight, hiding gateway authentication failures and stale loaded identities.
Preflight now traverses the same signing and upstream routing as inference and
preserves upstream 401/403 responses without spending model quota.
Health also reports `loadedSourceSha256`, computed once at process startup.
Mac and Windows managed rollout compare it with the installed signer and require
the expected managed-device identity. A stale signer is replaced only after its
active and queued requests drain; failed readiness blocks rollout rather than
accepting a legacy health-only fallback. An on-disk update is not a running update.

All of the following must be true on that device’s live session. Any one miss
is a Fail for “using the Aglit provider”:

1. `session-config.json` has `providerRouter: "aglit"` and
   `providerTransport: "public-model-proxy"`.
2. The session provider home config contains the public proxy base URL:
   - Grok: `agents/<agentId>/sessions/<sessionId>/.grok-home/config.toml` has
     `[endpoints] models_base_url` (and matching `base_url` on the grok model).
   - Codex: generated `model_provider = "aglit"` with the Aglit endpoint, not a
     personal ChatGPT provider.
3. The provider process environment has `AGLIT_PUBLIC_API_ACCESS_TOKEN` (length
   only in reports) and `GROK_MODELS_BASE_URL` or the Codex equivalent. Do not
   print the token.
4. Grok `HOME` / `GROK_HOME` is the session `.grok-home`, not the host
   `~/.grok`. Host `HOME=/Users/<operator>` lets `~/.grok/auth.json` override
   the proxy.
5. Live TCP from that PID goes to the public model proxy / Mike origin, not to
   grok.com Cloudflare (`104.18.28.234`, `104.18.29.234`) or a personal xAI
   consumer host.
6. `provider-routing-debug.jsonl` for that session shows `hasModelProxyEnv: true`
   and does not end the spawn with
   `provider_locked_proxy_credential_missing`.
7. Mike’s model-proxy request log records a `grok-*` or Codex request from that
   device around the same timestamp.

A Grok PID, a speak/chat reply, or a hosted “Send follow-up” click is not
sufficient.

## Credential miss is not a grok.com fallback

When the session is locked to `public-model-proxy` and the public API token is
missing, the spawn is a routing failure. Typical debug reasons:

- `missing_request_scoped_model_proxy_token`
- `missing_aglit_public_api_access_token_env`
- `missing_active_desktop_oauth_session`
- `managed_device_identity_is_not_model_proxy_credential`

Do not “fix” that by logging into grok.com on the employee laptop, copying a
consumer `~/.grok/auth.json` into the session home, or pointing `models_base_url`
at api.x.ai. Restore the public API access token (desktop OAuth session or
`AGLIT_PUBLIC_API_ACCESS_TOKEN`) and regenerate the session provider config so
`models_base_url` is the Aglit proxy.

Managed device identity keys authenticate devices. They are never the model-proxy
HMAC secret.

## Mike Grok OAuth vs employee Grok home

These are different files. Mixing them is the usual source of “is it using the
Aglit provider?” confusion.

| File | Owner | Role |
| --- | --- | --- |
| Employee `agents/<agent>/sessions/<sid>/.grok-home/` | That device’s Aglit session | Local Grok CLI runtime. Must isolate `HOME` here and send inference to the public proxy. |
| Operator `~/.grok/` on Dev-Box / Agle | Human Grok TUI on the checkout host | Source of a fresh **auth.x.ai** `auth.json` when Mike’s proxy Grok OAuth is expired. Not an employee inference backend. |
| Mike `/Users/aglit/grok-shiki` and `/Users/aglit/.grok` | Model proxy process | xAI credentials the proxy uses after a signed `grok-*` dispatch. `MODEL_PROXY_GROK_HOMES` lists both. |

Mike currently sets
`MODEL_PROXY_GROK_HOME=/Users/aglit/grok-shiki` and
`MODEL_PROXY_GROK_HOMES=/Users/aglit/grok-shiki:/Users/aglit/.grok`.
Inspect JWT `exp` on `auth.json` `key` without printing tokens. Prefer
`auth.x.ai` issuers and `xai-` keys. grok.com consumer OIDC is rejected by
`api.x.ai`.

### Refresh expired proxy Grok OAuth

If a Mike Grok home JWT is expired:

1. Confirm the live Dev-Box / Agle `~/.grok/auth.json` is `auth.x.ai` and not
   expired. Report issuer, `exp`, and whether `refresh_token` exists. Never
   print the token.
2. Backup the expired Mike file in place
   (`auth.json.bak-<UTC date>-expired`).
3. Copy the Dev-Box `~/.grok/auth.json` onto that expired Mike home only.
   `chmod 600`. Do not overwrite a Mike home whose `exp` is later than the
   source file.
4. Do not copy employee session `.grok-home/auth.json` onto Mike, and do not
   copy Mike’s proxy auth onto employee laptops.
5. Re-check `/health` `grokEnabled` and that a `grok-*` smoke through the
   public ingress uses the refreshed home. Restart is unnecessary if the
   proxy reads `auth.json` per request; verify with a real grok request, not
   health alone.

Other devices never need a personal grok.com login to “reach” the proxy. They
need the public API token plus the generated `models_base_url`.

## Hosted follow-ups vs proxy routing

A hosted chat on `console.aglit.ai` / `console.aglit.app` that can *view* another
employee’s session but gets `401` on `tools/execute` is a remote-auth failure,
not proof that Grok OAuth is expired. After HMAC-only public sessions, login
and `/me/session-transfer` must carry the signed `s1.` cookie value into
`/remote-access/api/session/sync`. An opaque session UUID cannot be looked up
in KV and returns `session_invalid`. Restore the signed public session cookie
and the device alias path. Do not treat Google AccountChooser loops as
model-proxy repair.

ICs cannot `p1_task continue` other employees
(“Task management belongs to your manager”). Peer coordination goes through the
manager and the authenticated task continuation path, not through another
device’s hosted composer as a substitute provider.

## Pass / fail for devices

| Check | Pass | Fail |
| --- | --- | --- |
| Session lock | `aglit` + `public-model-proxy` | Native provider with no Aglit router |
| Session config.toml / Codex config | Proxy `models_base_url` or `model_provider=aglit` | Missing endpoints, grok.com, or personal ChatGPT provider |
| Process env | Public API token present; `HOME` is session grok-home | Token missing; `HOME` is the operator home |
| Sockets | Public proxy / Mike | grok.com `104.18.28.234` / `104.18.29.234` |
| Routing log | `hasModelProxyEnv: true` | `provider_locked_proxy_credential_missing` then a spawn |
| Mike Grok homes | auth.x.ai JWT unexpired or refreshed from Dev-Box `~/.grok` | Expired home left in the pool; grok.com OIDC copied in |

Do not report a device as using the Aglit provider until the live process on
that device passes this table.


## Explicit model routing regression (2026-09-18)

A fresh Codex request must start on Codex rather than a provider selected by the session hash. Employee model overrides own deliberate A/B selection. The proxy may retain a fallback assignment created after exhausting account quota, and still rotates exhausted Codex accounts before moving to another provider. Explicit GLM and Grok requests keep their model routes.

The previous hash distribution sent an actual local `gpt-5.6-sol` request to xAI, returning an invalid API-key error. Source now defaults fresh requests to Codex. Regression tests cover sessions previously hashed to both Grok and GLM, prove neither is contacted while Codex is healthy, and retain the real quota/account-rotation cases. Sixteen focused gateway/fallback checks and the model-proxy type-check pass. This change is not yet in the running central proxy; production validation remains open.
