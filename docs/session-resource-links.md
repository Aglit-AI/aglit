# Session resource links

Agents can reference an existing live stream with ordinary Markdown:

```md
[Open browser](/session-resources/<agentId>/<sessionId>/<streamId>)
```

Encode each ID as one URI path segment (for example `browser:42` becomes `browser%3A42`). Prefer the `sessionResourceUri` returned by tools. The common response layer adds it after provider formatting and stream publication for the exact returned `streamId`. Use the actual stream identity returned by tools, never a guessed tab or window ID.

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
  Streams-->>Markdown: Existing target metadata
  Markdown->>Viewer: Select and expand existing stream
  Markdown->>Native: Focus exact tab/window under current scope
  Native-->>Markdown: Success or visible failure
```

The URI is a reference, not an HTTP API or authorization credential. Cross-session/agent links and malformed IDs are rejected before UI selection or tool dispatch. Target metadata comes from the already loaded session stream store. Native actions retain the existing authenticated tool boundary. A missing target shows a status message; focus failures preserve the selected stream and show a message instead of reporting success.

Local implementation status: shared renderer, stream selection, existing native focus delegation, common tool-response URI output, and common agent guidance are implemented. Eighteen focused interaction, parser, and response tests pass, including PTY, desktop, app/browser stream IDs and both browser formatting passes. Actual hosted-product and physical-iPhone tap/dispatch proof remain required; this feature is not yet verified for deployment or complete.

Runtime validation encountered a missing `sqlite-task-list-index.cjs` next to the SQLite worker after a dev rebuild. The Electron builder now copies both files, and the missing local generated dependency was restored. A subsequent SDK authorization rejection during runtime startup also interrupted the check. Hosted chat loading and unit tests do not prove the resource tap path; physical-iPhone validation remains open.
