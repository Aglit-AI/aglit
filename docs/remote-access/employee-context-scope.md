# Employee context across device switches

The authenticated remote context supplies agent identity and branding to web/mobile. It belongs to the selected device and workspace; it is not portable merely because two devices use the same workspace.

`remoteScopeStore` normalizes the existing auth response's `selectedDeviceId` into its internal `deviceId` when `deviceId` is absent. This lets the existing scope compatibility check reject an old device's response. Every actual route scope change clears the previous resolved context, including legacy context without device fields. A no-op scope update retains context. The next authenticated response supplies the new employee identity; UI must not infer it from a name, URL, or previous employee.

```mermaid
sequenceDiagram
    participant Route
    participant Scope as Remote scope store
    participant Auth as Authenticated bootstrap
    participant UI
    Route->>Scope: Change device or workspace
    Scope->>UI: Clear resolved employee context
    Auth->>Scope: Response with selected device and agent
    alt Response matches current scope
        Scope->>UI: Apply employee identity
    else Response belongs to previous scope
        Scope->>UI: Keep context empty
    end
```

Mobile bridge credentials supply the shared bootstrap request; their presence does not
skip scoped authentication or mark the runtime ready. Web and native WebViews apply the
same authenticated response before resolving the selected employee. New-chat metadata
prefers that response over workspace-wide manager defaults. If identity arrives after the
initial render, a selection still following the old default follows the resolved employee;
explicit and independently selected employees remain selected. Unresolved fallback choices
are not persisted as user selections.

The public worker's authenticated preflight can answer before the desktop auth handler. Its managed workspace overlay therefore applies the generated device-to-employee profile after workspace defaults, including the registered device name and employee description/example phrases. Unknown assignments retain existing workspace behavior; names are never used to infer agent IDs. This shares the employee mapping already used for device-list presentation. For scoped auth forwarded to an authorized device, the worker sets the existing `employeeId` API parameter from that same assignment after selecting the device. Otherwise the desktop handler can fall back to a workspace manager despite a correct public preflight. The desktop's consolidated middleware still validates the request and its agent scope.

This isolates presentation and routing state; server middleware still enforces authorization. In Staging, switch between two authorized employees, send a name-only question, and verify the sender and persisted chat scope after refresh. A stale title alone does not prove incorrect dispatch.

Task-title hydration only queries an explicit linked task ID or a canonical task-run ID. Ordinary chat UUIDs are not task lookup keys. If an old or deleted task lacks optional title metadata, retain the conversation's existing presentation; only that exact missing-task outcome avoids an error toast. Authentication, transport, and unexpected task failures still surface.

When history projects a hidden task launch into a visible request, it retains only the persisted `author` attribution alongside the display-source marker. Internal launch metadata stays hidden. The shared web/mobile message card renders that author independently of the provider's `user` role. A legacy projected request with no saved author is labeled `Unknown sender`; neither the task requester nor the selected device supplies missing authorship. This is a read-time projection and leaves the append-only timeline unchanged.

```mermaid
sequenceDiagram
    participant Timeline as Persisted task timeline
    participant History as History projection
    participant Card as Shared message card
    Timeline->>History: Hidden launch, display text, authenticated author
    History->>Card: Visible request and saved author only
    alt Saved author exists
        Card->>Card: Render author display name
    else Legacy author missing
        Card->>Card: Render Unknown sender
    end
```

Assistant text deduplication is limited to one user turn. Preserve identical answers to separate user messages; suppress duplicate delivery within the same turn.
