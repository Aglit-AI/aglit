---
type: feature
title: Devices
description: A device is an enrolled computer, or a phone or other equipment attached to one.
tags: [devices, computers]
---

A device is something Aglit can see. Most of the time that is a computer you enrolled. It can also be a phone, a mini computer, or a piece of equipment attached to a computer.

```mermaid
flowchart TB
  You[You] --> Computer[An enrolled computer]
  Computer --> Employee[Employees on that computer]
  Computer --> Phone[A phone or other attached device]
  Employee --> Work[Chat and tasks run on the computer]
```

The list of devices is the computers enrolled for the account. You can narrow it to the devices assigned to one employee. Finding a phone nearby is not the same as attaching it. Attaching is the step that makes it available. Neither step lets another person drive the computer. That still depends on sign-in and [Anywhere Access](anywhere-access.md).

An employee belongs to a computer. A chat stays with that employee. Opening the Console for an employee opens that employee's computer, unless you pick a different enrolled computer you are allowed to open.

`aglit devices list` shows the enrolled computers. `aglit devices discover` looks for local phones and virtual devices.

## Related

- [Employees](teams.md)
- [Computer Use](computer-use.md)
- [Host](host.md)
- [Anywhere Access](anywhere-access.md)
- [Mobile](mobile.md)
