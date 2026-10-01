# Canonical task Projects

Projects are ordinary task records with `kind: project`, a stable `projectColor`, and their own persistent `chatSessionId`. Existing records without `kind` remain tasks. New Project chats persist an agent-scoped session config and timeline linked to the task, workspace, and title. Project promotion retains any existing chat; a chat is created if none exists. A Project cannot have a parent.

Task association uses `parentTaskId` set to the canonical Project task ID. Clearing it with `null` makes the task unassigned. The Project chat is not the child task's execution chat: child sessions and runs remain independent. A Project belongs to one workspace, and new associations require an existing Project in that workspace. Project IDs and parentage never authorize access; callers must pass the normal authenticated workspace scope.

`p1_task` accepts `kind` and `project_color` on create/update, and `kind` or `project_id` (`unassigned` for root tasks) on list. Task records and the HTTP schema retain `projectColor`; the UI maps that field to the tool input. Consumers should filter canonical task records, not category labels or chat titles.

For delegated tasks, `p1_employee update` accepts `parentTaskId` or `null`. The assigned manager validates an existing Project in the delegated workspace, then sends a signed assertion for the exact parent ID to the employee owner. The employee rejects mismatched or unsigned associations, persists the same parent ID on its task, and the manager updates its canonical task copy only after a successful owner response. The assertion is request-scoped, not immutable task ownership; a legacy parent remains unchanged until explicitly reassigned. Project associations do not duplicate the Project on the employee device.

The shared Tasks board lists Projects independently of the selected week. Selecting a Project filters its child tasks across weeks; “No project” shows unassigned tasks. Create and settings dialogs select canonical Project IDs rather than accepting arbitrary parent text. `p1_task open_project_chat` checks the authenticated task/workspace scope, rejects non-Projects, returns the existing chat, or persists one for older code-owned Projects without starting a task run.

The manager requires an exact successful owner task response bound to the delegated task ID, workspace, and requested parent before mirroring an update. An ambiguous transport response uses a read of that same owner task, never a repeated mutation.

Thrshld AI's six accounting and tax-certificate on-demand templates retain their IDs and reference the code-owned `thrshld-ai-accounting-tax-operations-project` parent in the same workspace.

## Planning cycles

Opening a task chat does not plan it or start execution. When a real chat turn is persisted, a task without a planning cycle receives the local Monday date for the current seven-day cycle. Projects remain outside cycles, and existing explicit cycle membership, pauses, execution schedules, and prior run history are preserved.

Every persisted task-chat turn also records its local Monday in the read-only `workedCycleStartDates` history, without duplicates. A task worked again in a later week appears in that week's filter while retaining its original explicit planning cycle and earlier worked weeks. Both the shared web/mobile filter and `p1_task list` match planned or worked cycle membership. Merely opening a chat records no work; Projects do not receive worked cycles.

`p1_task list` accepts `cycle_start_date` as a Monday ISO date or `backlog`. With a Monday selected, `include_cycleless: true` also includes tasks that have no cycle. The flag is ignored without a cycle filter or when selecting Backlog, and it does not include Projects as cycleless tasks. The shared Tasks search filter uses the same checked “Show tasks without a cycle” choice.