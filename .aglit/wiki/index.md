---
type: guide
title: Aglit
description: A readable guide to the product and the code in this checkout. The project Wiki tab shows these pages.
tags: [overview, product, code]
---

Aglit is how a person works with employees on their own computers. You talk in a chat. A larger job becomes a task. The employee uses the computer you chose: its screen, its browser, and the files in a project. From the Console or the phone you can watch that computer when remote access is on.

```mermaid
flowchart LR
  You[You] --> Chat[Chat]
  Chat --> Task[Task when the job is bigger]
  Chat --> Computer[The computer that owns the work]
  Computer --> Screen[Screen and browser]
  Computer --> Files[Project files]
  Phone[Console or phone] --> Computer
```

## Read the product

[Product](product/index.md) is every feature, grouped the way you meet them: doing the work, sitting at a computer, reaching one from somewhere else, and shipping a change.

## Read the code

[Code](code/index.md) is for changing this checkout: the rules we keep, which package owns which surface, and the diagrams of how the pieces connect.

## If you opened a file in docs/

Many older notes still live under `docs/`. The version meant to be read is here. [Where the notes went](code/where-notes-live.md) says which page replaced which note, and which notes stay in `docs/` because they name machines or credentials.

> [!NOTE]
> These pages live in `.aglit/wiki` on the project. The generated tree under `openwiki/` is a different memory. Diagrams are drawn in the page. The Wiki tab does not load image files out of the folder. Do not copy hostnames, device IDs, or credential locations into either one.
