---
type: feature
title: Skills
description: Written procedures an employee can follow. A skill is not a new employee, and it does not grant access.
tags: [skills, employees]
---

A skill is a procedure an employee can follow: when to use it, the steps, and how to tell it worked. You edit an employee's own skills in that employee's skills settings. Shared skills can be assigned on top of those.

The employee picks up the change on the next turn. You do not restart the app. A turn that is already running keeps the instructions it already read.

```mermaid
flowchart LR
  You[You edit or assign a skill] --> Record[The employee's skills]
  Record --> Next[The next turn]
  Next --> Work[The employee follows the procedure]
```

A skill is not a new employee. It does not sign anyone in, and it does not grant access to a computer, a mailbox, or a credential. Write the method. Leave the secret where it already lives.

In this checkout the shared procedures live in `skills/`. The root assistant on a computer carries the ones this workspace installs, including how to keep these pages current. Saving a skill in settings is a different record from that shared tree. The working notes for both stay in `docs/`.

## Related

- [Employees](teams.md)
- [Chat](chat.md)
- [Practices](../code/practices.md)
- [Where the notes live](../code/where-notes-live.md)
