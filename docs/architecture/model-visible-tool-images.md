# Model-visible tool images

Tool proof has two consumers with different requirements:

- The product UI and audit trail need the original durable screenshot artifact.
- The model needs one legible current image, not every full-resolution screenshot accumulated in its transcript.

The MCP stdio boundary therefore keeps the artifact path in textual and structured proof while materializing only the newest local image resource link for the model. Before returning it as MCP image content, the boundary rotates, resizes, and WebP-compresses the image to at most 1280 pixels on either side and 256 KiB. Older local image links are omitted from model-visible content; their durable artifact references remain available through the tool result and session storage.

```mermaid
sequenceDiagram
    participant Tool as p1 tool
    participant Store as Session asset storage
    participant MCP as MCP stdio boundary
    participant Model as Codex/model context

    Tool->>Store: Persist original proof image
    Tool->>MCP: Text/metadata + local image resource link
    MCP->>MCP: Limit textual/metadata response
    MCP->>MCP: Select newest local image
    MCP->>MCP: Rotate, resize, and compress
    MCP->>Model: Bounded image + durable artifact metadata
    Store-->>Tool: Original remains available for UI/audit
```

This ordering is important. Materializing an image after textual size limiting without a separate image contract bypasses the response limiter and can turn a small tool result into megabytes of base64 content. Any future model-facing image path must use the same bounded materialization contract rather than embedding original image bytes directly.
