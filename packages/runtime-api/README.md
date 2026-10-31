# Shared provider runtime

`@aglit-ai/runtime-api` contains provider code that can execute in both React Native
and the desktop Node runtime. Its source-only CommonJS entries and declarations
require no package build and have no Node, Electron or React Native dependencies.
Consumers use exported package paths so compiled desktop output does not depend
on the source checkout layout.

## Current extraction

- `provider/rpc`: request IDs, response correlation, deadlines, late response
  handling, transport write failures and generation reset. Both the mobile Codex
  connection and desktop native Codex conversation use this implementation.
- `provider/codex-adapter`: shared thread creation/resume, start versus steer,
  text input construction and interruption. Both desktop and mobile use it.
  Configured instructions and caller-owned transport deadlines are preserved.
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
