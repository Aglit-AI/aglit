---
type: feature
title: Console and site
description: The marketing site and the signed-in Console are the web app. The public API relays enrolled computers.
tags: [console, web, docs]
---

`packages/web-app` is the marketing site and the Console. `aglit console` opens the browser already signed in through Desktop, aimed at this computer or at an enrolled computer the person is allowed to open. Anywhere Access on the destination has to be on.

`packages/public-api` is the Cloudflare Worker that authenticates callers and relays traffic between enrolled devices. It also serves the Pipeline screens' remote path. It does not store pipeline queues or receipts. Those stay on the device. See [Pipelines](pipelines.md).

The public docs page renders `packages/cli/README.md`. Internal notes, including hostnames, device IDs, and credential locations, stay in `docs/` and out of the site.

```mermaid
flowchart LR
  Browser[Console in the browser] --> Relay[Public API relay]
  Site[Marketing site] --> Docs[Public docs from the CLI guide]
  Relay --> Desktop[Enrolled Computer Use]
```

## Related

- [CLI](cli.md)
- [Anywhere Access](anywhere-access.md)
- [Architecture](../code/architecture.md)
