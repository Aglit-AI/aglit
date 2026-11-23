---
name: project-wiki
description: Write and update a project's .aglit/wiki pages in the OpenWiki page shape with Aglit markdown, and where the project Wiki tab shows them.
---

# Project wiki

Project pages live in `<project>/.aglit/wiki/**/*.md` at the project root. The project screen's Wiki tab reads them from the selected employee's checkout through `p1_system` action `read_project_wiki` (`employee_id`, plus `path` or `project_id`, and optional `page`). Folder sync carries the folder with the project. Package `.aglit/pipelines.yaml` files are pipeline config, not wiki pages. The generated `openwiki/` tree is a separate memory with its own update run. Do not regenerate `.aglit/wiki` from it.

Each page starts with this frontmatter and no other header fields:

```yaml
---
type: <short type>
title: <title>
description: <one or two sentences>
tags: [<english-tags>]
---
```

Do not add `generated`, `verified`, `sources`, or timestamps. The body is Markdown. The Wiki tab renders it with the product markdown renderer: GitHub tables, footnotes, emoji, math, highlighted code, mermaid fences, and callouts written as `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, and `> [!CAUTION]`. Link other pages with relative `.md` paths. Put diagrams in mermaid fences. The tab does not serve image files from the wiki folder. Do not put hostnames, device IDs, or credential locations in a page.

When a change alters behavior a page describes, update that page in the same change. Add a page when a feature or practice is missing. Leave pages that are still accurate.

A note under `docs/` that describes a retired design should be deleted. Keep a short working note when the current behavior still needs a procedure, and point it at the wiki page. Do not paste a retired design into the wiki, and do not leave it in `docs/` beside the page.
