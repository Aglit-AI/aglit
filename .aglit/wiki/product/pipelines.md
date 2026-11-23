---
type: feature
title: Pipelines
description: A package pipeline is committed in git and executed on the device that is allowed to run it.
tags: [pipelines, devices]
---

Each package can commit `.aglit/pipelines.yaml`. Aglit's own pipeline runs use the Staging apps. The device Pipeline service polls the repo, admits a run, and hands a step to an eligible device. The device that finishes a step owns the offer for the next steps. Queues, gates, leases, receipts, logs, and history stay on the devices.

The public API is only the remote view of that run. It does not hold pipeline state. Adding a new Cloudflare resource still needs explicit approval. Production publication, promotion, and rollback need explicit approval. A Staging deploy for authorized work goes through the registered pipeline and its existing gates.

`packages/pipeline-app` owns the device service, native runners, and release operations. The management screens live in `packages/runtime-ui` and open from the project Pipelines view.

```mermaid
flowchart LR
  Def[".aglit/pipelines.yaml"] --> Admit[Admitting device]
  Admit --> Run[Device queue and receipt]
  Run --> Next[Next step's offer]
  UI[Pipelines view] --> Relay[Remote view]
  Relay --> Run
```

Definitions in the repo and the live run on a device are different things. A green definition does not mean a run finished.

## Related

- [Projects](projects.md)
- [Practices](../code/practices.md)
- [Architecture](../code/architecture.md)
