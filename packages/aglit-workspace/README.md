# @aglit-ai/aglit-workspace

Static code-owned configuration for Aglit's managed-device agent.

The package contains:

- stable workspace/company identity needed for routing and branding;
- code-owned manager and employee agent records and prompts;
- task templates for the workspace, including manager cadence tasks.

The managed-device registry owns device identity, platform, routing, access, rollout, and public-key
metadata. A managed device's user-facing agent name is always its device name. Runtime stream
startup and dev-process orchestration do not belong in this workspace package. Task templates are
registered here; the local task runtime owns their active records, schedules, and run history.

The template catalog defines one hourly `Sprint` per configured manager, starting at 09:00 in their configured
IANA timezone (currently `America/Los_Angeles` for both). There is no separate weekly retro; the
hourly objective includes delivery lessons, recurring issues, and verified skill improvements. The
two templates retain their stable standup IDs. `installOnManager` restricts each template to the
primary device assigned to that team's manager; a missing or inconsistent assignment denies the
installation. Both the managed-resource catalog and exact bundled-task execution lookup apply
that gate. The removed weekly IDs are retained as retirement markers. On reload the task
runtime resolves provenance-bearing local copies of denied or retired package tasks through its
normal task update path, clears their triggers, and preserves run history. Owning-device readbacks
must still confirm actual survivors and any independently created schedule copies before deletion.
Standups review actual owner and provider progress since the prior check, inspect authorized
employee-device screens, address visible dialogs and bounded device or task blockers through
existing authorized paths, plan realistic dates, and close only
evidence-backed work. Retrospective review inside the hourly check turns verified recurring
methods or issues into reusable skills or bounded bug-fix tasks. Weekly planning and worked-cycle
history are independent of the time
triggers; a scheduled task does not prove that the cadence fired or a report was persisted.
The hourly check also audits all accessible unfinished tasks, including manager-owned work: it
marks only inspected, evidence-backed completed todos through supported scoped APIs and asks the
original owner when cross-device todo mutation is unavailable.
Board cleanup groups evidenced multi-day outcomes as Projects and shorter work as tasks or
subtasks, preserves inactive legacy work outside the selected cycle, and closes stale work only
from original completion evidence. A manual hourly smoke needs before/after task records and a
persisted report; it does not prove timer delivery.

Email allowlists, mailbox aliases, and `emailTaskTriggers` remain in the managed-device registry.
They feed the runtime's built-in email-task router and are intentionally independent of workspace
task templates.

```mermaid
flowchart LR
  Agent[Static base agent + prompt] --> Bootstrap[Small generated bootstrap summary]
  Device[Managed device registry] -->|device name, identity, access, email| Access[Scoped device access]
  Bootstrap --> Access
  Access --> Product[Web / mobile / desktop]
  Device --> Email[Built-in email-task router]
```

```ts
import { AGLIT_AGLIT_PACKAGE, AGLIT_BASE_SYSTEM_PROMPT } from '@aglit-ai/aglit-workspace';

console.log(AGLIT_AGLIT_PACKAGE.resources.agents[0]?.id);
console.log(AGLIT_BASE_SYSTEM_PROMPT);
```
