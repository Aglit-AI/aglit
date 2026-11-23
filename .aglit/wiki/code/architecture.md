---
type: architecture
title: Architecture
description: How the desktop, the relay, pipelines, and the project wiki connect. The device owns execution. The relay carries the remote view.
tags: [architecture, remote-access, pipelines, wiki]
---

The desktop app on a computer is the runtime. The public API authenticates a remote caller and relays to an enrolled computer. It is not where employee tools run, and it is not where pipeline receipts are stored.

```mermaid
flowchart TB
  subgraph people [What people open]
    Desktop[Computer Use]
    Host[Host]
    Mobile[Mobile app]
    Web[Console and site]
    CLI[CLI]
  end
  Desktop --> Api[Desktop API]
  Host --> Api
  CLI --> Desktop
  Web --> Relay[Public API relay]
  Mobile --> Web
  Relay --> Api
```

## Remote view

A viewer reaches a computer only when Anywhere Access is on for that installation. The session uses the signed-in account, the destination installation's identity, and the viewer's keys. The relay forwards the protected traffic. The desktop API performs the action.

```mermaid
flowchart LR
  Viewer[Console or mobile] --> Relay[Relay]
  Relay --> Desktop[Destination Computer Use]
  Desktop --> Tools[Tools on that computer]
```

## Pipelines

A committed pipeline file is the definition. The device that is allowed to run it admits the run and keeps the queue and the receipt. The device that finishes a step offers the next step. The Pipelines view reads that device state through the relay.

```mermaid
flowchart LR
  Git["Committed .aglit/pipelines.yaml"] --> Device[Owning device]
  Device --> Receipt[Local receipt and next offer]
  View[Pipelines view] --> Relay[Relay]
  Relay --> Device
```

## Project wiki

The Wiki tab does not fetch a hosted copy of these pages. It asks the selected employee's computer to read `.aglit/wiki` inside the registered project directory. The response is the page list and one page of Markdown. The tab strips nothing further from the body: frontmatter is removed on the computer, and the tab renders the body with the product Markdown renderer.

```mermaid
flowchart LR
  Tab[Wiki tab] --> Action["read_project_wiki"]
  Action --> Files["project/.aglit/wiki"]
  Files --> Tab
```

Only the computer owner can read the wiki for a project on that computer. The reader stays inside the project directory, ignores symbolic links, and returns markdown files only.

## Related

- [Packages](packages.md)
- [Anywhere Access](../product/anywhere-access.md)
- [Pipelines](../product/pipelines.md)
- [Projects](../product/projects.md)
