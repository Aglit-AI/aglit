---
type: feature
title: Soul
description: An employee's soul is the standing prompt for that employee. It is separate from a skill.
tags: [employees, soul]
---

An employee's soul is the saved instructions for who they are and how they work. It stays with that employee. A [skill](skills.md) is a procedure for a kind of job. The soul is the standing prompt underneath those procedures.

```mermaid
flowchart LR
  Soul[The employee's soul] --> Turn[Every turn]
  Skills[Assigned skills] --> Turn
  Turn --> Reply[How they answer and what they do]
```

You can read the soul out as text, edit it, and save it back. The text is ordinary writing, up to 16,000 characters. Saving replaces that employee's soul. It does not change anyone else's, and it does not grant access.

The command is `aglit soul get` and `aglit soul set`. In this checkout the root assistant also carries the shared skills for the workspace. Those are not the soul.

## Related

- [Employees](teams.md)
- [Skills](skills.md)
- [Chat](chat.md)
