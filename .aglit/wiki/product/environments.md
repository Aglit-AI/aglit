---
type: feature
title: Environments
description: Dev is the live working copy. Staging is the everyday built product. Production is the smaller external one.
tags: [environments, staging, production]
---

The same product runs in three places. They do not share data.

```mermaid
flowchart LR
  Dev[Dev: the checkout you are changing] --> Main[The integrated main line]
  Main --> Staging[Staging: the everyday built product]
  Main --> Gate{A person approves}
  Gate -->|Yes| Production[Production: selected external teams]
```

**Dev** is where a change is tried while the code is still open. Screens can reload as files change. It is the place to see a fix before it is integrated. It is not the place the team lives.

**Staging** is the everyday environment. It runs a built copy of the integrated main line, including this wiki after that line updates. Use Staging to see what people will actually open.

**Production** is for selected external teams. Publishing, promoting, or rolling it back waits for a person to approve. Merging code does not publish Production. A healthy Staging check does not publish Production either.

Builds and releases travel through [Pipelines](pipelines.md). The device that runs a step keeps the queue and the receipt.

## Related

- [Pipelines](pipelines.md)
- [Console and site](console.md)
- [Projects](projects.md)
