# User model connections

Codex is the harness. A model connection supplies an authorized catalog and a
Responses transport, either from a local native account or a registered Aglit
runtime. Provider labels never select a separate CLI agent loop.

## Automatic account discovery and proxying

Detected provider accounts are proxyable by default. User settings no longer
contain a model-sharing panel, enable switch or per-model publication step.
Native account admission and original-device ownership checks still apply.

Codex checks the app provider home, the OS user's `~/.codex/auth.json`, configured
`CODEX_HOME/auth.json`, and previously connected private homes. These bounded
locations use the existing private-file custody checks; no recursive scan or
credential copy occurs. Mac App Store builds do not probe external CLI homes.
Other providers retain their existing admitted native account capabilities.

On each authorized device, use the existing system tool:

```json
{"action":"model_proxy_read","model_action":"credentials"}
```

The result lists connection IDs, names, providers, availability, account emails
when present, and credential storage locations on that device. Unknown identity
metadata is null. Tokens, refresh tokens, private keys and credential bindings
are excluded. Discovery does not automatically visit other devices.

Use `model_action: "list"` for the catalog and all enrolled private devices. Devices on the signed-in account are discovered automatically; manual model-specific registration is optional.
The UI and CLI select provider, account and model directly. Copies of a known
provider account across authorized devices appear once under a stable `account:`
ID. Provider identity and workspace determine grouping; email or display name
alone never merges accounts. Unknown identities remain separate. A ready local
connection is preferred, then a compatible authorized remote connection. Routing
is resolved before inference starts; an in-flight request is never replayed on
another connection.

`model_action: "register"` still takes `device_id`, `name`, `identity_fingerprint`
and `expected_revision` for explicit device management. `model_action: "configure"`
with `connection_id` and `expected_revision` selects an account, as does
`aglit models prefer ACCOUNT_ID`. Device routing remains behind the account
catalog. This does not synchronize provider homes or refresh credentials.

Registration still proves existing device access, the verified original-device
identity and encrypted owner channel. Existing Anywhere Access and two-factor
handoffs remain required. Discovery never enables remote access, creates a
tunnel, enrolls a device or grants access. Shared viewers cannot spend the owner's
model quota. New device catalogs advertise Responses transport: inference runs
on the hosting device, and the consumer receives responses instead of tokens.
Older hosts that only export credentials must be updated to serve Responses; the consumer never falls back to copying provider tokens. API-key-backed custom endpoints are included in account discovery and authenticate requests on their hosting device. Account labels use the hosting employee name and account email.

All available accounts and their admitted models are exposed automatically,
including newly detected accounts. Legacy enable/publication flags do not hide
them. Disconnecting an account, expiry, lost original custody or owner sign-out
revokes availability. Deprecated disable/unpublish operations return an explicit
error directing callers to disconnect accounts rather than confirming an ignored
opt-out.

No available connection requires provider setup. One available connection is
selected automatically. When no preference is saved, an existing compatible account is selected automatically. Users can select another account or log in to add one. A saved
preference is retained; unavailable or incompatible preferences fail instead of
silently switching billing accounts. Existing voice calls stay bound to their
original admitted account.

## Runtime ownership

`provider/model-connections` owns the portable selection policy. The Node
`providers/model-connection-service` owns discovery, registration, preference,
automatic publication and dispatch. Native platforms inject protected account capabilities via
`mountLocalModelConnection`; unmounting/aborting a capability revokes discovery.
The CLI can also use the original installation owner's protected Codex account.
No recursive account-directory scan, credential copy or native sign-in is performed.

The registry is one bounded owner row in the existing SQLite worker, keyed by the
backend-resolved signed-in owner. Registrations and preferences are scoped to
that owner on the selected runtime; remote clients of that runtime share the same
state. They are not a new global cloud credential store or automatic account
synchronization between independent installations. Mutations compare the current
revision inside a transaction; independent generations cannot overwrite each
other's settings. At most 32 remote registrations are retained per owner.

The schema-owned remote routes are `/models/connections`, its preference/serving
operations, `/models/catalog` and `/models/responses`. The consolidated Remote
Access middleware mints an owner-only device scope after endpoint authentication
and decryption. Handlers use the existing sole encrypted JSON/SSE writer. The
remote model client reuses device identity proofs, signed requests, AES-GCM,
response framing and the existing decoder. A relay never receives plaintext
inference inputs, outputs or provider credentials. Authenticated native session
keys are held in bounded process memory, not persisted in connection records.

The private local broker presents `/v1/models` and `/v1/responses` to Codex with a
native-only bearer token. It is not a new remotely exposed HTTP port. Registered
remote endpoints never accept arbitrary URLs, caller-supplied API keys or fallback
configuration. Model catalogs and ownership are checked again for dispatch.

## Validation limits

Local diagnostics exercised actual SQLite workers, CLI subprocess/native socket
control, the model router, existing E2E bootstrap/signature/encryption/framing
primitives, JSON catalogs and SSE, saved/offline/ambiguous choices, identity and
unknown-input denial, account revocation and the two-factor handoff. Earlier actual
Codex/LiteLLM checks covered namespaced tools, tool results, streaming, resume and
cancellation. These checks use controlled provider/authentication fixtures.

Real-provider OAuth refresh, full installed CLI lifecycle, physical-phone UI,
packaged Windows ACL behavior and headed application acceptance require their
respective product checks. Nothing here deploys a service or retires the central
model proxy. The original local Codex connection now uses an isolated LiteLLM
SDK worker; a Python gateway is not required on mobile clients. Live local Codex
checks passed streaming, non-streaming and a function-call/tool-result round trip.
The local CLI created a persisted account pool and verified an actual streamed
response through that pool. Other OAuth provider transports remain until their
subscription-specific parity checks pass.

The existing Aglit provider remains the user-facing option. The desktop runtime
serves currently admitted models through its existing Remote Access routes and encryption;
provider credentials remain on the serving device. A separately deployed model
proxy may remain another configured connection. Moving its transport code into
the desktop runtime does not require moving the public deployment or changing
traffic.

Device enrollment uses the signed-in owner's `/users/me/devices` registration,
including the hosting device's public key. Managed-device membership is not
required. The existing signed tunnel request proves possession of that key;
viewer access still checks the owning account, E2E session and Anywhere Access
security-code policy. A custom upstream provider stays configured on the host,
and other devices register the host's verified model endpoint.

Registration must not report success when its shared identity row cannot be
written. A retry repairs a missing identity row even when the owner's device
list already contains the same key. Existing key pins and ownership conflicts
remain enforced.

## Source Computer Use development

The installed Desktop does not reload source JavaScript. Run a matching source
Electron entry with `scripts/dev/run-computer-use.cjs`, a private isolated root
ending in `Aglit Computer Use`, the existing Electron executable, and a separate
five-port range. The launcher prints the source CLI environment and uses the canonical
`prepare-dev-runtime-emulation.js` dependency closure. Prepare the matching
pinned Node and MCP outputs in the selected Electron generation first. Use that same
environment with `node packages/cli/bin/aglit.cjs models list --json`.
Sign in normally in the fresh source profile. Do not copy installed OAuth or
device identity into it. Source profiles do not manage production login items or
auto-updates. `nativeComputerUseHelperAvailable: false` means this development
entry has not admitted the signed computer-control helper; model transport
checks do not establish screen capture or input acceptance.

API and renderer edits can use their normal reload paths. Native Electron
composition changes need a focused JavaScript rebuild and source process restart,
keeping the same development profile. A separate API fixture cannot see native
account capabilities mounted in another process.
