## @aglit-ai/mobile-app

The mobile client wraps the existing Aglit web experience in a lightweight [React Native](https://reactnative.dev/) container. Right now the app renders the production web UI inside a secure WebView so the home page, authentication, and agent controls stay in sync with the web surface.

### Getting started

```bash
nvm use # aligns with the workspace .nvmrc (Node 20.x)
cd packages/mobile-app
npm install
# First time on the connected physical iPhone: build and install the native dev client
pnpm run ios:device:physical

# Subsequent runs
pnpm run dev
```

### Lean physical-iPhone HMR

For routine React Native/TypeScript iteration on the connected iPhone, run:

```bash
pnpm --dir packages/mobile-app run dev:physical-ios
```

This reuses the installed development client, starts Metro with one worker, creates the host bridge proxy that makes Metro reachable from the iPhone, and leaves Xcode builds off. It never starts an iOS Simulator. Keep the command running for Fast Refresh/HMR. If the host bridge is slow to confirm launch, Metro stays running; open the installed Aglit AI dev client on the phone manually.

Mobile QA uses the attached physical phone. Check its connection and control readiness with `pnpm --filter @aglit-ai/desktop-app run iphone:status`. Keep iOS Simulator shut down; repair the phone bridge when unavailable instead of falling back to a simulator. The former `scripts/test/mobile-cua-smoke.mjs` simulator helper is disabled.

When relaunching a physical iPhone dev client, the fresh Metro URL passed at launch takes precedence over the URL embedded in an earlier build. This lets a restarted host bridge proxy recover a stale development URL without reinstalling the app.

Confirm that the phone requests the current Metro bundle before accepting its
screenshots as proof. A development-signed embedded preview can launch
successfully while continuing to run its older JavaScript.

Use `pnpm --dir packages/mobile-app run ios:device:physical` only when native dependencies or native iOS project files changed and the physical-device app must be rebuilt. Use the workspace-pinned Node 20 for that native build path.

### On-device computer background work

Explicit model turns and standalone terminal commands request a native execution lease while the app is active. Android uses a visible, stoppable data-sync foreground service when notifications are enabled. iOS uses continued processing where admitted, otherwise a finite background task; this is not a 24/7 service. Native expiry interrupts the operation and preserves saved files/messages. If a lease is unavailable, work can continue only while Aglit stays active. Closing the computer, explicit Stop, and account revocation still cancel work. Persisted chat turns interrupted by process termination remain interrupted and are never automatically replayed.

The lease protects existing execution. Android's native Codex bridge uses the same pinned in-process engine as iOS; it is separate from the foreground service. Mobile OS limits still apply to WebView/browser rendering and interaction in the background. Return to the app for browser work that needs a visible page, approval, login, or other user interaction.

### Android native provider build

Gradle's `prepareMobileCodex` builds the embedded engine for `reactNativeArchitectures` through `scripts/mobile/android-native-inputs.py`. Provision Rust1.95.0, the Android NDK selected by the project, and the matching Rust targets before building (`aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`, `i686-linux-android`). A focused ARM64 development build can use `-PreactNativeArchitectures=arm64-v8a`. The owned external native cache is reused across source revisions; missing archives fail native linking.

Claude, Grok and Muse use the same pinned native OAuth proxy SDK as iOS. The builder also needs the existing Go1.26.10 toolchain and verified CLIProxyAPI source archive under `~/.aglit-ai/toolchains/`. Android embeds the proxy as a shared library with 16KiB page alignment; its Android network-interface dependency requires the documented Go `-checklinkname=0` linker option. OAuth credentials stay in private, backup-excluded native storage, and the ephemeral loopback bearer never crosses into JavaScript. Available models are the intersection of the connected account, SDK registry and text-model definitions.

The React Native module exposes bounded JSON-RPC and browser controls, without exporting provider credentials. Each native account namespace has a private, backup-excluded Codex directory. ChatGPT OAuth uses the upstream engine's PKCE/state validation and temporary loopback callback. Production cleartext access is restricted to localhost/127.0.0.1 for that callback; remote endpoints still require HTTPS. The native event owner and generation are checked across account changes and bridge teardown. Compilation is not OAuth or inference acceptance; verify the account, model response and setup on the installed app.

Android compatibility adapters preserve upstream file ownership: the pinned Rust standard library's unsupported file-lock operations use bionic `flock`, including shared locks, nonblocking contention and interruption handling. The JNI library supplies `syncfs` through its kernel syscall below API28, preserving the app's API24 minimum. These adapters do not admit shell processes or replace the existing encrypted remote transport.

### Package releases

Package builds create signed store artifacts and save their source and hash.
For Android on the Mac release builder, the serial queue can select
`"buildScript": "build:android"` and `"stages": ["android-review"]`:

```sh
pnpm run build:android
pnpm run deploy:android-review
```

The review stage is an alias of `deploy:android:review`. It uploads the saved AAB
once and assigns that same version to internal and production tracks in one Play
edit, then requests review through the existing release adapter. Do not precede
it with `deploy:internal`; the production stage already includes internal delivery.
Store review and publication still follow the existing Play gates.

### Startup and account access

Signed-out launches open the device-local mobile computer setup. Its files and
provider session stay in a separate native namespace from computers attached to
signed-in accounts. The local chat header offers optional Aglit sign-in after computer setup;
closing the local computer also exposes cloud login. Signed-out setup never
adopts a legacy computer from an earlier account.

The account icon opens the existing login screen; its Back button returns to
the mobile computer. The login, shared product introduction and website read
the headline from `packages/types/src/product-copy.json`.

The on-device computer does not currently send completion or approval
notifications. Remote-computer push notifications require Aglit sign-in and
retain their account-bound encryption identity and verified sender enrollment.

### Resizable iOS windows and Duo acceptance

The shared `MobileAdaptiveViewport` keeps the existing React subtree mounted
while the usable region changes. Native employee setup uses `MobileAppModal`,
which applies that same viewport and the app's supported orientations. Orientation
requests carry the originating native view tag; capture dimensions come from
rendered frames rather than the phone's physical display.

These pieces do not establish complete iPhone Duo support. The current Expo54
app still creates its window in `AppDelegate` and has no scene manifest. A scene
migration must preserve the SDK54 dev launcher's launch order: root preparation
and a window precede its `didFinishLaunching` subscriber. Delaying every launch
subscriber until a scene connects would break background-only notification
launches. Do not add a scene manifest in isolation or reference newer Expo scene
classes that SDK54 does not provide. See the [official Expo scene migration
guide](https://github.com/expo/fyi/blob/main/ios-scene-lifecycle.md).

Before advertising Duo compatibility, validate a native build with complete
scene startup, cold and warm OAuth/universal links, dev-client launch,
background notification actions, and fold/resize transitions during chat,
employee switching, the keyboard, file editing and an expanded desktop stream.
Drafts, browser tabs, the local runtime, video/input coordinates and the selected
employee must survive those transitions. Screenshot layouts alone do not prove
these native behaviors.

### Environment Configuration

The app uses production-shaped API endpoints by default, including local
Metro/dev-client runs. Physical-device testing uses the same public API/device-api
path as production instead of silently calling localhost runtime routes.

- `.env.development` - Local development support values; API endpoints are overridden to production-shaped defaults unless explicitly requested
- `.env.production` - Production builds (points to `console.aglit.ai`)

```bash
# Development mode (Metro/dev client, production-shaped API/device-api endpoints)
pnpm run dev

# Production environment file
pnpm run dev:prod

# Explicit local proxy endpoint test only
pnpm run dev -- --local-endpoints
```

You can also override specific variables inline:

```bash
EXPO_PUBLIC_API_BASE_URL="https://staging.aglit.ai/api" pnpm run dev
```

- `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` is optional and falls back to the Web client ID. Set it when you have a dedicated Android OAuth client so `expo run:android` and Google sign-in on physical devices use the correct package fingerprint.
- The public iOS Google login client is bundled in `mobileRuntimeConfig.ts`, matching the native callback scheme and backend login audience. `EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID` can override it; it must remain a dedicated login client with a matching native callback. A missing field in an OS Keychain or Aglit Labs env backup must not leave the shipped iOS login unconfigured.
- Android native login uses a dedicated **Web application** OAuth client as its server ID-token audience. `EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID` supplies that public ID to the native SDK's `webClientId` and must match the backend's `GOOGLE_LOGIN_ANDROID_CLIENT_ID` allowlist; it is independent of the browser login client. Google's Android package/certificate client remains the platform binding. Native login requests no offline access or additional Google API scopes and needs no Web client secret or redirect URI.
- Native Apple sign-in has no redirect URI. Its code exchange uses the verified bundle audience and omits `redirect_uri`; browser Apple sign-in retains its Services ID and registered web callback.
- Mobile error logs are forwarded to the public telemetry endpoint (`EXPO_PUBLIC_API_BASE_URL/telemetry`) and are production-only by default (`EXPO_PUBLIC_ENVIRONMENT=production` plus `EXPO_PUBLIC_DATADOG_LOGS_ENABLED=1`).
- Sensitive values (emails, local file paths, UUIDs, tokens/secrets) are redacted before mobile error logs are sent.

### Notes

#### Recovering a rejected native WebView handoff

The native shell handles a 401/403 from its current session-sync form through
`useAuthSession.recoverWebSessionSync`. It requests the existing authenticated
`/users/me/session-transfer` contract, tries the shared refresh flow once when a
refresh token is available, and rebuilds the form after a successful transfer.
A repeated rejection of the same handoff returns to native sign-in. Public
session expiry clears only the rejected public session and CSRF pair; remote
keys, device/workspace selection, and chat state are preserved. A transient
refresh failure stops recovery before another rejected-session request and shows
a native Retry action; it does not invalidate stored credentials. The server still validates the session,
CSRF token, and Origin before issuing cookies; no auth exception is added.

```mermaid
sequenceDiagram
    participant Native
    participant WebView
    participant API
    WebView->>API: POST session/sync (session + CSRF)
    API-->>WebView: 401/403
    WebView->>Native: Current handoff rejected
    Native->>API: Authenticated session-transfer
    opt Rejected and refresh token available
        Native->>API: Existing refresh flow (once)
        API-->>Native: Explicit refresh outcome
        opt Refreshed without a replacement handoff
            Native->>API: Retry session-transfer
        end
    end
    alt Valid transfer
        Native->>WebView: Rebuild form with validated credentials
    else Authentication rejected
        Native->>Native: Show native sign-in; retain remote state
    else Transport failure
        Native->>Native: Retain credentials and offer Retry
    end
```

- `pnpm run start`, `pnpm run dev`, and `pnpm run dev:client` start Metro only. They never query, boot, open, build for, or launch an iOS Simulator.
- Native builds require Node 18–20 (`packages/mobile-app/.nvmrc` pins 20.16.0). The launch-only `dev:physical-ios` path also supports the existing compatible Node/pnpm environment; do not run a newer pnpm requiring `node:sqlite` under Node 20.
- From the repo root you can run `pnpm run ios:device --prefix packages/mobile-app`; inside the package use `pnpm run ios:device`. This reuses/starts Metro, builds via Xcode for `iphoneos`, installs with `devicectl`, and launches the app on a connected physical iPhone. `ios` and `ios:device:native` deliberately use this same physical-device path; `build:ios` creates a signed store artifact. Simulator destinations are unsupported.
- Tokens and session data from the web experience are bridged into the native layer. Refresh tokens are stored securely with `expo-secure-store`, and the app transparently refreshes Google access tokens before they expire.
- `App.tsx` keeps navigation inside the main domain and opens external links with the native browser.
- The package is Expo-managed. `pnpm run ios` is intentionally wired to the physical-device-only runner; `pnpm run android` and `pnpm run web` retain their platform-specific behavior.

## iOS security keys

Remote-desktop security-key forwarding on iOS uses NFC FIDO2 keys on an NFC-capable iPhone. The key must already be registered with the website. For keys requiring a PIN, enter the PIN and tap the same key again. iPads without NFC cannot provide this capability.

The iOS provider does not open Lightning accessory connections or declare UISupportedExternalAccessoryProtocols. Keep the NFC reader usage description, FIDO application identifier, and NFC tag-reading entitlement when building or regenerating native configuration. NFC-only support does not require Yubico MFi product-plan registration.

### Transferred iOS signing account

Aglit AI keeps bundle ID `ai.aglit.mobile` under receiving team `JXF6MR68Q8`.
The extensions use `ai.aglit.mobile.NotificationServiceV2` and
`ai.aglit.mobile.VoiceLiveActivityV2`; all three targets share
`group.ai.aglit.mobile.shared`. Their App Store profiles must bind the same
receiving-team distribution identity. The previous shared container and
team-prefixed Keychain groups are separate; this configuration does not migrate
their contents, and users may need to sign in again.

Provision the API key, encrypted distribution identity and profiles from the
operator OS Keychain. The mobile operator `.env.local` overrides the shared Mac
signing team with `APPLE_TEAM_ID=JXF6MR68Q8`. Keep desktop/Host Developer ID and
notarization settings on their existing publisher team. Check receiving-team
APNs credentials and Sign in with Apple migration before an iOS release; an
App Store Connect API key does not authenticate those services. Validate the
new signed build on an authorized physical phone before promotion.

### Package TestFlight retries

`pnpm run deploy:testflight` distributes only to selected actual ASC internal groups and requires the exact build to be `IN_BETA_TESTING` and linked to those groups. Configured external groups do not trigger beta review from this package stage. Explicit manual external TestFlight and App Store review commands retain their existing behavior.

Package uploads bind the saved `.deploy-state/mobile-app-ios-package.json` source, IPA SHA256 and native version/build to a private output-local checkpoint. An uploaded checkpoint resumes distribution without uploading again. An interrupted/unknown upload or a changed checkpoint/source/artifact holds for inspection; it is never automatically replayed.

For an upload proven successful before this checkpoint existed, an operator may explicitly run the reviewed `deploy-ios.js --submit-only --skip-git --no-submit-for-review --testflight --testflight-internal-only --package-build-receipt <absolute-original-saved-receipt> --output-dir <original-artifact-directory>`. This validates the private original receipt and clean frozen Git source, reads original auth and requested entitlements in place, and runs full IPA APNs/NFC/extension/signature checks. It reads the reserved native build from the admitted IPA, rather than tracked build metadata, and performs no upload. The reviewed tooling and lease helper stay in the newer tooling checkout; artifact-only recovery needs no workspace or compiler/signing-profile preflight there. Independently review the original exact successful upload and pre-upload security-scan evidence first; ASC version/build alone does not prove IPA bytes. This mode does not create a success checkpoint, cancel external beta review, or submit production review.

CocoaPods 1.16.2 lockfile preparation uses Ruby JSON 2.7.2. Pin that gem before
loading CocoaPods; newer JSON serializers change generated podspec checksums.
Validate with `pod install --deployment` from `ios/` under the actual Podfile
configuration, rather than computing checksums with standalone `pod ipc spec`.

### Mobile computer first-launch terms

First launch shows the versioned Aglit Terms of Service and Privacy Policy before provider setup. The user must check acceptance and choose **Agree and continue**. Native code saves a device-only SecureStore receipt before mounting the computer or provider bridge; the host-opening boundary checks that receipt too. Later launches reuse the current receipt, while a terms-version change asks again. This acceptance grants no cloud or account access.

Initial setup has no Back button or account icon that opens Aglit sign-in. Provider-step Back returns to the first-launch terms without opening sign-in. Terms and Privacy open immediately in a separate in-app reader with their URL, a Back control, and retry feedback; returning preserves the underlying setup or chat. After the computer is configured, the account icon opens optional sign-in and the login screen's Back button returns to the computer. Setup does not offer **Open computer** before completion. Desktop access after setup continues through the existing product controls. Native safe-area insets keep setup clear of the Android status bar and iPhone cutouts. Mobile terms are defined in `packages/host-setup-shared/src/contracts/mobile-computer-terms.ts`; macOS and Windows VM license agreements remain specific to those platforms.

### Enterprise mobile endpoints

Set these public build-time variables before Metro or the release JS bundle is
built. They contain URLs, never provider secrets. iOS and Android can override each
shared value with the `_IOS` or `_ANDROID` suffix; a platform value wins.

```dotenv
EXPO_PUBLIC_ENVIRONMENT=production
EXPO_PUBLIC_API_BASE_URL=https://aglit.example.com/api
EXPO_PUBLIC_REMOTE_ACCESS_API_URL=https://aglit.example.com/remote-access/api
EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL=https://aglit.example.com
EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL=https://aglit.example.com
EXPO_PUBLIC_DOMAIN=aglit.example.com
```

The remote-access URL defaults to the configured API origin plus
`/remote-access/api`, including production enterprise builds. The renderer uses
`NATIVE_RUNTIME_UI_URL` when set, otherwise `REMOTE_SURFACE_HOST_URL`. Production
renderer origins require HTTPS; native bridge injection remains restricted to
the exact configured origin and top-level document. Voice uses the admitted
native audio bridge on that origin, without a hosted-domain version check.

A company account server selected through normal setup still owns account and
remote-device API routing; it cannot replace the trusted native renderer origin.
Changing servers retains the existing credential invalidation, enrollment and
verification flow. The registered private Dev shell and native QA shell retain
their explicit native origin pins. Use an enterprise build configuration, rather
than repointing those registered QA identities. Endpoint configuration does not
change OAuth client/callback registration, grant device access, or select the
server's enterprise deployment mode; configure self-hosted authentication using
[the server environment contract](../../docs/development/enterprise-self-hosting.md).

`config/mobileRuntimeConfig.ts` is the mobile endpoint authority. Route builders,
WebViews, voice and dev diagnostics consume it. The separate renderer resolver
and legacy host-rewrite module have been removed. There are no automatic USB-IP, emulator-host,
local-proxy or hosted-domain rewrites. Configure the actual reachable HTTPS
origin explicitly. Dev-only HTTP renderer/API origins require an explicit build
configuration; production rejects HTTP, credentials, URL queries and fragments.
Native QA and registered private Dev pins take precedence over generic env.
Dev diagnostics and HMR derive their server from the native loader's current
bundle URL; they do not use a separate hardcoded Metro endpoint. Legal links
reuse the shared versioned mobile-computer terms contract.
