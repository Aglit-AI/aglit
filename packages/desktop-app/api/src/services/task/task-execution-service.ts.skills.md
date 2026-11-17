---
kind: cuj
target: task-execution-service
---

# Run a task when its previous chat binding is only an empty directory

1. Create or select an active task whose entry point is `p1_chat` `send_message` with
   `create_session_id: "{{workflow.sessionId}}"`.
2. Ensure the task's stored `chatSessionId` has an agent-scoped directory but no
   `session-config.json` and no timeline entries.
3. Run the task through the real `p1_task` `run` action.
4. Verify the returned run uses a fresh session ID rather than the empty directory's ID.
5. Verify the fresh session persists a real user timeline turn and starts a provider invocation.
6. Poll `p1_task` `get_run` and verify the run progresses beyond its initial `running` record.

Passing evidence is the run response, the fresh session's persisted timeline/provider activity,
and the final run state. An initial `started` or `running` response alone is not sufficient.

# Keep manager tracking records out of local scheduling

Reviewed implementation: Eglit AGLI-85 (`et-e482b444203c57f60df78a1806669347be9570f3`,
session `6c0e5298-669c-4d46-8f39-31afd5d3bffa`). Agle integrates and validates it in
`et-ca9aeef0288b97719fcafb26cdb1a6e4af823922`; predecessor ownership remains unchanged.


`delegatedExecution.role === 'manager'` identifies a tracking record, not a local
execution owner. Its priority, active status, empty trigger list, and employee run
projection do not authorize a local provider or wrapper run.

- Automatic time, webhook, email, and agent-availability admission exclude manager
  tracking records through `isTaskSchedulingDisabled`.
- The scheduling tick skips manager records before terminal or paused-run
  reconciliation, leaving employee-owned status projections unchanged.
- Durable provider recovery excludes manager records before session rebinding,
  provider adoption, recovery dispatch, or the waiting-run priority fence. The same
  filter applies before initial, maintenance, and final recovery projections; it
  does not delete or reconcile existing manager or employee rows.
- `startTaskExecution` rejects a manager record before validating or executing its
  local sequence, creating a run, or reserving a provider.
- Explicit `runTaskNow` retains its existing manager dispatch to the canonical
  employee task. Only that employee task owns the executable run and session.

```mermaid
sequenceDiagram
    participant Caller
    participant Manager as Manager tracking record
    participant Employee as Canonical employee task
    participant Scheduler
    Caller->>Manager: Explicit runTaskNow
    Manager->>Employee: Existing employee dispatch
    Employee->>Employee: Execute tools in owned run/session
    Employee-->>Manager: Persisted run projection
    Scheduler->>Manager: Tick or provider recovery candidate
    Manager-->>Scheduler: Excluded from local execution/recovery
```

## Required real-product validation

1. Through the authenticated typed SDK, create one delegated manager task
   using an existing employee and explicitly run it once.
2. Record the manager and employee task IDs, employee run ID, and session ID.
   Verify actual employee tool execution and persisted progress across a scheduler
   tick, not merely a launch response.
3. Inspect the same task in the product and its persisted runs: no second manager
   wrapper, duplicate employee launch, or false failed/paused projection may appear.
4. Verify pre-existing paused tasks remain paused without resuming them, and
   unauthorized scopes remain denied by the existing authorization boundary.
5. Capture later inspected browser proof on dev.aglit.ai in the existing authenticated
   browser, paired with matching persisted run evidence. Code checks
   are supporting evidence only. Browser login is not a backend execution gate;
   missing browser proof leaves final acceptance open. Include an actual persisted
   erroneous manager wrapper when checking that the recovery fence excludes it.

## Integration checkpoint — 2026-09-16

The reviewed patch applies in the canonical Agle checkout. Scoped scheduler syntax
and semantic diagnostics are zero; no unit tests or deployment were performed.
Real acceptance remains open. Authenticated local HTTP SDK capacity reports zero
active providers and three available slots, but the existing root session is denied
employee discovery (`The current agent is not assigned to this employee laptop`).
Agle's authenticated employee discovery lists Mike as manager and no direct reports.
No acceptance worker was launched, no identity or authorization rule was changed,
and paused records were not mutated. The authenticated console.aglit.app Tasks surface
renders; its empty current-week board is not delegation-continuity proof.

Integration session: `32543faf-3f08-427e-9893-c87e598d279b`.
Supporting evidence: typecheck `5a81fc0a-0ffa-4453-aa8d-332c224e59da`,
SDK denial `e10a02cc-d4b2-45eb-a7ec-1920f2edaf6b`, inspected Tasks capture
`a41d60eb-2b73-4cd3-8cad-a8047d7975c6`. Manager creation/explicit run,
persisted identity continuity across a tick, erroneous-wrapper fence exclusion,
and before/after paused-record comparisons still require the authorized manager
runtime path; do not treat this checkpoint as feature acceptance.
