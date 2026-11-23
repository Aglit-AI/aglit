---
type: feature
title: Chat and tasks
description: Employees work in chat. Larger outcomes are tracked as tasks on the employee that owns them.
tags: [chat, tasks, employees]
---

Chat is the conversation with an employee on a computer. The desktop app runs the tools that chat asks for. The Console and the mobile app open the same conversation remotely when Anywhere Access allows it.

A task is the record for a larger outcome: what has to be true when it is done, who owns it, and the evidence. The chat linked to that task is where the work happens. Creating a task record is not the same as the work having started. Splitting work is for a piece that is useful on its own. Ordinary steps stay in the current task.

The root assistant on a computer coordinates that computer's employees. It receives the workspace skills shipped in `packages/root-workspace`, including the skill for this wiki. Checkout agents discover skills from `skills/` after they are linked into `.agents/skills`.

Screens for chat, tasks, and this project view are in `packages/runtime-ui`. Execution is in `packages/desktop-app`.

## Related

- [Computer Use](computer-use.md)
- [Projects](projects.md)
- [Practices](../code/practices.md)
