# Browser read response contract

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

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

The chat JavaScript response preview reads `stdout`, `stderr`, and `result` from
`structuredContent.result`, including when a persisted timeline serializes the action envelope as
JSON text. `_meta` is presentation/routing context, and the concise `content` summary is not the
JavaScript output. Query DOM previews render the structured DOM result through the same response
renderer. Plain-text error responses use the shared text-summary extractor.

Tool execution logging stores the canonical `structuredContent` envelope as the timeline result
when present, rather than flattening the MCP summary text. Ordinary chat-history requests therefore
retain browser business output without loading full tool-use audit artifacts. Previously recorded
summary-only timeline entries do not contain that output; full-detail history reads use their
original tool-use response in place of the timeline summary.
Opening a tool card uses the existing bounded detail loader through typed runtime `getChat`, with
the current session, agent, workspace, and device scope. It does not invoke the agent-facing
`p1_chat` tool to retrieve UI history. Full audit data remains in dialog state only.

`list_windows` and `list_tabs` attach session-scoped snapshot URIs when window capture is available:
- `list_windows` uses a photo-album composite as the primary `imageAssetUri`, plus per-window
  `sessionAssetUri` values on `result.windows` / `result.windowPreviews`.
- `list_tabs` uses a tab-strip crop (top of each browser window) as the primary `imageAssetUri`,
  plus `tabStripSessionAssetUri` on `result.windowPreviews`.
These URIs stay session-scoped (`/session-assets/<employeeId>/<sessionId>/browser/listings/...`).
Local filesystem paths are not returned in the model-facing payload.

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

The 80-record incremental hydration cache bounds only retained gap records, not the
rendered tool history. Explicitly fetched older pages remain renderable; otherwise
pagination successfully loads historical tool responses that the timeline then discards.
