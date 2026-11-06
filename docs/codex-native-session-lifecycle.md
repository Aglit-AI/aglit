# Codex native session lifecycle

## Resuming original device Codex sessions from Aglit

Remote and mobile Aglit surfaces dispatch through the original device's admitted
native history binding. Resume keeps the original thread ID, rollout and SQLite
history. The private execution home supplies the current Aglit MCP configuration;
it does not migrate, fork or replay the conversation or rewrite its persisted
dynamic tool catalogue. Before submitting input, native device execution checks
the resumed thread's `aglit` MCP inventory and rejects missing or failed tool
discovery. The existing MCP server supplies generated action schemas and retains
the normal tool authorization and approval boundary.

Recent Chats search (`p1_chat` search) and `/chats/search` also query Codex's native
title filter, scoped to the authorized employee, before pagination. This finds
original threads without an Aglit timeline. Existing indexed transcript matches
remain available; native title search does not provide full-text search over
uncached Codex messages. A filtered singleton must never select a delivery thread.

November 4 source verification used the pinned Codex 0.166.0 protocol and a real
read-only native title search, preserving the returned thread identity. It did not
submit a turn, exercise remote/mobile control, or establish deployment adoption.

## Pending MCP approvals in code mode

Codex 0.159.2 routes MCP calls through code-mode `functions.exec` by default. Its executor may yield a running cell while the inner MCP request still awaits approval. `mcp_servers.<id>.tool_timeout_sec` controls the inner request and does not control this executor yield. Keep code mode enabled and wait on the yielded cell until the actual result arrives.

The native app-server conversation tracks `mcpToolCall` started/completed invocation IDs in an atomic session-home snapshot. A runtime-owned synchronous `Stop` hook blocks finalization while any ID remains pending, and fails closed when that snapshot cannot be read. Only IDs are persisted; tool arguments and credentials are excluded. Before inference, Aglit verifies the exact generated PreToolUse and Stop hook commands, settings and hashes. Approval decisions remain owned by the Aglit MCP server.

```mermaid
sequenceDiagram
    participant Model
    participant Codex
    participant Aglit
    participant User
    Model->>Codex: functions.exec MCP call
    Codex->>Aglit: native MCP started / request
    Aglit->>Aglit: atomically record pending invocation ID
    Aglit->>User: request tool approval
    Codex-->>Model: yielded running cell
    Model->>Codex: premature final answer
    Codex->>Aglit: Stop hook
    Aglit-->>Codex: block while MCP remains pending
    Codex-->>Model: continue waiting on cell
    User->>Aglit: approve or reject
    Aglit-->>Codex: actual MCP result
    Codex->>Aglit: native MCP completed
    Aglit->>Aglit: remove completed invocation ID
    Codex-->>Model: completed cell with result
    Model->>Codex: final answer
    Codex->>Aglit: Stop hook
    Aglit-->>Codex: allow when no MCP calls remain
```

`codex-code-mode-approval.protocol.test.ts` exercises the generated config with the actual CLI and synthetic local protocol: the unguarded premature-final reproduction, guarded approval and guarded rejection. Native unit coverage includes multiple pending IDs and malformed/missing state. Neither `yield_time_ms` nor the MCP timeout was increased.


An Aglit chat session and a Codex native thread are related but distinct identities:

- `sessionId` identifies the durable Aglit chat, timeline, tasks, tools, and UI route.
- The Codex `thread_id` identifies the provider-native conversation used by `codex exec resume`.

The first Codex turn starts a native app-server thread and records its admitted binding in
the original session metadata. Later `p1_system_chat` follow-ups resume that recorded thread;
they never choose a different thread by its latest activity. The follow-up sends the
new user message and attachment context; Codex retains the earlier conversation in its thread.
Current code-owned runtime instructions travel separately through the generated per-launch
`developer_instructions` config, together with the fixed subagent handoff policy. Native resume
and retry do not replay the transcript or append the full instructions as a user message.
Live follow-ups through the provider handler and `p1_chat` mailbox contain only the attributed
message and attachments. Sending the full system prompt through a tool-result mailbox can
truncate the actual request, so changed instructions are adopted at the next native invocation
boundary through the generated config. An already running process keeps its current instructions
until that boundary. Caller CLI overrides of `developer_instructions` are rejected so they cannot
replace the current agent instructions or fixed handoff policy.

Delegated `p1_chat` send continuations persist their user turn before enqueuing native
input. When no caller retry ID is supplied, the send mailbox identity is
`<sessionId>:timeline:<persistedSequence>`, referencing that saved turn. Timeline append and
`ChatHistoryService.logUserMessage` return the saved entry so delivery cannot lose its identity
while the native provider is still starting. Queue continuations retain their existing durable
dispatch message ID. Caller retry IDs retain their existing behavior.
The mailbox keeps the full attributed message until the native item confirms its identity and
exact content. Historical unkeyed entries still fail closed and remain pending; this change does
not rewrite them or prove adoption by the original managed task run.

Provider workspace artifacts may still use a legacy global session directory, but MCP tool requests
must persist their timeline and tool-use records to the existing agent-scoped chat directory. The
MCP bridge therefore treats an explicit legacy path as a workspace hint, not chat ownership, when
`agents/<employeeId>/sessions/<sessionId>` already exists. This keeps live tool cards, backend-provided
tool reasons, completed results, and later chat hydration on one durable timeline.

Codex continuations always resume the recorded native thread from that agent-scoped session home.
A missing rollout is surfaced as a recovery error instead of silently starting a replacement thread
or replaying a synthesized transcript. Other providers may use timeline context when they do not
expose an equivalent native resume mechanism.

```mermaid
sequenceDiagram
    participant User
    participant Chat as p1_system_chat
    participant Log as session codex-cli.log
    participant Timeline as agent-scoped timeline
    participant Codex

    User->>Chat: Follow up with Aglit sessionId
    Chat->>Timeline: Persist messages and MCP tool records
    Chat->>Log: Resolve latest usable thread_id
    alt Native thread exists
        Chat->>Codex: codex exec resume thread_id + new message
    else Native thread unavailable
        Chat->>Chat: Build bounded timeline replay prompt
        Chat->>Codex: codex exec + replay prompt
    end
```

Provider subprocess exit after a completed turn does not terminate the native conversation. The
thread remains resumable until its provider state is removed or becomes unavailable.

## Bounded native history loading

Recent Chats queries each independently authorized employee's native Codex homes
through `thread/list`. Aglit session metadata locates original homes and preserves
audit ownership; transcript caches, starred rows and task placeholders do not
supply this catalogue. The backend also admits the original OS user's own
`~/.codex` catalogue, where the Codex desktop app and CLI keep their chats; it
must not limit discovery to Aglit's per-chat homes. The home comes from the
runtime OS identity, with canonical directory/UID and employee/account checks,
never from request input or a saved arbitrary path. Device-native chats are
read-only in Aglit and retain their original native IDs and files. Multiple
native threads in one home keep their native IDs.
The response declares `historySource: codex`; older metadata-only endpoints cannot
silently substitute Aglit history. The shared account inventory aggregates employees,
and the default participant filter includes native chats without Aglit authorship.

Opening a native row revalidates its original employee, device and home, then reads
native items. Existing tool/audit metadata keeps its original owner. Native item
cursors load older history; metadata reads and resume-binding discovery exclude
turns. A retained process is reused only for the same native thread. A durable
delivery alias remains bound to one native thread. Other forks sharing that home
are readable, without inheriting its tool audits, live events, approvals or outbox;
the UI marks them read-only and the backend rejects their mutations and streams.
A previously unbound home with exactly one native thread can bind unambiguously;
listing never chooses the latest of multiple forks.
Cold history readers are bounded and closed after each operation. A native
“thread not loaded” response is ambiguous and must not be relabeled as a confirmed
404 or used to purge a restored chat. Original history
is preserved; no provider transcript is replayed as a model turn.


New pending input receives a durable transport identity when it is queued, even before
the provider registers native delivery. That identity survives a fresh mailbox reader;
native acknowledgement still requires the exact identity and full original content.
Caller-supplied retry keys retain their explicit retry semantics. Generated transport
identities preserve the existing content/source/display deduplication for keyless callers.
This does not migrate historical keyless records or infer whether uncertain historical
input was submitted or delivered; the conservative recovery checks remain in force.

The app-server transport resumes the same native thread with `excludeTurns: true`.
Native model context compression does not remove the persisted audit transcript;
hydrating that transcript on every resume can exceed an ordinary control-RPC deadline.
Initialization and native resume have a finite 120-second deadline; other control
requests retain their 30-second deadline.

When the durable user outbox is nonempty, resume reconciles complete native user
items through `thread/items/list` in descending pages of 100. Exact client identity
and full content must match before acknowledgement. Scanning stops when all pending
messages are confirmed or the history ends. Repeated/malformed cursors, invalid pages,
or exhaustion of the 100-page/120-second scan budget fail closed and retain uncertain
input instead of replaying it. An empty outbox requires no history scan.

```mermaid
sequenceDiagram
    participant Aglit
    participant Native as Codex app-server
    participant Outbox as Durable user outbox
    Aglit->>Native: thread/resume(threadId, excludeTurns=true)
    Native-->>Aglit: Same thread metadata
    alt Pending user messages
        loop Bounded history pages until confirmed or end
            Aglit->>Native: thread/items/list(limit=100, cursor)
            Native-->>Aglit: Full items and next cursor
            Aglit->>Outbox: Acknowledge exact persisted identity and content
        end
    end
    Aglit->>Native: Start next turn; deliver remaining proven-absent input
```

A local `thread/resume` timeout is not an upstream quota error. Account rotation
remains in the authenticated model gateway for actual account failures; resetting
the native thread or changing accounts cannot repair local history hydration.

## Required model proxy

Every generated Codex session config selects `model_provider = "aglit"`, including native
resumes. Configuration generation fails before provider launch when neither an Aglit public
access token nor the local signed-proxy credential is available. There is no provider-selection
opt-out or personal Codex authentication fallback. Session preparation removes session-local
`auth.json` files and never links personal authentication from another Codex home.

Launch argument sanitization rejects conflicting `model_provider` settings, provider table
overrides, and profile/local-provider selection before launch. Endpoint and authentication
routing come only from the generated Aglit config; ordinary model, reasoning, and feature
overrides remain available. Errors never echo override values, which may contain credentials.

Validation requires a real turn in the original session using the proxy; a healthy standalone
proxy probe or a committed source change does not prove that a managed runtime adopted it.

Grok sessions use the same public proxy. A lock of `providerRouter: "aglit"` and
`providerTransport: "public-model-proxy"` is not proof: the live Grok CLI must have
`models_base_url` in the session `.grok-home/config.toml`,
`AGLIT_PUBLIC_API_ACCESS_TOKEN` in process env, `HOME` isolated to that session
grok-home, and sockets to the proxy rather than grok.com. Missing token is a routing
failure, not a grok.com login. Mike's Grok OAuth homes are the proxy's xAI credentials,
not the employee session home. See [Model proxy inference routing](./model-proxy-inference-routing.md).

## Reasoning inheritance

`providerSettings.reasoningEffort` records effective presentation state. The optional session
`reasoningEffortOverride` records a deliberate user or task choice; setting reasoning to null
through session settings clears that choice and restores agent inheritance. Invocation resolution
uses explicit request/task reasoning, then the explicit session override, then the current agent
default. Chat tools never forward an inherited effective value as an explicit request override.

Unmarked managed-workspace sessions adopt the current code defaults (managers medium, ICs low)
on their next invocation, including sessions whose old snapshot recorded low for a manager.
Unmarked custom sessions retain their legacy snapshot because its original intent is unknown.
An explicit reset or new override removes that ambiguity. Models, native thread identities, and
provider routing do not change as part of this migration.

```mermaid
flowchart LR
    Request[Explicit request or task complexity] --> Resolve[Resolve reasoning]
    Override[Explicit session override] --> Resolve
    Agent[Current code agent default] --> Resolve
    Resolve --> Effective[Effective presentation state and provider invocation]
```

## Native file execution with Aglit previews

Codex uses its native `apply_patch` tool when the session has writable `p1_file` access. Set
`AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS=0` as an emergency kill switch. The edit executes inside Codex
rather than round-tripping through an MCP file call. Completed Codex `file_change` events are mirrored
asynchronously through the existing Aglit file-view path so desktop, web, and mobile receive the
same session file-activity preview. The mirror is presentation/audit work after the native edit; it
is not fed back into the model as another tool decision. Mirrored tool executions retain the
canonical agent-scoped session path so the persisted preview is read by the same production chat
timeline as the provider invocation. Completed file-view previews remain attached to the collapsed
final assistant card, while ordinary completed tool pills keep their existing hidden-on-final
behavior.

```mermaid
sequenceDiagram
    participant Codex
    participant Workspace
    participant Adapter as Codex adapter
    participant Preview as Aglit file activity
    Codex->>Workspace: native apply_patch
    Codex-->>Adapter: completed file_change(path, kind)
    Adapter->>Preview: asynchronous mirrored file view
    Preview-->>Adapter: persisted file frame / preview
```

## Guarded native repository search

Sessions with authorized `p1_file` search access expose Codex's native command tool through a
deny-by-default `PreToolUse` boundary. The boundary accepts only one direct `rg` invocation, rejects
shell composition and non-allowlisted flags (including `--pre`), requires concrete search roots to
resolve inside the authorized workspace, and rewrites approved calls to the trusted absolute
`rg` binary. Codex stays in its read-only or workspace-write sandbox with network disabled; native
search never enables the approvals-and-sandbox bypass. Set
`AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS=0` as an emergency kill switch.

Background task sessions with `autoApproveTools` keep that sandbox and set the generated Aglit MCP
server's `default_tools_approval_mode` to `approve`. Codex otherwise rejects MCP tools carrying
write/destructive annotations under global `approval_policy = "never"` as a cancelled call before
the request reaches Aglit's server. Aglit's session-scoped approval middleware remains the source of
truth; this server setting only prevents a second provider-owned approval boundary from cancelling
calls that Aglit has already authorized.

The authorized search workspace is propagated separately from the provider process cwd. Explicit
session project paths are preferred. When `p1_file` search is authorized without an explicit
project, the user's home directory is the conservative native-search root; packaged
application-generation directories are never accepted as workspaces. The adapter realpaths the selected directory before
generating the hook and removes any stale hook when the root is missing or invalid, so native
command execution fails closed.

Completed `command_execution` search events are parsed into the canonical generated `p1_file`
`search_content` or `search_paths` input and mirrored asynchronously. The mirror supplies backend
presentation metadata and persists the normal Aglit search preview; it does not put another search
decision into the model loop. File-search previews remain attached to the collapsed final assistant
card just like completed file-view previews.

`p1_code` Codex launches use the same contract. Their required explicit `projectPath` becomes the
guard root, the generated session-scoped Codex home contains the same hook, and completed one-shot
JSONL command events are decoded and replayed through the same preview mirror into the caller's
canonical agent/session scope. `p1_code` awaits that mirror before reporting completion and resolves
relative native-search roots against the actual coding command working directory, rather than the
packaged app process directory. The coding subprocess does not gain arbitrary shell access from
this feature.

```mermaid
sequenceDiagram
    participant Codex
    participant Guard as PreToolUse search guard
    participant RG as trusted rg binary
    participant Adapter as Codex adapter
    participant Preview as p1_file search preview
    Codex->>Guard: Bash(command)
    alt direct allowlisted rg inside workspace
        Guard-->>Codex: allow + rewritten trusted command
        Codex->>RG: sandboxed repository search
        RG-->>Codex: search output
        Codex-->>Adapter: completed command_execution
        Adapter->>Preview: asynchronous canonical search mirror
    else any other command or unsafe option
        Guard-->>Codex: deny before side effects
    end
```


## Bounded recovery and explicit release

Provider recovery clears finalization state without resetting the retry budget. A fresh explicit
conversation dispatch resets that budget. Unresolved todos are not grounds to reset it after each
exit. The persisted invocation states `releasing` and `released` park an unfinished, resumable
session: stale discovery and delayed provider-exit recovery retain that owner record and do not
launch another provider. The same guard applies to `invokeSession` recovery, including durable
task scheduler recovery. Explicit new work can replace the parked owner through normal dispatch.

```mermaid
flowchart TD
    Exit[Provider exits] --> Release{Owner explicitly released?}
    Release -->|yes| Park[Keep resumable owner; await explicit work]
    Release -->|no| Budget{Recovery attempts remain?}
    Budget -->|yes| Resume[Consume attempt; clear handoff state; resume same native thread]
    Budget -->|no| Open[Keep unfinished work open; stop immediate retries]
    User[Explicit new work] --> Fresh[Reset recovery budget; normal provider dispatch]
```

### Local incident evidence, 2026-09-07 UTC

The read-only admission audit observed scheduler PID 99653 reporting five resident provider
sessions, zero launch reservations, and a limit of five at 22:44. `p1_task get_active_count`
reported three because it counted only durable rows in `starting` or `running`. The resident
owners additionally included AGLE-2165 and AGLE-2171, whose normal native turn completions were
followed by repeated automatic restarts. These were neither process crashes nor proof-verifier
runs. AGLE-2153 was subsequently recovered at 22:45:24 as provider PID 42806.

Evidence lives under the production userData agent/session folders and
`~/.aglit-ai/runtime/active-provider-invocations`, with scheduler snapshots in
`logs/task-scheduler-debug.jsonl`:

| Task | Session | Native thread | Last meaningful tool evidence at audit |
| --- | --- | --- | --- |
| AGLE-2165 | `task-f32261f0-dc9b-454f-af92-933605dfbd85-64227d2d-09b0-4483-a6f3-d6404500ca25` | `01a07cd3-4cf2-7751-8940-4f7de7958510` | 17:02:35 successful `release_provider`; 17:04:13 file search |
| AGLE-2171 | `task-474608bb-8f76-4380-ab38-4dafd8a9f535-aa145c4d-c887-4a41-a5a2-2a1e2384956d` | `01a07d90-4edc-7c51-a31c-24709dc98ffb` | 22:39:29 browser proof; 22:44:24 parent conversation result read |

AGLE-2165 completed a normal native turn at 22:50:01.633 and restarted at 22:50:04.401,
repeating that `p1_system` was unavailable and it could not read the mailbox. Its existing
validation blockers were the hosted Task not found page and an iPhone network error
`NSURLErrorDomain -1005`. AGLE-2171 exited normally at 22:49:48.856 and restarted at
22:49:52.660, repeating that the product route was unavailable and all five todos remained open.
Neither loop supplied new implementation or validation proof. The retry branch incremented its
counter and then cleared it through `clearFinalizedFlag` whenever unresolved todos existed;
separating state clearing from budget reset removes that immediate unbounded retry path.

These observations establish the lifecycle defect, not completion of either feature. The local
source changes have not been deployed or validated through the actual product path in this audit.
## Codex speed preference

As of 2026-09-30, Codex launches request fast mode (`service_tier = "fast"`,
`features.fast_mode = true`) across account routes while retaining configured models
and reasoning. The shared proxy permits fast/priority requests by default and its
CLI fallback requests fast; an explicit
`MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER=1` remains an emergency disable.
The deployment setup writes `0` by default, unless that flag is explicitly supplied.

Fast eligibility and actual response tier remain upstream account/model dependent;
this preference does not grant eligibility or guarantee latency. Non-Codex providers
keep their existing routing and settings. The signed proxy preserves the request tier
and never changes authentication or account pools.

Activation requires a separately authorized desktop runtime release and proxy release
with the disabling flag unset or `0`. Existing native processes retain startup settings
until their next safe invocation/resume; no session or thread reset is required.
The proxy reads its policy at startup, so a loaded `1` needs an authorized drained
replacement. Source edits alone do not change in-flight turns or production traffic.
See [OpenAI Codex speed documentation](https://developers.openai.com/codex/speed/).
