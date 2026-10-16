# Completion markers and active provider snapshots

An audited reply completes a turn and persists `terminalReason: completed` with
`terminalAt`. An accepted follow-up starts another provider invocation in the same
session. Already-persisted follow-ups may suppress duplicate user-message logging
and retain that earlier terminal marker.

When projecting resident or previous-generation provider ownership into active
session snapshots, a numeric completion timestamp strictly before the invocation's
`startTime` belongs to an earlier turn. It must not project the newer invocation as
ended: the shared SSE manager removes ended snapshots before the lifecycle store
can inspect provider liveness.

Completion at or after invocation start remains terminal, even while its provider
exits. Missing or nonnumeric timestamps retain the existing terminal interpretation.
Explicit stopped/cancelled state and legacy user-stop state remain session-wide
barriers. This projection is read-only: it neither clears a stop nor resumes a task,
changes ownership, or edits session configuration. Reads without invocation scope
retain the persisted terminal reason, including recovery guards.

For diagnosis, compare the exact active invocation's start time with terminal time;
a PID alone does not prove current-turn execution. Keep chat lifecycle evidence
separate from desktop/WebRTC connection and input-attachment failures.

Validate the exact loaded runtime with active-invocation timestamps and original audited reply records. Source review and compilation do not establish live adoption.
