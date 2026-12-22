# Mobile encryption boundary

The authenticated WebView trusts only the exact `REMOTE_SURFACE_HOST_URL` origin
from native build configuration. Release configurations require HTTPS. Native
navigation callbacks reject foreign documents, external links open outside the
credentialed WebView, injected scripts independently check the final document
origin and top frame, and native message handling repeats the origin check.

Native SecureStore encryption and signing private keys never enter generated
JavaScript. Restored page metadata contains public keys only. The page calls
`__AGLIT_MOBILE_CRYPTO_REQUEST__` with `encrypt`, `decrypt`, `encryptBinary`,
`decryptBinary`, `isReady`, `getKeyHandle`, `getKeyInfo`, or `getServerPublicKey`.
The bridge adds the native account/device scope and remote-session ID. Native
verifies this context before crypto and returns results through the matching
`__AGLIT_HANDLE_MOBILE_CRYPTO_RESPONSE__` callback.

`getKeyHandle` returns an opaque `native:` reference, never AES key bytes. Handles
are invalidated on account, native scope, device, remote session, or key
changes. A renewed token keeps the same key, so replies to earlier requests stay
readable. Only native voice setup resolves a handle to raw AES material; arbitrary
page-supplied WebSocket destinations and unencrypted voice setup are rejected.

Large request bodies use sealed content. The page encrypts the body with a one-time
AES-256-GCM key, and native encrypts only that key with the session key. The page
never receives the session key; it knows the one-time key only for bytes it already
holds. The request signature covers the envelope that contains the one-time key, and
AES-GCM authenticates the content. The computer refuses content without its key. The
page uses this only when the computer's encrypted `/auth/session` response reports
`sealedRequestContent: 1`. For older computers native encrypts the whole body in slices.

Large replies use the same idea. The page puts `sealed1_` in front of the signed request
nonce. The computer then encrypts a large reply or stream event with a one-time key, and
the session key encrypts only that key. Native opens the key; the page opens the content
with Web Crypto. The content still holds the record bound to the request nonce, direction,
sequence and HTTP status. The one-time key is not stored and is never reused. Older
computers ignore the prefix; native then decrypts their large replies in slices, shortest
first. The page posts large ones to native one at a time. Native's own reads from other
computers (previews, recent chats, tasks) are not sealed: iOS uses its built-in decryption
and Android decrypts them in the same slices.

```mermaid
sequenceDiagram
  participant W as Trusted WebView
  participant N as Native bridge
  participant K as Native key state
  W->>N: Crypto request + native scope + device + session
  N->>N: Verify document origin and current scope
  N->>K: Derive/use current session key
  K-->>N: Ciphertext or authenticated plaintext
  N-->>W: Correlated result (no private key)
```

On a physical Staging device, verify pairing, authenticated app navigation, and native voice on the selected device.

`commitBootstrap` is the only session adoption operation. It awaits native
verification of the device's signed bootstrap transcript, local client keys,
active account/device scope, and a SecureStore fingerprint pin. First pairing
and explicit replacement require the trusted pairing UI's full target-local
fingerprint input. Background repair cannot introduce a pin. Legacy cached
sessions without verified account and fingerprint metadata are discarded while
client private keys remain native. The app generates initial client keys before
loading the authenticated WebView.

Native HTTP proofs bind the method, canonical route/query, session token hash,
timestamp, nonce and encrypted request bytes. The native signer validates this
context before signing. Successful remote JSON and preview responses must be
encrypted; unsigned server-key headers cannot replace paired keys. Native Voice
requires E2EE and encrypts config, control and transcript JSON in addition to
binary audio.

All native HTTP callers now use the shared response decoder from
`packages/crypto/src/remote-session-crypto.ts`, which captures the request's own
key and nonce. Responses pass through the shared authenticated-channel record
codec with request nonce, response direction, sequence zero, and HTTP status.
A decoder is single-use. The native requester retains it with the actual
Response object, including concurrent requests; status-only callers also verify
successful acknowledgements before returning.

Swift and Kotlin are native adapters to the same `remote-channel-binding` wire
format. Voice JSON and audio share a monotonically ordered counter per direction;
audio remains in binary AES-GCM envelopes, with a bound JSON record containing
base64 audio inside the ciphertext. Authenticated terminal records close the
channel. Missing, repeated, reflected, reordered and foreign-channel frames fail
closed. Native modules do not reuse a consumed WebSocket URL proof for reconnect;
the caller must obtain a fresh signed connection.
