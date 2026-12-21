---
name: aglit-tool-preview-design
description: Design or change Aglit tool previews with consistent density, heights, file and diff typography, terminal colors, and evidence presentation.
---

Apply this to tool preview work in aglit-ai. The canonical source is skills/aglit-tool-preview-design in the repository on agle.<tailnet>.ts.net at /Users/admin/Projects/aglit-ai.

## Presentation contract

Chat actions awaiting the user share `UserActionChatDialogCard` and the single
`UserActionChatDialogArea` in `TextChatTimeline`. Pass task admission through `taskActionCard`;
native tool approvals take precedence. Keep scheduled trigger details in Task settings rather
than adding a second composer banner. Preserve the existing approval and task controllers.

Reuse the shared preview shell, header, status, request/reason, and evidence primitives. Render audited backend metadata; do not infer branding or labels from tool IDs. Timeline, compact, approval, and detail views are variants of the same canonical model. Specialized bodies are appropriate for artifacts such as code, diffs, terminal output, and images.

Desktop stream thumbnails identify the captured operating system, even when the latest tool has its own app icon. Prefer the stream's `desktopPlatform` over participant fallback metadata; browser, file, and terminal thumbnails retain their tool presentation. Verify a desktop thumbnail after a tool updates its stream association so the tool icon cannot replace the OS mark.
Include cached `participant-desktop:*` thumbnails without a live stream descriptor or platform prop in that check. They are still desktop surfaces; resolve missing platform metadata from the exact authenticated device record, never the viewer's OS.

## Simple layouts

Browser requests without a frame keep their action and explicit target in tool details; do not render an empty visual preview. Read completed browser logs from the canonical structured result, including direct MCP results. File search requests show the exact search pattern and folder in a compact wrapping box; keep the reason in the surrounding chat once; keep that context readable at narrow widths.

Choose the layout that best fits the result and available space; vertical cards are optional. Prefer short sentences for roster and metadata summaries. Avoid expandable detail sections or decorative UI when plain text conveys the result. Use min-w-0 and break-words so narrow chat docks remain readable. Specialized artifacts such as split diffs retain their meaningful internal columns.

## Compact density

- Body/detail text: 10px. Code, diff, and terminal lines: 14px line height, monospace.
- Headings: 11px; ordinary header icons: 12px; tight 6px vertical padding.
- Standard file-read and diff bodies: 144px (h-36), with overflow scrolling. Use the same body height for comparable artifact previews; headers sit outside this measurement.
- Terminal output uses the same 10px/14px density with a bounded 144px output viewport. Command-only, empty-state, and metadata cards can fit their content; do not add blank filler.
- Do not use responsive font shrinking or per-tool text-sm overrides in compact cards. Full editors/interactive terminals may use their existing larger accessible text.

## File and diff surfaces

Keep file reads, code, Markdown source, and editors on white backgrounds with dark text and a light syntax theme. Compact reads match diffs at 10px/14px, including line-number gutters and row padding. Preserve diff additions/deletions and line highlights with legible tinted surfaces. Use FileTextPreview and CodePreview rather than hand-built code blocks; SplitDiffPreview owns diff rows. Markdown rendered-document views may use prose typography when expanded.

Retain the last actual mutation when later read frames arrive: an identical before/after read must not replace the saved edit diff. Exercise create, edit, then read on the real mobile/shared surface and reopen both Files and the tool response. Inspect the removed and added lines; diff headers alone do not establish a working preview.

## Terminal surfaces

Keep static command/output and compact live terminal previews on neutral-950 (#0a0a0a), with neutral-100 (#f5f5f5) primary text. Retain meaningful ANSI/error colors and use muted text only for secondary metadata. Expanded xterm content uses the same base palette while retaining its interactive font size.

Use one UI-generated command marker: "$ " in green. It is a presentation marker, not a claim about the actual shell. Preserve actual shell prompts and output verbatim; do not replace PowerShell, REPL, or continuation prompts. Remove an echoed first command line only when it exactly matches the submitted command, optionally prefixed by "$ " or "> ". Never strip arbitrary output merely because it starts with a prompt character.

## Evidence and transitions

Reuse underlying p1_browser/p1_desktop proof and session-scoped assets. Keep one primary tab/window/stream identity for a user-visible step. A screenshot can represent a spreadsheet/document result; do not substitute raw DOM inventories as the preview. Keep stable keys and bounded geometry during request-to-response and new-card transitions; respect reduced motion and preserve scrolling and selection.

## Native migration continuity

Keep native computer evidence in the canonical renderer: compact results may store
proof at the result root, in `structuredContent`, or as persisted JSON. Restore
those proof fields and hydrate the exact visible execution when its audit was
omitted. Presentation metadata must not replace an existing business result.
Native shell receipts render their original command/output in the terminal body;
visual actions prefer the saved image without repeating their reason below it.
Hide visual previews without a usable frame instead of reserving a placeholder.
Keep capture subscriptions and hydration mounted so arriving evidence reveals them.
Stream IDs such as `mobile-browser` and `display-1` repeat across chats. When a
preview has an explicit session, resolve only that session; missing hydration
must not borrow another chat's frame. Verify both the empty interval and arrival
of the owned frame.
Dispatch frame bodies by their typed contract: terminal frames are text in both
ANSI and plain formats, including `.txt` assets; file frames retain their actual
before/after text and diff through the shared file renderer. Native `apply_patch`
audit receipts must retain the original freeform patch instead of only its summary.
Restored window/display proof must select the explicit target or a single
unambiguous output, and use the existing scoped asset resolver.
Live video readiness must come from decoded pixels, not an unscoped saved-frame cache.
Use runtime-api approval policy/admission once; native challenges consume the exact
admitted invocation instead of opening a second approval dialog.
Do not use a tool reason, paraphrase, or second action heading as missing-preview
filler. Shared headers suppress reasons by default; generic bodies show lifecycle
status or actual errors when no artifact is available.
System-prompt inspection previews use the exact inspected window screenshot,
never a prose reconstruction or an unrelated desktop frame. Match approval and
thumbnail presentation to exact invocation/stream identities, not shared tool names.

For the on-device mobile computer, verify its native snapshot publisher and
private runtime asset bridge separately from remote desktop proof. Opening the
computer needs an initial owned desktop frame; a desktop browser gallery does
not establish phone capture. Keep tool reasons out of action labels, including
restored mobile histories, since status labels remain visible when reasons hide.
Reopening a historical chat must restore its saved browser/desktop pixels rather
than capture the current phone screen as old evidence. Rebuild file/diff and
terminal previews from audited receipts, never today's workspace; label an edit
excerpt when the complete prior file is unavailable. Render plain terminal frames
as text and file frames through the shared file/diff surface.

## Verification

Exercise terminal proof with a real command and `p1_terminal` snapshot, then inspect
the saved shared-component image. Source capture must preserve the running Vite
base (`/remote-access/` in private development); an origin-root preview request
can return 404 while the ordinary renderer is healthy. After runtime restart,
open a new owned terminal rather than routing to the exited terminal owner.

Inspect the relevant shared primitive and its consumers before editing. Use focused checks and the existing authenticated browser surface; compare a file read, diff, and terminal card at the same compact width. Report if actual UI verification was unavailable. Remote-facing changes require the authorized Public API and proxy rollout; local desktop HMR does not prove production parity.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
