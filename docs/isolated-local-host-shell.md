# Isolated physical Mac setup shell

AGLI-2564 adds a separate, held Electron entry. It is never imported by the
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
Only GET with no query or body is accepted. Activation routes are not mounted.

The dedicated profile must be an owner-only canonical directory named
`aglit-local-host-shell-*` directly under the canonical OS temporary directory.
FileStorageManager's actual root, AGLIT_USER_DATA_PATH and the protected private
SDK configuration must bind to that profile. Managed/guest identity and
generation flags deny startup. Remote access and tunnel flags must explicitly
be zero. No production profile, credentials or device identity may be copied.

## Native entry and shipped renderer

`electron/local-host-shell-main.ts` is an independent fresh-process entry,
requiring `--aglit-isolated-local-host-shell` and an explicit absolute
AGLIT_ISOLATED_HOST_RENDERER_DIRECTORY containing a built `index.html` from
the shipped main.tsx -> App graph. It creates no private/fixture React renderer.

The CLI creates a fresh 0700 temporary profile and a fresh 0600 SDK credential;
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

The window starts hidden and is never activated automatically. Its caller owns
the returned window, loopback origin and disposal closure, and must use a
supported canonical audited target to view/control it. Disposal closes the
window/server and removes the owned IPC/header hooks. This is distinct from
using shell-driven UI input or changing a managed supervisor.

The setup page strictly reads the generated metadata contract through the
existing native API transport, binds it to its already-authenticated owner
email and rejects extra fields or any enabled capability. Valid native hardware
replaces “This computer”; all setup/On Device readiness remains disabled.

## Validation and remaining gates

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
