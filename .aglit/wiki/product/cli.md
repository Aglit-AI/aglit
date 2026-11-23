---
type: feature
title: CLI
description: The aglit command sets up a computer, opens the apps, and is the public command guide.
tags: [cli, setup, docs]
---

The `aglit` command is how a computer gets set up, and how you ask that computer what is already set.

The installer puts the command on your account and starts setup. `aglit init` starts or resumes it. You can use the computer locally without an account. Sign-in, and [Anywhere Access](anywhere-access.md), are what let another computer reach this one.

```mermaid
flowchart TD
  Install[Installer] --> Init["aglit init"]
  Init --> Local[Use this computer]
  Init --> Remote[Sign in and turn on Anywhere Access]
  Local --> Apps["aglit ui, aglit console, aglit status"]
  Remote --> Apps
```

`aglit ui` opens [Computer Use](computer-use.md). `aglit console` opens the [Console](console.md). `aglit status` says whether the app is running, and whether sign-in, the model, permissions, and Anywhere Access are set. `aglit browser setup` connects Chrome after the screen and the keyboard are allowed.

Repair (`aglit init --repair`) checks the installation you already have. It tells you which desktop or browser permission is missing. It does not sign you in, change the model, or turn Anywhere Access on. A repair that says the controls are ready does not mean a model answered.

The public docs page shows this same guide. It is not written a second time in the website.

Other programs call the computer through `packages/sdk`. The shared contracts live in `packages/types`. The command itself is `packages/cli`.

## Related

- [Computer Use](computer-use.md)
- [Console and site](console.md)
- [Projects](projects.md)
- [Browser](browser.md)
