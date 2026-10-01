# @aglit-ai/aglit-workspace

Static code-owned configuration for Aglit's managed-device agent.

The package contains stable workspace and agent configuration, demo-team guidance, task templates, skills, and a demo inquiry tool. The inquiry tool sends a summary through the public hire-request endpoint and reads the signed-in customer email from the authenticated chat session.

The managed-device registry owns device identity, platform, routing, access, rollout, and public-key
metadata. A managed device's user-facing agent name is always its device name. Runtime stream startup, dev-process orchestration, and device access remain outside this workspace package.

Email allowlists, mailbox aliases, and `emailTaskTriggers` remain in the managed-device registry.
They feed the runtime's built-in email-task router and are intentionally independent of workspace
task templates.

## Manager cadence

`resources.tasks` combines the accounting templates with `MANAGER_CADENCE_TASKS`. The existing
`aglit-squad-daily-standup` and `demo-team-daily-standup` IDs export `Hourly Standup` in the manager's
local time zone. Each description names the manager reviewing tasks with the team and cleaning up
completed or stale work and Project associations. Retrospective work runs within Hourly Standup;
no separate weekly retro template is exported.
Every cadence template keeps tool
auto-approval disabled. Preserve the rest of the workspace resources when provisioning these
templates, and reconcile existing task IDs instead of creating duplicate timers. Updating these
exports alone does not prove retirement of already-installed weekly retros or engineer copies.
`installOnManager` restricts both catalog and exact bundled-task lookup to the assigned manager
device. Package-owned old copies are retired through their provenance without deleting history or
resuming paused tasks. The release owner must deploy this reconciliation, then verify each owning
device's persisted trigger and next-run state while preserving history and user pauses.

Hourly Standup reviews accessible unfinished tasks and todos, including the manager's own, against
original proof and owner updates. It preserves pauses and history, reserves Needs attention for real
approval/input/actionable blockers, groups evidence-backed multi-day outcomes as Projects, and leaves
inactive unplanned work cycleless unless explicitly planned. Selected-cycle views include that work
only when Show tasks without a cycle is enabled or the cycle filter is cleared. Source templates do
not prove activation: inspect canonical schedule readbacks and one real manual run with before/after
task records and a persisted report; manual execution does not prove timer delivery.

```mermaid
flowchart LR
  Agent[Agent configuration + demo guidance] --> Bootstrap[Small generated bootstrap summary]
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
