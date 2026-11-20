# Model proxying and device inference

Current contract, November 2, 2026. “Codex” can name an account provider or the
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
and pool membership. An authorized requesting device fetches the current
access credential over the existing authenticated, signed, E2E-encrypted Remote
Access channel. The device runs Codex → LiteLLM → the selected provider. Prompts,
tool definitions, tool results and inference streams do not pass through the
account host for this path. Refresh tokens stay at the account host; access
credentials stay in native process memory, outside renderer state, settings,
tool results, logs and chat history.

`POST /models/credentials` accepts an exact published model and an optional
request ID for account affinity. Its backend verifies the current owner and
publication before and after reading credentials. The request ID is routing
metadata, never authorization. Unknown inputs are rejected before account reads.
A pool retains the selected account throughout one request, skips unavailable
or expired accounts, and must never substitute another model or another owner's
account. A remote provider credential is acquired once per inference request and held
in native memory through the response. Local owner and expiry checks still run
during streaming. A new request asks the account host for authorization again.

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
`POST /models/responses` serves published custom endpoints only; account models
use the credential path. Unpublishing, changing the original owner, or changing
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
expiry, and private custom-endpoint forwarding. A listening port, saved session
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
