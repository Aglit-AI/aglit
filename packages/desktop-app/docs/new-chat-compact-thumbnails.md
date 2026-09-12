# Compact new-chat desktop thumbnails

The shared NewChatPage uses the selected desktop participant's backend-provided thumbnail URI for its collapsed desktop tile. This applies before a conversation is created: participant metadata is requested with the existing stream-only session when there is no concrete chat session. Agent, workspace, and device scope remain explicit.

```mermaid
sequenceDiagram
  participant Page as NewChatPage
  participant Metadata as Assigned desktop metadata
  participant Tile as CollapsedStreamPreview
  Page->>Metadata: Existing chat session or compact stream-only session, explicit scope
  Metadata-->>Page: Authorized participants and cached thumbnail URI
  Page->>Tile: Selected participant thumbnail URI
  Note over Tile: Live WebRTC preview disabled while collapsed
  Tile->>Page: User expands tile
  Page->>Page: Existing expanded stream path
  Page->>Tile: User collapses stream
```

The secure image asset identity follows the complete backend thumbnail URI, including its version. It must not use an unrelated persisted stream-frame path: that would return an older cached image even when the thumbnail URI changes.

The existing 15-second metadata refresh interval and 120-second backend version bucket remain unchanged. Metadata listing must not trigger native screen capture. The backend URI retains cached-only mode and reads frames refreshed by the existing desktop publisher. Thumbnail URLs remain backend-owned; the page does not construct asset URLs or infer authorization from routing identifiers.

Validation must distinguish loaded cached imagery from live decoded video. Verify the real compact product page, changing image content, normal expansion and collapse, and the installed mobile surface separately. A changed URI alone does not establish freshness; a displayed fallback image does not establish WebRTC decoding. The local browser check for AGLI-38 showed continuously collapsed desktop imagery advancing from clock 10:52 to 10:58 across backend versions 14910296 to 14910299, with zero video elements and no expansion in that viewer. This establishes periodic cached-image freshness, not real-time video. Installed iPhone validation of this source patch remains open because its production bundle has not incorporated the change.
