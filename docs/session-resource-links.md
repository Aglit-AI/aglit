# Session resource links

Agents can reference an existing live stream with ordinary Markdown:

```md
[Open browser](/session-resources/<employeeId>/<sessionId>/<streamId>)
```

Agents should copy the returned `sessionResourceMarkdown` directly. They may change its label to a short description such as “Open Google verification”, retaining the exact returned `sessionResourceUri`. Agents do not need to construct or encode IDs. The common response layer adds both fields after provider formatting and confirms the exact stream exists in the current runtime's session registry. Missing, ended, failed, and explicitly foreign targets receive no generated link.

MCP responses must keep business output visible to clients that prefer `structuredContent` and hide `_meta`. The stdio boundary promotes existing typed `_meta.result` when structured content contains only resource references, retaining the exact native content and scoped links. When no typed result exists, it omits reference-only structured content so the native text remains visible. Existing business structured content remains authoritative.

Keep the execution and the chat handoff on the same runtime. Matching session and tab IDs do not establish ownership across runtimes. Recover an already-owned target through the current chat's native tool; do not recreate its stream record or copy ownership files.

The shared chat renderer presents an underlined link. A tap selects the existing stream in the chat's viewing surface. PTY and desktop resources use that existing terminal/display control pane directly. Browser and app resources additionally call the same native focus action as a stream preview: switch the exact browser tab or raise the exact application window. This does not create a browser, tab, capture, or replacement session. Session-asset links remain the permanent image/video proof; a resource link refers to a live target that can later close.

```mermaid
sequenceDiagram
  participant User
  participant Markdown
  participant Streams as Current session stream store
  participant Viewer
  participant Native as Existing authorized focus tools
  User->>Markdown: Tap resource link
  Markdown->>Markdown: Validate URI and current agent/session
  Markdown->>Streams: Resolve exact stream ID
  opt Stream not yet hydrated
    Markdown->>Native: Read published state for exact agent/session/workspace
    Native-->>Markdown: Authorized snapshot or unavailable
    Markdown->>Streams: Hydrate only matching target
  end
  Streams-->>Markdown: Existing target metadata
  Markdown->>Viewer: Select and expand existing stream
  Markdown->>Native: Focus exact tab/window under current scope
  Native-->>Markdown: Success or visible failure
```

The URI is a reference, not an HTTP API or authorization credential. Cross-session/agent links and malformed IDs are rejected before UI selection or tool dispatch. Target metadata comes from the session stream store, with one authenticated state lookup on click if the target has not loaded yet. Recovery validates the exact stream and rejects conflicting agent/session fields before hydration. Repeated clicks share the in-progress attempt; a failed lookup can be retried. Native actions retain the existing authenticated tool boundary. A missing target asks the user to have the agent reopen it in this conversation; focus failures preserve the selected stream and request target recovery instead of reporting success.

Clarification messages retain the backend `fromRequestClarificationTool` marker and render as a standalone “Needs your input” card. The card is not a button that opens a raw tool preview; its ordinary Markdown resource links remain interactive.

For a saved image, use the exact `sessionAssetUri` returned by `p1_chat get`. `p1_file view` resolves local session attachments under the existing read allowlist; it does not download HTTP URLs. Remote asset access still requires normal remote authorization.
