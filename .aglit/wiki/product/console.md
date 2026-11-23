---
type: feature
title: Console and site
description: The public site introduces Aglit. The Console is where you sign in and work in a browser.
tags: [console, web, docs]
---

The website does two jobs. The public site introduces the product and shows the docs. The Console is where you sign in and work.

`aglit console` opens the Console already signed in from this computer. It aims at this computer, or at another enrolled computer you are allowed to open. [Anywhere Access](anywhere-access.md) has to be on for the computer you are opening.

```mermaid
flowchart LR
  You[You in a browser] --> Console[Console]
  Console --> Relay[Signed-in relay]
  Relay --> Computer[The enrolled computer]
  Site[Public site] --> Docs[The public command guide]
```

The service in the middle checks who you are and carries traffic to that computer. It does not keep pipeline queues or receipts. Those stay on the computer that ran the work. See [Pipelines](pipelines.md).

The public docs page is the CLI guide. The site renders that file. It is not a second copy written in the website. Notes that name a machine or a credential stay out of the site.

In this checkout the site and the Console live in `packages/web-app`. The relay lives in `packages/public-api`.

## Related

- [CLI](cli.md)
- [Anywhere Access](anywhere-access.md)
- [Mobile](mobile.md)
- [Architecture](../code/architecture.md)
