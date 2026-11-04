# Thin Codex runtime cutover

The target is a proxy around the existing Codex app-server adapter, augmented by
Aglit's MCP policy and UI projection. Do not move the old desktop orchestration
into a new framework. Retire its callers and implementations.

This document records source inspection and controlled native protocol probes on
October 31, 2026. It describes the next cutover; the shared home and direct native
history projection are **not implemented yet**.

## Native ownership

Codex owns thread creation/resume, context/compaction, model invocation, native
turn/item persistence, tool-call sequencing, token streaming, cancellation, and
native account login/refresh. Use its protocol rather than rebuilding these from
stdout or reading/writing parallel transcripts.

All chats use the same Aglit MCP provider and advertised tool catalog. Do not
register agent/chat-specific MCP servers or generate per-chat MCP configs.
Resolve authenticated execution context when a tool is called, and enforce
current authorization and approvals at execution time. A common catalog does
not grant every caller permission to execute every tool.

Aglit supplies authenticated request scope, selected account/model admission,
platform tools and their MCP execution policy, approval decisions, hints, task
ownership, asset access and the existing UI projection. These are narrow boundary
responsibilities, not another provider execution loop.

## What the pinned implementations actually support

Controlled inference fixtures exercised both desktop 0.159.2 and mobile 0.155.1:

- `thread/list`, metadata-only `thread/read`, `thread/turns/list` with
  `itemsView: "notLoaded"`, and cursor-paged `thread/items/list` work.
- An independent app-server process reads the same native store without
  `thread/resume` and without an additional inference request. Reading a chat
  therefore need not launch/resume a provider invocation for that chat.
- Native history contains `userMessage.clientId`, dynamic tool arguments/results,
  final message IDs and phases. Item-page entries also expose optional start/end
  timestamps. User receipt recovery does not require a custom rollout parser.
- A supplied dynamic tool ran, four text deltas streamed, rename and same-thread
  resume worked, and cancellation removed the turn subscriber.
- The generated desktop protocol exposes `thread/list.useStateDbOnly`, avoiding
  its default rollout scan/repair path. Use it for the hot recents path and
  separately verify reconciliation of externally changed native storage.
- Native thread metadata mutation supports specific project/Git/Daybreak fields,
  not arbitrary Aglit author, permission or task metadata.
- Native queue methods exist. An idle-thread `thread/queue/add` probe immediately
  dispatched input, leaving its queue empty. Queue persistence, paused-task
  behavior and restart/idempotency parity are not established; do not equate the
  method's existence with replacement of Aglit's accepted-message outbox.

The protocol probes used isolated temporary profiles and local synthetic model
responses. They do not establish physical mobile, real OAuth, Windows native
control, real-browser plugin isolation or latency acceptance.

## Remove the per-chat native home

Current `CodexAdapter.buildEnvironment` and
`ChatOrchestratorService.prepareCodexSessionHome` create
`<chat>/.codex-home/.codex`. `CodexAdapter.prepareSession` seeds account assets,
skills and plugins there, and `writeConfigToHost` writes its config and hooks.
This duplicates native storage management and makes one native `thread/list`
incapable of listing all chats.

Use one native home within the authenticated runtime/account scope, with no chat
ID in its path. Preserve the original credential owner and account isolation.
Do not copy refresh credentials into chat directories. A chat binds to a native
thread ID; it is not a native home or a new provider account.

Changing only `CODEX_HOME` is unsafe with the current implementation:

1. `buildConfig` embeds the session MCP environment and developer instructions.
   Replace it with one runtime/account MCP provider configuration. Supply current
   developer instructions through native start/resume; resolve tool context at
   execution, not through an agent-specific MCP executable or environment.
   Do not overwrite account-wide config per request.
2. `writeCodexLifecycleHook` embeds an invocation's generation directory in a
   script written at the home root. Shared hook code must resolve code-owned
   invocation context without one chat replacing another chat's script.
3. Native search guards, pending MCP ownership and browser plugin receipts also
   currently use that home. Keep per-invocation operational receipts scoped;
   they are not separate Codex homes or duplicate conversation histories.
4. The browser relay preparation/install path is session-specific. Its affinity,
   headers and tool admission must not become account-wide mutable plugin state.
   Keep the existing native bridge until its shared-home isolation is exercised.
5. Remove `readCodexNativeSessionId`'s “newest row in this home” lookup. With a
   shared home, only the persisted chat-to-thread binding selects the thread.
   Never resume whichever native thread happens to be newest.

Prefer a single native connection per account scope, routing by native thread ID,
with the same Aglit MCP provider/catalog initialized once and authenticated MCP call context
resolved from the exact native thread/turn/call binding. Do not invent a new
provider orchestration framework or a second native storage format.

## Whole-file retirement targets

The three main files currently contain 20,861 lines combined. These are gross
retirement targets, not a measured net-deletion forecast: required application
responsibilities must remain in much smaller implementations.

| Current implementation | Replace with | Required residual behavior |
| --- | --- | --- |
| `chat/chat-history-service.ts` (7,622 lines): `scanAllSessions`, `selectRecentSessionDirectoryNames`, `parseSessionMetadataAsync`, `_getRecentConversationsImpl` | Native thread metadata plus an authorized, indexed Aglit binding/metadata lookup | Apply scope before pagination; keep recents/task labels and preview asset access bounded |
| Same file: `reconstructConversation`, `loadConversationMessages`, `loadToolExecutions`, `scanConversationLogLight` | One native item-to-UI projector shared by live and persisted reads | Tool presentation/approval enrichment, authored input, attachments, visible/internal message policy and latest-user grouping |
| Same file: `extractLLMInfo`, configuration update exports | Explicit application metadata/settings access | Profiles, participants, voice, scene/dialog state, security and task binding are not provider history |
| Same file: `logUserMessage`, `logUserAction` | Authored acceptance/outbox and application-only event handling | Display a pending accepted message before native acknowledgement; preserve sender and idempotency |
| `provider/provider-request-handler.ts` (7,186 lines): `executeInvocationHandler`, `startInvocationAttempt` | Authenticated HTTP/SSE boundary calling the native proxy | Account/model admission, attachments, task lease validation, request cleanup and safe error publication |
| Same file: `maybeProcessQueuedMessages` and `safeWrite` | Direct native start/steer/queue integration and one event projection | Accepted-input delivery, authored injections and the current public streaming contract |
| `chat/chat-orchestrator-service.ts` (6,053 lines): `startInvocation`, `startHostInvocation`, `computeProviderArgs`, home preparation | Native connection/thread calls plus desktop process capability binding | Native process custody, current scope/lease checks, explicit Stop, and platform stream cleanup |
| Same file: registry/subscriber/finalization helpers | Native live-thread state plus the existing authenticated stream transport | Reconnect, approval waits, durable paused task ownership and replacement-owner fencing |
| `provider/codex-native-invocation.ts` (1,099 lines) | Direct native protocol events to the shared projector | Exact input acknowledgement, RPC cancellation and MCP request/approval correlation |
| `runtime-api/provider/codex-node-adapter.cjs` (1,291 lines), `codex-invocation.cjs` (446 lines) | Existing portable `CodexAdapter` with Node launch/config and MCP bindings | Needed platform guards/assets; remove CLI-shaped event translation and per-chat home seeding |
| `provider/codex-native-user-history.ts` (165 lines) | Paged native user items and `clientId` | Exact uncertain-delivery matching; acknowledgement is not merely a steer RPC response |
| Timeline chunk/manifest/codec modules (1,187 lines) and native byte-range receipt reader | Native items as the conversation source | Retire after all history/search/tool consumers switch; retain only application-only receipts/outbox, not assistant/tool transcript copies |

Do not count moving the settings exports, registry or task code unchanged into
`runtime-api` as simplification. The deletion is complete only when callers use
the narrower native-backed APIs and the old implementations are gone.

## Keep the UI contract, simplify its producer

Desktop currently translates native app-server events to CLI-shaped events in
`CodexNativeConversation.receive`, then interprets them again in
`CodexInvocationRuntime`, then normalizes them in the request handler. Replace
that chain with native events to one UI projector.

A concrete streaming gap exists today: `CodexNativeConversation.receive` handles
completed items but does not forward `item/agentMessage/delta`. Mobile's
`runCodexTurn` does. The cutover must prove live incremental deltas through the
actual desktop SSE path, not just final-message equality.

Use the same native item identity for live and history messages/tools. The UI
still consumes its current `message_added`, `text_delta`, tool and lifecycle
contract initially. Reuse its existing stores, throttling, warm reads and tool
preview components instead of rewriting the renderer during the backend cutover.

A visible UI turn begins at the last visible authored user message, including an
injection during a running native turn. It is not necessarily one Codex turn.
Native `clientId` joins acceptance/authorship/display metadata to native user
items; the projector retains this visible boundary and hides internal inputs.
Preserve first-ask pinning and older-page behavior explicitly.

Native model input may contain sender context and attachment instructions; its
text is not automatically the user-facing display text. Keep the authored display
receipt where these differ. That is application metadata, not a second assistant
transcript. Map local paths to authorized asset references before remote display.

## Approvals are an MCP boundary, not another agent loop

Native command/file/permissions approvals and Aglit custom-tool approvals are
different request types. The current bridge rejects unsupported native server
requests, while Aglit's MCP executor gates its own tools. Merely forwarding native
approval prompts will not preserve custom-tool permission checks.

The wrapper should resolve the exact authorized thread/turn/call context, validate
the generated tool schema, apply current policy/hints, persist and publish a pending
approval when needed, wait for its authenticated decision, execute once, then
return the tool result through native Codex. Presentation metadata and proof remain
owned by that tool boundary. Native call IDs and durable Aglit execution/approval
IDs need an explicit binding; JSON-RPC request IDs alone are not durable identity.

Keep restart/expiry/rejection/Stop fencing and original execution ownership until
the native request/replay path proves equivalent behavior. Native MCP transcript
rows cannot authorize a click or prove which actor approved an execution.

## Small application state that remains

Keep scoped account/workspace/device/agent/thread bindings, authored acceptance
and delivery receipts, approval decisions/execution ownership, tool presentation
and proof references, application settings and task/run leases. Use the existing
storage worker and indexed access paths. Do not introduce another generic session
framework, transcript mirror or parallel task database.

Codex goals/turn status do not implement Aglit schedules, delegation, participants,
manager ownership or task-run leases. A native turn finishing is an invocation
checkpoint; task completion remains an audited application operation.

Caches should be keyed by authorized scope, native identity/cursor and a bounded
revision, with native events invalidating live reads and independent-process native
writes covered on reconnect/reconciliation. Preserve in-flight deduplication and
reject stale fills after account changes. Raw Codex storage can be the backend
source of truth without exposing its filesystem directly to a public webview.

## Cutover sequence and acceptance

1. Replace the per-chat home/config model with shared native storage and one
   Aglit MCP provider/catalog. Exercise two concurrent chats with different permissions, instructions,
   approval state and credentials; verify neither can observe or mutate the other.
2. Route native events directly through the shared live/history projector. Verify
   first delta before completion, stable IDs, reasoning visibility, tool pills,
   queued input/steering, reconnect and Stop.
3. Replace history/recents reads and mutations with the native APIs. Exercise a
   cold metadata-only read, one very large turn, cursor pages, original ask pinning,
   authorized participant filtering, independent-process updates and warm caching.
4. Replace internal self-HTTP invocation with direct native proxy calls, retaining
   external authorized SSE routes and public-api/mobile routing. Retire the three
   monoliths, duplicated adapters and transcript modules as callers switch.
5. Verify approval pending/approve/reject/restart/expiry/Stop, task pause/resume and
   lease handoff on the actual product surface. Controlled protocol fixtures do
   not substitute for these boundary checks or physical mobile acceptance.

## Unreachable old backend removed during the audit

The conservative import graph used all API routers, bootstrap, public index and
standalone entry points as roots, then cross-checked Electron/build-script entry
points and dynamic provider registration before deleting candidates. For example,
the runtime generation supervisor and SQLite worker have few/no static incoming
imports but are actual built/worker entry points; neither was deleted.

Removed 29 unreachable files, about 13,900 lines:

- Old `first-party-providers/desktop/tools/` classes and their 1,510-line base
  class, sequence helper and semantic-target helper. The registry no longer loads
  a desktop provider and rejects retired tool IDs before dispatch.
- `core/app-scripting-registry.ts`, referenced only by the deleted view tool.
- Unregistered `file-image-analysis-tool.ts`, `asset/asset-provider.ts`, and
  unreferenced `voice/voice-intent-handler.ts`.

Retained the platform automation implementations, types/constants and app-focus
lock used by live DesktopService/Apple/native bridges. Extracted the existing
small stream-label function used by Apple tools into provider support rather than
keeping the obsolete desktop base class alive for one formatting function.

After deletion, the actual source API starts; retired desktop/browser execution
returns 410 before dispatch; native Codex computer/browser and system tools remain
discoverable; unauthenticated execution returns 401; Apple stream-label output is
unchanged. These are local API/catalog checks, not native hardware acceptance.
