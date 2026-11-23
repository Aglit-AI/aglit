# Canonical task Projects
> Readable guide: [Tasks](../../.aglit/wiki/product/tasks.md). This file remains the working note.


Projects are ordinary task records with `kind: project`, a stable `projectColor`, and their own persistent `chatSessionId`. Existing records without `kind` remain tasks. New Project chats persist an agent-scoped session config and timeline linked to the task, workspace, and title. Project promotion retains any existing chat; a chat is created if none exists. A Project cannot have a parent.

Task association uses `parentTaskId` set to the canonical Project task ID. Clearing it with `null` makes the task unassigned. The Project chat is not the child task's execution chat: child sessions and runs remain independent. A Project belongs to one workspace, and new associations require an existing Project in that workspace. Project IDs and parentage never authorize access; callers must pass the normal authenticated workspace scope.

`p1_task` accepts `kind` and `project_color` on create/update, and `kind` or `project_id` (`unassigned` for root tasks) on list. Task records and the HTTP schema retain `projectColor`; the UI maps that field to the tool input. Consumers should filter canonical task records, not category labels or chat titles.

For delegated tasks, `p1_employee update` accepts `parentTaskId` or `null`. The assigned manager validates an existing Project in the delegated workspace, then sends a signed assertion for the exact parent ID to the employee owner. The employee rejects mismatched or unsigned associations, persists the same parent ID on its task, and the manager updates its canonical task copy only after a successful owner response. The assertion is request-scoped, not immutable task ownership; a legacy parent remains unchanged until explicitly reassigned. Project associations do not duplicate the Project on the employee device.

The shared Tasks board lists Projects independently of the selected week. Selecting a Project filters its child tasks across weeks; “No project” shows unassigned tasks. Create and settings dialogs select canonical Project IDs rather than accepting arbitrary parent text. `p1_task open_project_chat` checks the authenticated task/workspace scope, rejects non-Projects, returns the existing chat, or persists one for older code-owned Projects without starting a task run.

The manager requires an exact successful owner task response bound to the delegated task ID, workspace, and requested parent before mirroring an update. An ambiguous transport response uses a read of that same owner task, never a repeated mutation.

Thrshld AI's six accounting and tax-certificate on-demand templates retain their IDs and reference the code-owned `thrshld-ai-accounting-tax-operations-project` parent in the same workspace.

## Task calendar

The task board and list do not limit results to a week. The calendar shows recorded work in the selected week; consecutive work dates share one card span. Opening a task chat does not record work.

Task-chat turns record their local dates in the read-only `workDays` field. Older activity appears where actual run or chat timestamps are available; a previous week assignment alone does not identify a day of work.