# Notification preview capture

Approval media uses the same `TerminalActionTimelinePreview` request/response body as the chat timeline. The approval capture renders that body in a 390px notification-width layout, keeps command and output lines in the full image, and returns its scoped PNG only if capture finishes before the eight-second notification deadline (cold startup exceeded the previous three-second budget on a managed VM). A timeout leaves the existing text-only approval delivery intact. Sensitive approvals redact command/output and exclude source frames before capture.

For a completed todo with an inspected supported text proof (including `.log`), `resolveProofMedia` keeps the original file as `assetUri` and screenshots `FileTextPreview` as its `thumbnailAssetUri`. The same React component is used by the Files text preview in chat. The capture uses the existing text-proof extension policy and sanitizer, reading at most the first ten nonempty lines and 110 characters per line. A failed text preview returns an error rather than claiming a generic synthetic card represents Files. Other media kinds retain their existing image, frame, or generic fallback paths.

```mermaid
sequenceDiagram
  participant Agent
  participant Todo as Todo completion
  participant Media as resolveProofMedia
  participant Preview as Shared FileTextPreview
  participant Notify as Notification delivery
  Agent->>Todo: Mark done with inspected file proof
  Todo->>Media: Resolve scoped asset and thumbnail
  Media->>Preview: Render bounded text from same file
  Preview-->>Media: Screenshot in active agent/session
  Media-->>Todo: Original assetUri + thumbnailAssetUri
  Todo->>Notify: Persist completion and send imageUrl
```

The preview PNG is a rendered local example until the actual mobile notification is inspected. Neither a passing capture test nor a generated thumbnail proves phone delivery.