# Anywhere Access authentication

Anywhere Access uses the signed-in app account, the destination installation’s persistent RSA identity, and the viewer’s signing and encryption keys. Destination-local verification codes are optional and on when no preference is saved. The agent settings dialog can enable `requireAnywhereAccessTwoFactor` through the desktop-only Anywhere Access endpoint; enabling it revokes existing remote sessions and requires a verified challenge before new key enrollment. Toggling Anywhere Access preserves this preference. This is device-bound authentication; app code signing is not user authentication.

The switch lives in desktop Agent settings. The canonical update operation accepts `enableAnywhereAccess` and optional `requireTwoFactor`. Its OpenAPI `x-aglit-desktop-settings-only` admission requires either an owned original Electron product frame or the private original Host-to-guest SDK transport with a current enrolled native owner receipt. The runtime also requires the single explicit active OAuth account and its current credential. Remote viewers and tool calls cannot change the switch, even when otherwise authenticated. General user settings, the legacy user-wide endpoint and social unlock cannot mutate it.

Enabling reuses/enrolls the installation’s persistent identity before publishing. Viewer bootstrap requires valid signing and ECDH keys; the destination signs the bootstrap transcript, and protected traffic retains signature, replay, encryption and ownership checks. Disabling persists the disabled flag, revokes active sessions and pending challenges, and tears down the user tunnel. Disabled runtimes reject fresh remote bootstrap and protected viewer requests.

Public account authentication and conversation context use separate headers. `x-aglit-public-chat-session` carries the existing account session credential; `x-aglit-conversation-session-id` identifies the requested conversation for the already authorized native bootstrap. The conversation header is a context hint and does not authenticate an account or grant access. Keep the account header intact when opening a saved chat: remote requests intentionally omit ambient cookies, so replacing it with a conversation ID makes otherwise valid account sessions fail at the public authentication boundary. Forward the context header under the existing signed worker transport and include it in the shared CORS header contract. Verify a real saved-chat open and follow-up through the hosted browser after deployment; direct native chat success does not establish the web authentication path.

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
