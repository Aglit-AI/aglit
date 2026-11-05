# Hourly report tasks

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

An hourly task can opt in to `reportHandoffPolicy: hourly_persistent_chat` in its task definition. Admission requires a workspace, an hourly time trigger, and a `p1_chat.send_message` entry point. Ordinary scheduled tasks retain the usual unresolved-todo completion gate.

For an opt-in task, TaskService provisions a canonical chat under the configured agent and managed device before the task is persisted or admitted for execution. It stores the resulting `chatSessionId` on the task (or in the managed task's runtime overlay). The provisioning index is scoped by workspace, device, agent, and task, so a retry selects the same chat. A supplied existing binding is preserved after its persisted identity is checked. The scheduler refuses a missing or shared binding and routes each new occurrence to that chat, including its first empty timeline.

An occurrence succeeds only after a successful, persisted `respond_to_user` handoff in the run's bound canonical chat. Its unresolved feature-work todos remain open; clarification, errors, mismatched chat bindings, and ordinary tasks still fail closed. A succeeded hourly occurrence advances the next timer without creating a new task or chat. Existing run history, explicit pauses, and approvals remain intact.

```mermaid
sequenceDiagram
  participant TaskService
  participant Chat
  participant Scheduler
  TaskService->>Chat: Provision canonical chat and timeline
  TaskService->>TaskService: Persist chatSessionId
  Scheduler->>TaskService: Admit hourly occurrence
  Scheduler->>Chat: Dispatch report into chatSessionId
  Chat-->>Scheduler: Persist successful respond_to_user
  Scheduler->>TaskService: Succeed occurrence and advance timer
```
The executable sequence message is authoritative for each occurrence. The display description is metadata and cannot substitute older instructions or checkpoints for the simplified standup entry prompt. Manager standups continue in the same chat every 30 minutes; their skill preserves that binding and maintains the short delivery checkpoint there.

Both manager standups reconcile participants before reporting. They add missing relevant authenticated requesters to the existing standup task chat through `p1_task.add_participant`, preserving participants and notification opt-outs. The standup skill requires verified requester identity, authorization to receive the team's report, and participant readback. Participation and actual notification delivery are verified separately; changing the shared template does not backfill saved device records.
