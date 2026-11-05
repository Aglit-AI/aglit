# Shared provider runtime: desktop retirement map

Current workflow and tool replacements: [runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Common follow-up discovery and reuse guidance is composed by `runtime-api/provider/prompt`; platform adapters expose the available tools.

The shared runtime preserves the existing UI contract: current-turn cards, tool
pills, user injections, approvals, immediate stream updates, cached first render,
and identity-based history reconciliation. Native Codex history can replace
provider record reconstruction; it does not replace Aglit authorization, task
ownership, approval audit or proof ownership.

## Removed from desktop

Paths below are relative to `packages/desktop-app/api/src/services/`.

| Removed file | Replacement |
| --- | --- |
| `provider/adapters/codex-config.ts` | `@aglit-ai/runtime-api/provider/codex-config` |
| `agent/consumer-tool-approval.ts` | `@aglit-ai/runtime-api/provider/approval-policy` |
| `agent/approval-runtime-policy.ts` | `@aglit-ai/runtime-api/provider/approval-policy` |
| `provider/provider-invocation-prompt.ts` | `@aglit-ai/runtime-api/provider/prompt` |
| `provider/adapters/base-adapter.ts` | `@aglit-ai/runtime-api/provider/contracts` |
| `provider/provider-policy-rejection.ts` | `@aglit-ai/runtime-api/provider/policy-rejection` |
| `provider/codex-native-reply.ts` | `@aglit-ai/runtime-api/provider/codex-reply` |
| `provider/adapters/codex-adapter.ts` | `@aglit-ai/runtime-api/provider/codex-node-adapter`; desktop retains capability wiring in `api/src/runtime/desktop-codex-platform.ts` |
| `provider/adapters/glm-codex-policy.ts` | Unused helper; no callers |
| `provider/adapters/provider-native-search-mirror.ts` | Unused helper; authoritative tool evidence remains at the execution boundary |

The direct consumers import the shared implementation. These files no longer
need desktop compatibility re-exports. RPC request correlation and start/resume,
start/steer and interruption commands also live in the runtime package, while the
remaining platform orchestration stays with its original owner.

## Backend services moved in the larger extraction

Fourteen additional implementation files (about 8,000 lines) have moved from
`desktop-app/api/src/services` into `runtime-api/src/node`:

| Deleted desktop paths | New runtime directory |
| --- | --- |
| `agent/{paused-tool-service,native-mcp-durable-json,native-mcp-durable-json-limits,native-mcp-approval-projection,native-mcp-recovery-gate,original-approval-record}.ts` | `node/approvals/` |
| `chat/{session-timeline-log,session-timeline-entry-codec,session-timeline-manifest,session-config-utils,session-lifecycle-state-service}.ts` | `node/conversations/` |
| `task/durable-task-runtime-store.ts` | `node/tasks/` |
| `live-stream/{stream-state-repository,live-stream-event-store}.ts` | `node/streams/` |

Desktop retains four small composition modules in `api/src/runtime/`, supplying
concrete storage, session lifecycle/path callbacks, the app URI scheme, remote
snapshot transport and dependency injection. Platform tool implementations,
OAuth custody, native authorization and task scheduling remain desktop-owned.
Node entries can serve a hosted mobile runtime; they are not React Native code,
and native mobile approval parity remains an outstanding migration.

The initial ownership move preserved persisted formats and stream/cache semantics.
The native-backed assistant reader below now removes eligible duplicate bodies;
other application records remain.
Local checks exercised approved/rejected decisions with simultaneous waiters,
original-record ownership denial and pending rehydration; bounded timeline reads
and synchronous notifications; Stop invalidation; cached stream publication and
replay; actual SQLite task claim/pause/resume/completion; and source compilation
through the running API HMR path. Protected approval cleanup intentionally stays
closed when a diagnostic lacks full execution coverage. Native mobile UI,
real-provider signup and packaged cross-platform acceptance are not proven here.

## Native-backed history now implemented

Completed native Codex assistant messages can now use Codex's own rollout as the
text source. The application timeline keeps a small receipt: sequence, timestamp,
message/UI metadata and the exact native thread/turn/item plus byte-range digest.
The codec hydrates receipts for existing chat/history/search consumers, so this
is a storage replacement behind the existing API, not a renderer rewrite.

Duplicate bodies are omitted only after an exact native record matches the
published text. Old conversations, application messages, transformed output,
unknown native versions and records not yet readable keep the legacy write path.
User injections/outbox entries, tools, approvals, tasks and proof are retained.
The large chat-history reader and request handler still serve those consumers;
this phase does not make their complete files deletable.

History reads use bounded native seeks and a bounded cache, with descriptors
shared within each page and closed afterward. Streaming does not read native
files per token. Archived native storage travels with session migration. Missing
or modified referenced records fail explicitly instead of rendering an empty chat.
Native files are now required for these messages; older backend versions need
reader compatibility before a downgrade.

Actual pinned-server/native-bridge diagnostics and the local Desktop chat API
confirmed exact inline/native response parity, older pages, stable live/history
identity, authored injections, original-ask pinning, tool presentation/approval
metadata and cache reads. The actual UI card-grouping model also passed. Portable
desktop/mobile streaming, supplied tools, resume and cancellation still passed;
rendered native mobile UI and live provider signup remain unverified.

## Legacy execution and transcript replay deleted

The execution runtime is now Codex app-server only. Deleted desktop modules:

- `provider/adapters/{claude,grok,qwen,copilot,ollama,mock}-adapter.ts`
- `provider/adapters/provider-read-tool-mirror.ts`
- `chat/orphan-provider-replacement.ts` (Grok-only ownership recovery)
- `api/src/scripts/mock-llm-responder.ts`

`provider-process-manager-service.ts` now bridges only native Codex process
custody. Its generic CLI spawning, output buffering and terminal probe handling
are removed, along with compatibility re-exports. Reconnect uses the canonical
stream registry directly.

Provider context now comes only from Codex sessions. Removed transcript-prefill
construction, bounded continuity recaps, history-derived provider locking, Grok
resume state and CLI-log thread discovery. Native discovery reads the owning
Codex SQLite index; session setup preserves it across launches. The duplicate CLI transcript writer, stdout/stderr chunk-log hooks, generic
CLI JSON reconstruction and obsolete diagnostic-filter module were deleted.
Execution no longer writes `codex-cli.log`. Stop uses the live native MCP item
lifecycle, and task activity uses the native SQLite index metadata. A bounded structured failure marker replaces
quota/auth log reconstruction, retaining recovery cooldowns without provider text.

OAuth/signup, account catalogs and model/plan metadata remain separate. Every
catalog-backed account executes with Codex, preserving its exact entitled model.
No-catalog non-Codex CLI execution and old non-Codex native resumes are retired;
a missing admitted catalog fails explicitly. This intentionally drops legacy
execution compatibility rather than maintaining adapters alongside Codex.

Application messages/outbox entries, presentation and approval receipts, task
bindings and proof remain because the UI/security contracts need them. They are
not replayed as provider history. Existing saved files are not bulk-deleted.

## Native-only lifecycle deletion

The generic desktop recovery loop has been removed, including inactive session disk
scans, restart budgets, transcript-derived continuation prompts, attachment replay,
and process-exit finalization relaunches. An ordinary chat process crash now surfaces
its failure; the next explicit input resumes the original native Codex thread. The
durable task scheduler continues to own task recovery and leases. Queued follow-ups
are reconciled at bootstrap and when invocation ownership is released.

Invalid native resume no longer forks a fresh thread as an automatic fallback. Its
native error remains visible. Missing or corrupt native context requires an explicit
new conversation rather than silently discarding context.

Native item events in the shared invocation own assistant persistence and
finalization. The request handler no longer scans transcript/todo/approval state at
process exit to manufacture a duplicate final/progress message. Approval decisions
and native tool gates remain authoritative; process exit cannot approve a tool or
complete an Aglit task. Terminal stream publication precedes owner removal, and a
replacement invocation or durable paused task retains its ownership protections.

History no longer recognizes synthetic transcript-replay wrappers or projects those
old wrappers into fabricated user cards. New authored inputs, task messages, tool
presentation, native message identities, pagination and caching keep their current
projection. Old saved files are not migrated or deleted.

For the method-level replacement map, shared-home constraints and verified native
protocol capabilities, see [Thin Codex runtime cutover](codex-native-runtime-cutover.md).

## Unreachable old backend deleted

The audit removed 29 unreachable files (about 13,900 lines), including the old
desktop tool classes/base, their dead scripting helpers, and unregistered image,
asset and voice helpers. Live platform automation remains; Apple tools retain the
same stream-label function through a small shared support module. Runtime entry
points loaded by Electron/build scripts or storage workers were checked separately
from ordinary static references.

The target is now explicitly one shared Aglit MCP provider/catalog for every chat,
with authorization, approvals and hints applied at execution. No chat-specific MCP
registration/configuration should be carried into the native proxy replacement.

## Further candidates, conditional on migration

| Desktop path under `api/src/services/` | Retirement opportunity | What must survive |
| --- | --- | --- |
| `provider/codex-native-invocation.ts` | Replace duplicate native protocol/lifecycle translation with the shared harness | Durable input acknowledgement, mailbox recovery, native process ownership and native tool guards |
| `provider/provider-request-handler.ts` | Remove duplicated provider orchestration as runtime callers converge | Admission, task/run binding, attachments, exactly one recovery owner and delivery guarantees |
| `provider/provider-process-manager-service.ts` | Shrink to platform process and provider selection adapters | Process custody, cancellation and account isolation |
| `chat/chat-history-service.ts` | Retire provider-history reconstruction and legacy interpretation after native-history projection lands | Aglit authorship, task/participant metadata, scoped proof and bounded pagination |
| Timeline modules now under `runtime-api/src/node/conversations/` | Verified assistant bodies now reference native storage; retire remaining provider copies only after consumer migration | Durable accepted-but-undelivered inputs, application-only events and causal order |
| `chat/session-init-service.ts` | Replace provider setup with shared runtime conversation creation | Authorized conversation binding, task preallocation and account/model selection |
| Approval modules now under `runtime-api/src/node/approvals/` | Shared state machine is moved; remove duplicate provider persistence only after recovery parity | Exact request and execution identity, durable decisions, expiry, replay rejection and original execution ownership |

These are responsibility migrations, not permission to delete every listed file.
The shared Node extraction moves their storage/state ownership; it does not yet
retire provider history reconstruction or application lifecycle records. The provider
request handler and chat-history service still contain application projection and
admission logic; their presence does not imply a second provider execution loop.

## Folders that cannot be deleted wholesale

- `services/provider/`: still owns native guards, account admission, platform
  process custody and application delivery/recovery integration.
- `services/chat/`: still owns accepted input, attribution, task bindings and
  application lifecycle that is distinct from a native provider turn.
- `services/agent/`: still owns tool execution, notifications and approval audit.
- `services/task/`: task definitions, schedules, delegation, run ownership and
  completion rules are not Codex threads or goals.
- `src/components/chat/` and conversation/streaming stores: retain the current UI
  and cache behavior while replacing their backend producers. A thin native-item
  projection should reduce reconstruction logic, not trigger a renderer rewrite.
- `electron/`, native services and proof/stream infrastructure: remain platform
  capabilities even when the provider harness is shared.

## Current-turn view without another transcript

A provider turn is not the UI's user-message section: steering can append another
user item to the same native turn. Select the latest authenticated user-message
anchor and the following agent/tool items using native causal order and stable
item identities. Keep an item's original anchor while its deltas and completion
arrive; a late completion must not move old activity under a newer injection.
Aglit author metadata distinguishes human input from agent coordination, even
when the provider represents both using the user role.

Use the existing UI conversation cache as a materialized view in memory. Live
native deltas update identified items incrementally; do not reload history per
token. On reopen or reconnect, fetch a bounded native item/turn window, merge by
identity, and continue older-page hydration only when the current user anchor
is outside that window. Initial cached render and pagination retain their
existing UI behavior.

Persist only the application information native records cannot reconstruct:
authorized conversation/task/account binding, sender provenance, accepted-input
outbox state, approval decisions and scoped presentation/proof references. This
sidecar is not a second copy of provider messages or tool output. Keep the old
transcript readers during migration, but do not introduce another transcript
writer to support the new view. Removing the old writers is a later gated step;
the first adapter extraction has not done that.

## Gates before larger removals

1. Preserve stable conversation/thread/turn/item/execution mapping and verified
   sender identity. A steered input is still a visible authored UI message.
2. Prove current-turn selection, thoughts versus final replies, tool pills and
   approval previews against existing UI behavior.
3. Verify incremental text/tool updates, cached first render, bounded older-page
   reads, reconnect reconciliation and no duplicate final messages. Do not poll
   or reparse an entire rollout on every delta.
4. Verify approve/reject, stale decisions, stop, account changes, restart during
   approval and no double tool execution. Codex dynamic-tool statuses alone do
   not encode the application's durable pending-approval decision.
5. Keep task completion independent of provider-turn completion, including
   paused work and new user input racing with final replies.
6. Migrate new conversations first. Keep legacy records readable until retention
   and historical migration are explicitly decided. Do not delete old user data
   as part of removing an implementation.

Use native history through an authorized runtime adapter. UI components should
consume the same cached projection whether durable records come from native
storage or the legacy store; they should not gain direct filesystem access.

## Current native-history qualification

The adapter now provides history and thread-management commands, and the actual
Codex event/completion runtime has moved out of the desktop adapter. Mobile's
turn loop also delegates to runtime-api; platform tools remain in mobile.

Both pinned CLIs (desktop 0.159.2 and mobile 0.155.1) returned the supplied
dynamic-tool record and supported item pagination in local real-server checks.
See the [runtime package notes](../../packages/runtime-api/README.md#native-history-validation-october-31-2026).

`chat-history-service.ts`, the old transcript writers and request-handler/lifecycle
services remain in use at this checkpoint. Native APIs cover provider records;
their integration must retain Aglit authorship, tool presentation, proof and
approval/stop recovery before removing the old producers.

## Provider routing and retired code launcher

Provider accounts are distinct from the single Codex harness. Catalog-backed
Grok, Muse, Antigravity and Claude accounts use Codex. Their OAuth and entitled
model listing do not depend on the deleted execution adapters. Accounts without
an admitted catalog cannot fall back to their legacy CLI.

The `p1_code` launcher has been retired. Its implementation and system-provider
registration were deleted. The canonical schema remains marked retired so saved
records retain their identity. Active discovery excludes it, and direct, legacy
alias and wrapped requests are rejected before session/execution side effects.
This removes the separate code-tool entry point that constructed Claude/Codex
CLI adapters; main chat now uses the single Codex runtime.

Catalog-backed requests resolve account/model choices to Codex before static
provider-prefix filtering. Automatic routing also stays on Codex and preserves
exact models. Fresh native catalog ownership and entitlement checks remain;
plan lookup calls provider-plan-status directly. Non-Codex native resume and
no-catalog legacy execution are no longer supported.
