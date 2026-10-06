# iPhone tool live stream

An iPhone action publishes the exact assigned phone as a chat stream. The shared web/mobile stream rail retains that phone beside the laptop, and opening it selects the phone's existing native video transport. Discovery actions do not create a stream.

```mermaid
sequenceDiagram
  participant Tool as Authenticated iPhone tool
  participant Registry as Session workspace assignment
  participant Chat as Chat stream state
  participant Viewer as Shared web/mobile viewer
  participant Native as Existing native video route
  Tool->>Registry: Match host, bridge and resolved UDID
  Registry-->>Tool: Exact assigned iOS screen
  Tool->>Chat: Publish stable device stream identity
  Tool->>Tool: Execute native action once
  Tool->>Chat: Attach existing scoped screenshot proof if present
  Viewer->>Chat: Render phone and laptop targets
  Viewer->>Native: Open selected registered device under authenticated signaling lease
```

`registeredDeviceId` is routing metadata, never authorization. Registration requires the persisted session workspace and matching employee/host assignment; it rejects default workspace, hidden calls, unavailable or ambiguous targets. The viewer and existing native route independently enforce access. Neither registration nor thumbnail navigation starts background capture polling or native input. Only the selected live surface owns the viewer.

Focused checks cover assignment rejection, publication/persistence, action handoff, initial phone selection, explicit switching, stream-store retention, and compact navigation with both laptop and phone before a saved frame exists. Deployment and changed-product live video proof are separate acceptance observations.