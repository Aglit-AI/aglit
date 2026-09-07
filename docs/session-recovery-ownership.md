# Session recovery and execution ownership

A session identifier scopes data. It does not identify a message consumer, prove authorization, or establish ownership of a running provider. Inspection must not advance a conversation.

## Changes implemented

- Codex native memories are opt-in for Aglit sessions. Native thread history, checkpoints, Aglit task/todo records, and proof assets remain intact. The adapter no longer enables a second per-session memory consolidation pipeline by default. Explicit `features.memories=true` remains supported. This does not shrink old conversation history or establish a latency improvement by itself.
- Automatic pending-message injection in the generic tool executor is restricted to provider MCP calls (`mcp_stdio`, with the existing `mcp-stdio` spelling supported). SDK observation, UI hydration, and native-tool mirrors do not drain the conversation mailbox. Hidden and user-initiated UI calls are also excluded. Existing source metadata selects the delivery channel; it is not an authorization credential or verified run lease.
- `queue_message` preserves the distinction between omitted `resume_inactive_session` and explicit `false`. Omission retains automatic continuation of an existing inactive session; false only queues, and true requests resumption. Manually stopped and already running sessions retain their existing protections.

```mermaid
sequenceDiagram
    participant Caller as UI / SDK
    participant Queue as Existing durable mailbox
    participant Observer as SDK observation
    participant Provider as Provider MCP call
    participant Tool as Tool executor
    Caller->>Queue: Queue message (resume=false)
    Observer->>Tool: Inspect session data
    Tool-->>Observer: Tool result; mailbox unchanged
    Caller->>Provider: Explicitly resume existing session
    Provider->>Tool: Next tool call
    Tool->>Queue: Consume pending input
    Queue-->>Tool: User follow-up
    Tool-->>Provider: Deliver correction before stale tool runs
```

The consolidated authentication/authorization middleware remains the security boundary. Neither transport source nor session/run identifiers confer access. No new HTTP route or first-party tool parameter was added.

## Evidence and remaining limits

On September 7 UTC, the existing local Agle session `51459fe3-9c49-4697-a7cc-3e4198451c8e` resumed the same native thread with `historyReplay=false` and `memories=false`, recalled CLI version 0.153.4 and 17 × 23 = 391, and did not run memory inventory searches in the observed continuation. A queue-only request stayed persisted across a same-session SDK task read, and the SDK result was not replaced by the queued message. Explicit continuation was then requested with the same message identity. Runtime evidence is retained in `~/.aglit-ai/maintenance/astra-upgrade-20260906/` and `/tmp/astra-observer-*.json`.

The adapter test file passed 67 tests. The inactive-resume policy passed four tests. The tool-provider file passed 21 tests, including the new observer and existing provider-delivery checks; two unrelated expectations failed (semantic embedding warmup and exact oversized-result presentation metadata). These supporting checks are not substitutes for live product validation.

## Next consolidation, not implemented here

1. **One run owner.** Extend the existing durable task-run lease to cover ordinary task chats as well. Resume uses the recorded run/session/provider identity; it must not infer completeness from process presence, a task status field, or a successful tool call.
2. **One message-delivery boundary.** Move mailbox consumption behind the active invocation owner. Use claim/acknowledgment semantics so a process exit between claiming a message and delivering it does not lose input. The transport-source check above prevents accidental observation from consuming input, but does not establish lease ownership. Remove consumption scattered across generic tools, waits, and completion once all callers use that boundary.
3. **One completion transition.** Verify acceptance/proof, persist the terminal run state and task projection together, then publish notifications through the existing event mechanism. A duplicate response should return the recorded result, rather than leave a succeeded run and an active task to be repaired by another model turn.
4. **One recovery checkpoint.** Resume the native thread when valid. Only reconstruct context for a genuinely invalid/missing native thread, using bounded task intent, outstanding work, current owned resources, and proof references. Retrieve older evidence on demand.
5. **One runtime scope.** The current mailbox defaults to an OS-home directory keyed by session ID, while dev and managed runtime storage are distinct. Align mailbox scope with the canonical runtime/user-data scope while preserving cross-generation sharing for the same runtime; do not key it by transient generation or port.
6. **One event stream for progress.** Normalize native nested tool events and direct MCP events into the existing timeline. Quiet CLI stdout is not evidence of an idle provider. Retain exact execution IDs and report concrete waits rather than launching recovery from a generic inactivity timer.

Each consolidation should remove an old state owner or fallback after its replacement passes a real regression: observe while input is queued; replace a generation during a tool; retry the same completion; resume a native nested-tool turn. Avoid adding another recovery manager, shadow transcript, polling loop, or environment-specific product path.

## Native user handoffs (September 7)

Clarification now persists its visible question, input-needed record, and linked task state,
then returns the tool result immediately. It no longer polls a synthetic approval for the next
user reply. Both headless providers can persist that tool result and exit naturally; the next
user message resumes their recorded native thread through the existing shared chat mailbox.
Native tool approvals retain their outstanding MCP call and provider process.

A successful response or clarification does not drain input that arrives after publication.
Pre-execution input still prevents a stale handoff; late input stays queued for the next turn.
The shared provider event handler records successful clarification as an intentional handoff,
so normal waiting for user input is not mistaken for a recovery failure.

```mermaid
sequenceDiagram
    participant User
    participant Mailbox
    participant Harness
    participant Native as Codex / Grok native process
    Native->>Harness: request_clarification
    Harness->>User: Persist and publish question
    Harness-->>Native: Question delivered; end turn
    Native->>Native: Persist native tool result and exit
    User->>Mailbox: Reply in same session
    Mailbox->>Harness: Existing shared continuation path
    Harness->>Native: Resume recorded native thread
    Native->>Harness: Tool requiring approval
    Harness->>User: Native tool approval
    Note over Harness,Native: Keep MCP call and process alive
    User->>Harness: Approve or reject
    Harness-->>Native: Resolve the same tool call
```

Validation remains open. Ten clarification checks, eleven mailbox checks, fifty-two
provider-handler checks, and the native approval test passed. The approval test required its
storage mock to supply the canonical user-data path; it then preserved the outstanding MCP
call until approval. Two targeted terminal-hint checks also passed after removing post-handoff
progress/resource hints.

Live Codex clarified and exited at 07:00:11 UTC, then the shared mailbox resumed the same native
thread (`01a07a26-215c-7362-a55a-48a85677cc46`) with the operator reply. A local product screenshot
shows the question, reply, and persisted completed todo. The final response was delivered, but
no final exit marker was captured, so this is not a complete process-lifecycle gate.

Grok started native thread `01a07ab4-052d-7f51-a38e-7fa686d072cf` but failed before its first tool
with repeated HTTP 500 responses: `internal: Failed to parse internal headers.` Six retries
were observed against a native maximum of fifteen. The attempt was stopped and its PID was
confirmed absent. This blocks Grok lifecycle proof and deployment.

Additional observed overhead: a todo persisted completion at 07:02:46 while its post-completion
proof review held the tool open until the 45-second recovery timeout reported an error. The
provider needed extra status calls to discover the already-completed todo. Browser capture also
completed and persisted its screenshot despite the SDK caller losing its response. These are
recorded findings, not fixed by the handoff change. OS swap use was approximately 1.85 GB during
the check; that supports low concurrency but does not identify the cause of each timeout.

Current backlog state is recorded in
`~/.aglit-ai/maintenance/lifecycle-pause-20260907/lifecycle-validation.json`, not inferred from
process counts. AGLE-2146 completed its six todos with image/video evidence, but capture recovery
and an unrelated rollout-induced provider restart failed the clean-concurrency gate. AGLE-2154
was subsequently resumed alone to address the outstanding verifier correction. After repairing
its local proxy blocker, it yielded for its exact AGLE-2152 dependency; AGLE-2152 is now running
alone and AGLE-2154 remains open/paused for the final continuation audit. Continue one at a time; two are allowed only after a
whole task completes with accepted real proof and no stalls or recovery failures. No lifecycle
rollout has been performed by this maintenance work.

A direct, authenticated read of xAI's model catalog using the existing local Grok account
returned HTTP 403, `personal-team-blocked:spending-limit` (credits/subscription unavailable).
This is a separate diagnostic from the public proxy's HTTP 500; it does not prove that the
proxy uses that local account. Provider access and the proxy error remain unresolved.


## Audit-driven terminal and todo simplification

AGLE-2154 exposed misleading terminal output during its September 7 continuation. The
`pendingCommandEcho` workaround suppressed chunks equal to the first command byte and trailing
matching bytes until a whole command echo appeared. PTY reads can split anywhere, and wrapped
echoes may never match the whole command. The filter therefore deleted legitimate output.
It has been removed: raw subscribers receive native bytes without command-echo guessing.
The focused regression feeds fragmented echoes and standalone matching output bytes through
the actual service callback. This preserves audit evidence; it does not establish that all
terminal snapshot/ANSI normalization problems are fixed.

The generic executor also no longer counts four tool calls and then forces `p1_todo view`.
That loop produced repeated reads of unchanged pending todos during the same investigation.
Completion-adjacent hints, proof verification, completion summaries, and durable task-progress
checks remain. Thirteen focused checks cover the removed polling and retained handoff/hint
behavior. These local changes have not been deployed.

A direct chat continuation may encounter its run already claimed by the scheduler.
Reuse that exact run identity only when the same runtime owns an unexpired lease and no
provider PID is attached. Reject conflicting ownership; provider attachment remains the
atomic duplicate guard.


## Persisted todo status after review

A verifier error is a review result, not evidence that a todo was reopened. After a
non-passing verdict, the todo tool reads the saved item and returns its actual status.
The response distinguishes an unavailable review from a persisted pending item. This
prevents an agent from announcing that completed work is pending solely because the
review runtime failed. The task's independent acceptance gates remain required.

Observed on AGLE-2152: the verifier reported unavailable tool runtime while the saved
review todo was completed. Its screenshot shows five passing helper tests; the three
real-account/final-proof todos remain pending. Three focused status regressions pass.
Live rejected/pending and accepted/completed results are recorded below; the unavailable
verifier branch has supporting regression coverage only.


Reviewer follow-ups must not bootstrap a new Codex/Grok native worker merely because
a tool-only SDK session has timeline records. When there is no native thread identifier,
retain the visible feedback in its durable mailbox for the external caller. Existing native
threads still resume automatically. This prevents completion feedback from creating a
second owner that reuses the caller's terminal and repeats its tests.

Local runtime validation exercised a real rejected proof (saved and returned pending),
followed by corrected named-test screenshot acceptance (saved and returned completed).
Proof: /session-assets/sessions/09dc662b-8ddb-4a2f-bb94-8f62e34e74f0/proofs/terminal-snapshot-a26da8d1-e2e2-41c2-9157-88812bd914f4.png.
The unavailable-verifier branch and native-owner guard have focused regression coverage;
the new no-native-thread guard still needs a live SDK-session check before rollout.


## Deferred result delivery

Completed tools retain their original timeout and proof records, but recovery hints must stop
re-advertising a final result after the agent has read it. A successful final
`p1_system view_tool_result` records `deferredResultViewedAt` on that tool-use record.
The hint reader suppresses acknowledged completed/failed results; pending reads never
acknowledge completion and keep their wait hint. The original response and proof remain
unchanged and directly readable.

AGLE-2153 exposed this by reading five hours-old completed results during recovery.
Four focused checks pass. A real local view of execution eb3a7d16-a8f9-4423-8844-90e5de5355ac
recorded delivery at 2026-09-07T09:23:13.860Z without changing its original response.

## Current serial audit

AGLE-2135's original Windows dispatch records and chronological proof images were
independently inspected. Its run succeeded and provider exited; the task projection still
said active and was reconciled through the task tool. The observed 681–887 ms differences
span uncalibrated viewer/host clocks and do not measure native helper execution time.
This recovery means the two-task concurrency gate is still unmet.

AGLE-2153 is paused and incomplete after its bounded follow-up audit. Its original
25-second video remains evidence of visible chat behavior, but recursive capture and
competing build work prevent attributing resource usage to ten chats alone. The follow-up
recording did not pass the synchronized interaction gate. Its exact provider tree and
owned viewer tab were cleaned up; persisted runtime state is paused with no provider PID.
AGLE-1962 is now the sole resumed backlog task, validating physical Android/iPhone Metro
and mobile lifecycle. AGLE-2152 and AGLE-2154 remain incomplete and paused.

## Automatic recovery uses the native session queue

Legacy automatic resume sent a fresh HTTP chat stream and could launch another native
writer alongside the durable task owner. Recovery now submits `p1_chat queue_message`
through the existing tools service with inactive-session resume enabled. The shared queue
owns delivery and provider continuation instead of a separate raw HTTP resume path.
Errors from the queue remain failures. Two focused regression tests pass; live
approval/recovery and provider ownership gates remain open before rollout.
