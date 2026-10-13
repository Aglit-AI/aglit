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

The canonical browser component is `packages/chrome-extension`. The existing
Store item is `bbobmchijgohbkajmidhccpdgmdfinno`; unpacked development uses
`iofbnhmcehcinljmjnjgmneadmpjchag`. Native-host registration recognizes only these
explicit identities. The Store ZIP includes browser code only, not Node helpers
or user data. Publication and review use `scripts/deploy/chrome-extension-release.cjs`.

Default policies require the new minimal extension version. Never force-enable
the retired automation version as a fallback. Remove Aglit's Tampermonkey
provisioning only after the replacement is published and script/FIDO2 acceptance
passes on the target. The release owner then records the inspected version with
`install.cjs --replacement-accepted <version>`; ordinary runtime startup cannot
create that receipt. Existing Tampermonkey provisioning remains until the receipt
is present. Preserve unrelated extensions and user script data.

Managed runtime startup registers stable extension resources and the native host
only after active-generation confirmation. A staged/prewarmed runtime must not
change the active guest's browser integration. Verify the loaded browser version,
native connection, a disposable userscript on an owned page, and a real approved
WebAuthn ceremony separately from app signing and HTTP health.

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

## Publisher recovery evidence

History commits `e96401684` and `27608362b` identify existing Store item
`bbobmchijgohbkajmidhccpdgmdfinno`, publisher
`7767c08c-ee13-44ac-b013-7a20d8f9511b`, and unattended service-account credentials
in the ignored owner-readable root `.env.local`. The earlier Store-assets guide
identifies publisher account `allen@aglit.ai`. The current Agle release account is
`allen@aglit.ai`; its status read
returned HTTP 403 PERMISSION_DENIED. No credential values were printed or copied.
The local checkout has no configured Store credentials. Developer-dashboard UI
access was denied by the browser tool; do not retry it through another surface.
A browser-only ZIP was prepared and integrity-checked locally, but has not been
uploaded or submitted. Source/package validation does not establish publication.

Console publication from the earlier frozen candidate stopped before upload on
two existing public-worker type errors. Focused source fixes copy the music asset
body into an ordinary ArrayBuffer and insert pipeline labels with an unambiguous
DOM API. They still require the new candidate's public compilation/release check.
The healthy serving Agle generation has not been promoted to this revision.
