# Aglit scripts and FIDO2 extension

This minimal extension restores the existing Aglit identity with website userscripts, FIDO2 desktop-stream forwarding, and exact native-tab focus. It does not restore debugger automation, downloads, credential autofill, or an HTTP bridge.

Open **Manage website scripts** in the popup to add, edit, enable, or delete JavaScript. Choose HTTP/HTTPS match patterns and grant access on save. Scripts run in Chrome's isolated USER_SCRIPT world, without extension messaging or native-host access. Changes apply on the next page load. This basic manager does not implement Tampermonkey GM_* functions, metadata import, or @require. Chrome 138+ requires **Allow User Scripts** in extension details; Chrome 136–137 requires Developer mode. Stored scripts use local Chrome storage and do not leave the profile.

The manager recovers supported scripts from the earlier Aglit extension's local
collection once, preserving website exclusions and the original stored data.
Recovered scripts are initially disabled: review and enable each one through the
normal website permission flow. Recovery preserves an existing new collection
and never repeats after a recovered script is deleted. Unsupported records and
records beyond the 50-script limit remain in the original collection. Retired
automatic DOM observation and frame-wide execution are not resumed.

Managed VM upgrades preserve the existing key, derived extension ID, Chrome
profile, and prepared unpacked directory. Canonical standalone development uses
`iofbnhmcehcinljmjnjgmneadmpjchag`. The native host registers only the prepared
identity. Managed versions add the deterministic extension commit count as their
fourth component. Store publishing is not required for managed unpacked updates.

Promoted managed runtimes prepare the resources, register the native host, and
open the private updater in the existing installed profile. The updater verifies
the development installation, exact ID and version before reload. A missing
initial installation remains explicit; file preparation alone does not prove
seamless first-time setup.

Enable **Allow access to file URLs** in Chrome extension details for both the
installed Codex/ChatGPT extension and Aglit. Aglit declares `file:///*` as an
optional host permission so Chrome exposes its file-access control. Website
scripts continue to require their existing HTTP/HTTPS site grants.

Managed setup grants file URL navigation to both extensions, including Codex's
stable and development IDs. Chrome's navigation policy does not set its separate
profile file-access switch. The native installer opens Codex details when an
installed copy lacks that switch; Aglit's private update page stays open with a
setup link until its live `isAllowedFileSchemeAccess()` check succeeds. These
paths preserve Chrome's protected preferences and existing managed identity.


# Native tab focus

On Windows, an authorized Aglit browser-stream focus action uses the existing
private native-messaging connection to activate its original Chrome tab and
window. The extension acknowledges success only after Chrome reports that exact
tab active and its original window focused. Closed tabs and changed connections
fail explicitly; the action never navigates or substitutes another tab.

This capability adds no browser permissions and does not attach a FIDO2 lease,
read page content, or expose messaging to website scripts. It requires the
installed managed extension and one authenticated native connection.

# FIDO2 over desktop streams

This optional Chrome extension forwards WebAuthn registration and sign-in requests
from the streamed desktop's browser to one explicitly enabled viewer. The viewer
still approves the native passkey/security-key prompt. Credential private keys
remain in the viewer's authenticator.

The passkey bridge does not inject authentication code into websites. Website
scripts are separately managed through the options page and scoped optional site
permissions. The extension has no debugger automation or HTTP listener.

```mermaid
sequenceDiagram
  participant Site as Remote HTTPS site
  participant Chrome as Remote Chrome proxy extension
  participant Native as Native messaging helper
  participant Desktop as Aglit desktop runtime
  participant Viewer as Authorized stream viewer
  Viewer->>Desktop: Enable FIDO2 for this stream
  Desktop->>Native: Attach exclusive 12-second lease
  Native->>Chrome: Attach proxy
  Site->>Chrome: Browser-validated WebAuthn request
  Chrome->>Native: Original options and origin override
  Native->>Desktop: Authenticated private socket
  Desktop->>Viewer: Reliable stream data channel
  Viewer->>Viewer: Approve passkey/security-key prompt
  Viewer->>Desktop: Credential response
  Desktop->>Native: Complete pending request
  Native->>Chrome: Complete request
  Chrome->>Site: WebAuthn response
```

## Supported scope

- Host: Chrome 136+ on macOS, Windows or Linux, with this extension and its native
  host installed in the intended browser profile. Chromium and Edge registration
  paths are included but their live behavior has not been validated.
- Viewer: supported Chromium browser on an HTTPS Aglit origin. Its administrator
  must explicitly allow that exact origin with the
  `WebAuthenticationRemoteDesktopAllowedOrigins` enterprise policy. Chrome applies
  policy restrictions, including affiliated users. Browser capabilities alone do
  not prove policy is configured. The app does not silently install this policy.
- Remote HTTPS web origins only. Native host applications, Safari, Firefox, iOS
  viewers, local HTTP/localhost sites, generic USB tunneling and conditional
  passkey autofill are outside this implementation's scope.
- The host extension attaches to an entire Chrome profile. Use the intended
  profile only; the browser API provides no per-tab attachment. One extension
  connection and one viewer lease may be active in each Aglit runtime. Loading the
  extension in multiple profiles can make a different profile acquire the native
  connection; disable it in profiles that should not participate.
- `isUserVerifyingPlatformAuthenticatorAvailable()` reflects the capability
  reported by the opted-in viewer for that lease. It is false after detach or
  expiry. The viewer browser enforces authenticator user presence and verification.

## Explicit installation

Installation changes per-user native messaging registration. Run it only on the
specific authorized host and browser profile. Nothing is installed by app startup,
builds or this source change. Keep Node at the selected stable path.

From a source checkout, on macOS:

```sh
node scripts/dev/install-webauthn-proxy.cjs \
  --user-data "$HOME/Library/Application Support/Aglit AI" --browser chrome
```

On Linux:

```sh
node scripts/dev/install-webauthn-proxy.cjs \
  --user-data "$HOME/.config/Aglit AI" --browser chrome
```

On Windows, in PowerShell:

```powershell
node scripts/dev/install-webauthn-proxy.cjs `
  --user-data "$env:APPDATA\Aglit AI" --browser chrome
```

Use the actual Electron `userData` directory for the target runtime; development
and production runtimes must not share it. `--node <absolute executable>` selects
Node explicitly. `--resources <absolute directory>` allows installation from the
packaged `chrome-extension` resources instead of this source checkout. The installer
copies a stable extension/helper into the specified userData directory and
registers only `com.aglit.desktop_webauthn` for the selected browser. It does not
open Chrome, force-install extensions, edit enterprise policy or enable forwarding.
Linux snap/Flatpak browser sandboxes may require their own native-host packaging.

1. Open the intended browser's extension management page, enable Developer mode,
   and load the unpacked extension directory printed by the installer.
2. Verify the extension ID is `iofbnhmcehcinljmjnjgmneadmpjchag`.
3. Open an authorized desktop stream and enable FIDO2. If connection is pending,
   open the extension popup, choose **Connect**, and retry the stream control.
4. With the viewer origin policy configured, start a passkey registration or sign-in
   on an HTTPS site in remote Chrome and approve it on the viewer.

The committed public manifest key stabilizes the unpacked extension identity. No
private signing key is retained. Store publication/signing requires a separately
authorized distribution workflow; this feature has not been published.

## Lifecycle and security

The main process writes a random 256-bit secret and socket address to
`<userData>/ipc/desktop-webauthn.json`. On Unix, the config and socket have mode
`0600` inside private directories. Windows uses a random named pipe and the same
secret; keep userData protected by the current user's normal profile ACL. The
helper validates the exact calling extension origin and config ownership/mode on
Unix. No secrets or credential payloads are logged or persisted.

A previous runtime generation retains its bridge descriptor while a lease or
command is active; a new generation fails rather than taking over that connection.
After authentication is disabled or expires and commands drain, the watchdog
closes the idle transport and removes only its own secret-matching descriptor.
The next authorized attach starts a fresh transport and reloads prepared extension
identity/version metadata. Cleanup calls are serialized so overlapping idle and
app shutdown cleanup cannot unlink a replacement descriptor. A stale descriptor is removed only
after its recorded process is confirmed dead. The short initialization lock is
never automatically stolen. If startup crashes while creating the bridge, verify
all runtimes for this userData are stopped before removing only
`<userData>/ipc/desktop-webauthn.json.lock` and retrying. Disposal removes a
descriptor only when it still carries that runtime's own secret.

Unknown command fields are rejected before effects. An authenticated renderer IPC
boundary must call `parseDesktopWebAuthnCommand` before changing its ownership
state and permit only the actual desktop-stream host renderer. The bridge also
validates independently. A lease ID is correlation, not authorization.

`attach` takes `{ action, leaseId, isUvpaa }`; `poll` and `detach` take
`{ action, leaseId }`; `complete` additionally takes `requestId` and exactly one of
`responseJson` or `{ name, message }` in `error`. Poll at roughly one-second
intervals. The 12-second heartbeat is enforced by both runtime and extension.
Disconnect, lease expiry, disable or runtime disposal detaches interception and
aborts outstanding requests. A request is never replayed across reconnect.
Per-request options/responses are capped at 128 KiB, framing at 256 KiB, and
pending ceremonies at eight. Another viewer cannot replace an active lease.

Chrome supplies `remoteDesktopClientOverride` in its serialized options after
validating the RP and caller origin. Those options travel intact. The viewer must
preserve that extension, challenge and RP ID, and must not retry without origin
override if browser policy rejects it. Every ceremony should show its actual
remote origin for explicit viewer approval.

## Validation status

Source syntax/compilation checks do not establish native messaging installation,
Chrome policy acceptance, real authenticator prompts or end-to-end login. Earlier
prototype setup is not acceptance of the restored managed extension. Validate
registration, sign-in, user cancellation,
stream disconnect and an unconfigured viewer browser on the authorized product
surface before rollout.

References: [Chrome proxy API](https://developer.chrome.com/docs/extensions/reference/api/webAuthenticationProxy),
[native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging),
[Chromium policy](https://chromeenterprise.google/policies/#WebAuthenticationRemoteDesktopAllowedOrigins).
