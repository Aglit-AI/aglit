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
- `provider/contracts`, `provider/policy-rejection`, `provider/codex-reply` and
  `provider/codex-diagnostics`: shared adapter contracts and provider output policy.
  Their original desktop implementations have been removed.
- `provider/account-model`: selects an exact model from an already admitted
  account catalog and returns the Codex harness independently of its account
  provider. No model prefix is treated as entitlement. Desktop uses fresh
  owner-verified catalog reads; legacy non-Codex conversation locks remain intact.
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
Moving storage ownership does not remove transcript writes or replace them with
raw Codex files. The mobile provider loop uses the portable shared entries; its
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

This checkpoint adds the adapter commands but does not route existing chat-history
requests through them, remove transcript writers, or retire the request handler.
Native history adoption still needs application authorship and approval/proof
projection plus legacy-history compatibility.

## Provider account versus harness routing

New catalog-backed account selections resolve to the Codex harness while keeping
the exact entitled model. Automatic routing with a bound customer catalog also
uses only Codex; it cannot drop a Grok model to a default GPT model or escape the
catalog through a legacy CLI/GLM fallback. Explicit mismatched, unavailable or
revoked models fail before provider dispatch. Owner revocation remains denied by
the catalog's native admission boundary.

OAuth/signup connectors, model catalogs and plan metadata are separate services.
Plan lookup now calls provider-plan-status directly rather than reaching through
an execution adapter. Existing non-Codex conversation locks and installations
without a customer catalog keep their current execution routes. The unused
`glm-codex-policy.ts` and `provider-native-search-mirror.ts` helpers were deleted;
the remaining legacy harness adapters are not removed by this routing change.

Focused local checks exercised fresh model-catalog HTTP reads, all four non-Codex
account labels, denied/cross-provider/revoked models, owner revocation, locked
legacy conversations and no-catalog behavior. Real pinned Codex app-server checks
used controlled Responses fixtures with exact Grok/Claude model IDs and verified
streaming, tools, native history, resume and cancellation. These checks do not
establish a live provider OAuth signup journey.
