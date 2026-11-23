---
type: feature
title: Tasks
description: A task is the record of a job. The chat is where the work happens.
tags: [tasks, proof]
---

A task is the record for a job that should be findable later: what "done" means, who owns it, and the evidence. The [chat](chat.md) linked to the task is where the employee does the work. Creating the record does not mean the work has started.

The task list and the task page read that record. They do not invent a new state from a todo, a run, or the live stream.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Active: work starts
  Active --> Paused: the employee needs you
  Paused --> Active: you reply
  Active --> Completed: the job is accepted and the proof is there
  Completed --> Active: you send more work
```

Paused is the "needs attention" column. The employee asked you something and is not holding a worker while it waits. A new message from you makes the task active again. Pausing is not cancelling. If the worker stops while the task is paused, the task stays paused until you continue it.

A reply in the chat does not complete the task. Completion is its own step, after the outcome is accepted and the [proof](proof.md) is there. A screenshot of a sentence is not that proof. The proof is the thing the job asked for, checked.

Split a task when the piece is useful on its own. Ordinary steps stay in the task you already have.

## Related

- [Chat](chat.md)
- [Approvals](approvals.md)
- [Proof](proof.md)
- [Projects](projects.md)
