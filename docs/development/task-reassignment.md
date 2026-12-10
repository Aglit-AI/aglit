# Employee task reassignment
> Readable guide: [Tasks](../../.aglit/wiki/product/tasks.md). This file remains the working note.


`p1_employee` exposes `reassign_task` for an employee whose current computer lacks a required device or sufficient resources. Discover a destination with `list`, `list_devices` and `computer_load` first, including its standing reservations. The destination must be an enrolled computer in the same authenticated account and environment.

```json
{
  "action": "reassign_task",
  "employee_id": "destination-employee-id",
  "task_id": "original-task-id",
  "reason": "The required physical phone is attached to this destination; finish the existing phone acceptance checks.",
  "request_id": "c6499420-a13a-4eb2-a023-553894245c30"
}
```

The action moves an existing local task. It does not create a second independently runnable task. Preserve the returned request ID when inspecting or recovering an uncertain outcome. A tool response marked `pending` records a durable handoff intent, not a completed transfer or a completed task.

## Ownership cutover

```mermaid
sequenceDiagram
    participant Source as Original employee
    participant Journal as Durable transfer journal
    participant Destination as Receiving employee
    Source->>Destination: Preflight through enrolled encrypted channel
    Destination-->>Source: Identity and resource readiness
    Source->>Journal: Persist source execution fence
    Source->>Source: Pause/release original provider
    Source->>Destination: Stage immutable task, todos and full native history
    Destination->>Destination: Verify independent native fork; keep task paused
    Destination-->>Source: Staged receipt
    Source->>Journal: Commit destination routing
    Source->>Destination: Activate exact preallocated run
    Destination-->>Source: Idempotent activation receipt
    Source->>Journal: Mark transfer complete; retire temporary snapshot
```

The source and staged destination are both fenced before cutover. The destination's canonical scheduler owns provider admission and queues work when its provider pool is full. Source task IDs and ticket labels remain stable; the destination receives a separate chat and native Codex thread. Source task and chat reads expose a persisted destination, and web/mobile link resolution authorizes each destination independently. Historical source run IDs continue to refer to their original audit records. The existing dock window keeps its layout identity across handoffs.

The destination chat renders messages and tool activity written to its own session. The imported native rollout supplies model context. Chat scrollback follows the saved handoff chain in reverse, authenticating each original device independently and reading the exact historical session with its completed handoff receipt. Each session has its own cursor. If an older device can't answer, the timeline offers a retry and can continue to an earlier session when another link exists, leaving a visible gap at the handoff.

A self-reassignment returns its native tool response before the original provider releases its writer. The existing scheduler recovers the durable intent after the writer exits. It also resumes interrupted transfers; there is no additional daemon or automatic replay of an uncertain provider turn. Accepted deferred release is delivered to the exact native conversation matching the persisted session, employee and child PID. It waits for the current tool response and turn boundary, then closes the original process before consulting an active goal or retaining a resident writer. The transfer still waits for observed child exit before exporting history; a release request alone is not proof of exit.

## State that moves

The snapshot contains the employee chat task definition, its original ticket and ancestry reference, the todo list including original acceptance, and the entire selected native Codex rollout. Native response/event history after the session metadata line remains byte-for-byte intact. The destination fork has a new native thread ID and a locally admitted device/account/home binding. Source history is preserved.

Credentials, provider configuration, SQLite indexes, native process leases, OS input reservations and approval grants stay with their original owners. Existing source proof references retain their source identity. Reassignment does not claim that a receiving computer has the source's credentials, working files or connected hardware; select a destination with the required resources.

Paused tasks stay paused; draft tasks stay drafts. Active tasks activate through the existing destination scheduler. Pending tool approvals must be resolved on their original computer before transfer.

## Recovery and limits

A scheduler recovery pass reissues deferred release against the same durable pending intent. This also releases an active-goal conversation already parked between turns, without requiring another goal continuation. Resolve pending approvals on the original computer first. Inspect or recover the existing request ID; do not create another transfer to clear a waiting message. Before cutover, the supported source resume operation abandons the staged handoff as described below. After cutover, operations follow the saved destination and must never restart the source.

The original private profile stores a small outgoing journal and a temporary immutable compressed snapshot. The destination stores a staged/activated receipt. Once cutover commits, failures never restore source execution: the destination may already own it. A lost staging response retries the identical saved bytes; a lost activation response resolves the exact preallocated run instead of launching another. Temporary transfer payloads retire after confirmed activation.

The current action handles unfinished employee chat tasks with persisted Codex history. Other providers and chats without a native Codex binding are rejected before ownership changes. It rejects Projects, system tasks, active controller/child execution graphs, unresolved dependencies, and chats shared by another unfinished task before touching source execution. A return to a previous device reuses its historical task record only when the incoming chain connects to its exact completed outgoing handoff. The receiver stages the new session before cutover. During activation it archives the old forwarding receipt, binds the task to the new session, and clears the old forwarding pointer. The old session still routes through its historical receipt and remains closed to new execution. Unrelated task-ID collisions and whole controller graph moves are rejected.

Native history is bounded at 64 MiB; the compressed transfer is bounded at 16 MiB. Preflight checks the source rollout path, file type and size before fencing the task, then export rechecks them after the writer releases. Oversized or corrupted snapshots fail without truncating history. An offline or incompatible destination fails preflight before source mutation. A destination failure after source fencing retains the durable intent for recovery with the same request ID.

Before cutover (journal `pending` or `staged`), `p1_task` `resume`, `cancel`, or an `update` that resolves the task abandons the unfinished transfer: the source asks the destination to discard its staged copy (`abandon`), removes its journal and snapshot, and then applies the requested operation locally. The source still owns the task, because the destination activates only after the source commits. If the destination can't confirm the discard, its staged copy stays fenced and can never run. Other task operations return the fence error until then.

After cutover, `p1_task` operations on the source record are forwarded to the destination named in the journal. They don't need a caller chat session, so the SDK and CLI can use them. Each scheduler pass checks at most one completed transfer, and checks each one at most every 10 minutes. When the destination task is completed, its resolution is copied onto the source record and the checks stop. If the destination task no longer exists, an `update` with `status: "completed"` and a `resolution` resolves the source record locally.
