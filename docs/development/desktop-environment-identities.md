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

The signed package embeds the exact descriptor. Early initialization rejects conflicting runtime identity settings and profile overrides, scopes SDK broker cleanup to this environment, and supplies matching API defaults. Account-server selection remains the protected canonical bootstrap; application identity does not grant access or transfer existing credentials.

The existing source-bound Chrome resource producer derives namespaced native-host resources before hashing its exact packaging receipt. The upstream Open Browser Use revision and upstream SHA remain intact; the adapted resource hash and host name reflect the namespaced output. The existing managed-unpacked installer generates or recovers the private identity in this environment's profile, so its extension ID persists without sharing production's store identity. Both scoped hosts admit only that prepared extension. Native socket authentication and popup sender validation remain required. The manifest adds neither externally-connectable websites nor declarative content scripts; broad browser permissions remain browser-control capabilities, not account authorization.

## Qualification and activation

Do not package an existing production renderer as a different environment. Build the full normal `build:app` input graph from a clean admitted source projection with environment-specific public renderer variables (`VITE_APP_HOST`, `VITE_PUBLIC_DOMAIN`, `VITE_PUBLIC_API_URL`, `VITE_APP_ORIGIN`, and `VITE_APP_SCHEME`), using the existing build resource and signing guards. Then select the environment builder config through the normal Electron packaging wrapper. Inspect the actual compiled renderer/provider callbacks, signed bundle identifier, embedded descriptor, helper identifiers, profile, scheme, and broker before installing. No existing installation is overwritten by this producer.

This source support is not coexistence acceptance. Before declaring Dev/Stage/Prod safe in one Chrome profile, read back all three actual extension IDs, both native-host registrations per environment, exact allowed_origins, wrapper/profile/socket destinations, and perform an authenticated browser-to-own-app operation. Prove another environment cannot receive that operation, and that launching or quitting one app leaves the other brokers running. Preserve normal OS permission prompts.

The existing Host MAS producer remains `ai.aglit.desktop.store`, including current Dev-labeled installations. It needs separately registered bundle identities and matching provisioning/signing qualification before MAS environment coexistence can be claimed. This change does not fork that producer or migrate TCC, accounts, Chrome registrations, or existing apps.

## ENV-DESKTOP-20261106 resumed acceptance

Owner chat: `01a1b3fa-3c64-7580-af83-a7ef67a80ba0`; parent:
`01a1b2aa-d29b-7302-a1ba-cf241df617a1`. The implementation inherited from
master `bffc6c517` is not runtime-qualified.

The first corrective checkpoint routes Electron setup, WebAuthn identity
inspection, API readiness and browser connections through the packaged
environment's native helper. Scoped browser setup requires the corresponding
built package and uses the existing per-profile managed RSA identity. It cannot
fall back to the production helper or advertise the production Store ID after
an inspection failure. The source API entry initializes the same environment
contract; Staging remains package-only. Ordinary production broker cleanup
preserves the Dev broker, and source Dev cleanup stays in its own namespace.
The opt-in producer explicitly sets helper bundle ID and matching raw
CFBundleName, retaining the normal Developer ID signing hook.

Initial checks on original Agle (physical UUID
`5945F500-1E21-577A-B356-AC3C6654A236`, user `allen`): targeted syntax
compilation of seven changed TypeScript inputs, syntax checks of the two
changed CommonJS inputs, whitespace inspection, and actual Staging builder
configuration evaluation passed. The builder resolves
`ai.aglit.desktop.staging`, `ai.aglit.desktop.staging.helper`,
`Aglit (Staging)` and `aglit-ai-staging`. The original Keychain lists the
company Developer ID identity. Through a task-owned one-shot job in original
Agle's GUI session, actual copied Electron Mach-O inputs were timestamp-signed
as both Dev and Staging with company Developer ID
`037D572D42C4C78722434CC7D3932889AAE140B0`, Team `8DVJD3J343`;
`codesign --verify --strict` passed for both. SSH initially returned
`errSecInternalComponent`; GUI-session signing succeeded without key export,
ACL changes or new provisioning. The exact one-shot job was booted out after
completion. This verifies signing access and these non-MAS identifiers only,
not complete application, helper or browser acceptance.

Draft feature PR: [#3420](https://github.com/Aglit-AI/monorepo/pull/3420).
First corrective mapping: `dev 4f4ed0be0` -> scoped review `705357d8a`.
The isolated-subset build input is that review revision, in fixed build-only
projection `~/.aglit-ai/pipelines/desktop-environments/source`. Existing
dependency trees were clonefile-reused only after exact lockfile comparison.
The source manifest is
`3a493823070bf06701c45ca543793ee76b2f504edb326fc5b4cb80107b2377ba`.
Full Staging `build:app` is in progress with explicit public renderer origins;
no snapshot is an authoring checkout and no app/profile has been activated.

Still required: same-source complete renderer/API/native package; actual
Developer ID signing and installed bundle/helper inspection; simultaneous
Prod/Dev/Stage Chrome registrations and authenticated routing; wrong-environment
rejection; profile persistence and restart without disturbing another broker.
No existing production app, account, permissions, Chrome registration or profile
was migrated in this checkpoint. Combined-dev and isolated-subset runtime proof
remain pending.
