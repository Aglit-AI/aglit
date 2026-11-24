# Desktop-stream FIDO2 installation and mobile acceptance

Goal: a user opens a streamed desktop on web or mobile, approves the named
website's credential request, and completes the normal local authenticator
prompt. Managed guest setup and updates provision the browser component and
native host automatically. No credential private keys leave the authenticator.

This goal is active, not achieved. The desktop Chrome relay has been implemented;
the restored scripts/FIDO2 extension and default policies still need release and
actual product acceptance. A prior signed build is superseded by the extension
restoration. Agle and Console are the authorized runtime/public targets; other
employee runtimes are outside the deployment scope.

## Guest setup

The canonical minimal extension is `packages/chrome-extension`. Managed VM
installation and upgrades reuse the existing unpacked directory under
`deploy/chrome-extension-managed/unpacked`, preserving the original managed key
and derived extension ID. `managed-unpacked.cjs` stages browser-only resources and
publishes the manifest last (an atomic directory exchange on Mac). It updates
metadata only after complete preparation. Native registration allows only that
verified identity. Missing or mismatched existing key material fails in place.

Managed versions use the existing three-part base plus the deterministic count of
extension commits. The immutable app carries `Resources/chrome-extension` in
full and delta payloads. Promoted runtime startup registers the native host and
opens the private, development-install-only updater in the existing Chrome
profile. A current updater closes its own tab; the worker reloads if its version
is behind the prepared version. No Store publication, enrollment, private CRX
server, general browser automation service, or new browser profile is needed for
an existing installed unpacked extension.

Dev and Staging Computer Use apps do the same for their own profile
(`refreshManagedComputerUseExtension` in
`packages/desktop-app/electron/computer-use-browser-setup.ts`). Each startup
rewrites the `open-browser-use/native-host` launcher for the new runtime. About
30 s later the app re-prepares `deploy/chrome-extension-managed/unpacked` when the
bundled extension is newer, and never downgrades. It then asks the live extension
for its version over the native bridge. When that version is behind, macOS opens
`managed-update.html` in the connected Chrome and confirms the reload. The result
is reported as `managedExtension` in `browser-status` and in the employee
`setup.browser` status:

- `current` or `reloaded`: no action needed.
- `reload-pending`: Chrome is not connected, or the agent runs Windows. Chrome
  picks up the managed copy the next time it starts the extension.
- `stale-copy`: Chrome loaded the same ID from another folder. Load the managed
  path once in chrome://extensions. Chrome offers no safe programmatic
  load-unpacked.
- `skipped`: production, or no managed copy yet (`aglit browser setup` creates
  it).

The Chrome extension Pipeline's `staging` stage
(`packages/chrome-extension/scripts/update-staging-agent.cjs`) remains the
fallback, and it installs extension commits before a runtime ships them. The
bridge connection itself needs no Chrome profile access. Install detection and
registration do, so `browser-status` reports `BROWSER_PROFILE_ACCESS_DENIED` and
`permissionRequired: chrome-profile-access` only while the extension is not
connected. That Files & Folders consent stays a human step.

A fresh guest without an installed unpacked extension still needs first-time
setup. The current updater detects that state rather than claiming installation.
Seamless first-time VM setup remains an acceptance gate; inspect the VM installer's
seeded profile and validate its actual bootstrap journey. Chrome's userscript
permission remains a separate capability requirement.

No new Tampermonkey provisioning is added. Existing provisioned entries remain
until the inspected extension identity/version has a script/FIDO2 acceptance
receipt, after which only the exact old Aglit-provisioned entry is removed.
Unrelated extensions and user script data remain intact.

## Web viewer setup

Chrome 136+ needs the exact HTTPS Console origin in
`WebAuthenticationRemoteDesktopAllowedOrigins`. A website cannot silently install
this OS-managed policy. Existing authorized setup installed a profile on the
tester's Mac, but effective Chrome behavior still needs a real ceremony.
The policy is platform-only and requires an affiliated managed Chrome user;
installing a configuration profile does not establish that affiliation. The
[Chromium policy definition](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/components/policy/resources/templates/policy_definitions/Miscellaneous/WebAuthenticationRemoteDesktopAllowedOrigins.yaml)
also lists Android support beginning at Chrome 136. That managed-browser route
does not grant the native mobile app privileged credential-provider access.

For production, use the supported application/managed-policy installation path
and surface an actionable setup state. A toolbar button alone does not establish
that setup succeeded. Do not broaden the origin list or bypass Chrome's checks.
Chrome also requires its per-extension Allow User Scripts toggle (138+) or
Developer mode (136–137). Automatic installation alone does not prove scripts
can execute. [Chrome's userScripts documentation](https://developer.chrome.com/docs/extensions/reference/api/userScripts)
describes this separate permission gate.

## Native mobile viewer

The native mobile relay is implemented behind the authenticated WebView bridge.
Android 14+ uses Credential Manager with the remote HTTPS origin; iOS 17.4+ uses
AuthenticationServices browser credential providers with real client data. Each
request requires an explicit site-named approval, retains the original challenge
and origin, and cancels on backgrounding, expiry or authenticated stream changes.
Provider authorization and real physical-device ceremonies remain unverified.
Ordinary associated-site passkey access does not grant arbitrary-site authority.

Android 14+ has an origin-setting path for approved privileged callers. Google
Password Manager requires provider approval for third-party credentials. See
[the official privileged-app requirements](https://developer.android.com/identity/sign-in/privileged-apps).
Acceptance requires the real app's package/signing certificate approval,
origin-preserving native create/get handling, cancellation and stream teardown,
and a physical-phone ceremony. Do not invent approval or treat a declaration in
AndroidManifest.xml as provider authorization.

Apple documents `com.apple.developer.web-browser.public-key-credential` for apps
that act as browsers. Its eligibility and availability for this mobile product
must be established before requesting or shipping it. The current iOS app does
not declare it. See [Apple's entitlement requirements](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential).
An app-store build without the managed capability is not proof of arbitrary-site
passkey support. Preserve the remote site's origin, RP, challenge and user
approval; never substitute Console's origin or fabricate client data.

Use physical authorized phones; no simulators. A responsive web screenshot is
not native-mobile acceptance. Keep unsupported platforms explicit until their
credential path and installation are verified.

Loading the remote website in an extra mobile WebView and injecting the forwarded
request does not establish access to its passkeys. WebKit explicitly restricts
WKWebView passkeys to entitled browsers or matching associated domains, including
its capability probes; see [WebKit's resolved capability bug](https://bugs.webkit.org/show_bug.cgi?id=250912).
Android's supported app-WebView integration also requires digital asset linking
with an owned website; see [Android's WebView prerequisites](https://developer.android.com/identity/sign-in/credential-manager-webview).
Do not use an extra WebView as a substitute for the privileged caller approval or
claim that a browser API probe proves arbitrary-site credential support.

### Android provider review draft

This is an unsubmitted draft for [Google's privileged access review](https://docs.google.com/forms/d/e/1FAIpQLScRuk9tTg0QPfSWl9SbpbIorX8xx2FCXlmoUYftCX2MxG4qyg/viewform).
It describes the intended native implementation, not an already working mobile
feature. The Android and iOS app identifiers in `packages/mobile-app/app.json`
are both `ai.aglit.mobile`. The user authorized validation on both physical
iPhone and Android phones; their actual OS versions and signing distributions
still need verification.

- App: Aglit AI; organization: Aglit AI, Inc.
- Package: `ai.aglit.mobile`.
- Store URL recorded in the product source:
  `https://play.google.com/store/apps/details?id=ai.aglit.mobile`.
  Public listing availability for 1.0.270 was verified in the release checkpoint
  below; this is not evidence of privileged-provider approval.
- Play app-signing SHA-256: `4F:0F:68:9F:70:63:5D:8C:5D:2F:9E:F1:7A:B4:5E:24:0A:8C:D1:57:11:AD:CA:88:05:50:14:C6:31:ED:80:F6`,
  verified through the production version 61 generated-APK metadata. This is
  the Store signing certificate, distinct from the upload certificate.
  Confirm any future rotation against the actual distributed APK before review.
- Privacy/terms URLs recorded in the product source:
  `https://aglit.ai/privacy` and `https://aglit.ai/terms`.
  Both rendered their actual policy documents in Chrome on October 13, with a
  displayed October 13 update date. This verifies accessibility only, not legal
  adequacy or credential-provider approval. No terms were accepted or form submitted.
- Organization contact and submitter email: `allen@aglit.ai`, explicitly supplied
  by the user for this draft. Submitter: Allen. Organization: Aglit AI.
  Formal role/title and the form's required full name still need confirmation
  before submission; do not invent them or reuse a private signing account as
  the public organization contact.

Proposed app/use-case description: Aglit lets a signed-in user view and control
their authorized remote desktop. The native viewer will let that user explicitly
approve a named website's FIDO2 request from the streamed browser, then use their
phone's credential provider to answer it. Privileged caller approval is needed
to preserve that website's HTTPS origin rather than substitute the Aglit app's
origin. The provider will retain private keys and its normal user-verification UI.

Proposed privacy/security description: Credential responses will be correlated
to the current authenticated stream, operation, challenge and origin, returned
over the dedicated encrypted peer channel, and kept out of analytics, storage,
logs and the shared cloud input channel. Cancellation, expiry, disconnect and
account/target changes will invalidate pending requests. A separate per-request
user approval and the provider's authentication prompt remain required. These
native controls are implemented; provider approval and physical-device acceptance
remain required before claiming supported arbitrary-site authentication.

## Release evidence

The earlier Store path was an unnecessary detour for managed VM upgrades. The
user explicitly selected the existing unpacked bootstrap/upgrade workflow. Its
publication permission error is not a blocker for that workflow.

Console production publication succeeded from candidate
`7b1f3589de800c84cad41586cae775c1d221e55f`, including reviewed master changes
through `c4450a5d0e4eaf12e738b212d65cca2d7c70678e`. Worker version
`04551840-f4f6-4ca1-a258-94cd61cee94d` was deployed; the release verifier matched
all six built entry assets to production. Earlier attempts stopped before upload
on the production source guard. That guard remains enabled.

Runtime candidate `9a3b71f7c7d0b59fe0c34913d16e01d6711fb3b5` passed packaged
storage/native launch checks and strict Developer ID verification. Its pre-signing
fingerprint is `8ca98e4f5c27a66c99340fcd43e5a6cc3c514c8e09445a5748485988b1cb3404`.
Native sealing after secure-timestamp signing produces the final fingerprint
`0d66e0ef9905fcdacc41947af78764d437857333f8597a7283fb1cc1aafa2ec2`.
The owned release stage was signed with secure timestamps and verified strictly.
Apple notarization was explicitly approved. Submission
`1db542e0-efe8-4426-a4e1-bf465787083b`, created at
`2026-10-13T06:27:27.708Z`, remains **In Progress** in authenticated Apple history
and info queries. The waiting client's empty-output error did not establish an
upload failure; no duplicate submission was made.

Mac activation requires a verified shared release ZIP. The guarded finalizer
requires the existing submission's acceptance, exact app provenance, stapling,
and Gatekeeper assessment before writing an archive receipt. No archive receipt,
Agle activation, extension acceptance, Tampermonkey retirement, or ChatGPT
hardware-key ceremony has been verified. A signed prepared app is not delivery.

The physical-phone discovery blocker was corrected after the user explicitly
authorized diagnosis on Agle's original physical host. Tart's guest USB
inventories are not the authoritative iPhone transport: Agle uses its registered
host-only bridge for its exact assigned phone. Resolve the endpoint and device
identity from the authoritative registry; do not copy physical identifiers into
release summaries. No host or identity reassignment was made.

The original host's USB inventory and the VM-side bridge both identify that
iPhone. Bridge health and exact device inventory passed
from inside Agle. The existing Aglit app was verified installed, launched through
the bridge, and its physical login screen was captured and inspected. A scoped
Close-control tap succeeded through the same native bridge. These observations
prove physical-phone access, not native FIDO2 forwarding or account sign-in.
The original screenshot artifacts remain task-local under `/private/tmp` and are
not committed. No Android device appeared in the original host's ADB inventory.
No simulator, replacement host, app installation, or credential entry was used.

### Native release preparation (October 13)

Reviewed source `fb3239626dcca9fe308a989fcf6e14c40d449fda` includes the native
relay and merged master authentication fixes. Shared/native TypeScript checks,
iOS SDK syntax compilation and native project metadata validation passed.
Existing App Store extension profiles were imported into the existing Expo
account and bound to its unchanged distribution certificate.

Android cloud builds stopped during dependency installation: first a missing
checked-in patch, then a missing workspace preinstall helper. Neither reached
native compilation or Store upload. The queued iPhone build with the same
incomplete helper closure was cancelled before retry. Source archives must
include workspace lifecycle helpers as well as lockfile patches. The dedicated
`fido-release` submit profile targets Google Play production; the existing
production profile remains unchanged. No native Store release or FIDO ceremony
is established by this preparation.

Console native UI publication succeeded from `fb3239626dcca9fe308a989fcf6e14c40d449fda`,
worker `8c802156-3aa1-43fd-bb90-04e921f35818`, with all six production entry assets
matching. Mobile cloud builds from corrected source `f5ea8276cb` are now queued:
Android version code 63, build `d28adb46-2584-4b58-926d-5de44f223aa4`;
iPhone build 377, build `5d221ce1-8d8f-42e5-9693-0332030f648f`. Both use frozen
existing credentials and verified lifecycle/helper closure. Neither has yet
produced an accepted release artifact. The previous iPhone build 376 was cancelled.

Current mobile retries use source `a1ecb29303`: Android version code 65,
build `11094d09-b5e9-49fb-9ace-665d8f2af9c9`; iPhone build 378, build
`308d6b75-b858-45e0-aa03-282f9f829896`. iPhone 377 passed dependency and
signing setup but failed JavaScript bundling because Metro did not index the
shared validator; the retry indexes only `packages/desktop-app/shared`. Android
63 hit the locked Linux ffmpeg lifecycle allowlist; its exact postinstall was
reviewed (`chmod u+x ffmpeg`) and individually allowed. Android 64 was cancelled
because its source had the same confirmed Metro indexing defect. These latest
IDs supersede the earlier mobile candidates; no Store release is yet verified.

### Current release checkpoint

- **October 14 native hardware-key and Password AutoFill candidate:**
  The separate Passwords control focuses a local secure HTML input with
  `autocomplete="current-password"`; the mobile WebView now retains the native
  keyboard accessory bar. The user selects a credential through their configured
  AutoFill provider and explicitly fills the focused remote field. Values remain
  outside React state, chat, storage and clipboard; remote input is marked
  sensitive, redacted from input audit, and restricted to the private input
  channel without HTTP fallback/retry. Closing, losing input control, changing
  stream/authentication, backgrounding or leaving clears the local value.
  The hardware provider now signs real existing FIDO2 credentials directly via
  YubiKit: NFC on iPhone, USB/NFC on Android. It preserves remote origin/RP ID,
  challenge, allowed credentials and required verification, with local PIN/touch
  handling and no Aglit consent modal. Synced platform passkeys, registration,
  legacy AppID/U2F and multi-account discoverable selection are not supported by
  this initial provider. Unsupported extensions fail explicitly.
  Targeted iOS compilation used the real iPhoneOS SDK, React Native headers and
  pinned YubiKit headers; Android compilation used the real Android SDK, React
  Native and YubiKit artifacts. Both passed. Changed TS/TSX syntax, plist and
  Podfile syntax checks passed. The pinned iOS pod resolved successfully in an
  isolated CocoaPods project. Full signed app compilation, installation, native
  AutoFill/key interaction and a real website credential ceremony remain open.
  The manual TestFlight pipeline currently reports an uncertain prior release
  and disables Build and upload. Do not change its state, retry another owner's
  upload or bypass this release guard. No candidate build/upload has started.
  The user's scheduled monitor remains deleted.


Earlier cloud IDs above are superseded. Do not rebuild or resubmit completed releases.

- **Console:** source `fb3239626dcca9fe308a989fcf6e14c40d449fda`, worker
  `8c802156-3aa1-43fd-bb90-04e921f35818`; all six production assets matched.
  This is historical delivery, not the current public UI. Fresh Chrome readback
  on October 13 found entry `UJoZFq2o.js`; all 40 referenced modules returned 200
  but none contained the FIDO channel, remote-origin override, passkey panel or
  native bridge markers. The existing older tab's entry returned 404. A normal
  public-only Console restoration was started from reviewed master
  `23748255f8ec0e366ab72f6bc5f047db8338349a` in the clean owned launcher
  `/private/tmp/aglit-fido-release-934`, with the shared build lease, source guards
  and forced fresh UI build. Unified execution session `62291` completed with
  exit 0: worker `2e5bbdf8-1011-4209-901d-dc96d523230b` deployed at 16:25 UTC,
  and production matched all six built entry assets. The job released only its
  own build lease. Fresh Chrome loaded entry `CKbYvmUY.js`; its 40 modules all
  returned 200, with origin-override/passkey/native markers in `nsEoQEU02.js`
  and private FIDO channel markers in `CnS9urIs2.js` and `D_fXFVf42.js`.
  Agle still failed device-identity bootstrap on the older serving runtime;
  Apple remained In Progress. Runtime activation and FIDO ceremonies are separate.
- **iPhone:** EAS `ea1c5737-5f39-44c1-a6ed-7c2032ed3f32`, source `a1ecb29303`,
  version **1.0.270 (379)**, finished. IPA SHA-256
  `92e472c8d51105c23c8c184cf5738721d28bb87174e69c612985bbf4af1c3723`.
  Canonical identity, APNs, keychain and release scan passed (zero findings).
  Apple upload succeeded, delivery `27b30bc4-dc72-42c0-9021-d2310ce21dff`.
  App Review submission `bb2bdb09-b795-4fc9-adbd-789c0611a950` is
  **WAITING_FOR_REVIEW**. External TestFlight beta review is also waiting;
  the build was added to the existing external Developers group. Authenticated
  readback at 2026-10-13 09:29 UTC confirmed build processing **VALID**, internal
  TestFlight **IN_BETA_TESTING**, and external TestFlight **WAITING_FOR_BETA_REVIEW**.
  The internal Developers group was validated. Public Store availability is not yet verified.
- **Android:** EAS `5337fc65-02d4-40a5-bbac-89a65ac2f635`, source `03ca4eea47`,
  version **1.0.270 (66)**, finished. The compiled manifest and native FIDO
  module were verified. EAS's old upload key was rejected; the existing local
  production upload key was then verified against Play's expected certificate.
  The bundle was signed locally with that unchanged key, preserving all **1416**
  non-signature payload entries byte-for-byte, and rescanned (zero findings).
  Accepted AAB SHA-256
  `b38c55e2279c76cc4ee0a3c800af7760815d623e93735fa7e0e1759a3f5b1720`.
  Owned edit `05768983371187492052` committed and submitted for production review.
  API readback confirmed production release `v1.0.270 (66)` and the exact accepted
  bundle hash; the temporary verification edit was deleted (204). Public Store
  rollout/review completion is not established by track status `completed`.
  Public Google Play readback at 2026-10-13 10:06 UTC returned HTTP 200 and
  identified **1.0.270** in the app-version field, with an October 13 update date.
  This establishes public listing availability; native provider eligibility and
  a real hardware-key/passkey ceremony remain unverified.
- **Publisher:** user explicitly selected another configured publisher credential.
  Existing Play deployer service account access was verified and used; the active
  human Google account was preserved. No password or private key was disclosed,
  exported, rotated, or uploaded to EAS.
- **Agle:** existing notarization `1db542e0-efe8-4426-a4e1-bf465787083b` remains
  **In Progress**. The guarded shared-archive finalizer and normal rollout remain
  required. No duplicate notarization, activation, or hardware-key ceremony.
  The finalizer's pre-signing fingerprint expectation was corrected to the
  verified final signed fingerprint above. All 842 manifest entries matched
  their recorded bytes/hashes and strict code-signature verification passed.
  The finalizer now recomputes the aggregate identity and verifies every manifest
  entry before stapling; existing Apple-acceptance and promotion guards remain.
  A fresh Chrome visit to the observed Agle employee URL failed remote-access
  validation because the serving runtime did not return a device identity proof.
  The frozen candidate includes the auth-response identity-proof wrapper; verify
  this fresh web bootstrap after promotion without weakening identity checks.
- **Upstream source review:** reviewed master `2262d7a66` includes mobile loading
  presentation fix `d1c4f58be`, which is absent from the already submitted mobile
  artifacts. That change removes the native startup overlay while preserving
  trusted-origin and recovery controls; it does not establish FIDO acceptance.
  Preserve those submitted artifacts and receipts. Any subsequent candidate must
  integrate reviewed current master and preserve the invite/account-switch flow;
  do not silently substitute its source or bypass frozen-archive source guards.
- **Integration:** PR 791 merged normally as
  `d1cae5e141f377c67d3bc6f18ef77600f8085012`, verified on remote master.
  Reviewed head `3a6a4b5cd9f67f3a5dd89d6d8af63bdc350635c9` includes master
  `c5f8bd9d5`; version-only conflicts retained 1.0.271/build 380 and native FIDO
  module references. JSON, plist/project and managed-policy shell checks passed.
  Author review found no new blocking code issue in message schemas, isolated
  renderer/stream lease ownership, cancellation or response origin/challenge
  validation. GitHub reported a clean merge state and no status/check runs;
  expected-head normal merge succeeded without a protection override. Integration
  does not prove deployment or remaining credential/provider acceptance. Builds
  created from master before this merge must not be described as containing FIDO.

The user explicitly approved background continuation of these exact releases.
The existing heartbeat continues from this checkpoint, preserving build-slot
holds and artifact/identity/promotion guards. Arbitrary-site mobile provider
eligibility, actual physical-phone FIDO ceremonies, first-time extension/script
permission acceptance and receipt-gated Tampermonkey retirement remain open.

### TestFlight preparation recovery

Pipeline exposes **Check failed TestFlight preparation** only for expired,
uncertain TestFlight releases without an upload receipt. A separate native Mac
resource inspector uses the existing build credential and its own process lock;
it never claims a build or interrupts another runner. It checks the frozen
mobile identity, current and legacy preparation locations, worktree registration,
process ownership, and an exact App Store Connect build query. Only idle plus
absent preparation plus absent Apple build marks the original preparation failed.
Retained candidates, uploaded builds and unavailable evidence remain quarantined.
The original failure is preserved; recovery never declares an upload successful.

New uploads check Apple before building and immediately before uploading, and
retain an exclusive upload-started marker. NFC releases reject incompatible
manual provisioning profiles and use normal automatic provisioning. Production
rollout and installed-device credential acceptance remain separate gates.

The native TestFlight adapter sets an explicit UTF-8 locale because LaunchAgents
have no interactive-shell locale and CocoaPods otherwise rejects path normalization.
Read-only recovery also recognizes unchanged, revision-bound source/dependencies
with an empty external output directory as an unstarted preparation. It retains
those inputs in place. Any partial output, upload marker, noncanonical path,
changed mobile source, active process or matching Apple build keeps quarantine.

For native Pipeline archives, build the CocoaPods aggregate and app project target
against the installed iPhoneOS SDK with explicitly shared, fresh product and
intermediate directories. This avoids Xcode scheme destination discovery requiring
an unavailable simulator platform. The app still uses Xcode archive/export,
provisioning, signature verification and release scanning. No simulator is installed
or launched. Recovery recognizes only an empty output directory or a sole validated
reserved-output marker; a DerivedData directory, log, archive, IPA or upload marker
still protects the preparation. CocoaPods-generated source/metadata is retained and
never reused as the next job's release source.

Keep CocoaPods' per-module CONFIGURATION_BUILD_DIR defaults; share only SYMROOT
and OBJROOT between the Pods and app project invocations. A global configuration
product-directory override flattens module maps and breaks Expo dependencies.
Xcode's actual build settings must resolve ExpoModulesCore to its own subdirectory.

A failed dependency build may retain only its validated reservation and canonical
DerivedData in place when no app bundle, archive, log, IPA or upload marker exists.
The inspector checks known app product/install locations, exact frozen source,
idle processes and Apple absence before releasing that failed preparation. It never
reuses the retained dependency output for a subsequent release or declares success.
App products and later archive/export failures remain quarantined.

### Unsigned cloud device compilation

The TestFlight adapter uses the reviewed `fido-unsigned` custom EAS workflow to
compile a device archive without signing credentials. It records the cloud build
once, binds its source and public input hashes, and verifies the unsigned app's
version and binary before local export. A failed or unknown cloud submission is
retained for inspection, never automatically duplicated. Generated interfaces
are reconstructed from the frozen raw schemas; the merged generated schema is
not treated as an unchanged source input.

Only the existing release Mac signs and uploads. The normal shared lease,
Pipeline authorization, exact App ID, NFC entitlement, APNs environment, final
IPA scan and Apple duplicate-build checks remain mandatory. Cloud compilation
releases only its own heavy-work lease while waiting, then reacquires the normal
lease for export. No simulator installation, launch or automated tests run on
managed devices. Existing uploaded builds and mobile production holds remain.
