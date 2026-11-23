---
type: architecture
title: Packages
description: Each product surface has a package. Pipeline config stays in that package's .aglit folder. This wiki stays at the project root.
tags: [packages, layout, ownership]
---

This checkout is one product split across packages. `AGENTS.md` is the short map. This page is the same ownership, with the folders around the packages.

| Path | Owns |
| --- | --- |
| `packages/desktop-app` | Computer Use and its embedded API |
| `packages/host-app` | Host, including Mac App Store and Microsoft Store builds |
| `packages/mobile-app` | The iOS and Android app |
| `packages/web-app` | The marketing site and the Console |
| `packages/public-api` | The worker that authenticates and relays enrolled devices |
| `packages/pipeline-app` | The device Pipeline service, native runners, and release operations |
| `packages/runtime-ui`, `packages/shared-ui` | Shared product UI, including Pipeline management and this Wiki tab |
| `packages/cli`, `packages/sdk`, `packages/types` | The CLI, the SDK, and the shared contracts |
| `packages/model-proxy-service` | The model proxy |
| `packages/network-router`, `packages/staging-environment` | Supporting services |
| `packages/root-workspace` | The skills and guidance installed on the root agent |

`docs/` is the internal map. `skills/` is the canonical skill tree for agents in this checkout. `node scripts/codex/sync-repo-skills.mjs` links those directories into `.agents/skills`. `scripts/` holds deploy, development, mobile, Windows, VM, and diagnostic entry points.

## Two different `.aglit` folders

A package's `.aglit/pipelines.yaml` is that package's pipeline. It is not a wiki.

This project's wiki is `.aglit/wiki` at the checkout root. The Wiki tab reads it from the selected employee's copy of the project. Do not put these pages under a package's `.aglit` directory.

```mermaid
flowchart TB
  Root["Project .aglit/wiki"] --> Wiki[Wiki tab]
  Package["Package .aglit/pipelines.yaml"] --> Pipeline[Device pipeline run]
```

## Related

- [Product](../product/index.md)
- [Architecture](architecture.md)
- [Practices](practices.md)
