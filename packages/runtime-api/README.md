# Shared provider runtime

`@aglit-ai/runtime-api` owns provider adapters and invocation lifecycle. Its
portable CommonJS entries run in React Native and desktop without Node, Electron
or React Native runtime dependencies. The explicit `provider/codex-node-adapter`
entry owns the file-backed CLI adapter and requires Node; native mobile does not
import it. Shared declarations reference the canonical `@aglit-ai/types` contracts.
Portable provider entries are source-only. The Node backend entries are typed
TypeScript and require `pnpm --filter @aglit-ai/runtime-api build:node` after the
canonical types build. Desktop dependency and Pipeline builds run this step; the
standalone Desktop API owns one compiler watcher and reloads emitted changes.

## Current extraction

- `provider/rpc`: request IDs, response correlation, deadlines, late response
  handling, transport write failures and generation reset. Both the mobile Codex
  connection and desktop native Codex conversation use this implementation.
- `provider/codex-adapter`: shared thread creation/resume, start versus steer,
  text input construction and interruption. Both desktop and mobile use it.
  Configured instructions and caller-owned transport deadlines are preserved.
  Also exposes metadata-only reads, bounded turns/items, list, rename, archive,
  unarchive and deletion. Both pinned servers support `thread/items/list`;
  full-history hydration is unnecessary for a bounded current-turn view.
- `provider/codex-node-adapter`: the entire former desktop Codex adapter:
  argument sanitization, command specs, TOML configuration, environment/session
  preparation, generated-image handling and invocation hooks. Initialized with
  platform capabilities through `createCodexSystemAdapter(bindings)`. The desktop
  `runtime/desktop-codex-platform.ts` module wires paths, account admission, native
  guards/browser services, skills and task observers; it has no adapter methods.
  This Node entry has no imports back into desktop-app. Embedded mobile uses the
  portable protocol/turn entries instead of filesystem-based CLI preparation.
- `provider/codex-invocation`: desktop's actual message/final-answer lifecycle,
  reasoning, stable UI/persistence identity, audited-reply suppression and failure
  handling. Desktop injects diagnostics, proof assets, native lifecycle hooks and
  task-usage observation. The obsolete stdout tool parser was removed: its tool
  publication hooks were already no-ops and authoritative tools come from the
  execution boundary.
- `provider/codex-turn`: mobile's actual turn loop, bounded pre-ack events,
  incremental text publication, server-request handoff, cancellation and ordered
  publication drain. Tool validation/execution and native approval remain supplied
  by mobile. An unhandled server request is denied.
- `provider/contracts`, `provider/policy-rejection`, `provider/codex-reply`: shared adapter contracts and provider output policy.
  Their original desktop implementations have been removed.
- `provider/account-model`: selects an exact model from an already admitted
  account catalog and returns the Codex harness independently of its account
  provider. No model prefix is treated as entitlement. Desktop uses fresh
  owner-verified catalog reads. No non-Codex execution/resume adapter remains.
- `provider/approval-policy`: existing desktop consumer and runtime approval
  decisions, unchanged. Native mobile browser approvals have not migrated yet.
- `provider/prompt`: existing provider input composition, moved unchanged from
  desktop. Native developer/base instruction channels remain separate.
- `provider/codex-config`: existing desktop reasoning and service-tier defaults.
  Desktop consumers import this entry directly; its old compatibility module
  has been removed. Mobile has not changed its model defaults.

Supply an authenticated transport's `write` function. Call `receive` for incoming
responses and `reset` on disconnect, account revocation or shutdown. Reset rejects
pending work and clears timers without reusing IDs. Server requests are never
consumed as responses: approval and authentication requests remain visible to the
platform's existing policy owner. Timeouts do not authorize a retry or cancel a
provider operation; callers retain their existing cancellation and late-result
recovery semantics.

## Shared Node backend ownership

The following implementations now live under `src/node/`; their original desktop
files are deleted, and consumers import this package or small desktop composition
modules. These entries require a Node backend. They are suitable for a hosted
mobile backend, not for import into the React Native bundle.

- `approvals/`: the full paused-tool service, original execution matching, durable
  JSON writes, native MCP projection and recovery gates. Storage, session paths,
  lifecycle callbacks and optional notifications are initialized by the platform.
- `conversations/`: timeline chunks, codec, manifest, config writes and lifecycle.
  The lifecycle factory owns listeners; desktop initializes one instance with its
  user-data root. Existing schemas, write fences and current-turn readers remain.
- `tasks/`: durable task runtime store, initialized with a storage command port.
  Desktop retains the SQLite implementation, task scheduler and device admission.
- `streams/`: stream state repository and event store, including in-memory caches,
  subscriptions, batching, bounded frame/event retention and disk replay. Platform
  bindings supply paths, URI scheme and optional remote snapshot transport.

Desktop composition is in `api/src/runtime/desktop-{approvals,conversation-lifecycle,
task-runtime,streams}.ts`. There are no imports from this package into desktop.
The native-backed reader below now removes verified duplicate assistant bodies;
application metadata and other transcript records remain. The mobile provider loop uses the portable shared entries; its
native approval implementation has not yet adopted these Node services.

## Remaining migration

The desktop provider directory cannot be moved wholesale: it imports process,
filesystem, native plugins, registry grants, persisted mailbox state and desktop
services. Keep these as injected platform adapters. Account custody, native
sandbox authorization and user approval must remain deny by default.

Mobile's `sessionStore.ts` currently builds labels and pill metadata for
`mini_computer.local_tool`. Its browser uses `MobileVitreApproval` native alerts,
while web renders canonical pending approval records. Neither discrepancy is
fixed by sharing RPC. The next extraction needs to publish canonical backend
presentation and approval records from the tool execution boundary, route native
decisions through the existing generated approval operations, and reuse the web
preview shell. Preserve foreground-only native interaction and exact tab,
account, chat and tool-execution binding when doing so.

Configured instructions must pass through unchanged; do not add hidden workflow
prompts in this package. Tool wrappers must validate the generated input schema
before publishing an execution or invoking a platform tool. Model event adapters
must retain provider identity rather than hardcoding Codex for proxy-backed models.

Acceptance still requires the actual mobile and desktop chat paths: text,
completed tool receipt, displayed metadata, approve/reject, stop, reconnect and
account change. A protocol initialization check alone does not prove these UI or
model journeys.

## UI and performance migration contract

The first extraction changes provider commands, not the UI event shape, cache keys,
stream batching, active-turn selection or approval policy. Keep the current
`message_added`, `text_delta`, tool and session lifecycle consumers working while
moving their producers. Preserve the mailbox's native item acknowledgement before
consuming an injected message; a steer response only acknowledges enqueueing.

Later native-history adoption must keep bounded current-turn reads, cached first
render, immediate streaming, stable thread/turn/item identities and monotonic
history reconciliation. Do not read/reparse rollout files on every token or push
raw file access into UI components. Live deltas update the current projection;
reconnect hydrates a bounded native history window and reconciles it by identity.
A provider storage cache must also retain the original account/device scope.

Keep a small application-owned conversation binding for authorization, participants,
task/run ownership, UI turn boundaries, proof assets and provider-thread mappings.
A provider turn ending does not complete an Aglit task. Injecting a user message
into a running provider turn does not erase its UI message or sender identity.

## Service retirement gates

| Existing responsibility | Candidate replacement | Removal gate |
| --- | --- | --- |
| Duplicate provider RPC and thread commands | Shared RPC and Codex adapter | Both callers use the shared implementation |
| Provider message/tool history reconstruction | Native history with one UI projection | Cached first render, replay, pagination and current-turn parity |
| Legacy stream event translation | Native event projection | Same incremental UI updates and final/history identities |
| Provider-specific resume orchestration | Native resume plus durable outbox | No lost or duplicated user injections across reconnect |
| Session lifecycle machinery | Conversation binding plus native turn state | Stop, task pause, follow-up and approval recovery parity |
| Approval recovery/policy | Shared approval service with platform adapters | Exact decision binding, durable recovery and no double execution |

Do not delete task scheduling, authorization, approval audit or proof ownership
because native provider storage exists. Migrate each consumer before retiring its
old producer; a successful native initialization is not sufficient acceptance.

See the [desktop retirement map](../../docs/architecture/shared-provider-runtime.md)
for removed files, later candidates and the UI/performance gates for larger removals.

## Native history validation (October 31, 2026)

A real local app-server diagnostic with a controlled Responses stream exercised
one supplied dynamic tool, four text deltas, metadata reads, paginated item history,
a full recent-turn read, rename, resume and cancellation on the actual desktop
workspace dependency (Codex 0.159.2) and mobile-pinned 0.155.1 CLI. Both returned
one dynamic-tool record, user message and assistant message and preserved one
persisted/live UI-message identity. These are CLI transport checks, not native
mobile UI proof.

Use the workspace-pinned binary, not `codex` from PATH. Agle's global binary was
0.142.0 and lacked the required item-history behavior. That older binary's limits
must not be attributed to either current pinned dependency.

## Codex-backed assistant history

`node/conversations/codex-transcript-reader` reads completed assistant messages
from the session-owned Codex rollout. Desktop's native bridge preserves the exact
thread/turn/item identity and the path returned by Codex. At the existing message
write boundary, the runtime verifies that the exact displayed text already exists
in a complete native record. It then stores an application timeline receipt with
identity, timestamp, sequence and UI metadata plus a native byte-range/digest
reference, omitting the duplicate text body.

All existing synchronous and asynchronous timeline readers hydrate that receipt
through the codec. Chat detail, recent previews, search and tool history therefore
keep their current projections; clients never receive the raw storage reference.
The existing UI ordering, original-ask pinning, authorship, tool receipts and live
stream path remain authoritative. No provider process, whole-thread replay,
global file scan or per-token disk read is added to history requests.

Native capture probes at most the newest 1 MiB once per completed message. Reads
seek only the indexed record (at most 512 KiB), reuse at most eight descriptors per
chunk/page and close them in `finally`. The text cache has limits of 512 records
and 8 MiB, scoped by session, reference and native file identity/version. Appends,
replacement and truncation invalidate cached file versions on the next page.

Only verified 0.159.2 and 0.155.1 native record shapes are eligible. Legacy history,
unknown versions, missing/delayed native records, shared external homes,
transformed output and application-generated messages retain their original text
persistence. User inputs/outbox entries and tool/approval receipts are retained;
they carry application authorship and execution authority that raw provider roles
do not replace. Existing history is not rewritten.

Referenced native rollouts are now authoritative conversation data. Preserve them
with the owning session, including `archived_sessions`; the existing session-path
migration copies that archive too. A changed, missing, out-of-scope or symlinked
source reports an explicit history integrity error rather than silently omitting
a message. New receipts require this reader; a backend downgrade must retain
reader compatibility.

Local validation exercised actual desktop native conversations with the pinned
Codex server and a controlled Responses endpoint, then reopened and paginated
through the real Desktop chat API. Inline and native-backed API messages/tools
matched, including current user/reply grouping, original-ask pinning, authored
injections, tool name/action/icon and approval state. Native resume, message IDs,
timestamps, archive relocation, byte-integrity failures and recovery passed.
The mobile-pinned server's storage and portable streaming path also passed;
these checks do not establish native mobile UI acceptance. A bounded diagnostic
measured 100 warm timeline reads at approximately 12–14 ms total on Agle.

## Codex-only execution and context

The desktop runtime now launches only Codex app-server sessions. Six non-Codex
adapters (`claude`, `grok`, `qwen`, `copilot`, `ollama`, `mock`), their read-tool
mirror, the mock CLI responder and Grok orphan-process recovery were deleted.
The generic CLI spawning/buffering/cursor-response path is gone. Stream reconnect
consumers import their canonical registry directly instead of process-manager
compatibility re-exports; process custody stays in a small desktop bridge.

Codex owns prior provider context. Transcript-prefill construction, continuity
recaps, conversation-derived provider locks and Grok resume state were removed.
New turn input contains the user's message and attachments; configured agent
instructions use the native developer-instruction channel. An empty native
session waits for input rather than launching an interactive legacy CLI.

Native thread discovery reads Codex's session-owned `state_5.sqlite` directly.
There is no `codex-cli.log` parsing fallback, and session preparation preserves
Codex's database instead of deleting it on each launch. The duplicate CLI transcript writer, chunk-log hooks and diagnostic-filter
module were deleted. Structured native events are the only provider event path.
Stop waits on the live native MCP item lifecycle; task activity reads native state
metadata instead of a second CLI log. A small structured auth/quota failure marker preserves automatic-recovery
cooldowns without storing provider text, and successful native turns clear it.

Provider accounts, OAuth, entitled models and plan listing remain separate from
the harness. Catalog-backed Grok, Claude, Muse and Antigravity choices resolve to
Codex with the exact entitled model. Automatic routing selects only Codex and
has no legacy CLI/GLM fallback. Revoked ownership and unavailable/cross-provider
models remain denied. Non-Codex accounts without an admitted model catalog must
connect through that catalog; their old CLIs are no longer execution fallbacks.
Old non-Codex native sessions do not retain their former resume protocol.

Application timeline receipts, authenticated input/outbox records, tool/approval
audits, proof and task ownership remain for the existing UI and authorization.
They are not reconstructed into provider prompts. Plain application-generated
text and transformed output remain application records; eligible provider bodies
use the native references described above. Existing files are not bulk-deleted.

Local validation exercised real adapter-to-process-manager guarded start and
same-thread resume against pinned Codex, retained native SQLite identity through
session setup, native thread lookup and rejection of legacy execution. Catalog
checks passed exact model selection and revocation denial. Actual chat API history
and tool records matched the inline baseline; the UI grouping model passed.
Portable desktop/mobile checks retained deltas, tool records, pagination, resume
and cancellation. Source API/Node compilation has no new diagnostics. Real OAuth
signup and rendered native mobile/packaged Windows acceptance remain unverified.
