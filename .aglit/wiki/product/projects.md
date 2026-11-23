---
type: feature
title: Projects
description: A project is a synced folder. Its screen shows Review, Pipelines, and the Wiki stored in .aglit/wiki.
tags: [projects, sync, wiki]
---

A project is a folder registered to the signed-in account. The files stay on the computer that owns the folder. Other computers open that folder while it is on. How that works is on [Project files](folder-sync.md). Register an existing folder in place with `aglit repos register`. Removing the registration keeps the local files. Sign-in is required on each computer that opens the folder.

The project screen has three views:

| View | What it shows |
| --- | --- |
| Review | The dev-swarm comparison for that checkout |
| Pipelines | Pipeline management for the signed-in devices |
| Wiki | These pages, read from that computer's `.aglit/wiki` |

The Wiki tab calls `p1_system` with `read_project_wiki` on the selected employee's computer. It lists markdown files under `.aglit/wiki` and renders the one you open. Folder sync carries the folder with the rest of the project, so the computers that have the project have the same pages.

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
