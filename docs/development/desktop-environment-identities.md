# Desktop environment identities

The opt-in `packages/desktop-app/electron-builder.environment.config.cjs` selects an explicit `AGLIT_DESKTOP_ENVIRONMENT=dev` or `staging`. It does not alter the ordinary Desktop or Mac App Store producers. Production keeps its existing identifiers and registrations.

| Identity | Dev | Staging |
| --- | --- | --- |
| Bundle | ai.aglit.desktop.dev | ai.aglit.desktop.staging |
| Profile | Aglit AI (Dev) | Aglit AI (Staging) |
| Scheme | aglit-ai-dev | aglit-ai-staging |
| API | https://dev.aglit.ai/api | https://staging.aglit.ai/api |
| WebAuthn native host | com.aglit.desktop_webauthn.dev | com.aglit.desktop_webauthn.staging |
| Browser native host | ai.aglit.browser_use.dev | ai.aglit.browser_use.staging |
| Local API port | 59417 | 59517 |
| Remote access / chat / webhook / bridge | 59418–59421 | 59518–59521 |

Runtime browser inspection and connections load the same native helper as the packaged installer. A scoped package rejects the production helper, and scoped browser setup always uses its per-profile managed key. The source API entry is not a Staging package.

The signed package embeds the exact descriptor. Early initialization rejects conflicting runtime identity settings and profile overrides, scopes SDK broker cleanup to this environment, and supplies matching API defaults. Account-server selection remains the protected canonical bootstrap; application identity does not grant access or transfer existing credentials.

The existing source-bound Chrome resource producer derives namespaced native-host resources before hashing its exact packaging receipt. The upstream Open Browser Use revision and upstream SHA remain intact; the adapted resource hash and host name reflect the namespaced output. The existing managed-unpacked installer generates or recovers the private identity in this environment's profile, so its extension ID persists without sharing production's store identity. Both scoped hosts admit only that prepared extension. Native socket authentication and popup sender validation remain required. The manifest adds neither externally-connectable websites nor declarative content scripts; broad browser permissions remain browser-control capabilities, not account authorization.

## Qualification and activation

Do not package an existing production renderer as a different environment. Build the full normal `build:app` input graph from a clean admitted source projection with `AGLIT_DESKTOP_ENVIRONMENT` selecting the same descriptor for Vite, Electron and packaging. Vite derives the loopback API ports and environment-specific public renderer variables (`VITE_APP_HOST`, `VITE_PUBLIC_DOMAIN`, `VITE_PUBLIC_API_BASE_URL`, `VITE_APP_ORIGIN`, and `VITE_APP_SCHEME`), using the existing build resource and signing guards. Then select the environment builder config through the normal Electron packaging wrapper. Internal Developer ID qualification sets `APPLE_SKIP_NOTARIZE=1`; the existing afterSign hook still seals native signing provenance before that supported skip, and no Apple submission is part of local environment qualification. Inspect the actual compiled renderer/provider callbacks, signed bundle identifier, embedded descriptor, helper identifiers, profile, scheme, and broker before installing. No existing installation is overwritten by this producer.

This source support is not coexistence acceptance. Before declaring Dev/Stage/Prod safe in one Chrome profile, read back all three actual extension IDs, both native-host registrations per environment, exact allowed_origins, wrapper/profile/socket destinations, and perform an authenticated browser-to-own-app operation. Prove another environment cannot receive that operation, and that launching or quitting one app leaves the other brokers running. Preserve normal OS permission prompts.

The existing Host MAS producer remains `ai.aglit.desktop.store`, including current Dev-labeled installations. It needs separately registered bundle identities and matching provisioning/signing qualification before MAS environment coexistence can be claimed. This change does not fork that producer or migrate TCC, accounts, Chrome registrations, or existing apps.

## Retaining an original source profile

The default profile names above keep new environments separate. To adopt an
existing enrolled source installation, pass the same absolute directory through
`AGLIT_USER_DATA_PATH` and `AGLIT_ELECTRON_USER_DATA_PATH`. A directory with a
different basename is admitted only when the existing canonical private
`Aglit Computer Use/native-devices/<sha256(account-origin)>.json` record binds
that exact real path to this environment's account origin. The package reads
this record before initializing state; it never copies, creates or rewrites the
enrollment. If no matching original record exists, use the normal environment
profile and initializer rather than moving an account or identity.

Internal environment packages do not initialize the production auto-updater. A separately qualified environment feed is required before enabling automatic updates.

Both overrides normally agree. An admitted native supervisor generation may keep its Chromium profile beneath the same environment storage root and use private generation ports behind that environment's stable listeners. Cross-environment profile overrides remain rejected. Remove source-launcher variables and development
`NODE_ENV` when launching a scoped package; it must run its bundled inputs.
Profile admission selects storage only; account/device authentication and OS
permissions retain their normal checks.

The opt-in producer currently qualifies the Desktop runtime, independently of the Store Host producer. Its `--computer-use` startup is rejected until the canonical CLI admits a separate environment installation. Storage-path admission does not migrate an installation receipt or turn a source development installation into an installed package.

The native bootstrap loads the compiled environment initializer before starting the runtime supervisor. The supervisor and each generation share the signed descriptor; profile isolation therefore applies before any storage selection, including early startup failures.

A fresh validated scoped package creates its persistent local employee assignment with current defaults and the canonical per-account-origin native computer identity. This grants no account session, remote enrollment or device authorization. Once an origin has an original enrolled profile, another directory is rejected before state initialization; launch with that original profile only after its existing runtime has drained. Account sign-in and remote enablement retain their normal protected bootstrap and approval flow.

Scoped Desktop account login also pins the environment's registered public Google
Login and Tools Web client IDs through the shared environment helper, before the
supervisor starts. The renderer uses the same Login client. Conflicting ambient
client IDs fail closed; production defaults are unchanged. No OAuth client secret
is embedded in the descriptor or package. Code exchange remains on the selected
account server through the existing protected callback/state flow. Verify the
actual provider page and completed callback; correct registration alone does not
prove that a native package selected that client.
