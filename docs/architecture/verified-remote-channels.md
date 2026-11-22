# Verified remote channels

Remote device data is admitted through one endpoint-authentication gate and returned through one encrypted response writer. Relay authentication identifies a transport hop; it does not establish a private endpoint channel.

## Trust boundary

The relay, push provider, and TURN server must not receive device content or determine a device's trusted identity. The desktop endpoint and its signed native clients are trusted. Browser clients also trust the origin that delivers their executable JavaScript. An attacker controlling that origin or an unlocked endpoint remains outside the protection of this transport design.

A browser/native viewer explicitly compares the desktop identity fingerprint with the locally displayed fingerprint. Identity pins are scoped to account and device. The desktop signs the bootstrap transcript binding its identity to the authenticated account, device, viewer signing key, viewer encryption key, server encryption key, and session credential. Unsigned bootstrap context, owner tokens, and authorization metadata are not adopted. A changed identity requires explicit re-pairing. Legacy unverified caches cannot establish encryption readiness.

External MCP/OAuth and provider webhook integrations are separate third-party APIs with their own authorization. They are not endpoint device channels and are not covered by this E2EE claim; their providers/HTTPS termination may see integration payloads. Task webhooks use `/integrations/webhooks/{eventType}`; the former `/remote-access/webhooks/{eventType}` endpoint returns `410` without processing an action. This design also does not provide forward secrecy against later compromise of persisted endpoint keys.

Managed employee devices use the owner-installed device roster as their identity trust anchor. A key returned by a cloud lookup is not a substitute for that roster.

## Admission and response flow

1. Bootstrap and health routes are registered outside the protected data router.
2. A viewer adapter verifies its session-bound v2 request proof and decrypts any request body. A managed-device adapter verifies the installed sender identity and opens a sealed delegation envelope. Worker signatures alone cannot pass either adapter.
3. Each adapter prepares a request-local channel. Only completed authentication admits it into a `WeakMap<Request, RemoteChannelResponder>`.
4. `requireAuthenticatedRemoteChannel` is the only continuation into the protected router. A request without an admitted channel is denied.
5. `prepareRemoteChannelResponse` is the sole writer for protected JSON, finite bytes, and SSE. Route handlers supply application data; they do not decide whether encryption is required.

The response writer captures plaintext before `json`, `send`, `write`, `end`, or `flushHeaders` can emit it. JSON and bytes are sealed once. SSE data, event names, IDs, and retry values are enclosed in encrypted records. Sensitive response metadata is removed from the outer headers and returned inside the authenticated payload when supported. Finite buffered responses are limited to 64 MiB; larger assets must use their scoped asset transport. Encryption failures close the connection. Empty 204/205 responses become a bound encrypted `null` with status 200 so absence of ciphertext never looks like success.

Authentication failures before an endpoint channel exists may return a generic public error. Clients may use that error only to stop/reauthenticate. It cannot supply private application data, redirect targets, or replacement keys.

## Shared wire validation

`packages/crypto/src/remote-channel-binding.ts` defines the authenticated inner record. It binds channel kind, direction, request/handshake nonce, sequence, terminal state, and HTTP status where applicable. HTTP and voice adapters reuse this record format inside their existing authenticated encryption. This provides authenticated domain separation; it does not claim independently derived direction keys for those transports.

The shared HTTP decoder handles browser, desktop, and mobile JSON, bytes, and SSE. It rejects plaintext successes, reflected requests, ciphertext from a different request, changed status, duplicates, out-of-order records, records after completion, and streams without an authenticated terminal record. It reconstructs response headers from authenticated content rather than accepting relay-provided presentation or redirect headers. Each request captures its verified key/opaque handle and authentication scope before dispatch. Account/device changes invalidate in-flight response delivery, including subsequent stream frames.

V2 request signatures bind method, canonical path and query, session credential, ciphertext body, timestamp, and nonce. The endpoint records replay claims atomically on disk before using them, so service restarts do not reopen the acceptance window. Signed requests cannot change route or session, and replay checks remain required even when the relay also checks them.

## Mobile isolation

Mobile private signing/ECDH material and derived AES keys stay outside the WebView. The bridge exposes operations and scoped opaque handles. It checks the exact configured origin and the active account/device/session generation for each operation. Native bootstrap verification must acknowledge the signed transcript before credentials are published. Missing native capabilities fail closed rather than enabling browser key storage.

Native HTTP and voice entry points require verified device identity. Voice JSON and binary audio share ordered authenticated records and a terminal state. Reconnecting requires a fresh signed handshake; a previously signed WebSocket URL is not reusable authorization.

## Device-to-device operations

The shared sealed managed-device transport encrypts task data and file manifests before the public relay sees them. The caller must supply the enrolled destination public key. RSA-OAEP-SHA256 wraps a random session secret; HKDF derives separate request, response, and file keys. Authenticated metadata binds sender, destination, agent, request ID, method, path, wrapped key, and response status. Opening an envelope is not sufficient sender authentication: only the adapter that first verifies the installed roster identity may admit it.

File bodies use bounded authenticated frames with index/length binding and a mandatory terminal frame. The receiver checks all frames, the total byte count, and the content digest before atomically publishing the destination file. Partial or altered files are discarded. Encryption streams are single use to prevent nonce reuse.

## Media and push

Remote screen media uses direct peer WebRTC with STUN and signaling through the verified encrypted channel. There is no TURN fallback: a network that prevents a direct connection may prevent live streaming. The cloud-terminated SFU/WHIP/WHEP path is retired; its public operations return an unavailable response, and persistent publishers cannot start that path. DTLS-SRTP terminates at the endpoints.

Browser voice WebSocket upgrades offer a fixed `aglit-voice-v1` subprotocol followed by encoded session and user credentials. The public worker uses the session credential for device routing, then removes credential subprotocols and forwards scoped headers to the endpoint. The endpoint still checks the active session, one-use signed URL proof, and voice E2EE key. Native mobile voice sends those credentials in request headers. Voice upgrades reject credentials in URL query parameters; older installed mobile bridges that cannot send scoped headers must update before remote voice works. Never log upgrade URLs or protocol headers containing credentials.

Push notifications are generic wakeups on every platform. The allowlisted outer envelope contains routing identifiers and the existing authorization audience, but no task names, messages, arguments, screenshots, proof URLs, or approval controls. The application loads details and actions through its verified channel. Relay-provided notification encryption keys are not trusted to authorize private push content.

Direct OS notification actions were retired because their reply text and action choices crossed the public relay outside the endpoint channel. The public capability route returns `410`; native notifications open the app, where replies and approvals use the verified encrypted channel. Existing installed clients and previously delivered notifications require coordinated rollout. Established-session restoration uses signed, encrypted `/remote-access/api/auth/session`; the former plaintext success on `GET /remote-access/api/auth` is retired. Account-level device discovery uses `/users/me/remote-pipeline-devices`; unscoped `GET /remote-access/api/pipelines` returns `410`. Remote device authentication rejects plaintext verification codes; current browser and server-to-server callers use PAKE. Successful first pairing and key enrollment now seal the complete session response to the viewer's ECDH key; old plaintext bootstrap clients receive `426`, and the relay does not store the new token. Pairing challenge metadata, static assets, health, account discovery, and external webhooks remain separate control-plane or integration surfaces. Relay-visible account authorization and routing metadata are outside the endpoint content channel.

## Account and key restoration

The authenticated public/native account must be available before account-scoped key lookup and device verification. The shared remote shell reads `/api/users/me` on employee/chat routes as well as the root route; public login publishes that principal before consumers run. A device bootstrap response cannot select the account.

Refreshing endpoint keys clears only endpoint-session credentials. Public-login credentials remain owned by the public authority and survive device-session refresh. Explicit credential clearing/sign-out still removes them.

A cookie session alone does not make a client ready. When local client keys are absent, the two-factor page uses the existing shared bootstrap coordinator to bind them. Otherwise it verifies and applies the restored bootstrap. Completion callbacks run only after verification and credential storage have finished; verification failure cannot acknowledge completion.

```mermaid
sequenceDiagram
  participant UI as Shared web/mobile UI
  participant Public as Public account authority
  participant Client as Client security manager
  participant Device as Device endpoint
  UI->>Public: Read authenticated account
  Public-->>UI: Account identity
  UI->>Client: Publish account, load scoped client keys
  Client->>Device: Restore or establish endpoint session
  Device-->>Client: Account-bound signed bootstrap
  Client->>Client: Verify identity, await native acknowledgement and key storage
  Client->>Client: Replace endpoint credentials, preserve public login
  Client-->>UI: Verified session ready
  UI->>Device: Encrypted protected requests
```

## Migration and verification

This is a coordinated protocol change. Deploy compatible endpoint, relay, browser, and native builds together; old clients fail closed. Users must re-pair legacy sessions using the desktop fingerprint. Generic push previews and direct media are intentional behavior changes. This commit does not itself constitute a mobile store release or device rollout.

Focused regression tests live beside the crypto, middleware, native bridge, push, relay, and media policy source. They use synthetic identities and content, real crypto primitives, streaming adversarial cases, and an actual Node response object for middleware recursion. The native Swift wire test exercises CryptoKit interoperability; it is not a substitute for an installed iOS/Android release smoke test.

No implementation or test suite establishes a zero probability of a security flaw. Remaining assumptions include uncompromised endpoints, trusted code delivery, trustworthy initial fingerprint/roster enrollment, dependency correctness, and correct release packaging. Future transport changes must preserve the single admission/writer boundary and extend shared adversarial tests rather than add route-specific exceptions.
