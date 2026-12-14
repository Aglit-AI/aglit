# Model proxying and device inference

Current contract, December 1, 2026. “Codex” can name an account provider or the
agent execution harness; those are separate choices. Codex is the harness for
all supported account providers. An employee name or environment label never
selects a provider or grants model access.

## Provider accounts

An explicit **Codex** selection uses that device owner's existing Codex account
and its current access token. Registering the device for Anywhere Access does
not turn it into a managed employee or select the Aglit provider.

Agents always select the actual provider and model. The user dialog's **Model
proxying** page configures provider connections, private endpoints, account pools,
and whether proxying is enabled. Agent and chat model settings expose **Use
model proxy** only when configured (or to clear an older enabled selection).
The persisted `useModelProxy` boolean is independent of `chatProvider` and
`chatModel`. The provider picker never offers “Aglit.” The `aglit` provider and its fallback-router settings are removed.

With **Use model proxy** enabled, dispatch uses the configured connection or
account pool. The account host owns login, refresh, account selection, expiry,
and pool membership. Each enrolled recipient reads its local catalog and device-bound credential projection. The account host periodically supplies an encrypted snapshot over the private device channel. The original owner explicitly grants each account to a recipient key. Codex refresh stays on the account host.

On each desktop, model manifests live under `~/aglit-ai/Provider Accounts/<provider>/<account label> (<account hash>)/devices/<replica hash>/manifest.json`. Each file lists one account and its models. The private profile pins the current manifests by digest and holds the recipient-encrypted credentials. A file edit cannot issue a grant. The ordinary project scanner skips this reserved directory.

The native receiver verifies the owner device signature, the enrollment key, a fresh request nonce and the increasing revision before recording the snapshot in its private profile. Inference opens the selected credential locally. Each grant expires after ten minutes or at the earlier provider expiry. A connected receiver processes removal on its next successful sync. An offline receiver stops using the credential at expiry. Rotating an API key requires a new explicit grant for that key.

The Desktop team pool reuses recently confirmed membership for up to five
seconds. A transient control-plane failure can reuse membership for up to one
minute since the last confirmation for accounts hosted on the requesting
computer. It still reads the selected local provider credential and requires
the current local owner and approved enrollment. Remote pool accounts require a
live membership check. Reconnecting one account preserves the other accounts
in the pool.

Codex OAuth account refresh stays on the original desktop. The native refresh
owner reuses an unexpired access token and exchanges the saved refresh token
as expiry approaches. It validates the provider account ID and the original
provider email before storing rotated credentials. Newly imported accounts
save that email binding with their account record. Provider quota remains a
separate admission check.

The native OAuth helper for protected accounts refreshes near-expiry credentials
and can retry one provider 401 before returning a response. Grok's separately
connected CLI account uses the original CLI credential and preserves its
provider identity on rotation. Copilot renews its short-lived inference token
from the original GitHub account and reports the token expiry to shared clients.
Gemini through Antigravity delegates renewal to the original signed-in CLI.
API keys and custom endpoints use their configured authentication. An admitted
response may finish while the same OAuth account rotates its credential.

## Provider handling modes

How another computer of the same owner uses a shared account is declared per provider
in one table, `runtime-api/provider/provider-sharing.cjs`. Nothing else decides it.

| Mode | What happens | Catalog `transport` |
| --- | --- | --- |
| `harness-credential` | The account host issues a short-lived access credential over the private device channel. The requesting computer runs the code harness and calls the provider itself. | `provider-credential` |
| `full-proxy` | The requesting computer's harness sends its provider traffic to the account host over the private device channel. The host attaches its own login and calls the provider. No credential leaves the host. | `private-endpoint` |

| Provider | Signed-in account | Account that holds an API key | Full-proxy protocol | Harness on the requester |
| --- | --- | --- | --- | --- |
| `codex` | `harness-credential` | `harness-credential` | — | Codex |
| `grok` | `harness-credential` | `harness-credential` | — | Codex |
| `copilot` | `harness-credential` (short-lived inference token) | — | — | Codex |
| `gemini` | `full-proxy` (Antigravity helper stays on the host) | `harness-credential` | Responses | Gemini |
| `claude` | `full-proxy` (Claude Code login) | `harness-credential` | Anthropic Messages | Claude Code |
| custom endpoint | `full-proxy` (URL and headers stay on the host) | `harness-credential` (one bearer key on `api.openai.com` or `api.x.ai`) | Responses | Codex |
| any other provider | `harness-credential` | `harness-credential` | — | Codex |

An account that has nothing it can issue is always proxied, whatever its row says. The
wire values `provider-credential` and `private-endpoint` are unchanged, so computers
on an older build read a newer catalog as before. Team account pools forward
requests to their member accounts for every provider and are not published as accounts.
A Claude Code login is a pool member like any other account.

## Claude (full proxy)

A Claude Code login cannot be issued to another computer, so Claude is shared by
proxying the traffic. It is reached like every other account: directly, by the same
owner's enrolled computers, through the owner, enrollment, device-identity and
publication checks of every `private-endpoint` request; or through a team account
pool, with the pool's membership, selection, stickiness and failover.

- **Requesting computer.** The chat selects the account the other computer shares
  (`remote:<device>:<hash>`). Aglit starts Claude Code there, as for a local login, with
  `ANTHROPIC_BASE_URL` set to the loopback model broker
  (`http://127.0.0.1:<port>/connections/<connection>/anthropic/<chat model>`) and
  `ANTHROPIC_AUTH_TOKEN` set to the broker's per-process token, which is not a provider
  credential. Claude Code needs no sign-in and no installation on that computer: the
  CLI bundled with the app is used (2.1.241 or newer). A computer with its own
  Claude login keeps using `local:claude` directly.
- **Envelope.** The broker accepts `POST …/v1/messages` and `…/v1/messages/count_tokens`
  and wraps each request in the existing `ModelResponseRequest`:
  `{ connection_id, model: <chat model>, input: <Anthropic request body>, stream,
  metadata: { aglit_protocol: "anthropic-messages", path, beta_query, anthropic_version,
  anthropic_beta, user_agent, x_app } }`. It travels on the existing
  `POST /models/responses` device operation. There is no new route, schema or Cloudflare
  resource.
- **Personal Mini Computer.** A paired phone with the same verified owner as
  the enrolled account computer can send a Messages turn through the encrypted
  team connection to that computer's native Claude Code executable. Pool membership,
  model availability and owner checks apply before and after the turn. Claude Code
  runs with tools disabled and session persistence off, in an empty temporary
  directory. The phone receives the completed text or tool request as Messages
  events and owns tool approvals and execution. This route never retries a refusal
  through another account. Managed homes are excluded.
- **Account host.** `POST /models/responses` checks the owner, the enrolled device and
  the publication of `local:claude` for the chat model, then the Claude connection
  validates the envelope, attaches the host's credential and calls
  `https://api.anthropic.com`. The reply (JSON or SSE) streams back through the
  encrypted channel unchanged. A request without the envelope marker is refused, so
  the Responses broker cannot use a Claude login.
- **Account pool.** A Claude Code login is detected into the pool like the computer's
  other accounts. A chat that selects the pool and a model those logins serve runs
  Claude Code on the requesting computer, and the pool sends its Anthropic envelopes
  only to Claude Code logins (`local:claude` members); Responses requests go only to the
  other accounts. One Claude Code conversation stays on one account
  (`prompt_cache_key` from Claude Code's session id). A member that answers 403 (no
  sign-in), 429 or 5xx is skipped for the next member, as for any provider.
- **Host credential.** The host uses its own Claude Code sign-in, found where Claude
  Code keeps it: the macOS login keychain item `Claude Code-credentials` (with Claude
  Code's suffix for a non-default Claude home), or `.credentials.json` in the Claude
  home on every platform. No setup step. Only the current access token is used, for the
  upstream call only, and it is held in memory for at most one minute. Aglit never uses
  the refresh token and never writes either store; renewal stays with Claude Code. When
  the token is within two minutes of expiry the host runs `claude auth status` once so
  Claude Code can renew, then reads again. The token is never sent to, logged on or
  stored on the requesting computer. While no current sign-in is found, the host's
  Claude connection is not shareable: it is left out of the catalog other computers
  receive and requests for it are refused.
- **Bounds.** Request body: 32 MB (answered 413). The host sets no limit on
  simultaneous shared Claude requests; Anthropic's own limits apply and its 429 is passed
  through and logged on the host. One request lasts at most five
  minutes, the existing bound of the device channel. When Claude Code stops or the chat
  is cancelled, the loopback request closes, the channel request aborts and the host
  aborts the Anthropic call. The host re-checks publication every second and aborts on
  revocation.
- **Brief outages.** When the host or the relay answers 502, 503 or 504 without an
  Anthropic error, or the request is dropped, the requesting computer tries again after
  1.5 s and 4 s before it reports a failure. Sign-in and pairing failures are not retried.
- **Failures the requester shows.** Each is one sentence starting with
  `Shared Claude account:` in the chat. Host offline or not answering: "… did not answer.
  Check that Aglit is open and online on that computer, or choose another model account
  for this chat." Host sign-in expired or revoked (Anthropic 401 on the host): "…
  Anthropic rejected the Claude Code sign-in on <host> (expired or revoked). On <host>,
  open Claude Code and sign in again …". Host without a sign-in, this
  computer no longer accepted by the host, and an expired Aglit sign-in each have their
  own sentence. These use HTTP 403 on the loopback so Claude Code reports them once
  instead of retrying. Anthropic's own errors (rate limit, overload) pass through.

Implementation: `desktop-app/api/src/services/provider/claude-shared-proxy.ts`,
`claude-code-invocation.ts`, `model-connection-broker.ts` and
`desktop-app/electron/computer-use-claude-home.ts`.

## Aglit Account Pool (team grant)

An Aglit operator can grant a whole team an **Aglit Account Pool**. It is the one named
exception to "credentials go to the requesting device", and it exists for teams whose
computers must not hold provider credentials. The main case is Production Demo teams,
whose Host VM guests are operated by external demo users and App Review.

- **Grant.** `model-team:<teamId>` in the Production `MODEL_COMPANY_ALLOWLIST` KV:
  `{ teamId, poolId, tier, enabled, models[], dailyTokenLimit }`. It holds no credential.
  Write it with `node packages/public-api/scripts/grant-team-model-pool.mjs` (dry run by
  default; `--apply` writes, `--disable` revokes, `--show` reads). Production writes need
  explicit human approval.
- **Device key → team.** `/api/models/*` requests signed with the computer's enrolled
  device key resolve the device's single team (`teamsForDevice`) and current authorized
  membership (`authorizedDevicesInTeam`) on every request, with no cache. No team, no
  grant, or more than one team means the ordinary account path applies unchanged.
  A disabled or invalid grant, or a device that is no longer an authorized member, is
  denied (`fallback_allowed: false`).
- **Forwarding.** The Worker allows only Responses inference and the model list for the
  team, checks the model against the grant, and signs a `team-v1` dispatch binding
  `teamId`, `poolId`, the device id and `dailyTokenLimit`. The pool host
  (`model-proxy-service`) serves pools listed in `MODEL_PROXY_TEAM_POOL_IDS` only to
  verified `team-v1` dispatches, never falls back to `default`, and calls the provider
  with its own accounts. OAuth tokens, API keys and refresh tokens never leave the pool
  host. The device receives only the response stream.
- **Pool device (preferred).** A grant may name `poolDeviceId` instead of `poolId`:
  an enrolled computer that already holds the accounts, normally through its team
  account pool and folder sync. The Worker forwards the signed `team-v1` dispatch to
  that computer over the existing private device transport
  (`POST /remote-access/api/models/team-pool/responses`). The pool computer verifies
  the account server's signature, rejects replays, and requires its own owner's
  opt-in in `<userData>/model-pool-hosting.json`
  (`{"version":1,"teams":[{"teamId":"…","connectionId":"local:team-pool:…"}]}`).
  It then runs the request through that connection. Credentials stay on the pool
  computer. Its rolling daily usage per team is in
  `<userData>/model-pool-hosting-usage.json`. Grant with
  `grant-team-model-pool.mjs --pool-device DEVICE_ID`, or with `modelGateway.teamGrants`
  on a self-hosted server.
- **Discover hosted models.** A pool-device grant can opt into `models: "hosted"`
  instead of listing model IDs (`--discover-host-models` in the grant tool).
  The gateway asks the signed, opted-in host for the available models in its named
  team pool. Discovery and inference both use that connection; neither searches other
  connections for a replacement. The host supplies provider and Claude Code capability
  per model. If it cannot confirm the catalog, the gateway does not offer the pool.
  Fixed grants stay fixed. Enable discovery only after the host and gateway support it;
  keep the team, host, attribution and token limits unchanged when migrating a grant.
- **Quota.** The pool host keeps a rolling 24-hour token count per team in
  `MODEL_PROXY_TEAM_USAGE_PATH` (device-owned state) and returns 429
  `team_quota_exhausted` at the signed limit, without switching pools.
- **Client.** Model proxying offers **Aglit Account Pool (<team>)**
  (`local:aglit-account-pool`) only when signed `GET /api/models/team-pool` returns the
  team's grant. It is selected explicitly, like any connection (`useModelProxy` plus the
  connection id). Inference signs `POST /api/models/team-pool`. The gateway must confirm
  the grant again before forwarding to Responses; a missing grant must not select an
  ordinary account. Catalog responses advertise `Allow: GET, POST`. For older gateways
  without this header, Desktop sends a signed empty POST and requires the pool's
  missing-model rejection before offering the connection. A catalog-only gateway
  cannot pass this check. Deploy gateway support before updating clients. Catalog discovery
  allows for two bounded host reads and the gateway's retry delay.
- **Pool failover.** For local inference the team Model Account Pool and a
  device-granted Aglit Account Pool for that same team can serve as alternatives.
  Keep the requested model and protocol. Remember the working pool in memory
  for the signed-in owner, session, team, original selection, model and prompt
  cache key. Every request rechecks availability. Try the other pool at most
  once when no member can serve the model or the provider returns HTTP 429,
  502, 503 or 504 before streaming and permits fallback. Never replay
  a continuation, an ambiguous dispatch failure or a gateway denial that rules
  out fallback. This does not change the saved default or re-share a grant.
- **Revocation.** Removing the computer from the team, revoking or replacing its device
  key, or disabling or deleting the grant stops the next request. A removed user loses
  access to the team's computers and cannot start turns. In-flight responses end within
  the existing request bound.
- **Trust boundary.** On this path prompts pass through the Public API Worker (TLS ends
  at Cloudflare) and are not device end-to-end encrypted. A device key works as a bearer
  credential for its team's pool, so the per-team daily limit bounds misuse by whoever
  controls a team computer. That person still never obtains a provider credential.

User-owned connected accounts, credential issuance to a user's own team computers,
custom-endpoint E2E forwarding and `model-user:` records are unchanged.

## Custom endpoints

Custom endpoints retain private inference proxying. The original host owns the
saved endpoint URL and authentication headers. Its catalog marks these models
`private-endpoint`; the requester sends inference through the existing encrypted
Remote Access tunnel. The original host calls the configured endpoint and
streams the encrypted result back. One hosting device is sufficient. Endpoint
URLs and headers are not issued as provider credentials.

Catalog metadata explicitly distinguishes `provider-credential` from
`private-endpoint`. A provider name, model prefix, client-supplied role, routing
ID, or browser token cannot change that transport. Missing metadata fails closed.
`POST /models/responses` serves published `full-proxy` accounts only (custom
endpoints, Gemini through Antigravity, and Claude in its Anthropic envelope);
`harness-credential` accounts use the credential path. Unpublishing, changing the original owner, or changing
the endpoint stops subsequent access through the existing authorization checks.

## Setup and debugging

Connect each account on its original host. Model proxying settings can group
multiple connected accounts from the same provider into a named pool and publish models from that pool.
The CLI equivalent is `aglit models pool POOL_ID --name NAME --connections
local:ACCOUNT_A,local:ACCOUNT_B`. Provider credentials never appear in connection
snapshots or catalogs. Custom endpoints remain separate from account pools.

A direct provider selection resolves that provider’s local account independently
of the model-proxy preference. Task launches and continuations use the same
native broker dispatch as interactive chats, including when Use model proxy is
disabled. The selected connection ID is carried into both the native process
environment and Codex provider headers; a public API bearer cannot replace the
native broker connection. Enabling Use model proxy selects that saved
proxy connection or pool. Both run through the
native broker; a public Console bearer is owner authentication, not a provider
inference credential. Old sessions carrying `public-model-proxy` no longer select a transport. An
explicit `useModelProxy` setting controls new dispatch; provider identity never selects proxying or an automatic fallback. Chats using system-default provider/model settings also inherit the system proxy preference and endpoint selection; an explicit session preference still takes precedence. Agent-selected settings retain their own connection configuration.

The Desktop model connection broker translates Codex Responses compaction v2
into a tool-free summary request on the same connection and model. It returns
one compaction item and restores that summary as conversation context on later
requests, including after a restart. Failed summaries do not replace history.
This keeps the existing Codex thread and its provider ID; direct native Codex
traffic that bypasses the broker still uses native compaction.

Voice negotiation uses the authenticated existing chat’s runtime offer/stop routes,
so the native conversation retains its selected model connection and account pool.
New-chat Speak uses the runtime’s transcription-only channel before a chat exists;
silence and cancellation do not initialize a chat. Mobile voice does not fall back
to the retired public `/api/models/voice/realtime` allowlist.

The old `https://console.aglit.ai/api/models/v1/responses` route, worker-minted
model-proxy bearer tokens, signer health probes and automatic public-proxy
fallback are not the runtime's inference path. Do not repair a chat by copying
one of those tokens or re-enabling that fallback. Inspect the session's selected
connection, current owner sign-in, fresh provider catalog and actual response.

Provider/model selection and explicit proxy preference live in the shared
`runtime-api/provider/account-model` harness. Connection, publication and pool
configuration use ordinary revision-checked CRUD; there is no second routing
registry or fallback-provider list.

Implementation: `runtime-api/src/node/providers/model-connection-service.ts`,
`local-model-pools.ts`, `litellm-account-transport.ts`, Desktop's
`model-connection-broker.ts`, `user-model-connections.ts`,
`remote-model-connection-client.ts` and `custom-model-connections.ts`.

Validation must separately prove direct Codex credential reuse, shared-account
credential delivery with device-local inference, multi-account selection and
expiry, private custom-endpoint forwarding, and a streamed Claude reply on a
computer without a Claude login through another computer's account. A listening port, saved session
label or successful catalog alone does not prove a completed chat response.

## One employee, one Codex harness

A registered device resolves its single employee configuration on the server.
Existing chats are addressed by the device and session ID; clients do not need
to select an independent agent ID. Supplied conflicting IDs are denied. Device
routing never grants access: the existing viewer authentication, signing,
encryption and device authorization still apply. Managed devices with missing
employee assignments fail closed.

The shared `runtime-api/provider/codex-node-adapter` is the sole file-backed Codex
adapter. Desktop supplies native capabilities through `desktop-codex-platform`;
there is no second Desktop implementation. The native broker is configured as
`model_connection`, which names a transport rather than a model provider.


## Employee configuration and execution

Employee configuration is saved data: name, system prompt, provider/model and
optional model proxy preference. Profiles have no base-agent inheritance or
version-history engine. Creating an employee may copy defaults once; later
changes belong to that employee. Tool execution uses the current authorized
profile and the existing session permissions, not an older configuration selected
by a versioned URL. Removed version actions and inheritance inputs are rejected
by the generated tool contract.

`runtime-api/provider/prompt` assembles common hints, platform capabilities and
the saved system prompt for Desktop and mobile. An empty saved prompt clears the
employee customization; it does not remove runtime approval enforcement. Root
profile prompt text can be saved or cleared while its tool permissions remain
code-owned. Desktop context such as active windows stays platform-specific.

Mobile Codex callbacks validate the generated input contract and call the local
executor through `runtime-api/provider/approval-policy` directly. There is no
second in-memory MCP client/server. The shared helper snapshots input, consumes
one approval decision when required, and checks cancellation before execution.
Mobile supplies native approval presentation and Files, terminal and browser
implementations. Desktop still owns its durable tool approvals, audit recording
and native integrations; removing profile versioning does not bypass those checks.

Personal computers authorize agent model settings through their existing native installation-owner capability and authenticated encrypted viewer channel. No workspace enrollment is required when no workspace is installed. The viewer, local owner, installed agent, registered device and current OAuth session must still match; team device-settings authorization remains bound to the enrolled workspace and key.

Saved chats whose provider source is system continue to inherit the device model connection after their provider/model snapshot is dispatched as a session. An explicitly saved chat proxy preference still takes precedence.
