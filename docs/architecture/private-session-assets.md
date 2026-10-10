# Private session asset reads

Markdown may contain `/session-assets/<agent>/<session>/<path>` references. They
are handles interpreted by the application, not fetchable asset URLs. Web and
mobile load previews, audio/video, and downloads through `POST /assets/read`.
Only device routing belongs in the transport URL; file names, absolute host
paths, and preview/download options belong in the encrypted request body.

```mermaid
sequenceDiagram
    participant UI as Markdown / media viewer
    participant Client as Runtime client
    participant Relay as Public device relay
    participant Device as Authenticated device API
    UI->>Client: Asset reference
    Client->>Relay: POST /assets/read + encrypted reference
    Relay->>Device: Forward ciphertext
    Device->>Device: Authenticate, decrypt, validate persisted owner
    Device-->>Relay: Encrypted bytes, MIME, filename
    Relay-->>Client: Ciphertext JSON
    Client-->>UI: Decrypted text / data URL / object URL
```

The existing authenticated remote-session ECDH/AES-GCM key protects both request
and response. The consolidated authorization middleware validates the body before
file access. Session IDs and agent IDs grant no access: persisted session scope
must exist and its owner must match the authenticated agent. There is no
workspace-owner repair. The exact cached/live device thumbnail reference retains
its existing authenticated device scope.

Successful remote asset responses must be encrypted envelopes. Byte responses
carry `_binary`, base64 data, MIME type, filename, and cache policy inside the
ciphertext; outer HTTP headers contain no filename. Media becomes an in-memory
data/object URL after decryption. Asset anchors open the existing file viewer
instead of exposing a filename-bearing HTTP destination.

Legacy asset GET/HEAD routes, including signed URLs, return `410`. No signed raw
byte read bypass remains. Generic VM passthrough is disabled for asset reads so
it cannot forward a decrypted request or expose raw response bytes. Reads resolve
on the selected device using the existing local session/host-file resolver.

This change covers reads, not encryption at rest or the separate authenticated
employee streaming upload protocol. That existing PUT protocol is unchanged.
Old external links may stop loading. Videos are decrypted into memory rather
than streamed through signed range URLs, so large files require enough client
memory.

Focused validation covers reference normalization/traversal, strict session
ownership, retired routes, real response ciphertext and wrong-key rejection,
client fixed-route transport, plaintext rejection, and existing media parsing.
Deployment and live managed-device validation are separate, authorized steps.