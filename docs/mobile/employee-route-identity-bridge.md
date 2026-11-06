# Mobile employee route identity bridge

The mobile app embeds the shared remote web product in a native WebView. Employee changes originate
in the shared employee selector, while remote-session credentials and the WebView source are owned by
the native shell. The two layers synchronize through one explicit identity event.

```mermaid
sequenceDiagram
  participant U as Mobile user
  participant W as Shared web route store
  participant B as WebView bridge
  participant N as Native mobile selection store

  U->>W: Select employee
  W->>W: Commit normalized route
  W-->>B: aglit:remote-route-change with route IDs
  B-->>N: mobileRemoteRouteChanged with the same route IDs
  N->>N: Atomically set deviceId + workspaceId
  N->>N: Select matching device session material
  N-->>W: Render source for the selected employee
```

The payload carries `deviceId`, `workspaceId`, `employeeId`, `sessionInitEmployeeId`, `sessionId`, `view`,
and `mode`. Native rejects incomplete payloads and does not infer identity from a URL, employee name,
chat title, timestamp, or delivery timing. The device and workspace are published in one Zustand
update so a render cannot combine the new device with the previous workspace. Remote-session tokens
and server encryption keys are selected only from the exact target `deviceId`. When a target has no
cached session, native clears the previous device's token, derived AES key, and server key before it
reloads and authenticates the target; global credential fallback is forbidden across device scopes.

Persisted new-chat launch records are cached by their canonical `sessionId` and raw storage value.
This keeps Zustand snapshots referentially stable across WebView refreshes; reading session storage must
not construct a new launch object during every React snapshot read.

Workspace-scoped proof images use the authenticated runtime fetch path and the bounded secure-media
cache. They are not handed to the browser as one-time signed `<img>` URLs, avoiding nonce replay and
scope loss during WebView or mini-chat remounts.
