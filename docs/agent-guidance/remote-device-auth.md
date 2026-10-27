# Anywhere Access authentication

Anywhere Access uses the signed-in app account, the destination installation’s persistent RSA identity, and the viewer’s signing and encryption keys. Destination-local verification codes and legacy `requireAnywhereAccessTwoFactor` environment/settings overrides no longer select the authentication flow. This is device-bound authentication; app code signing is not user authentication.

The switch lives in desktop Agent settings. The canonical update operation accepts only `enableAnywhereAccess`. Its OpenAPI `x-aglit-desktop-settings-only` admission requires either an owned original Electron product frame or the private original Host-to-guest SDK transport with a current enrolled native owner receipt. The runtime also requires the single explicit active OAuth account and its current credential. Remote viewers and tool calls cannot change the switch, even when otherwise authenticated. General user settings, the legacy user-wide endpoint and social unlock cannot mutate it.

Enabling reuses/enrolls the installation’s persistent identity before publishing. Viewer bootstrap requires valid signing and ECDH keys; the destination signs the bootstrap transcript, and protected traffic retains signature, replay, encryption and ownership checks. Disabling persists the disabled flag, revokes active sessions and pending challenges, and tears down the user tunnel. Disabled runtimes reject fresh remote bootstrap and protected viewer requests.

```mermaid
flowchart LR
  Desktop[Original desktop Agent settings] --> Native[Owned native frame or enrolled Host SDK]
  Native --> Account[Current signed-in account]
  Account --> Setting[Local Anywhere Access setting]
  Viewer[Authenticated remote user] --> Keys[Key bootstrap and destination identity proof]
  Setting --> Keys
  Keys --> Requests[Signed encrypted requests with replay protection]
```

Validation must exercise enable, code-free web/mobile connection, denied remote/tool mutation, and disable/session revocation on the original development runtime before publication. Source generation and syntax checks do not establish those journeys.
