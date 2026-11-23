---
type: feature
title: Project files
description: A project's files live on the computer that owns the folder. Other devices open that folder while it is on.
tags: [projects, files, sync]
---

A project is a folder registered to the signed-in account. The files stay on the computer that owns the folder. A Mac or Windows app on another computer opens that folder as a volume. A phone opens it through Files. Changes land in the original folder. The source computer has to be on.

```mermaid
flowchart LR
  Source[The computer that owns the folder] --> Folder[The project folder]
  Mac[Another Mac or Windows app] --> Folder
  Phone[Phone Files app] --> Folder
```

Removing the project registration leaves the local files where they are. Signing in is required on each computer that opens the folder.

The project screen for that folder is separate from the files themselves. It shows [Review](projects.md), [Pipelines](pipelines.md), and this Wiki.

## Related

- [Projects](projects.md)
- [Computer Use](computer-use.md)
- [Mobile](mobile.md)
