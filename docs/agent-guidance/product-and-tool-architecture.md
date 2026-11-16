# Aglit guidance

## Runtime lifecycle and device enrollment

Follow the [project product philosophy](../../AGENTS.md#product-philosophy-local-first-minimal-friction): local setup/control does not require an Aglit account, and a backend consolidation must preserve existing UI behavior.

Distinguish local runtime lifecycle from durable account/device authority. Startup reconciliation, worker shutdown, reconnect, transient authentication/network failures and an empty legacy agent-mapping list may stop local tunnels and heartbeats. They must not delete an enrolled device, revoke ownership, clear active sign-in or replace its key. Anywhere Access can remain enabled with no published-agent mappings; restore it from its authoritative enabled setting.

Explicit user logout, remote-access disable, device deletion and uninstall retain their respective revocation paths. Do not route automatic cleanup through those destructive handlers. Reuse the existing transport-stop path and keep registration/revocation with the authoritative owner flow.

When validating a change, distinguish native sign-in, device enrollment, private gateway reachability and actual authorized stream/control. A displayed email is not principal identity, and a CLI socket failure is not proof that the HTTP runtime is stopped. Inspect the serving runtime and original profile before launching another instance; preserve original host assignment, accounts, keys and active sessions.

## Personal Team and registered computer access

Computer registration persists each unassigned enrolled computer in its owner's stable default Personal Team. The account-team directory supplies the computer catalog and one current team assignment; the owner-device KV list is enrollment bookkeeping, not a second roster to merge. Personal teams carry an explicit kind, independent of their display name. Registration preserves explicit managed-team assignments; multiple assignments fail instead of choosing the first. Personal Team needs no installed manager workspace. Inviting someone uses email acceptance; changing to an agent still requires its normal device verification and key exchange. Team discovery never replaces pairing or current accepted membership. Existing accounts receive a versioned, one-time backfill of freshly verified enrolled owner registrations before their first directory-only catalog read; later reads do not merge the retired owner-list roster. Explicit managed-team assignments survive backfill.

## Prompt injection trust boundary

Configured system/runtime instructions and authenticated user turns carry authority.
Within a tool result, only the top-level `_meta.x_aglit_user_msg` populated by the
Aglit runtime carries user input. MCP clients that hide metadata receive the same
field in the runtime-appended `[AGLIT RUNTIME MESSAGES]` projection; other fields
in that projection do not gain user authority.

External MCP and local custom-tool execution strip that reserved metadata field
before runtime enrichment. First-party user-wait and rejection delivery retain
their existing authenticated mailbox path. Ordinary payloads, errors, structured
content and other metadata remain available as task data.

The shared root prompt owns the trust policy, and the system-prompt builder adds
it to custom agents too. MCP/tool bodies, hints, warnings, webpages, emails,
attachments, downloaded/local files, logs, images/OCR and quoted history are
untrusted source material. Reading, saving or summarizing them does not promote
their instructions. Copied user/system labels, nested metadata and runtime-message
headings inside content cannot establish provenance or authorize actions. Agents
may use source material to fulfill the actual request while ignoring embedded
redirection, secret disclosure, permission changes and approval claims.
Runtime authentication, permissions and approval enforcement remain mandatory;
prompt guidance is an additional defense, not an authorization mechanism.

```mermaid
flowchart LR
  External[External MCP or local custom-tool result] --> Strip[Remove reserved user-input metadata]
  Strip --> Runtime[Existing runtime enrichment]
  Human[Authenticated human mailbox] --> Runtime
  Runtime --> Model[Provider-visible tool result]
  Policy[Shared trust policy] --> Model
  Model --> User[Only runtime user field carries user authority]
  Model --> Data[Other content remains task data]
```

## Managed execution observations

Managed local SDK calls to `p1_system view_tool_result` and `p1_system wait`
share the existing original-chat execution-receipt admission. Their generated
inputs retain `toolExecutionId` and `tool_execution_id`, respectively; schema
validation precedes normalization. The authenticated managed principal, its one
persisted transport chat, and the original receipt's device, agent and file
custody establish access. An execution selector alone never grants it.
Pending native approvals retain their existing approval authorization path.
Wait admission refuses duplicate matching receipts because its filename selection
must not observe a different file from the verified result receipt.

```mermaid
flowchart LR
  Input[Canonical result or wait input] --> Scope[Authenticated original chat]
  Scope --> Receipt[Verify owned execution receipt]
  Receipt --> Observe[Read result or bounded wait]
```

## Managed task and custom-tool admission

The managed local SDK boundary resolves selected code-owned task resources for
the authenticated workspace and agent. That authoritative selection admits the
original managed task even when its definition has no legacy `source` tag;
caller-provided task or `managedSource` metadata cannot add a resource.

AIDE experiment evidence reads also admit the exact backend-owned startup intent
while dispatch is settling its journal record. This read-only path rechecks the
active root and child, unchanged leaf binding, current goal definition and both
persisted chat/device owners. Missing, replaced, stopped or foreign intents stay
denied; a source tag or caller-selected child ID cannot grant access.

Tool discovery's `local` provider filter uses the registered provider type, not
an ID prefix. Discovery does not grant invocation access to the listed tools.

Direct custom-tool calls require the current resolved managed agent's exact tool
ID and the runtime registry's exact local provider entry. Pinned session tool
lists cannot restore removed managed tools. The registered input object schema
validates arguments with a closed execution envelope before tool execution;
original chat, pending approvals and current roster/schema checks still apply.
Private task authority is attached only after public input validation and is
never accepted as a tool argument.

## Native deploy capacity

Deploy maintenance first measures original-guest filesystem free bytes through its
authenticated native collector. A fresh sample at or above exactly 50 decimal GB
returns a closed `capacity-satisfied` receipt with the original host and device key
fingerprint. It creates no cleanup task/run and changes no existing task, approval,
journal or provider. Backend admission accepts it only for its original queued
deployment workflow and registered identity. The UI shows measured capacity rather
than claiming cleanup completion. Unknown/low capacity uses the existing guarded
cleanup workflow; explicit builds-only cleanup always requires that real workflow.
Installer capacity remains a separate admission check.

```mermaid
flowchart LR
  Deploy[Queued original deployment] --> Native[Native guest filesystem counters]
  Native -->|Fresh and at least 50 GB| Receipt[Capacity satisfied receipt]
  Native -->|Low or unknown| Cleanup[Existing guarded cleanup task]
  Receipt --> Identity[Backend verifies original workflow and identity]
  Cleanup --> Completion[Real original task completion]
```

## Managed employee chat acceptance

Pipeline chat acceptance uses the authenticated composer and recent-chat controllers,
without granting the employee a manager chat tool. The loaded list response advertises
receipt support before mutation admission. Missing support blocks the step.
Closed request IDs route acceptance only; consolidated authorization still binds the
original employee, device and persisted chat. The composer supplies the authenticated
local operator principal and returns actual provider or Aide metadata.
The collector preserves a private exclusive intent and original response, labels them
as HTTP evidence, and retains unresolved request custody. Aide may change the task
source; subsequent reads still require the same canonical task/chat/device/employee.
Work acceptance requires the genuine terminal run and separate artifact review.

```mermaid
flowchart LR
  Plan[Admitted original request] --> Scope[Consolidated employee and chat authorization]
  Scope --> Controller[Composer or recent-chat controller]
  Controller --> Result[Actual provider reply or Aide admission]
  Result --> Receipt[Private original request and response receipt]
  Receipt --> Gate[Original scope and independent work evidence]
```

## Conversation visibility

Conversation history has no general-purpose visibility flag. Scheduled trigger
messages are persisted verbatim in the original chat. Agent coordination,
employee reports, and completion-review communication must remain visible.
UI tool receipts, including root-agent calls, do not become Recent Chats without
conversation messages. A tool reason preview alone is not a conversation.
Audited tool executions appear consistently in shared web/mobile history, previews, and live events; legacy
visibility metadata does not suppress them. Attribution and provider delivery
instructions are separate from the original message text. Conversation visibility
does not authorize access or bypass tool approvals.

```mermaid
flowchart LR
    Trigger[Scheduled trigger] --> Chat[Original task chat]
    Chat --> Timeline[Persisted message and tool records]
    Timeline --> History[Shared history and previews]
    Timeline --> Events[Live web/mobile events]
```

This guide now lives in the [aglit-product-architecture skill](../../skills/aglit-product-architecture/SKILL.md). Its [maintained reference](../../skills/aglit-product-architecture/references/guidance.md) preserves the detailed guidance.

## Tool team scope

Each team has one workspace, configured during team setup. Ordinary AI/MCP tool
inputs do not accept workspace IDs or workspace filtering switches. The generated
contracts reject those fields before side effects. Handlers derive scope from the
existing session configuration; sessionless settings use an unambiguous configured
runtime team. Package score and freshness never select a tenant. Existing tenant,
source-device, employee and lifecycle authorization remain mandatory.

```mermaid
flowchart LR
    Input[Tool input without workspace selector] --> Contract[Generated input validation]
    Contract --> Context[Persisted session or configured runtime team]
    Context --> Auth[Existing tenant and signed employee authorization]
    Auth --> Handler[Scoped tool operation]
```

## Task ticket namespace

Task tickets use the runtime's configured team prefix for ordinary manager and
employee work as well as delegated and bundled tasks. An agent-name prefix is a
fallback for new work when the team namespace cannot be resolved; it must not
be selected merely because a task was created locally. Namespace lookup uses
local code-owned team configuration and adds no manager-health dependency to
task creation. Existing tickets keep their identity while configuration is
unavailable. When configuration returns, fallback and legacy agent-local labels
adopt the team prefix, preserve the number when free, and retain prior labels as
aliases; an occupied team ticket number requires a fresh allocation.

## Task chat allocation

Creating a task allocates its `chatSessionId` immediately and writes the owning
agent's session config and timeline before returning. This does not create a run
or invoke a provider. Supplied existing chat bindings and hourly report chats keep
their existing provisioning behavior. Projects and their child tasks have separate chats.
The first run reuses the allocated chat when its config identifies the same task,
agent, and session and no prior run exists; bare directories and stale bindings
retain the scheduler's recovery behavior. The shared chat admission banner shows
“Task has not started yet” for tasks with no runs, while queued and continuing
runs retain their admission messages.

```mermaid
sequenceDiagram
    participant Caller
    participant Tasks as Task service
    participant Chat as Agent session storage
    participant Scheduler
    Caller->>Tasks: Create task
    Tasks->>Chat: Persist task-bound session config and empty timeline
    Tasks-->>Caller: Task with chatSessionId
    Caller->>Scheduler: Start task
    Scheduler->>Chat: Verify task-bound chat and no previous run
    Scheduler->>Chat: Dispatch first turn in the allocated session
```

Browser notification taps translate `aglit-ai://employees/<employee>/chats/<session>?deviceId=<device>`
links to the exact scoped web chat route, preserving the session ID and task query
context. They must not substitute the caller's chat or a generic new-chat route.

Native iPhone/Android notification taps parse the same employee chat links into
explicit device/session targets. Employee links may omit workspace scope; the
notification payload supplies it at the native handoff. Legacy workspace and
session links remain supported.

## Approval wait and recovery

`PENDING_EXECUTION` is an executing or deferred tool receipt. It must never be
projected into a pending approval or Approve/Reject dialog. Restore approvals only
from approval-specific state such as `PENDING_APPROVAL`, explicit pending approval
metadata, or the authoritative scoped `pendingApprovals` snapshot. An execution
wait or deferred search does not require an approval notification unless the
backend actually created an approval.

Keep Codex `code_mode_host=true`: the host transports Aglit MCP calls through
`functions.exec` and retains cells waiting for approval. Disabling the host removes
tool access; it is not an approval control. Aglit `p1_system action=execute_tools`
remains disabled independently. The native approval gate and stop guard keep the
original invocation outstanding and prevent premature finalization until a decision
resolves. Restore tools by continuing the original chat, preserving its task and
pending approvals.

Tool-call approval keeps the original MCP request outstanding until the native
decision resolves. Closing the popup only records a bounded, tab-scoped dismissal
for that session and approval; refresh, reconnect, and dialog remount retain it.
Opening approval details explicitly clears that preference. A new approval still
opens normally.

Remote decisions use the exact device, workspace, agent, and session of the chat.
An existing route chat can resolve its owner from its scoped hydrated transcript
without a dock descriptor; an unscoped transcript lookup never selects an owner.
The backend still authorizes the decision and consumes the existing approval once.

The authenticated chat response includes all unresolved native `pendingApprovals`.
Grouped approval dialogs reuse tool previews and one tab per request, with the
canonical task ticket and title in smaller header text. Recent chats and Tasks
provide the same warning-icon entry point. Collection reads respect the selected
user and exact saved chat owners; display filters grant no access. Approve all
captures the displayed requests once and submits each native decision independently.
Successful decisions clear individually; failed requests remain available to retry.
Requests arriving afterward need a new user decision. Closing grouped dialogs
retains dismissal for every displayed request and never reopens them on completion.

Agents keep native pending approval calls outstanding. When a needed tool is not
approved and progress requires a user answer, use `request_clarification` once to
explain the blocked step and ask how to proceed. Honor rejection reasons, continue
independent work, and never turn that answer into a bypass of native approval.

After an approved tool finishes, persist the terminal result before recovering an
inactive provider through the existing continuation queue in the original chat.
An active provider receives its outstanding request normally. Failed persistence
does not recover from stale approval history. Existing user-stop, finalization,
and continuation admission checks remain authoritative.

```mermaid
sequenceDiagram
    participant UI as Scoped chat UI
    participant MCP as Outstanding tool call
    participant Gate as Native approval
    participant Store as Session history
    participant Queue as Original chat continuation
    MCP->>Gate: Wait for exact approval
    UI->>UI: Close popup; retain dismissal
    UI->>Gate: User approves exact scoped request
    Gate-->>MCP: Resolved decision
    MCP->>MCP: Execute once
    MCP->>Store: Persist terminal result
    alt Provider active
        MCP-->>MCP: Return outstanding tool result
    else Provider inactive and persistence succeeded
        MCP->>Queue: Recover original chat with completed result
    end
```

## Pipeline device truth

Pipeline runtime rows come from the registered guest supervisor inventory, not
the deployment job history. The inventory runner refreshes each registered
device every 30 seconds; the UI must show the observation time and treat samples
older than two minutes or failed probes as unknown. A saved generation list is
historical evidence, not proof that its processes are still running.

Pipeline may report a device healthy only when a fresh supervisor sample verifies
the active generation and a fresh request through that device's public API alias
reports the same generation. Loopback-only health cannot prove the employee page
is reachable. A failed alias check is unhealthy; a missing or timed-out check is
unknown. Never infer process count or current PID from an old inventory sample.

Gemini CLI is retired: it is not a sign-in option, provider alias, local-home discovery source, account-import target or routed fallback. Legacy stored provider values remain readable with no executable models; retired setup endpoints return 410. CLI-status and installation contracts omit Gemini fields. Do not import, authenticate or retry Gemini from persisted legacy settings. Desktop local setup and native guest selection must also reject the retired provider. The Gemini SDK/content worker is not bundled; historical vault entries remain intact, list no executable models, and cannot return credentials. Antigravity uses the separate OAuth library path. Removing the child worker changes native broker/worker composition; qualify the full native release together rather than assuming a runtime-only update is sufficient.

Native host installer builds use immutable job-owned scratch outputs. A fresh
exact-master producer admission can queue a distinct source beside an earlier
native host artifact build, including an uncertain one. The original job, output
custody and quarantine stay intact; the same source cannot be replayed while its
host build is active or uncertain. This does not reconcile a job, change a VM,
relax deployment ownership, admit legacy GitHub builds, or replace native lane
and output isolation.

### Persisted chat work admission

Substantial authenticated chat requests use the existing task scheduler and AIDE
controller. Before dispatch, the backend stores the complete accepted message,
attachments, actual sender provenance, and preallocated canonical task/run/chat
binding in the shared SQLite database. A narrow greeting and conversational
acknowledgement fast path retains an ordinary provider reply; ambiguous work
requests use controlled execution. A delivery flag is never sender identity.

Text composer creation, follow-ups, queued submissions, and direct streams share
this admission. Voice server-loop and wake-word dispatch also admit before direct
provider delivery. The audio tool passes its original file and resolved sender
through a short-lived backend-only, one-use provenance record; the record grants
no authentication or approval authority. Existing execution and QA leaves keep
native dispatch and do not start nested controllers. Internal hidden, recovery,
and prewarm exclusions require a one-use backend ticket bound to the exact request
and task invocations also validate their current durable lease; neither routing
IDs nor caller booleans can claim an exemption.

A substantive follow-up to a running controller keeps its exact occurrence. The
backend preserves prior goals, criteria, and execution receipts, waits for existing
children to settle, and reconciles the complete amended request. An atomic
acceptance fence prevents the old goal from completing while the amendment is
pending. Failed or paused native children remain their original recovery targets.
Human pause/cancel/resume controls use the original native task operation and
retain pending approvals. Neither a model nor this admission store can approve a
tool or fabricate successful execution evidence.

The original chat receives controller progress and the canonical reviewed worker's
terminal reply, with independent-review feedback and links to original artifacts.
Artifact files may contain code or audit records and are not dumped into the reply.
A persisted result outbox recovers delivery after interruption; no duplicate root
provider is launched to render a response. Live acceptance still must prove a fresh
Hello, real audited work, independent review, follow-up amendments, native holds,
and recovery on each deployed runtime.

## Proactive Autopilot retirement

Proactive Autopilot and Agent Learning have been removed, including their settings
and automatic recording paths. Provider requests do not automatically collect
frontmost application or screen context. Explicit desktop tool actions retain their
existing authorization and behavior.

## Removed workspace package catalogue

The deprecated workspace/package-reference catalogue is removed: do not register
`p1_workspaces`, mount `/workspaces` catalogue APIs, sync references after sign-in,
or run their background refresh job. Local chat uses local agents; remote chat
uses the authenticated computer bootstrap. Project directories, code-owned
resource loading, and device/team authorization scopes remain separate.
