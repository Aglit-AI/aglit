# Aglit (Staging) mobile client

Staging is a separate installed app, not the Dev shell pointed at another URL.
It uses `ai.aglit.mobile.staging`, the `aglit-ai-staging` callback scheme, an amber
STAGING icon badge and `https://staging.aglit.ai`. Dev and production installations,
accounts, keychains and app groups remain separate. Native OAuth callbacks derive
from the actual installed bundle/package ID so browser handoffs return to the
selected app.

## Mobile Pipeline

Each platform has one Build stage. It produces both native app identities from
the same committed master revision using the platform runner's dependency and
compiler caches. Retries can reuse verified artifacts for the same source.

- **Staging (iOS)** distributes the staging IPA through Aglit (Staging) internal
  TestFlight. **Staging (Android)** verifies and records the signed ARM64 APK on
  the original runner for authorized sideloading.
- **Production TestFlight** and **Production Internal Testing** distribute the
  production candidate to the existing store test channels. Public store
  submission uses that same production binary after candidate QA and explicit
  approval for the run. Both public production stages start disabled.

## Provider registrations

Complete real registrations before preparation; the helper rejects absent or
mismatched public client IDs and Firebase files.

- Apple App ID `ai.aglit.mobile.staging`: Sign in with Apple, push notifications,
  the existing communication/NFC capabilities and
  `group.ai.aglit.mobile.staging.shared` App Group.
- Apple extension IDs `ai.aglit.mobile.staging.NotificationServiceV2` and
  `ai.aglit.mobile.staging.VoiceLiveActivityV2`: preserve the corresponding original
  extension capabilities, with the staging App Group where used.
- App Store Connect **Aglit (Staging)**, its own internal TestFlight group and
  staging distribution profiles. Use its real ASC app ID; never production defaults.
- Apple web Services ID `ai.aglit.signin.staging`: staging domain and exact
  `https://staging.aglit.ai/auth/apple/callback` return URL. Native Apple sign-in
  validates the staging bundle audience separately.
- Google Web client: exact staging origin and
  `https://staging.aglit.ai/oauth/callback`. Configure the staging API with the
  same real audiences; secrets remain on the original authorized server.
- Google/Firebase iOS app and native OAuth client for `ai.aglit.mobile.staging`.
  Its downloaded `GoogleService-Info.plist` must contain this bundle and one of
  the explicitly registered native clients. Firebase may select an existing login
  client; tools still require their own separately registered client.
- Google/Firebase Android app for `ai.aglit.mobile.staging`, an Android OAuth
  client bound to the actual signing certificate SHA-1, and the native server Web
  audience. Download the matching `google-services.json` after registration.
- Add the staging web callback and `aglit-ai-staging://oauth/<provider>/callback`
  to other enabled providers' actual configurations as applicable. Provider setup
  is not established by source allowlists alone.

## Frozen preparation

Run `packages/mobile-app/scripts/prepare-staging-client.cjs` on the existing
macOS preparation runner. Required arguments are a new owned output under
`~/.aglit-ai/pipelines`, `--source-ref <exact commit>`, `--build <positive number>`,
`--platform ios|android` and `--registration <absolute JSON file>`.
The commit must be reachable from the fetched `origin/master` and include the
native app identity callback adapter. Fetch before selecting the candidate.

The closed iOS registration JSON has `version: 1`, `googleLoginWebClientId`,
`googleToolsWebClientId`, `googleLoginIosClientId`, `googleToolsIosClientId` and
`googleServicesIosFile` (absolute downloaded plist path). The downloaded plist CLIENT_ID must match either explicitly registered iOS role;
Firebase may select the existing login client. Both distinct native callbacks
are installed, and each runtime adapter receives its own explicit role client.
The Android JSON has `version: 1`, `googleLoginWebClientId`,
`googleToolsWebClientId`, `googleAndroidNativeClientId`,
`googleLoginAndroidServerClientId`, `googleToolsAndroidServerClientId` and
`googleServicesAndroidFile` (absolute downloaded JSON path). Login IDs must never
equal any tools ID. One login-only Web client may serve browser login and the
Android login server audience; one separate tools Web client may serve tools
across platforms and the Android tools server audience. The minimum is two Web
clients, two iOS native clients and one Android package/certificate client. These values are public application identifiers, not provider secrets.
Do not invent IDs or relabel a production Firebase file as staging.

Preparation streams the entire committed source tree into the generated output,
including the shared JavaScript dependency closure. It creates no live source or
dependency symlinks, and does not change the shared checkout. Reserve source disk
space plus 2 GiB before preparation; native dependencies/builds need their own
existing capacity admission. Reuse the designated target location after its
original writers close and generated payload is retired through the normal
lifecycle. Do not retain a new expanded source/dependency tree per attempt.

The generated native project uses the Release archive configuration and an
embedded JavaScript bundle. Metro is unpinned (`nil`) and auto-connect is disabled.
`staging.env` contains explicit HTTPS endpoints and the platform's registered
public Google IDs; load this environment into the owned native build process.
`EXPO_NO_DOTENV=1` keeps unrelated development settings out of that process.
Install locked dependencies inside the frozen output through the existing build
workflow; do not link dependencies back to the mutable authoring checkout.
The source receipt records the exact commit, build, preparation script and
registration/config hashes. Registration identity hashes exclude absolute input
file locations, so the same provider configuration can be loaded from the original
runner's own path after transferring a frozen build input; Firebase bytes must
still match exactly. The generated source is a build input, not another
authoring checkout or a Git worktree.

Preparation does not sign, upload, install or promote anything. Build/sign on the
existing native runner with the existing heavy-build and signing admission, and
use the exact staging profiles and ASC/Play identity. Do not pass this generated
archive into a production package publication command or inherit production app
IDs, profiles, output receipts or review defaults. Verify the exported native
bundle ID, version/build, entitlements, actual endpoints and installed app before
claiming staging acceptance. Production remains the separately built release
identity; a staging signature cannot be promoted as a production signature.

## Dev domain transition

`prepare-development-client.cjs --domain-root dev.aglit.ai --registration <JSON>` produces a future Dev
shell using the existing fixed Metro transport `https://metro.aglit.app` and
the new API/renderer origin `https://dev.aglit.ai`. No nested development hostname
or new certificate SAN is required. Omitting
this flag preserves the existing `aglit.app` endpoints. It changes only a new
prepared project; it does not rewrite or disconnect an installed Dev shell.
Keep the legacy gateway names while those shells and existing sessions use them.
The new-domain option requires the same closed iOS registration JSON described
above, with a real downloaded Firebase plist for `ai.aglit.mobile.dev` instead.
It never relabels a production plist as proof of a Dev registration.

Staging web assets must build with `VITE_APP_SCHEME=aglit-ai-staging`; React's
OAuth callback handler already uses that setting. The early Facebook callback
bridge selects exact known staging/Dev origins, retaining the production scheme
elsewhere.


## iOS build-only adapter

After the real registrations, original runner capacity admission, frozen dependency
installation and CocoaPods preparation, run
`build-staging-client.cjs build <prepared output> --registration <JSON> --signing <JSON>`.
The build invokes the existing heavy-work admission, device native inputs, locked
compiler cache, Release archive, protected signing and native export helpers. It
never invokes the production package command and never uploads or submits review.

The signing JSON is closed: `version: 1`, `teamId: "JXF6MR68Q8"`,
`certificateSha1` (the original installed distribution certificate fingerprint),
`keychain` (absolute existing private signing keychain), and `profiles` (an object
mapping each of the three exact staging bundle IDs to its absolute installed
`.mobileprovision` file). Every profile must be unexpired App Store distribution,
match that signer/team and admit `group.ai.aglit.mobile.staging.shared`. Main app
push entitlement must be production. Missing profiles, unavailable original keys
or required OS authentication stop the build; keys and Keychain ACLs are preserved.

The prepared commit must include the staging-aware native signing/export and
scene validation helpers. The adapter validates source scene lifecycle, compiled
scene metadata, embedded JS, native version/build, signature and exported push/
extension isolation. Export uses manual profiles, no provisioning updates and
`testFlightInternalTestingOnly=true`. `staging-build.json` records the exact source,
IPA hash and `uploaded: false`.

A positively completed unsigned archive can be exported later with the same
arguments and action `export`. Changed archive bytes, an existing export or
uncertain compiler ownership are preserved rather than replayed. A partial signing
failure is not automatically retried. Store upload remains a separate authorized
internal-only operation tied to the actual Aglit (Staging) ASC record and group.
