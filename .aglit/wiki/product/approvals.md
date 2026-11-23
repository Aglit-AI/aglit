---
type: feature
title: Approvals
description: The chat can ask before an employee acts. You choose how often.
tags: [approvals, chat]
---

Some actions are safe to run. Some change a file, send a message, or touch another computer. The chat can stop and ask.

Each chat has one of three choices:

| Choice | What you get |
| --- | --- |
| Smart approval | The employee asks for risky actions |
| Ask before changes | Read-only actions can proceed. Anything else asks |
| Ask every time | Every action asks |

```mermaid
flowchart LR
  Action[Employee wants to act] --> Mode{This chat's choice}
  Mode -->|Risky, and smart approval| Ask[Ask you]
  Mode -->|A change, and ask before changes| Ask
  Mode -->|Ask every time| Ask
  Mode -->|Allowed| Run[Run on that computer]
  Ask -->|You allow it| Run
```

Saving the choice is what makes it stick for that chat. The computer still enforces the rule. A failed save leaves the previous choice in place.

## Related

- [Chat](chat.md)
- [Tasks](tasks.md)
