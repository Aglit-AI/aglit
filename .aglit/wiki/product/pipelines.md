---
type: feature
title: Pipelines
description: A committed recipe for a build or a release. The run, the queue, and the receipt stay on the computer that is allowed to run it.
tags: [pipelines, devices]
---

A pipeline is the recipe for a build or a release. The recipe is committed with the package, in `.aglit/pipelines.yaml`. The run happens on a computer that is allowed to run it.

That computer admits the run, keeps the queue, and writes the receipt. When it finishes a step, it is the one that offers the next step. The Pipelines view on a project is a window onto that computer. It is not a second copy of the queue.

```mermaid
flowchart LR
  Recipe["Recipe in git"] --> Computer[A computer allowed to run it]
  Computer --> Receipt[Queue and receipt on that computer]
  Receipt --> Next[That computer offers the next step]
  View[Pipelines view] --> Computer
```

Our own pipeline runs use the Staging apps. A Staging deploy for work you are allowed to ship goes through the recipe that is already registered, and it keeps the gates that are already there. Publishing, promoting, or rolling back Production needs a person to approve it. Adding a new cloud resource needs a person to approve that resource.

A recipe that looks fine in git is not a run that finished. Read the receipt on the computer.

`packages/pipeline-app` is the service on the device. The screens live in `packages/runtime-ui` and open from the project.

## Related

- [Projects](projects.md)
- [Environments](environments.md)
- [Practices](../code/practices.md)
- [Architecture](../code/architecture.md)
