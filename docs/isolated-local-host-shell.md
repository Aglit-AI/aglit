# Isolated physical Mac setup shell

## Installed customer host session

The production customer entry now mounts `electron/customer-host-session.ts`
from the existing `electron/main.ts` service composition. It uses the installed
private `Aglit Customer Host` profile, canonical chat/task storage, and a separate sandboxed setup window;
it does not import or launch the development shell described below. Packaged
unmanaged macOS is required; managed, guest and unpackaged entries do not mount
the ingress. The signed app's `ai.aglit.customer-host` bundle identity selects
this dedicated OS profile before shared storage initializes. Inherited runtime
profile/SDK/device overrides, symlinks and nonprivate directories deny startup;
the customer app never opens the existing managed or regular Aglit profile.
SDK config readers and writers share the private profile's `ipc/sdk-ipc.json`;
the IPC directory and both config overrides are pinned before SDK startup and
checked again during live host authorization.
Native-only composition loads lazily, preserving pure Node and managed entries.
A bounded native hardware probe rejects VirtualMac before any
confirmation or window allocation.

`POST /local-host-session` is declared in the Runtime API OpenAPI schema with
both `localSdk` and `oauth` security. Loopback transport, the exact persisted
OAuth login and its active account index are required; signed worker email,
IDs, roles or caller approval flags cannot grant authority. Closed request
unions accept `approve` with routing agent/session IDs, or `execute` with an
opaque lease and the existing closed native target operation. The task linked
by the canonical conversation must be active and requested by the OAuth owner.
Canonical terminal state and in-memory user cancellation both deny access.

Approval requires an individual native Allow/Deny confirmation. It reviews the
owner, task, session, installed `app.asar` SHA-256 and fixed setup-scope digest,
and writes a canonical chat audit before issuing a nonrenewing five-minute
lease. A delayed confirmation cannot extend the expiry; Stop while confirmation
is pending prevents issuance even if the session later resumes. The real archive
bytes are read through Electron's `original-fs`; changed archive identity/stat
requires restart and a fresh approval. Build attestations never grant authority.

The lease mounts real open, capture, exact-webContents click and close callbacks
through `LocalHostShellTargetReceiver`. Each operation checks the original owner
before and after native work. Foreign caller failures deny that caller and preserve
the owner's target. The window stays hidden, rejects foreign navigation/new windows,
and uses the shipped `/setup/local-employee` route. Network access permits only
fixed local static asset paths and never injects OAuth or SDK credentials. Its
minimal preload permits only owner-checked main-frame metadata and `/oauth/user`
reads through IPC. No arbitrary API, launcher, profile, OS window or focus input
is accepted. Setup capabilities remain held; this lease does not opt into a guest,
inference, protected account enrollment or Anywhere Access.

Canonical terminal persistence synchronously invalidates leases before writing
Stop/completed/cancelled state. Cleanup does not delay persistence. Clearing
terminal state cannot resurrect a lease. Idle leases recheck the account and
canonical session each second, so sign-out/account changes revoke without another
tool call; in-flight operations immediately suppress revoked pixels/results.
Accepted app quit removes the IPC/terminal callbacks and closes owned targets.

The trusted signer integration boundary is `CustomerHostSessionService`, registered
in the installed main container under that name. `resolveScope(principal, leaseId)`
returns only the original live `HostControllerSessionScope`; the principal contains
the persisted owner ID/email and OAuth session ID. Protected inference/account
grant resolution remains AGLI-2565's separate boundary and must not infer inference
authority from a setup-window approval.

Packaging must regenerate Runtime API types, include
`customer-host-session-preload.js` from `build-electron-main.js`, and use the normal
production main bundle. AGLE-2737 owns the `ai.aglit.customer-host` signed app,
frozen source/version attestation, checksums and web download publication. The
development bootstrap below is not the customer installer. Focused fixtures prove
the mounted route/callback code with simulated native I/O; real customer physical
hardware, rendered app and guest activation proof remain separate acceptance work.

The development shell uses a separate, held Electron entry. It is never imported by the
managed `electron/main.ts` and starts no supervisor, guest, inference service,
provider login, enrollment, tunnel, device registration or publishing process.

## Contract and authorization

The OpenAPI `GET /local-host-shell/metadata` contract projects native physical
hardware, the live OAuth owner's ID/email and five capabilities fixed to false.
Its native Mac reader executes bounded `sysctl -n hw.model`; recognized physical
Mac models are accepted, while VirtualMac and unknown models are denied.
Windows is reserved in the shared schema but native Windows provenance is not
implemented by this Mac-owned slice; Windows startup therefore fails closed.

The isolated server composes the existing local SDK and OAuth middleware ahead
of both renderer HTML/assets and metadata. It requires a live matching local
OAuth session, including finite token and session expirations; a signed worker
email alone is insufficient. Refresh is disabled for this temporary shell.
Health exposes only `{status:"ok"}`. Unknown routes have no SPA/API fallback.
Read-only routes accept only GET with no query or body. The narrowly scoped
target receiver accepts authenticated POST as described below. Activation routes
are not mounted.

The dedicated profile must be an owner-only canonical directory named
`aglit-local-host-shell-*` directly under the canonical OS temporary directory.
FileStorageManager's actual root, AGLIT_USER_DATA_PATH and the protected private
SDK configuration must bind to that profile. Managed/guest identity and
generation flags deny startup. Managed/guest flags accept only absence, an empty
value, or the exact value `0`; other inherited values (including `true`, `false`
and `00`) deny before profile creation, storage access or owner sign-in. The native
coordinator, packaged bootstrap and direct server composition apply the same rule.
The receiver rechecks this boundary inside its serialized authorization callback
before every target operation, so inherited managed or publishing authority that
appears after listener startup denies native open/input effects. Remote access and tunnel
flags must explicitly be zero. No production profile, credentials or device
identity may be copied.

## Native entry and shipped renderer

`electron/local-host-shell-main.ts` is an independent fresh-process entry,
requiring `--aglit-isolated-local-host-shell` and an explicit absolute
AGLIT_ISOLATED_HOST_RENDERER_DIRECTORY containing a built `index.html` from
the shipped main.tsx -> App graph. It creates no private/fixture React renderer.

The CLI checks the explicit isolated argument and fresh Electron state, then
reads native physical provenance before allocating any profile or SDK identity.
VirtualMac, unknown hardware and failed native probes therefore deny before
filesystem creation. Environment/storage isolation is rechecked after the
asynchronous native probe, so inherited authority cannot appear during the probe
and reach profile creation. Direct native launch also checks physical provenance
before setting Electron userData or initializing storage. Sign-in and receiver
composition retain their independent physical checks; no caller-provided hardware
or cached fixture replaces native evidence.
Profile preflight imports only native hardware and Node primitives. Shared
storage, OAuth and server composition are loaded after the isolated profile is
established, preventing their PathManager initialization from selecting an
installed runtime root during native-entry import.

After that preflight, the CLI creates a fresh 0700 temporary profile and a fresh 0600 SDK credential;
inherited storage/SDK paths and managed identities are rejected. It requires
NODE_ENV=development, explicit development GOOGLE_LOGIN_CLIENT_ID and
AGLIT_PUBLIC_API_URL matching the authoritative local API/app origins. Missing
configuration or a production gateway is denied; there is no implicit fallback. Fresh
sign-in uses the authoritative configured desktop development callback origin,
denies the 491xx–493xx managed port range and exclusively binds its callback
port. An occupied port fails without changing the existing service. The Google
client must separately have that exact callback registered; this code does not
widen provider or Aglit public API allowlists.

The canonical controlling task opens the emitted consent URL in an owned
background browser target. Cryptographic state lives only in the fresh process,
expires in five minutes and is consumed before the code exchange through the
configured Aglit public API. Invalid/duplicate/unknown callback input is rejected;
no owner is accepted from the browser. The verified owner is saved through the
existing consolidated OAuth storage only in the private profile, without refresh
tokens. The callback response contains no owner metadata or credentials. This
coordinator starts no managed runtime and never opens/focuses a browser itself.

Startup then resolves exactly one live OAuth owner from the isolated profile.
Missing authentication denies before the setup listener or BrowserWindow is created.
The HTTP listener uses an OS-selected port on 127.0.0.1. A real sandboxed,
context-isolated Electron preload carries read-only API requests over native
IPC; no credentials or invented owner are injected into the renderer.

Main-process IPC validates exact webContents, main frame and setup entry URL,
and accepts only the generated metadata route or the shipped /oauth/user
request. The latter projects the same backend-authenticated owner to useAuth.
Unknown fields, subframes, navigation and mutation requests are denied.
Main-process request headers are resolved from live isolated storage for each
request and attached only to the exact owned loopback origin. There is no
cookie/token export to the renderer or arbitrary-origin proxy.

The listener starts without a window. `POST /local-host-shell/target` accepts
only `{action:"open"}` or `{action:"view"|"close",target_id:<opaque UUID>}`.
It also accepts `{action:"click",target_id:<opaque UUID>,x:<integer>,y:<integer>}`
with coordinates 0–8191 that must fit the exact window's current content size.
The generated OpenAPI contract requires both SDK and OAuth authorization. The
actual consolidated middleware runs before JSON parsing; the live owner is
rechecked from storage inside the serialized operation queue. Unknown fields,
owner changes, expired/revoked sessions, foreign targets and disposed receivers
deny before target effects. Duplicate concurrent opens reuse one owner-bound
native target. No URL, path, environment, launcher, OS window ID or focus option
is caller-controlled.

The receiver also validates its closed request contract for direct native callers.
It rechecks the live owner after asynchronous native creation, capture and input,
before returning any pixels or success result. Authorization loss detaches the
owned opaque target before native cleanup, so cleanup failure cannot restore the
capability. A different owner's request cannot revoke the existing owner's target.
A fresh authorized open receives a new target ID after revocation. These checks
do not issue task-scoped host approval or publish a canonical session resource.

Open creates the exact hidden sandboxed shipped setup window. View captures PNG
from that window's webContents after checking its live owner and exact setup URL.
View repeats those checks after capture before exporting pixels. Click checks
the same live owner and exact URL before dispatching a left mouse down/up pair
directly to the owned webContents. It never shows/focuses the window or uses OS
input. `input_dispatched:true` reports dispatch only, not a verified UI outcome;
a subsequent inspected capture is required for visible acceptance.
Close disposes only that target and its IPC/header hooks; the process-level
disposal also closes the listener and storage. The CLI emits its OS-selected
loopback receiver origin without credentials. This receiver is a code-owned
native binding, not physical-host installation or canonical tool registration.
The canonical audited transport must still obtain the fresh private SDK/OAuth
authority on the physical host through an approved bootstrap; routing IDs,
guest-local tools and the emitted origin alone grant no access. No shell-driven
UI input or supervisor change substitutes for that missing transport.

The setup page strictly reads the generated metadata contract through the
existing native API transport, binds it to its already-authenticated owner
email and rejects extra fields or any enabled capability. Valid native hardware
replaces “This computer”; all setup/On Device readiness remains disabled.

## Validation and remaining gates

### Missing audited physical-host bootstrap boundary

The next adapter must be a canonical, authenticated host operation; it is not
an extension of shell execution. The current managed-Mac runbook bootstraps
Tart guests and its rollout launcher installs the guest app. Neither operation
launches this temporary independent physical-host entry. The current employee
roster exposes the guest runtime device and phones, without a separate physical
host session/control owner. The callable `p1_desktop.open` contract accepts only
appId/appName; it cannot bind a physical host, compiled entry, fresh profile or
receiver. An app name or SSH-reachable hostname must not confer that authority.

The existing host-resident API is scoped by
`packages/types/schema/host-ios-bridge.openapi.yaml`: its generated operation is
`GET /device-video` for an exact registered iPhone. That service's bridge bearer
and host-only network exception authorize the phone transport; they do not
authorize installation, process launch or task-session registration for this
shell. The managed rollout's `run_host_shell` in
`scripts/deploy/deploy-remote-mac-app.sh` is SSH deployment orchestration, not
a callable audited host controller.

A separate host-controller candidate now implements that boundary in source.
`packages/types/schema/local-host-controller.openapi.json` defines its closed
operation, signed grant claims and private installation schema. The scoped
generator emits identical contract types for shared types and the standalone
controller, without changing root barrels or managed startup. The controller
remains uninstalled and unregistered in this guest's canonical tools.

The host task owns controller/launcher implementation; the existing integration
owner owns integration and separately authorized installation. A host owner must
provision the reviewed issuer public key, approved build/config fingerprints and
private nonce directory in a canonical owner-only 0600 installation file. No
issuer is generated from routing IDs, managed identity, phone credentials or
owner OAuth. The bootstrap issuer's provisioning and grant-issuance integration
remain explicit gates; no live issuer or physical target is claimed.

The isolated builder now compiles `local-host-controller-installation.ts` as
`controller/local-host-controller.js`, alongside `native/local-host-shell-main.js`,
the adjacent preload and worker assets. Packaging stages the shipped renderer at
`renderer/index.html` and the storage dependency closure at root `node_modules`,
reachable from the native directory. Its controller staging manifest is written
outside the hashed root and records the exact relative entries, full artifact
fingerprint, configuration hash and canonical pinned Electron executable. It uses
the compiled launcher's fingerprint implementation, so staging and runtime share
one integrity definition. Missing files, changed layout and symlinks deny staging.
Approval, installation, launch and physical proof remain false. The compiled
controller export needs a separately provisioned installation file and canonical
task transport; it never starts itself during import or packaging. Keep the nonce
ledger outside the approved root. A successful build alone cannot satisfy target
registration, shipped UI rendering or physical acceptance.

### Controller candidate and principal

The single private operation is authenticated
`POST /isolated-host-controller/operations`. Every request requires a fresh
Ed25519 grant signed by the installation's pinned issuer. The signed claims bind
host installation, task/session, expected fresh OAuth owner, reviewed build,
public development configuration and exact canonical request hash. Lifetimes
are bounded to five minutes. Unknown fields, malformed signatures, wrong host,
artifact/config/request mismatch and invalid clocks deny before nonce writes or
launcher effects. A protected exclusive-create nonce ledger denies replay
across controller restarts. Only the consolidated controller middleware can
produce the private authorization object consumed by the serialized controller.

`start` performs actual native physical provenance checks and starts one fixed
Electron child from the approved artifact. The launcher fingerprints every
staged byte plus the configured Electron binary, denies symlinks, bounds artifact
reads, and supplies only explicit development environment values. It passes
`--aglit-isolated-local-host-shell --aglit-host-controller-child` with a private
OS IPC channel; no shell, SSH, focus command, arbitrary executable or inherited
SDK/profile/managed identity is accepted. The Mac entry selects accessory
activation policy and still creates the shipped setup window hidden.

Start returns an opaque bootstrap ID and the Google consent URL only. The
native child retains fresh SDK/OAuth credentials, completes the existing sign-in
coordinator and returns native metadata privately. `register` requires another
signed request and exact bootstrap/session/owner binding, verifies physical
metadata and all capabilities false, then opens the held native target. A new
public opaque target ID maps privately to the native receiver UUID. `view`,
`click` and `close` accept only this session's public target; captures and input
flow over the private child channel with live native owner rechecks. Session
expiry or close disposes only that child. Parent disconnect also terminates the
pending/ready child. No SDK credential, OAuth token, process PID or OS window ID
appears in the operation result.

```mermaid
sequenceDiagram
  participant Task as Authenticated task transport
  participant Controller as Approved physical host controller
  participant Child as Independent native Electron child
  participant Browser as Owned background Google tab
  Task->>Controller: Signed single-use start grant + closed request
  Controller->>Controller: Verify issuer, scope, fingerprints, nonce
  Controller->>Child: Fixed artifact + isolated flags + private IPC
  Child-->>Task: Consent URL through controller
  Task->>Browser: Existing canonical background OAuth flow
  Browser->>Child: Exact registered callback
  Child-->>Controller: Fresh owner + native physical metadata privately
  Task->>Controller: Signed register grant + opaque bootstrap ID
  Controller->>Child: Open held shipped setup target
  Controller-->>Task: New opaque session target ID
  Task->>Controller: Signed view/click request
  Controller->>Child: Private target operation with live owner check
  Child-->>Task: PNG or dispatch result through controller
  Task->>Controller: Signed close, or bootstrap lease expires
  Controller->>Child: Dispose only owned native process
```

The candidate does not install itself or register a canonical guest-to-host tool
transport. Issuer custody and session composition are now explicit source exports,
disabled without installed host adapters. OAuth MFA/gateway/callback and physical
App/PID proof remain separate gates.

### Issuer custody and canonical session composition

The OpenAPI source defines closed public issuer metadata, backend session scope,
and opaque registration results. No provisioning or session-approval HTTP route
is mounted. `createOSProtectedHostControllerIssuer` requires unmanaged macOS
Electron `safeStorage` with encryption available. Provisioning additionally checks
native physical hardware and a preprovisioned canonical owner-only directory,
then exclusively writes an encrypted Ed25519 key with mode 0600. Existing files
are never overwritten; symlinks and permissive custody are denied. Only public
key/fingerprint metadata leaves provisioning. Generating a candidate key confers
no authority: independent installation approval must pin the same public key.
The issuer signs an exact closed request only against that pin and a finite
backend-approved scope; grants remain private to backend composition.

`HostControllerSessionBridge` requires both `HostSessionAuthorizer` and
`HostSessionResourceRegistry`. Missing adapters deny before signing, controller
lookup, or launch. The authorizer receives opaque backend invocation context,
not request-supplied IDs or roles, and must resolve a live authenticated owner,
task/session and explicit reviewed physical-host installation approval. Each
operation checks the original owner's opaque context separately from the caller.
An unauthenticated, failed or foreign caller cannot revoke the owner's bootstrap
or registered target. Owner authorization loss still revokes before signing and
after native work or registration. Explicit disposal during asynchronous
authorization prevents launch; disposal during native work suppresses its result.
The first binding cannot change owner, session, host,
build, config, or extend its lease. Canonical registration happens only after
the controller validates the real native owner and returns its opaque target.
Registered callbacks accept only view/click/close for that target and reauthorize
again. Lease expiry or explicit backend revocation unregisters the owned resource
and disposes only this controller's child. Session termination must call
`dispose`; the canonical registry must enforce its bound session before invoking
callbacks. Registration failure releases the owned child. This adapter never
constructs a resource URL or publishes a substitute registry.

`IsolatedHostSessionCallbackRegistry` implements a private backend callback table
using the generated request, registration and session-scope contracts. Registration
requires the live trusted resolver, original opaque invocation context and owned
cleanup hook. Every dispatch checks original approval and caller separately before
native effects and before exporting results. Foreign owner/session/task/host/build
requests cannot dispatch or revoke another owner's target. Expiry, original
approval revocation and owner shutdown remove callbacks and clean up once.
Unknown inputs and unbound targets deny before resolver or callback execution.
The bridge supplies its disposal hook. This unmounted table emits no resource URL;
installed canonical publication and authenticated approval ingress remain open.

The existing `InvocationStreamRegistry` tracks browser stream stop handles only;
Electron `ToolRegistry` has no authenticated physical-host principal resolver or
session resource publication API. `session-resource-links.ts` attaches links only
after actual canonical publication, so it cannot be used to create a host target.
The canonical publication components are
`services/live-stream/live-stream-controller-service.ts` (`publishEvent`,
`persistSnapshot`) and `stream-state-repository.ts`; they persist app/stream
metadata, rather than authenticate a privileged host controller or register its
opaque input handler. `services/tool/tools-provider-service.ts` adds resource
links only after that publication. Live composition still needs the canonical
tool/session runtime owner to supply
the authorizer, session-bound resource registry and revocation hook on the physical
host. These are explicit missing adapters, not a Google MFA dependency. The
installation entry exports the custody/bridge classes for reviewed composition
but starts none of them implicitly. Fixture crypto and callback tests are
supporting source evidence, not OS custody, installation or physical UI proof.

#### Canonical authority trace and integration owner

`middleware/local-sdk-http-authorization.ts` and
`services/sdk/local-sdk-authorization.ts` validate the process-local SDK credential
and mark the request object in a WeakSet. They do not issue a task/session-scoped
physical-host approval. `ToolExecutionContext` carries IDs, delegation metadata
and an optional public API token; it is not itself an authenticated host principal.
`TaskService.getTaskForExecution` resolves durable task definitions and may migrate
or provision bundled runtime state; it is not an authorization API and must not be
used as a host-grant issuer. The existing employee file-transfer authorization
checks team assignments and exact durable runs for file delivery; that authority
does not permit process installation, host launch or input registration.

The real isolated receiver combines SDK authorization, live OAuth storage and
native owner checks for its own local target. Runtime `/user/settings/local-guest`
is explicitly an OAuth-authenticated setup draft: its PUT response says no access
grants are created. Neither that draft nor the current public API contract exposes
an approved physical-host bootstrap principal. The canonical desktop OpenAPI
`desktop/open.yaml` accepts only action/appId/appName and rejects additional fields.
It cannot receive a controller target UUID, host selector or process launch binding.

The exact remaining integration is a canonical authenticated ingress that produces
`HostSessionAuthorizer` after explicit installation approval, plus registration of
`HostSessionResourceRegistry` callbacks into the installed session resource/input
runtime with session-end revocation. No such privileged host ingress or callback
registration API was found in the inspected canonical boundaries. Connecting
stream metadata persistence directly would not supply that missing authority.
This host task owns implementing the approval and callback adapters; Agle's
consolidated-release task coordinates any overlapping canonical tool/session files
and reviewed integration. Mike owns the scoped approval/provenance decision.
The inspected ordinary approval ingress is `routers/remote-access-router.ts`
(`handleToolApproval`), calling `EmployeeManagementService.approvePendingTool`.
Current `PausedToolService` already persists `ApprovalDecisionActor` for
authenticated manager decisions, including original requester and delegated
task/device/session provenance. The consolidated remote middleware also mints
`authorizedApprovalOversight` after human authentication, canonical session and
registered-device admission; `chats-router.ts` rechecks the requester and task/chat
hold and uses native biometric confirmation for an individual approval. These
existing capabilities must be reused rather than duplicated. They do not bind
a reviewed physical-host installation, build/config fingerprints, protected
issuer or finite revocable host-use lease. Generic `approvedExecution`, a manager
decision actor or a setup draft cannot substitute for that explicit host scope.
This is an implementation boundary, not a request for generic manager approval.
Reviewed integration must supply the missing
canonical ingress rather than trust request IDs, copy managed SDK identity or
repurpose an employee file-transfer/phone/browser credential. Installation and
physical proof remain held independently of Google MFA.

The focused contract check composes the real issuer authority, controller and
`LocalHostShellTargetReceiver`; it verifies opaque/native ID separation, unknown
OS-window input denial, view/click/close dispatch and owned cleanup. Native
hardware, encryption and canonical principal/publication adapters remain explicit
fixtures; this test does not claim a live registered physical-host resource.

The bridge releases a previously bound child and registration immediately when
the original owner's live resolver denies or fails before dispatch. Caller
authorization remains separate so a foreign request cannot cause this cleanup.
A shortened owner lease takes effect before signing and cannot be renewed by a
later resolver snapshot. It also reauthorizes after
asynchronous resource registration, preventing approval revoked during publication
from returning a target. Cleanup is idempotent. These focused fixture checks do
not establish installed principal, native UI or supervisor continuity proof.

The smallest transport integration has these fixed boundaries:

1. Authenticate the existing task/session principal against an approved physical
   host bootstrap owner before installation, process start or target registration.
   Reject unknown input. Select the reviewed native build and shipped renderer
   server-side; do not accept caller commands, URLs, paths, environment or OS IDs.
2. Start a separate nonproduction native process with the required isolated
   argument, approved development OAuth callback/gateway configuration, fresh
   private profile and all five capabilities held. Do not call the Tart supervisor,
   use a managed profile, or enable guest/inference/publishing.
3. Keep the fresh SDK credential and OAuth tokens in host-side custody. Export
   only the consent URL to the task's owned canonical background browser target.
   Before registering a setup target, complete real owner sign-in and read the
   authenticated native metadata, rejecting virtual hardware or owner mismatch.
4. Bind the authenticated session transport privately to the receiver origin and
   its SDK/OAuth authority. Dispatch only the generated target contract below;
   retain the opaque target ID in that session. Never convert it to a desktop
   window ID or treat an emitted origin as a bearer capability.
5. Save receiver PNG bytes as a session-owned capture with the audited producer
   and inspect it. Record supervisor PID/health before and after actual background
   interaction. Close only the owned target/process on completion or revocation.

The receiver supplies step 4's local target effects. The new controller candidate
supplies the closed start/register operation and approved child launcher in source,
but no live host installation, approved issuer pinning or canonical task transport
has been bound to it. Those operations still require an authenticated physical-host
execution owner and reviewed runtime integration; the live desktop schema exposes
none of them. No isolated sign-in, physical UI capture or supervisor continuity
is claimed. Controller tests and native compilation are supporting code evidence.

### Isolated native build

`node packages/desktop-app/scripts/package-isolated-local-host-shell.cjs` adds a
separate Mac arm64 ZIP build path. It reads only the two public development
settings from `.env.development`; the closed bootstrap configuration schema
rejects unknown keys, production gateways, credential-bearing URLs and arbitrary
launch/renderer/profile settings before output. There is no production fallback.
The package bootstrap fixes its native main and shipped renderer relative to its
own resources, rejects inherited managed/profile/SDK authority and starts the
same fresh owner coordinator. It adds no managed Electron entry or release hook.

Portable compilation bundles JavaScript dependencies and isolates the unchanged
remote-auth header literal from the full remote-access router. The package stages
the SDK config resolver from the same checkout's authoritative `ipc-client.ts`,
rather than the published obfuscated SDK barrel whose runtime-relative imports
cannot be relocated into a single native bundle. This scoped build mapping avoids
initializing unrelated SDK clients. The portable-artifact test loads the actual
compiled main under Node with only Electron substituted and denies UI/storage
effects on import; it is supporting import evidence, not physical installation.
The package stages
only the SQLite native dependency closure as copies, checks it under installed
Electron in Node mode without UI, and builds the actual shipped renderer through
the existing Vite configuration into an owned output. It reuses electron-builder
and the installed Electron distribution with a distinct development bundle ID,
no rebuild/install hook, signing/notarization or publishing. This ZIP is an
unsigned development candidate; code signing/Gatekeeper and physical installation
remain separate gates. Its manifest records source dirtiness and artifact hashes.

At the initial packaging attempt, `.env.development` contained neither
GOOGLE_LOGIN_CLIENT_ID nor AGLIT_PUBLIC_API_URL, so the builder denied before
creating package output. The existing shipped public Google client has since
been installed through the selected-setting merge and its match verified.
A verified nonproduction exchange gateway and Google's exact callback registration
remain unverified. No usable ZIP, installation, fresh live sign-in or canonical
physical-session registration is claimed. Production credentials are not a
substitute for approved development configuration. The next
physical operation is native installation and background start of the separate
`ai.aglit.isolated-local-host-development` app by an authenticated host owner,
then binding its private receiver to the canonical session transport. The current
guest-local tools cannot perform that host operation.

The selected-settings recovery was attempted through
`scripts/dev/env-manager.js download dev --keys GOOGLE_LOGIN_CLIENT_ID,AGLIT_PUBLIC_API_URL --output NEW_FILE`.
Authenticated access to the development Secret Manager bundle succeeded, but a
presence-only check confirmed that both selected keys are absent there too. No
bundle or setting values were logged or installed. This is a missing development
configuration gate, rather than a failed credential login; retrying the unchanged
download cannot produce a usable package. The configuration owner must provision
the public development client with `http://127.0.0.1:55217/oauth/google/callback`
and an allowed nonproduction gateway, then transfer only those selected settings.

`node packages/desktop-app/scripts/build-isolated-local-host-shell.cjs` compiles
the independent native main, preload and explicit controller installation export. Each invocation creates a unique
`packages/desktop-app/.cache/isolated-local-host-shell-*` directory, copies the
SQLite worker code assets, and records its entry paths and source graph in
`build-manifest.json`. It neither launches Electron nor replaces managed,
release, UI, or API build outputs. Managed main/supervisor imports fail the build.
Nonportable external packages resolve from the same checkout; this is a development artifact,
not a portable application bundle or an installed physical-host launch target.

The normal `build-electron-main.js` entry map does not include these standalone
entries. The isolated builder closes that compilation gap without importing the
entry into managed startup. A supported audited physical-host launcher must still
bind the resulting native entry, the explicit isolated argument, approved
development configuration and a current renderer built from the shipped
main.tsx -> App graph. The existing desktop open contract exposes appId/appName
only and operates on the runtime's local OS; it has no physical-host transport,
entry/argument binding or target registration contract. Guest-local app discovery
cannot supply that missing physical control transport.

The HTTP denial tests use the real OAuth middleware with test storage and
mocked SDK credential/native hardware sources. They prove supporting denial
behavior, not live protected profile custody or physical UI behavior.
The adapter tests check loopback confinement, owner mismatch, unknown fields
and enabled capability rejection.

The fresh sign-in coordinator is implemented and has focused supporting tests;
its live configured Google callback and gateway exchange remain unproved.
Packaging/audited physical target launch must still supply this independent
entry without borrowing a managed profile. The existing complete OAuth router
has broader runtime dependencies and is not started implicitly.
Canonical p1_desktop resolve_app for “Aglit Isolated Host Shell” returned
“No application matched” (execution 3a0170ac-6c44-46be-a00a-1468c154aba7).
Its open schema accepts only appId/appName, with no entry/arguments/environment
or physical-device selector (schema execution 3490d004-5e36-4379-8bd5-c333c762381c).
The session tool runtime resides in the guest; a local discovered target cannot
be presented as physical host proof. No shell-driven UI launch is used to bypass
that missing target contract.
No authenticated physical shell has been provisioned or rendered yet.
Physical VM / On Device / None video, full-resolution images and supervisor
continuity across actual interaction remain acceptance gates, along with the
separately held customer guest/inference/publishing work.
