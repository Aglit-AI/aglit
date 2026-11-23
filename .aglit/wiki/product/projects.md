---
type: feature
title: Projects
description: A project is a folder on the computer that owns it. Its screen shows Review, Pipelines, and the Wiki stored in .aglit/wiki.
tags: [projects, sync, wiki]
---

A project is a folder registered to the signed-in account. The files stay on the computer that owns the folder. Other computers open that folder while it is on. How that works is on [Project files](folder-sync.md). Register an existing folder in place with `aglit repos register`. Removing the registration keeps the local files. Sign-in is required on each computer that opens the folder.

The project screen has three views:

| View | What it shows |
| --- | --- |
| Review | The dev-swarm comparison for that checkout |
| Pipelines | Pipeline management for the signed-in devices |
| Wiki | These pages, read from that computer's `.aglit/wiki` |

These pages are the markdown files in `.aglit/wiki` in that folder. The project screen reads them from the computer that owns the folder. Another computer can open the same folder while the source computer is on. It does not keep its own copy of the pages.

Each page starts with this frontmatter:

```yaml
---
type: feature
title: Projects
description: One or two sentences.
tags: [projects, sync]
---
```

Do not add `generated`, `verified`, or `sources`. Those fields belong to the OpenWiki tree, not to this folder. The body is Markdown. The tab renders GitHub tables, footnotes, math, highlighted code, mermaid fences, and callouts written as `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, and `> [!CAUTION]`. Link another page with a relative `.md` path. Diagrams belong in mermaid fences. The tab does not load image files out of the wiki folder.

Package pipeline files stay in each package's `.aglit/pipelines.yaml`. They are not wiki pages. This wiki belongs at the project root.

## Related

- [Pipelines](pipelines.md)
- [Packages](../code/packages.md)
- [Practices](../code/practices.md)
