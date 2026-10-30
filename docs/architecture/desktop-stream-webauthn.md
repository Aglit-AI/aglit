# Desktop stream passkeys and security keys

The desktop stream's **Use this device's passkeys** action enables FIDO2/WebAuthn
registration and sign-in using an authenticator available to the viewing device.
Each request shows the remote website's HTTPS origin before the viewer approves
opening the browser's authenticator prompt. Private keys remain with the authenticator.

## Supported configuration

- Remote desktop: Chrome 136+ on macOS, Windows or Linux, with the dedicated
  `Resources/chrome-extension` extension and its native messaging host installed.
- Viewer: HTTPS in Chrome 136+ with the exact viewer origin allowed by
  `WebAuthenticationRemoteDesktopAllowedOrigins`. This platform policy applies to
  affiliated users and does not accept wildcards. Android Chrome is included in
  the policy's supported platforms, but requires physical-device acceptance.
- Safari, Firefox, iPhone/iPad, and the existing mobile app WebView are outside
  this implementation's supported configuration. Browser API availability does
  not prove policy authorization or authenticator availability.

See the [Chrome proxy API](https://developer.chrome.com/docs/extensions/reference/api/webAuthenticationProxy)
and [Chromium policy definition](https://raw.githubusercontent.com/chromium/chromium/main/components/policy/resources/templates/policy_definitions/Miscellaneous/WebAuthenticationRemoteDesktopAllowedOrigins.yaml).
This redirects website WebAuthn requests, not arbitrary USB traffic, OS login,
or native applications' authentication requests. PIN, biometric and security-key
touch prompts remain owned by the viewer's browser/authenticator.

## Flow and authorization

```mermaid
sequenceDiagram
    actor User
    participant Viewer as HTTPS stream viewer
    participant Host as Isolated desktop stream renderer
    participant Main as Electron main
    participant Extension as Chrome FIDO proxy
    participant Site as Remote website
    User->>Viewer: Enable passkeys for this stream
    Viewer->>Host: Dedicated ordered WebRTC channel
    Host->>Main: Acquire scoped lease through local IPC
    Main->>Main: Verify owned renderer, active authorized stream, exclusive lease
    Main->>Extension: Attach through authenticated private native socket
    Site->>Extension: Chrome intercepts create/get with original origin
    Extension->>Main: Bounded request JSON
    Main->>Host: Poll returns request for lease owner
    Host->>Viewer: Private channel request
    Viewer->>User: Review website and approve
    User->>Viewer: Browser passkey/security-key prompt
    Viewer->>Viewer: Verify returned origin, challenge and operation
    Viewer->>Host: Serialized public credential or error
    Host->>Main: Complete matching active request
    Main->>Extension: Complete through same native lease
    Extension->>Site: Chrome resolves original WebAuthn operation
    Viewer->>Host: Disconnect/disable
    Host->>Main: Release lease and cancel pending operation
    Main->>Extension: Detach; resume ordinary local authentication
```

The shared wire contract is `shared/auth/desktop-webauthn-protocol.ts`; no HTTP API or
tool schema is added. Remote authorization uses the existing stream signaling
boundary. Local IPC verifies the exact app-owned host WebContents, top-level
document, active desktop session and matching stream/chat identifiers. Identifiers
alone do not authorize the bridge. The native transport uses a user-private socket
and random secret; Chrome's native-host manifest restricts the extension identity.

One viewer owns the native lease. Competing viewers receive an error. Request IDs
are bounded and correlated to active requests; stale replies cannot complete a
later request. The extension's platform-authenticator capability response comes
from the owning viewer. The relay preserves Chrome's `remoteDesktopClientOverride`
and requires an HTTPS requesting origin; it does not rewrite the website identity,
relax user verification, or persist credential payloads.

Opt-in establishes a direct peer connection even when ordinary video uses
Cloudflare fanout. Credential traffic must never enter Cloudflare's shared input
reply channel. Consent is ephemeral. Target changes, channel/peer loss, browser
cancellation, request deadlines, renderer shutdown and missed lease heartbeats
cancel pending work. Reconnection requires opting in again.

## Setup and acceptance

Follow the dedicated [extension setup](../../packages/chrome-extension/README.md).
The extension and installer are bundled as `chrome-extension` desktop resources.
Promoted managed-runtime startup provisions the native host and updates the
existing managed unpacked extension; first-time installation and viewer browser
policy still need verified setup.
No extension, authenticator, policy, production release or live device is changed
merely by building this feature.

Before release, use a configured physical viewer and remote desktop to manually
register and sign in with both a security key and a platform passkey. Confirm the
site receives the original origin/challenge, reject one prompt, abort one from
the site, disconnect while a prompt is open, switch desktop targets, and attempt
a second viewer. Confirm local Chrome authentication resumes after detaching and
that an unconfigured viewer fails clearly. Repeat Android acceptance on a physical
managed phone. Source review and compilation do not establish these live outcomes.
