---
type: feature
title: Proof
description: The file that shows the job was done. You see it on the card in the chat, and the finished task keeps it.
tags: [proof, tasks, chat]
---

Proof is the file that shows the work. It might be a picture of the screen, a short recording, or the file the job asked for. You see it on the card in the chat. When the task is finished, that same evidence stays on the task.

```mermaid
flowchart LR
  Job[This job] --> Fresh[Evidence made for this job]
  Fresh --> Card[Card in the chat]
  Card --> You[You open the real file]
  Card --> Done[The finished task keeps it]
  Preview[Notification] --> Thumb[A small preview only]
```

The file has to come from this job. An older screenshot, or a picture already used to finish a different task, does not count. A sentence that describes the result is not a substitute for the file the job asked for.

The small image on a notification is only a preview. Open the chat for the real file. A video stays playable. The preview does not replace it.

A picture that merely points at a place is not proof the work happened. The evidence is checked before the task is marked done.

> [!WARNING]
> Do not put a password, a token, or a recovery code in that picture.

A reply in the chat still does not complete the task by itself. Completion is the step in [Tasks](tasks.md), after the outcome is accepted and this evidence is there.

## Related

- [Tasks](tasks.md)
- [Chat](chat.md)
- [Approvals](approvals.md)
- [Notifications](notifications.md)
