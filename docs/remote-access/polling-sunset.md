# Sunsetting polling: push and replay (design)

Status: design, November 23, 2026. Steps 1, 2 (guidance only) and 4 are implemented; not yet verified on Staging.

## Rule

No component asks "has anything changed?" on a timer. State reaches readers in one of two ways:

1. **Push (fan-out):** the writer's commit notifies every live reader over a connection the reader
   already holds: the device data channel ([device data channel](device-data-channel.md)), the
   per-device SSE streams, or the in-process SQLite change watch.
2. **Replay:** a reader that was not connected resumes from a durable cursor. One SQL read returns
   only what changed after that cursor, with no snapshot rescan.

A reader that reconnects replays from its cursor and then keeps following the push. Snapshots
are only for first load, or for a cursor older than the retained log. Timers remain for things
that really are time-based: deadlines, lease expiry, heartbeats that prove liveness, and UI clocks.

## Building blocks that already exist

| Piece | Where | Gives us |
| --- | --- | --- |
| SQLite change watch | `FileStorageManager.subscribeNamespace` → `sqlite-storage-worker.cjs` `watch` | In-process push on commit, per namespace |
| Durable ordered log | `task_runtime_events` (`sequence INTEGER PRIMARY KEY AUTOINCREMENT`, `run_id`, `type`) | Replay by cursor for run events |
| Task invalidations | `streamTaskChanges` (`/chats/active?tasksOnly=true`) | Push to Console, but metadata-free: the client re-reads the list |
| Attention live updates | active-sessions SSE (`/chats/active`), used by `useNotificationActionCount` while open | Push for pending approvals and resumed chats |
| Multiplexed device connection | `/remote-access/api/channel` (Phase 1 of the data channel) | One socket per tab and API origin |

## Inventory and replacement

Measured on Staging (Milly `api.log` per-minute stats) and in source on November 23, 2026.

| Polling today | Rate / cadence | Replacement | Step |
| --- | --- | --- | --- |
| `p1_system_wait task_id` re-reads the task every 5 s (`wait-for-trigger.ts`) | every waiting agent | `Trigger.subscribe`: SQLite change watch on `tasks` and `managed-task-runtime` and re-check only on commit. **Done.** | 1 |
| Agents calling `p1_task get` in a loop to watch a child or a run | 2,170 calls in 70 min on Agle | Steer agents to `p1_system_wait task_id` (event-driven now). Then drop the `paceAgentTaskPoll` throttle in `task-tool.ts`, which exists only to blunt this loop | 2 |
| `p1_system_wait` on another computer's run (`EmployeeRunTrigger`, `get_run` every 5 s across devices) | per cross-device waiter | The owning device pushes run-terminal events to the waiting device over the private account device channel. Replay comes from `task_runtime_events` by `sequence` after the waiter's cursor | 3 |
| Durable waits (`until: release_landed / user_reply / url_ok / time`) evaluated on a sweep (`task-execution-service.ts`) | sweep | `user_reply` and `release_landed`: wake from the chat and Pipeline commit watches. `time`: a single timer at the deadline. `url_ok`: polling an external URL is inherent and stays, with backoff | 3 |
| Notifications snapshot (`todoAttention=true` scans every task) | each open, plus reconcile every 60 s while open | An `attention` projection table maintained on task, chat and approval commits. Replay: `SELECT … WHERE seq > ?`. Push: the existing active-sessions stream carries the row deltas, and the 60 s reconcile is removed | 4 |
| Task change stream sends a bare `tasks_changed`, then the client refetches the list | each change, per open client | The same stream carries `{seq, taskId, kind}` and the client applies the delta and fetches only that task. Reconnect replays from `seq` | 4 |
| `GET /api/users/me/devices` on every enrollment check (`personalDeviceEnrollmentTeam`, `readEnrolledAccountDevices`, SSH 5 s cache) | ~461/min fleet-wide on Staging | Roster cached on the device and keyed by a roster revision. The Public API pushes a new revision over the existing team enrollment broadcast whenever a device is added, removed, disabled or re-keyed. **Security review required:** revocation must still take effect at push time, and the cache must fail closed when the push channel is down longer than the grant window | 5 |
| `POST enrollment-broadcast` | ~168/min, all erroring | Investigate first: a failing broadcast retried in a loop. It is the push channel the roster cache depends on | 5 |
| `POST folder-sync/exchange`, `GET folder-sync/groups` | ~104/min and ~36/min (`account-folder-sync.ts` reconcile every 30–35 s per device) | Folder-group revision pushed with the same broadcast; reconcile only on a revision change | 5 |
| `provider-accounts/sync`, `account-pool` | ~41/min, ~19/min | Same pattern: revision push, then read on change | 5 |

Not polling, and unchanged: agent and user heartbeats (liveness), lease renewal, SSH and WebSocket
pings, the Console's 5-minute socket rotation for cookies, and media progress timers.

## Replay contract

Every replayable feed follows one shape:

- A table with `seq INTEGER PRIMARY KEY AUTOINCREMENT`, the changed entity's id, a closed `kind`,
  and `created_at`. Rows are written in the same transaction as the state change, so a reader can
  never see the state without its event, or the reverse.
- Index on `(scope, seq)`, where scope is what authorization filters by (employee, team).
- Read: `SELECT seq, entity_id, kind FROM <feed> WHERE scope IN (…) AND seq > :cursor ORDER BY seq LIMIT :n`.
  Payloads stay out of the log. Readers fetch the entity through its normal authorized read, so
  the log adds no new disclosure path.
- Retention: keep a bounded window (for example 7 days or 100k rows). A cursor older than the
  oldest retained `seq` gets `reset`, and the reader takes one snapshot.
- Push frames carry the same `{seq, entityId, kind}`, so a client handles live and replayed events
  with one code path and stores the highest `seq` it applied.

## Order of work

1. Local task waits are event-driven. **Done**: `Trigger.subscribe`, `LocalTaskTrigger`,
   `waitForTrigger`.
2. Agent guidance plus the removal of `paceAgentTaskPoll` once `p1_task get` loops are gone from
   Agle's perf log.
3. Cross-device run events and durable-wait wakeups.
4. The attention projection, removing the notification snapshot scan and the 60 s reconcile.
   **Done** (177e64a2b2, e24f802fd7): `TodoAttentionProjection` recomputes only after a task, todo,
   session or approval change, and `todoAttention=true&follow=true` pushes the scoped inventory. The
   task delta stream (`{seq, taskId, kind}`) is still to do.
5. Roster, folder and provider revisions pushed over the enrollment broadcast. Needs Allen's
   security decision before implementation, and the failing broadcast fixed first.

Each step is measured on Staging before the next one starts: requests per minute on Milly by
route, `p1_task.get` count on Agle, and notification open-to-render time.
