# Model connections

Codex is the harness. A model connection supplies an authorized catalog and a
Responses transport, either from a local native account or a registered Aglit
runtime. Provider labels never select a separate CLI agent loop.

## Account discovery and direct selection

On the original device, Codex checks the app provider home, the OS user's
`~/.codex/auth.json`, configured `CODEX_HOME/auth.json`, and previously connected
private homes. These bounded locations use existing credential custody checks.
Mac App Store builds omit external CLI homes. Other providers retain their
existing admitted account capabilities.

The original owner can inspect native account diagnostics with
`p1_system model_proxy_read` and `model_action: "credentials"`. The response
contains connection metadata and credential storage paths, without tokens.
The same owner can select a direct account or register an original device
through the encrypted account channel. Automatic peer discovery is limited
to the verified team of the current computer.

## Model Account Pool

Open **Teams** in Console settings and select a team. Its administrators can add
detected provider accounts from enrolled computers to **Model Account Pool**.
Accepted team members can view and use the pool. The team registry stores only
references to the originating computer and connection; provider tokens stay on
that computer. Team requests use the encrypted Responses transport and recheck
team access and pool membership while inference runs. Native voice can still
select a direct provider connection.

On an updated enrolled computer, saved owner pools import into its verified
team once. A revision check and per-device import receipt make retries safe.
The original pool records are removed after the team registry accepts them.

### Custom Models

Open **Teams** → **Custom Models** to add an endpoint on an enrolled team
computer or share an endpoint already detected there. Configure the endpoint
on the hosting computer and enter its loopback URL when adding it. The team
registry stores a reference to the original computer and endpoint. Requests
run on that computer, which applies endpoint authentication.

## Runtime ownership

`provider/model-connections` owns the portable selection policy. The Node
`providers/model-connection-service` owns discovery, registration, preference,
automatic publication and dispatch. Native platforms inject protected account capabilities via
`mountLocalModelConnection`; unmounting/aborting a capability revokes discovery.
The CLI can also use the original installation owner's protected Codex account.
No recursive account-directory scan, credential copy or native sign-in is performed.

Direct registrations and preferences use the signed-in owner's SQLite row.
Model Account Pool membership uses the team access store and its current revision.
Neither store contains credentials.

The consolidated Remote Access middleware authenticates and decrypts remote
model requests. Team manifest sync and calls to `/models/responses` verify the
destination enrollment, current member access and selected pool references.
The account-folder sync endpoint returns signed credential snapshots sealed to the enrolled recipient. The model picker and credential reader use the recipient’s native projection.
Handlers use the existing encrypted JSON/SSE writer. The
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
