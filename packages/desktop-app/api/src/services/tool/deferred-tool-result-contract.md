# Deferred MCP result contract

Shared MCP calls may outlive their response soft-timeout. The execution stays active and is
identified by one durable `toolExecutionId`; callers must wait for that execution rather than
retrying the action.

## Wire contract

A soft-timeout returns one compact JSON receipt in the MCP text content:

```json
{
  "status": "pending",
  "toolExecutionId": "exec-123",
  "toolName": "p1_browser",
  "timeoutMs": 10000,
  "nextAction": {
    "tool": "p1_system",
    "action": "wait",
    "tool_execution_id": "exec-123"
  },
  "sessionAssetPath": "/session-assets/<employeeId>/<sessionId>/tool-use/..."
}
```

The response `_meta` retains the small legacy execution flags used by existing callers
(`executionId`, `deferred`, `timedOut`, `timeoutMs`, and `isExecuting`). It does not repeat
the receipt, expose a host-local result-file path, or embed the eventual action response.

After the wait completes, `p1_system view_tool_result` returns one compact envelope:

```json
{
  "action": "view_tool_result",
  "status": "completed",
  "toolExecutionId": "exec-123",
  "toolName": "p1_browser",
  "isExecuting": false,
  "isError": false,
  "response": {
    "content": [{ "type": "text", "text": "{...original action result...}" }],
    "isError": false
  }
}
```

`response` is the single model-visible copy of the completed MCP action result. Compact
`_meta.result` audit fields omit `response`, request arguments, persisted metadata, previews,
and host-local file pointers. Existing custom-tool callers remain compatible because their
deferred-result normalizer already prefers `response` and falls back to the older
`responsePayload` shape.

Errors use the same envelope with `status: "failed"`, `isError: true`, and the original error
content in `response`. Browser/custom-web fallback hints remain on the envelope. Session-scoped
proof references inside the original result are preserved by the bounded result sanitizer.

## Lifecycle

```mermaid
sequenceDiagram
  participant Caller
  participant MCP as Shared MCP gateway
  participant Tool
  participant Audit as Session tool-use audit

  Caller->>MCP: Execute action
  MCP->>Audit: Persist executing record
  MCP->>Tool: Start action
  alt finishes before soft-timeout
    Tool-->>MCP: Action result
    MCP->>Audit: Persist completed result
    MCP-->>Caller: Normal action result
  else crosses soft-timeout
    MCP-->>Caller: Compact pending receipt
    Tool-->>MCP: Completed or failed action result
    MCP->>Audit: Replace executing record with final result
    Caller->>MCP: wait(tool_execution_id)
    Caller->>MCP: view_tool_result(toolExecutionId)
    MCP->>Audit: Read agent- or top-level session record
    MCP-->>Caller: Compact final envelope with one response
  end
```

The persisted audit record remains the source of truth. The wire response carries a
session-scoped asset URI when available, while host-local audit paths stay internal.
