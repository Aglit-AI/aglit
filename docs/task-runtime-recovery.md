# Task execution and resource recovery
> Readable guide: [Tasks](../.aglit/wiki/product/tasks.md). This file remains the working note.


## Resize existing World artist groups

The team group is `world-building-artists`. Each employee has a separate `buildings` group keyed by employee ID. These commands require a CLI, enrolled computer and team API that support group resizing. Use the intended environment and team. An accepted team administrator can resize one group at a time.

### Inspect before editing

```sh
aglit tasks groups --json
aglit tasks groups --team-concurrency-id world-building-artists --json
aglit tasks groups --employee "$EMPLOYEE_ID" --employee-concurrency-id buildings --json
aglit tasks list --employee "$EMPLOYEE_ID" --team-concurrency-id world-building-artists --employee-concurrency-id buildings --json
aglit tasks get "$TASK_ID" --employee "$EMPLOYEE_ID" --capacity --json
```

Use the exact employee ID from the group inventory and an execution task from that employee. Follow `next_cursor` with `--cursor` on inventory and task lists. Verify the existing team and employee rows and record the current limits before editing. A misspelled ID in a write can create a different group. Stop if the expected row is missing. If a list is partial, inspect `unavailable_owners`. Older owners can reject group filters. Treat their counts as unknown until compatible, and never infer that their work is absent or dispatch replacements.

### Example change from 20 team slots and 4 per employee to 120 total

For ten eligible employees with enough assigned work, 12 each allows 120 in total. At four each, the same ten employees can use at most 40. Choose per-employee limits according to actual capacity. Both groups must have space for a task that belongs to both. Other work using the same groups also consumes slots.

Only when authorized to change limits, run the first command once for **each** participating employee, using that employee's verified ID. Keep the old team ceiling in place until those edits are complete. Then run the second command once for the team.

```sh
aglit tasks groups --employee "$EMPLOYEE_ID" --employee-concurrency-id buildings --employee-max-concurrency 12
aglit tasks groups --team-concurrency-id world-building-artists --team-max-concurrency 120
```

Repeat the inspection commands after editing. The same controls are under **Tasks → Concurrency**. Select an existing scope and ID, check the owner, enter the new limit and choose **Set limit**. Use **Inspect tasks** for wait reasons and load remaining pages for counts. To restore earlier settings, lower the team ceiling first and restore each recorded employee limit. `unlimited` or **Clear limit** explicitly removes a cap while retaining membership. No task creation, assignment edits or manual resumes are needed for a resize.

### Scheduler behavior

Resizing preserves current holders. Lowering below occupancy blocks new admissions until enough slots return. The elected scheduler checks durable waits before scanning due tasks. Capacity waits prevent idle backoff when present in the scheduler snapshot. A denied availability check can be cached for three seconds. Each computer currently considers at most one waiter per group combination per pass, so the fleet can ramp up over several passes. The final claim checks both scopes atomically. Explicit pauses, approval holds, busy providers and other restrictions still apply. An idle resident awaiting the next user message can resume if it has no hold. A stale timer alone is insufficient evidence that it is safe to launch another run.

## Runtime recovery notes

Agent task plans end with an explicit cleanup todo. Reuse owned idle terminals and close unused resources after verification. Preserve user work, shared services, and deliverable servers. File operations create security/path context without allocating a PTY. Every minute the terminal service releases only unrestricted shells idle for 30 minutes with no pending operations, viewers, alternate screen, or child processes; process inspection failures preserve the shell.

Session configuration persists the source device and retains it across stale configuration writes. History responses identify the serving device. Global recent-chat navigation uses that source scope; proof URLs retain explicit device/workspace parameters, and media cache keys include both. Missing static assets return 404 instead of perpetually returning 202. Exact legacy assets migrate only within their verified local session owner.

Same-manager peer coordination uses signed employee task authorization. Caller identity, assigned source and destination devices, workspace, and canonical receipt remain required. Never repair wrong-device execution by disabling these checks. Continue the existing task on its assigned employee device with a bounded handoff, preserving both histories when session IDs collide.

An explicit scheduler pause survives deployment. During operator-authorized recovery, clear AGLIT_DISABLE_TASK_SCHEDULER and AGLIT_DISABLE_TASK_RESUMPTION in the managed launch configuration before promoting the repaired runtime. Do not change individual paused/cancelled tasks merely to restart scheduling.

## Waiting chat presentation

Task admission can lag a continuing provider within the same run. The chat polls authorized
get_run activity for its persisted run/session binding. Live provider ownership hides a stale
waiting banner. Assistant messages or tool activity prove that a single run already started, so
a later wait says “Task waiting to continue.” A queued user message alone is not execution proof.
Unavailable or mismatched activity never suppresses admission for a different chat. The admission
query cache includes the device, task, session, and workspace.

```mermaid
sequenceDiagram
    participant C as Task chat
    participant T as Authorized task tool
    participant P as Existing provider session
    C->>T: Read task runs and exact bound run activity
    T->>P: Observe provider ownership and bounded session history
    T-->>C: Durable wait plus live activity for the same session
    alt Provider owns this session
        C->>C: Hide stale admission banner
    else Existing assistant or tool activity
        C->>C: Show task waiting to continue
    else No execution evidence
        C->>C: Show waiting to start
    end
```

First-start copy uses “Waiting to start” and “The employee will start this task when ready.”
Capacity and device waits use “Waiting for employee availability” and “Waiting for the device.”
The UI does not restart or requeue an already active provider to reconcile this display.
