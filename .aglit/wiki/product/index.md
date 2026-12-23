---
type: guide
title: Product
description: The features, grouped the way a person meets them.
tags: [product, features]
---

Start with the job, then the computer it runs on.

```mermaid
flowchart TB
  Work[Doing the work] --> Computers[On a computer]
  Computers --> Away[From somewhere else]
  Computers --> Ship[Shipping a change]
```

## Doing the work

| Feature | What you came for |
| --- | --- |
| [Employees](teams.md) | Who you talk to, on which computer |
| [Soul](soul.md) | The standing prompt for one employee |
| [Invitations](invitations.md) | How someone joins a team |
| [Skills](skills.md) | Procedures an employee can follow |
| [Chat](chat.md) | The conversation with an employee |
| [Tasks](tasks.md) | A job with an owner, a state, and proof |
| [Proof](proof.md) | The file that shows the job was done |
| [Approvals](approvals.md) | When the computer asks before it acts |
| [Voice](voice.md) | Speaking a chat instead of typing it |
| [Notifications](notifications.md) | What shows up when something needs you |
| [Appearance](appearance.md) | Light, dark, or follow the device |

[Chat and tasks](chat-and-tasks.md) is the short page that links those two.

## On a computer

| Feature | What you came for |
| --- | --- |
| [Computer Use](computer-use.md) | The desktop app employees work in |
| [Devices](devices.md) | Enrolled computers, phones, and attached equipment |
| [Browser](browser.md) | Chrome on that computer, after the screen is allowed |
| [Host](host.md) | A physical computer and the mini computers on it |
| [Projects](projects.md) | A folder attached to the account, plus Review, Pipelines, and this Wiki |
| [The screen](screen.md) | Watching and using that computer's display |
| [Project surface](project-surface.md) | The product itself, shown beside the live device |
| [Model proxy](model-proxy.md) | Chat models reached through an endpoint on the computer |

## From somewhere else

| Feature | What you came for |
| --- | --- |
| [Anywhere Access](anywhere-access.md) | Letting other signed-in devices reach this computer |
| [Console and site](console.md) | The browser Console and the public site |
| [Mobile](mobile.md) | The iPhone and Android app |
| [CLI](cli.md) | Setup and status from the terminal |
| [Private sites](private-sites.md) | A team website served from an employee computer |

## Shipping a change

| Feature | What you came for |
| --- | --- |
| [Environments](environments.md) | Dev, Staging, and Production |
| [Pipelines](pipelines.md) | Builds and releases that stay on the device that runs them |

Package ownership is in [Packages](../code/packages.md). The paths between these surfaces are in [Architecture](../code/architecture.md).
