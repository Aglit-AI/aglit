# Sunsetting polling: push and replay (design)

Status: migration in progress. Steps 1, 2 (guidance only) and the attention projection in step 4 are implemented. Full removal and live Staging verification are still open.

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

## Remaining paths

| Consumer | Owner and replacement | What must pass before deleting the fallback |
| --- | --- | --- |
| Task lists | `useTasks` disables the periodic error recheck and subscribes failed scopes as well as live scopes. Desktop watches `tasks`, `managed-task-runtime`, and session to-dos. A failed watch attachment retries once per source with backoff, not once per reader; successful attachment emits a reconcile notice. Native mobile subscribes to its task store before sending the first reconcile frame and resnapshots on reconnect. | Initial load, task progress and status updates, reconnect with and without a missed write, watcher attachment failure and recovery, and device pairing or access changes. Verify separately for live and non-live task query scopes. |
| Task employee directories | `useTaskEmployeeDirectory` has no healthy periodic refresh; `taskLoadRecovery` retries failed transient reads or pairing failures on a 15 s / 60 s cadence. Desktop and Console use `p1_employee list`: `privateEmployeeRoster` combines the actor's local agent, account enrollment, and signed private `listAgents` reads on enrolled peers. Native on-device view resolves only its configured local agent. Account `devices` revisions cover enrollment, not peer agent edits or peer reachability; `stream-devices` observes local agent and peripheral writes, while `remote-devices` observes local pairing/revocation and is not admitted to remote clients. The `tasks` topic covers none of those authorities. | Compose authorized enrollment, peer agent, and recovered-connection signals before removing the fallback. Verify an already-enrolled peer rename, an offline peer becoming reachable without an enrollment change, and pairing/revocation on the original device; do not use stale roster data as an authorization decision. |
| Run launch in Console | `resolveTaskRunLaunchContext` already subscribes to the owning device's task changes before reading `get_run`. The storage revision changes on insert or a change to state, session ID, or finish time in `task_runtime_runs`. A notification or reconnect rechecks the receipt, up to a single deadline; there is no 500 ms loop in source. | Verify a delayed receipt on the current device and a paired device, including a write during the first lookup or a disconnect. Confirm no repeated idle `get_run`, the correct run opens, and a deadline does not relaunch the task. |
| Cross-device run waits | The destination owns the durable run and its ordered `task_runtime_events`; `EmployeeRunTrigger` still sends `get_run` through `waitForTrigger` every five seconds. A replacement must be readable through the existing authorized private-device route. | A completed run wakes the waiter across a disconnect, with no periodic `get_run`, no cross-scope delivery, and no loss of user-message cancellation. |
| Cross-process SQL revision watch | `sqlite-storage-revisions.cjs` uses committed revision rows and a WAL watch. The watch reconciles on setup or recovery, rechecks for the WAL after installing the directory watch, and stops five-second fallback reads once it reattaches. The storage backend restores subscriptions before asking clients to reconcile after a worker restart. In a local probe with two independent processes using the real storage worker, a first `get` in the second process imported a legacy row; the idle subscribed worker received revision 1 before its next request and read the committed row. | Verify WAL replacement and watch failure on supported runtime generations before deleting the outage fallback. The worker still checks revisions after requests; a first-use `get` can commit an import, so request names alone cannot determine whether a check is needed. |
| Tool-result waits | `p1_system wait tool_execution_id` checks both the employee and legacy session paths and wakes on in-process timeline callbacks. `appendSessionTimelineEntry` appends to the chunk, writes `timeline/manifest.json`, then calls the process-local listeners. A terminal result can be written by another process, so the waiter still scans every 15 seconds (or longer when requested). The SQL pending-request index does not establish terminal result coverage. | Establish a cross-process signal after the authoritative write, then reconcile after arming and after a gap. A directory-only watch is insufficient for in-place manifest updates on macOS. Verify terminal success and error on the original session paths across generation changes, with no recurring history scans and preserved cancellation and user-message interruption. |
| Paused-run discovery | The background scheduling pass calls `resumeSatisfiedWaits`, which lists up to 500 `managed-task-runtime` runs before filtering for paused runs with wait conditions. This is separate from truth maintenance and progress scheduling. Subscribe to the run store, reconcile on attach or restart, and address affected waits by run ID and prerequisite rather than rescanning the catalogue. | Verify a wait registered during reconciliation is not lost, provider exit rechecks a wait skipped while its session was resident, and no prerequisite reopens a completed or cancelled task. Preserve scheduler lease ownership. |
| Durable `user_reply` waits | The authoritative reply is in the session timeline, not the run store. Each sweep reads its last-user sequence from the timeline manifest; if it advanced, `userReplied` reads up to 50 recent user entries and excludes internal automation. Wake on the owning session's post-append notification and reconcile from the saved sequence. The current callback is process-local. | Verify replies written by a different runtime generation, an actual reply received while detached, and automation excluded without idle manifest reads. |
| Durable `release_landed` waits | The check reads the device's Pipeline `state.json` and up to 20 recent run records per matching pipeline plus the active run, at most once per minute per wait. Use the Pipeline owner's committed run/step notices, including remote completion and retry admission. Derive a one-shot stall timer from the latest progress timestamp. Coordinate the same owner-side feed with EFTO-347. | Verify a remote completion wakes the wait, a queued retry does not report terminal failure early, and stall/deadline handling survives restart without idle Pipeline file reads. |
| Clock and URL waits | A `time` wait or deadline can use a one-shot timer after recovery; lease expiry remains time-based. An external `url_ok` wait does not have a local writer to subscribe to and retains its probe and two-success confirmation window. | Verify that timers are rearmed after restart and that moving the clock or URL branch off the common sweep does not introduce another recurring run catalogue read. |
| Phone delegation receipts | `watchDelegatedTasks` walks native session receipts every 15 seconds and asks the owning peers for up to eight run snapshots. Tasks and results are owned by the receiving devices; a local task change is not a peer completion signal. | Replace the session scan and `get_run` loop with replayable, authorized terminal notices for each saved origin binding. Verify launch receipts, completion, restart, and no duplicate notices. |
| Phone Codex memory publication | While the app is active, `mobileCodexMemories.watch` attempts publication every 60 seconds. It first reads each admitted peer's generation head, then snapshots the on-device Markdown and compares digests. On the receiver, `codex-memory-snapshot-service.ts` stores generation manifests and files, not SQL rows. | Trigger publication from a completed native memory write and on authorized reconnect or binding change. Preserve generation conflict checks, restore and revocation handling; verify unchanged foreground sessions no longer read peer heads on a timer. |
| Notifications on mixed-version devices | Modern peers push scoped attention projections via active-sessions SSE. `useNotificationActionCount` still runs a legacy inventory reconcile when a peer lacks that capability. | Exercise pending approval, question, to-do and review changes, including while disconnected. Retire the legacy path at a supported version boundary, not because one current peer supports the projection. |
| Notification card screen previews | `ChatScreenStage` rereads the conversation's persisted `liveStreamSnapshots` every five seconds. The scoped chat events SSE route already subscribes before reading the `StreamStateRepository` snapshot. Its in-process notices also include running frames that have not flushed; this is not a durable cross-process feed. The pre-action authorization and activity check is an explicit read, not a poll. | Prefer consuming scoped preview events directly rather than refetching chat history for each frame. Verify creation, replacement and end, including when the owner process changes, with one snapshot after reconnect and no idle `getChat` reads. |
| Deploys history | `DeploysTab` requests the selected device's device-owned Pipeline history every 60 seconds. A browser event from a local Pipeline action is not sufficient proof of owner-side changes from scheduled or remote actions. | Owner-scoped notices for run and step commits, one resnapshot after a gap, and zero idle history requests. Coordinate the shared Pipeline feed with EFTO-347. |
| Account folders, roster and provider catalogs | The account SSE stream now carries `devices`, `folders` and `providers` revisions. `AccountFolderSync` retains compatibility reconciliation until it receives revisions, plus a folder convergence read and provider grant renewal. | Verify that each relevant writer advances a revision and that reconnect restores it. Separate provider lease renewal from catalog reads; retain fresh revocation checks and fail-closed authorization. |

Other timers such as thumbnail capture (`NativeComputerHostPage`, `useEmployeePreviewRefresh`), connection watchdogs and visual clocks do not read SQL product state. The session stream watchdog inspects in-memory activity and reconnects an inactive subscription; it does not query task or chat state on each tick. `StreamStateRepository` batches file writes on demand: a mutation or failed write arms the next flush, and an idle repository has no flush timer. Debounced reads triggered by a committed change are not periodic polling, but broad `tasks_changed` invalidations can still cause read amplification. Measure that separately rather than counting a task-list cutover as a fix for Electron CPU usage.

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
