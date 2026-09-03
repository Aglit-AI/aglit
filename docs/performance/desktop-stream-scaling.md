# Desktop stream scaling

Desktop streaming uses one persistent publisher and capture per device/stream source. Cloudflare
Realtime fans that source out to independent visible viewers. A route or stream identifier selects
the source; it does not grant access. Viewer creation and teardown continue through the existing
authenticated, device-scoped runtime/public API boundaries.

## Resource lifecycle

- A visible browser tab or Electron window may own its own viewer peer. This preserves concurrent
  desktop + web clients and two visible browser windows.
- A hidden document keeps its exact viewer alive for the existing two-minute idle grace so a quick
  tab switch retains live media and input continuity. Real or synthetic viewer activity renews
  that lease. When the lease expires, it preserves the last decoded frame, then closes its decoder
  and exact per-viewer signaling session.
- Returning to the document paints the preserved frame from the bounded in-memory cache while a
  new viewer attaches to the warm publisher.
- After the final viewer closes, the publisher remains warm for the two-minute orchestration TTL.
  When that TTL expires with no exact viewer, polling explicitly stops the peer, heartbeat,
  encoder, and capture tracks instead of leaving an orphan capture running indefinitely.
- Header-only minimized chats and chats fully obscured by an expanded chat do not mount
  `ChatDialog`. Normal mini chats and the expanded chat stay mounted, so mini/full presentation
  changes retain one media subtree.
- Native capture is bounded to 1920×1200 and 24 fps. The publisher sends one deterministic
  text-oriented encoding, which the SFU fans out without adding capture or encode work per viewer.

```mermaid
sequenceDiagram
    participant Tab as Web/Electron viewer
    participant API as Authenticated device API
    participant Pub as Persistent publisher
    participant SFU as Realtime SFU

    Tab->>API: Create exact scoped viewer
    API->>Pub: Attach viewer to device + stream source
    Pub->>SFU: One bounded capture/encoding
    SFU-->>Tab: Independent viewer media
    Tab->>Tab: document hidden; start two-minute idle lease
    alt tab returns or viewer activity occurs
        Tab->>Tab: Cancel or renew idle lease
        SFU-->>Tab: Continue existing live media
    else idle lease expires
        Tab->>Tab: Preserve last decoded frame
        Tab->>API: Close exact viewer
    end
    Note over Pub,SFU: Publisher remains warm for fast restore
    opt document returns after viewer suspension
        Tab->>API: Create fresh viewer
        Tab->>Tab: Show preserved frame until live media arrives
        SFU-->>Tab: Resume live media
    end
```

## Validation expectations

Performance validation should use the authenticated product route and cover one visible client,
multiple hidden tabs, two simultaneously visible clients, and desktop + web together. Record CPU,
GPU, and RSS only after startup settles. A restored tab must paint immediately from its preserved
frame and resume live media without a blank/flickering transition. Supporting unit/type tests do
not replace this real-product gate.
