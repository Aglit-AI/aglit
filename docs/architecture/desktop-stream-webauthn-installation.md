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

For production, use the supported application/managed-policy installation path
and surface an actionable setup state. A toolbar button alone does not establish
that setup succeeded. Do not broaden the origin list or bypass Chrome's checks.
Chrome also requires its per-extension Allow User Scripts toggle (138+) or
Developer mode (136–137). Automatic installation alone does not prove scripts
can execute. [Chrome's userScripts documentation](https://developer.chrome.com/docs/extensions/reference/api/userScripts)
describes this separate permission gate.

## Native mobile viewer

The current mobile WebView is explicitly unsupported for this relay. Ordinary
native passkey APIs are for associated relying-party websites and cannot be
treated as permission to authenticate arbitrary remote sites.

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
  Availability was not verified; supply an accessible signed APK if the listing
  is unavailable.
- Signing certificate SHA-256 and distribution: **required, not yet verified**.
  Use the certificate of the actual installed/Store-signed APK. A development
  certificate or upload certificate does not establish the production caller.
- Privacy/terms URLs recorded in the product source:
  `https://aglit.ai/privacy` and `https://aglit.ai/terms`.
  Verify that they render the actual policies before submitting.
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
native controls still require implementation and physical-device acceptance;
the current mobile app must remain unsupported until verified.

## Release evidence

The earlier Store path was an unnecessary detour for managed VM upgrades. The
user explicitly selected the existing unpacked bootstrap/upgrade workflow. Its
publication permission error is not a blocker for that workflow.

Console publication from the earlier frozen candidate stopped before upload on
two existing public-worker type errors. Focused source fixes copy the music asset
body into an ordinary ArrayBuffer and insert pipeline labels with an unambiguous
DOM API. They require the updated candidate's public compilation/release check.
A failed extraction of the superseded candidate was removed only after its process
and lock were absent. The source extractor now applies the checked-in task profile
exclusions before materializing proof/media and generated output. The healthy
serving Agle generation has not yet been promoted to this branch.

The frozen runtime candidate at `934e4a6afa4459ef362b9848d3ef338bfd9617bb`
passed packaged storage/native launch checks and strict Developer ID verification.
Its fingerprint is `dbe0be4cfaac1a14e40c2952bc97ca5847e2058cc9d65632732ac34d1bea3ec9`.
Mac activation now consumes a verified shared release ZIP; the retired source/delta
activation command rejected this candidate without changing the serving app.
Apple notarization upload was explicitly approved after automatic approval review
rejected the initial upload. Archive preparation and Console publication are queued
behind a verified live guest packaging lease. A signed prepared app and a queued
release are not production delivery or ChatGPT hardware-key acceptance.
