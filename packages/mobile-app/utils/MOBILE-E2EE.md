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
are invalidated on account, native scope, device, remote session/token, or key
changes. Only native voice setup resolves a handle to raw AES material; arbitrary
page-supplied WebSocket destinations and unencrypted voice setup are rejected.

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

Run the bounded dependency-free behavioral coverage with a Node version supporting
`node:module.stripTypeScriptTypes`:

`node --test packages/mobile-app/utils/mobileWebViewSecurity.test.mjs`

The tests exercise the generated bridge, actual navigation/message callbacks and
native crypto scoping. Physical-device validation remains necessary before release.
