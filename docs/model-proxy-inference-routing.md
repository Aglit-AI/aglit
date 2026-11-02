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
`chatModel`. The provider picker never offers “Aglit.” Legacy `aglit` provider
values migrate to the catalog's actual provider with proxying selected.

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
account. Credentials are reread for each dispatch. Reconnecting one account must
preserve the other accounts in the pool.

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
of the model-proxy preference. Enabling Use model proxy selects that saved
proxy connection or pool. Both run through the
native broker; a public Console bearer is owner authentication, not a provider
inference credential. Old sessions carrying `public-model-proxy` no longer select a transport. An
explicit `useModelProxy` setting controls new dispatch; legacy selections that
actually used `chatProvider: aglit` migrate to their underlying provider. A
Codex session carrying only an old router hint remains direct Codex.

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
