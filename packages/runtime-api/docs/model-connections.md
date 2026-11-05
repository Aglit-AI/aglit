# User model connections

Codex is the harness. A model connection supplies an authorized catalog and a
Responses transport, either from a local native account or a registered Aglit
runtime. Provider labels never select a separate CLI agent loop.

## CLI

Use the existing Aglit provider setup to connect a model. On the computer that
will make that model available to its other devices:

```sh
aglit init
aglit models list
aglit models publish --connection local:codex --model MODEL_ID
```

The publication result includes its existing `device_id`, display name and
`identity_fingerprint`. Publication requires existing Anywhere Access and is off by
default for each model. Publishing one model does not share other models or
accounts on that computer. It does not create a tunnel, new identity, provider login or access grant.
Only the authenticated device owner may use the endpoint. A shared device viewer
cannot spend the owner's model quota.

On a consuming Computer Use installation:

```sh
aglit models register --device DEVICE_ID --fingerprint SHA256 --name "My model computer"
aglit models list
aglit init
```

Registration verifies device access, the original device identity proof, the
existing E2E owner channel and serving opt-in before persisting routing metadata.
Copy the fingerprint from the serving device or another already verified trust
channel; never trust a fingerprint learned only from the unverified relay.
Existing Remote Access two-factor protection remains in force. Interactive
registration accepts the existing challenge's code; unattended registration can
supply `--challenge ID --code CODE`. Neither code nor provider credentials are
stored in connection records. Mandatory Anywhere Access code verification controls
this challenge. The hosting device uses its normal security-code dialog; CLI
registration shows a console link and asks for that code. Authorization or worker
identity failures are reported as failures, never as code challenges.

The shared selection policy is:

- No available connection: provider setup is required.
- One available connection and no saved preference: use it without prompting.
- More than one available connection and no saved preference: ask once.
- A saved preference: retain it. Offline, revoked or model-incompatible preferred
  connections fail explicitly rather than selecting another billing account.

```sh
aglit models choose
aglit models prefer CONNECTION_ID
aglit models prefer auto
aglit models remove remote:DEVICE_ID
aglit models unpublish --connection local:codex --model MODEL_ID
aglit models unserve
```

Unattended `choose`/`init` reports ambiguity without hanging for input. `prefer
auto` explicitly clears the preference. Removing a preferred registration clears
its preference in the same transaction. Existing streams are bound to their
original connection; new selections apply to later dispatches. Sign-out cancels
owned requests, and serving opt-out is rechecked during remote streams.

## Runtime ownership

`provider/model-connections` owns the portable selection policy. The Node
`providers/model-connection-service` owns discovery, registration, preference,
per-model publication and dispatch. Native platforms inject protected account capabilities via
`mountLocalModelConnection`; unmounting/aborting a capability revokes discovery.
The CLI can also use the original installation owner's protected Codex account.
No account-directory scan, credential copy or native sign-in is performed.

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
unknown-input denial, serving opt-out and the two-factor handoff. Earlier actual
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
serves opted-in models through its existing Remote Access routes and encryption;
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
