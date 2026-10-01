# Shared tool previews

`FormattedToolRequestAndResponse` is the single tool-preview dispatcher for the chat timeline, tool details, approval dialogs, and notification images. Request and response are phases of the same tool execution; pending approvals never invent a response. Artifact bodies (terminal, file, image, diff, task, roster, and mobile) retain their specialized content. Titles, icons, operation labels, and reasons use the audited presentation model and shared header. Do not create a second renderer for a new surface.

The production Vite build includes `preview-capture.html`. Its isolated entry imports the same dispatcher, component graph, i18n, and production CSS. The runtime loads those installed assets into a fresh headless browser context, supplies an already scoped execution, and screenshots the component. Only packaged HTML/assets are served to that context; runtime APIs, external requests, and arbitrary files are blocked. No dev server, login, or employee browser tab is required. Static images expand scrollable text and disable interactions; they do not maintain their own tool markup, colors, or typography.

Approval capture redacts the complete sensitive execution and excludes its source image before browser rendering. Only a source frame from the exact agent/session is read. The eight-second notification deadline preserves text-only delivery on capture failure. Each capture closes its context; the shared browser closes after its idle timeout.

Todo file proofs retain the original attachment and use the shared file response for a text thumbnail. Text returned by a tool takes precedence over fetching it again. Text previews are bounded to ten nonempty lines with an explicit ellipsis for exceptionally long lines, preserving Unicode and indentation. Explicit terminal snapshots use the terminal response component. Video evidence keeps an extracted frame. Unsupported binary files have no fabricated proof image. The old SVG proof cards and history-scanning PTY fallback are removed.

```mermaid
flowchart LR
  Timeline[Chat timeline] --> Renderer[Shared tool renderer]
  Details[Tool details and approvals] --> Renderer
  Capture[Packaged preview capture entry] --> Renderer
  Renderer --> Bodies[Shared artifact bodies and presentation]
  Capture --> PNG[Scoped notification or proof PNG]
```

Validate the built capture entry with the real-browser `approval-notification-preview.test.ts`, including request/response bodies, long commands, network denial, redaction, and cold/warm deadlines. Verify `preview-capture.html` and its assets are included in managed runtime deltas. After deployment, capture through the active installed generation, inspect the PNG, and separately verify notification delivery. A generated image or push-provider acceptance does not prove that the phone displayed it.

### Delivered proof recovery

A saved file or accepted push is not evidence that the conversation rendered it. Check the exact saved agent/session URI, destination bytes, authenticated conversation, and decoded image dimensions. Keep physical notification acceptance separate.

Shared secure media caches successful reads and coalesces in-flight requests, but must not cache authorization or missing-file failures across viewer reopen/auth recovery. A failed proof must show an error, the expanded viewer must allow a fresh authenticated retry, and a changed source must never display the previous file as fallback. Run `node --test packages/desktop-app/scripts/secure-media-fetch-recovery.test.js` from the repository root for these recovery regressions.

### Todo completion evidence

Every completed todo requires explicit source evidence and a usable notification image before it is persisted as completed. Use an inspected finished image/video, or a successful source `proof.toolExecutionId` from the same session; the latter renders its actual audited result through the shared preview component. A summary alone is not completion evidence. `p1_todo` executions, `respond_to_user`, task completion/status receipts, errors, and sensitive executions are rejected as proof. Nonvisual work still needs its source action or inspected artifact; it must not produce a fabricated screenshot of a completion message. Cancellation continues to require its concrete reason, without completion evidence.
