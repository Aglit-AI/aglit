# Aglit guidance

This guide now lives in the [aglit-product-architecture skill](../../codex-skills/aglit-product-architecture/SKILL.md). Its [maintained reference](../../codex-skills/aglit-product-architecture/references/guidance.md) preserves the detailed guidance.

## Tool team scope

Each team has one workspace, configured during team setup. Ordinary AI/MCP tool
inputs do not accept workspace IDs or workspace filtering switches. The generated
contracts reject those fields before side effects. Handlers derive scope from the
existing session configuration; sessionless settings use an unambiguous configured
runtime team. Package score and freshness never select a tenant. Existing tenant,
source-device, employee and lifecycle authorization remain mandatory.

```mermaid
flowchart LR
    Input[Tool input without workspace selector] --> Contract[Generated input validation]
    Contract --> Context[Persisted session or configured runtime team]
    Context --> Auth[Existing tenant and signed employee authorization]
    Auth --> Handler[Scoped tool operation]
```

## Task chat allocation

Creating a task allocates its `chatSessionId` immediately and writes the owning
agent's session config and timeline before returning. This does not create a run
or invoke a provider. Supplied existing chat bindings and hourly report chats keep
their existing provisioning behavior. Projects and their child tasks have separate chats.
The first run reuses the allocated chat when its config identifies the same task,
agent, and session and no prior run exists; bare directories and stale bindings
retain the scheduler's recovery behavior. The shared chat admission banner shows
“Task has not started yet” for tasks with no runs, while queued and continuing
runs retain their admission messages.

```mermaid
sequenceDiagram
    participant Caller
    participant Tasks as Task service
    participant Chat as Agent session storage
    participant Scheduler
    Caller->>Tasks: Create task
    Tasks->>Chat: Persist task-bound session config and empty timeline
    Tasks-->>Caller: Task with chatSessionId
    Caller->>Scheduler: Start task
    Scheduler->>Chat: Verify task-bound chat and no previous run
    Scheduler->>Chat: Dispatch first turn in the allocated session
```

Browser notification taps translate `aglit-ai://employees/<device>/chats/<session>`
links to the exact scoped web chat route, preserving the session ID and task query
context. They must not substitute the caller's chat or a generic new-chat route.

Native iPhone/Android notification taps parse the same employee chat links into
explicit device/session targets. Employee links may omit workspace scope; the
notification payload supplies it at the native handoff. Legacy workspace and
session links remain supported.
