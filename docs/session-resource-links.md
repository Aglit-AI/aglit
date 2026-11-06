# Session resource links

Agents can reference an existing live stream with ordinary Markdown:

```md
[Open browser](/session-resources/<employeeId>/<sessionId>/<streamId>)
```

Agents should copy the returned `sessionResourceMarkdown` directly. They may change its label to a short description such as “Open Google verification”, retaining the exact returned `sessionResourceUri`. Agents do not need to construct or encode IDs. The common response layer adds both fields after provider formatting and confirms the exact stream exists in the current runtime's session registry. Missing, ended, failed, and explicitly foreign targets receive no generated link.

MCP responses must keep business output visible to clients that prefer `structuredContent` and hide `_meta`. The stdio boundary promotes existing typed `_meta.result` when structured content contains only resource references, retaining the exact native content and scoped links. When no typed result exists, it omits reference-only structured content so the native text remains visible. Existing business structured content remains authoritative.

Keep the tool execution and the chat handoff on the same runtime. A development tool can own a Chrome tab while the production runtime has no ownership record for it, even when the session and tab IDs match. Manually upserting a stream does not establish browser ownership. Recover an already-owned target using canonical browser actions in the chat runtime; never copy ownership files or weaken the target checks. The September 8 Google verification failure was this runtime mismatch, not a native-window ID mismatch.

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

Background verification also depends on preserving timeline position. Hidden Chrome tabs can suspend animation-frame callbacks, so the timeline updates its at-bottom state synchronously on scroll; only older-history loading stays frame-coalesced. Otherwise an incoming tool update can overwrite an agent's scroll before the deferred callback runs. The September 8 real hidden-tab check retained the earlier card position across tool updates, and the touched TSX file passed a syntax transpilation check. Screenshot capture subsequently hit a debugger timeout/busy target, so that DOM check is supporting evidence, not final visual or mobile proof.

Local implementation status: shared renderer, stream selection, existing native focus delegation, common tool-response URI/Markdown output, publication validation, lazy target hydration, and common agent guidance are implemented. The September 8 focused backend check passed; the UI check was blocked by the inherited production React environment (`React.act is not a function`). No further unit checks were run after the instruction to validate the real product instead. In the authenticated hosted chat, the generated Google Admin link selected its existing target and opened the Managed Browsers page without a focus error. Live DOM inspection also confirmed existing clarification messages render as standalone cards. Causal recording, missing-target recovery, and physical-iPhone tap/dispatch proof remain required; this feature is not yet fully verified.

Runtime validation encountered a missing `sqlite-task-list-index.cjs` next to the SQLite worker after a dev rebuild. The Electron builder now copies both files, and the missing local generated dependency was restored. A subsequent SDK authorization rejection during runtime startup also interrupted the check. Hosted chat loading and unit tests do not prove the resource tap path; physical-iPhone validation remains open.
