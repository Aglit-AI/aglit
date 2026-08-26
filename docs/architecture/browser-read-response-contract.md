# Browser read response contract

`p1_browser` read actions are shaped at the final `BaseBrowserTool` response boundary, after capture,
live-stream annotation, and proof-frame publication. This keeps the audit pipeline rich while making
the model-facing response deterministic and small.

## Covered actions

- Navigation: `navigate`
- Discovery: `list`, `list_tabs`, `list_windows`, `list_history`
- Page reads: `view`, `query_dom`, `execute_javascript`
- Diagnostics and extraction: `view_logs`, `view_assets`

## Returned shape

Successful covered actions return:

```json
{
  "content": [
    { "type": "text", "text": "One concise action-specific summary." },
    { "type": "resource_link", "uri": "/session-assets/.../frame.png" }
  ],
  "structuredContent": {
    "action": "query_dom",
    "success": true,
    "target": { "sessionId": "...", "windowId": "...", "tabId": 42 },
    "result": {},
    "imageAssetUri": "/session-assets/.../frame.png"
  },
  "metadata": {
    "displayName": "Example",
    "actionLabel": "Query DOM in Example",
    "appIcon": "..."
  },
  "_meta": {
    "action": "query_dom",
    "sessionId": "...",
    "windowId": "...",
    "tabId": 42,
    "imageAssetUri": "/session-assets/.../frame.png"
  }
}
```

`structuredContent.result` is selected per action. It contains the requested browser/session list,
DOM matches, JavaScript result, log snapshot, asset page, history page, or navigation/view identity.
Derived aliases such as `returnValue`, verbose markdown, duplicate JSON text, capture/trace inventories,
local screenshot paths, secondary proof resources, and full scripts are not returned.

Errors are passed through unchanged so the original diagnostic message and backend error context remain
available. Actions outside the covered read set are also unchanged.

## Ownership and sequence

```mermaid
sequenceDiagram
  participant Action as Browser action
  participant Base as BaseBrowserTool
  participant Audit as Capture / live stream
  participant Shape as Read response shaper
  participant Client as MCP client

  Action->>Base: Raw result with action data
  Base->>Audit: Capture, annotate, publish proof frame
  Audit-->>Base: Primary session-scoped image asset
  Base->>Shape: Final result + requested action + target session
  Shape-->>Client: Concise structured result + one proof link
```

The shaper must remain the last response step. Moving it earlier would remove metadata required by the
audit and live-stream services. New read actions should add one explicit result selector and a contract
test; they should not expose the raw action result by default.