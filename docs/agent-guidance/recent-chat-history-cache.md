# Shared recent-chat history cache

The hosted chat used by web and the mobile WebView shares one history-loading path. A concrete chat route must pass a fresh authenticated `getChat` read before any transcript is mounted. Cached IDs, prior success, or a saved employee selector do not establish permission.

On a cold open, the route permission read requests the newest 40 messages and 8 tool previews. Its authorized response supplies the initial transcript, so the page does not make a second sequential history request. Owner discovery still passes `employeeId: null`; the response must match the requested session and device and provide a canonical agent.

On a repeat open, an exact account/device/agent/session snapshot allows a metadata-only permission read. Only after that read succeeds does the page display the cached window and refresh history in the background. Current response metadata and approval state take precedence over the snapshot. Audit views continue to fetch their requested full-data window. Credential/scope changes invalidate the route authorization result, including pending responses.

```mermaid
sequenceDiagram
    participant Viewer as Web / mobile WebView
    participant Cache as Encrypted IndexedDB
    participant API as Authorized employee API
    Viewer->>Cache: Read exact account/device/agent/session snapshot
    Cache-->>Viewer: Bounded paint hint or miss
    Viewer->>API: Fresh permission read (history included on miss)
    alt Denied or removed
        Viewer->>Cache: Delete snapshot
        Viewer->>Viewer: Show unavailable; do not mount transcript
    else Authorized cache hit
        Viewer->>Viewer: Display cached history with current metadata
        Viewer->>API: Refresh newest history in background
    else Authorized cache miss
        API-->>Viewer: Initial bounded transcript
        Viewer->>Viewer: Display response without duplicate preload
    end
```

Durable browser snapshots use AES-GCM with an account-specific, nonextractable CryptoKey stored in IndexedDB. Authenticated encryption binds ciphertext to the complete cache identity. Each account retains at most 16 snapshots, each at most 256 KiB before encryption, for up to seven days. Snapshots retain at most 40 messages and 16 tool previews, exclude full tool data, live streams and pending approval objects, and retain pagination markers. Writes are serialized and unchanged conversation objects do not trigger encryption again. IndexedDB failures are optional cache misses; a stalled read adds at most 150 ms before the normal history request.

This is a browser/WebView performance cache, not a cloud history mirror. Web and mobile use the same implementation but keep their own local snapshots. Fresh permission checks and history updates still require the employee API; an offline employee is not made readable by this change. Large assets and older transcript pages remain lazy-loaded.
