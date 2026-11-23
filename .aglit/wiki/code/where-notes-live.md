---
type: guide
title: Where the notes live
description: This wiki is the version meant to be read. docs/ keeps working notes, and it keeps anything that names a machine or a credential.
tags: [docs, wiki]
---

Read a feature here first. The pages are short on purpose, with a picture of how the pieces move.

`docs/` is the working shelf. A note there can be a decision, a bug, or a procedure. When a note explains a feature, the readable copy is the wiki page in the table. The original stays when an agent still needs the procedure, or when the note names a machine or a credential.

A note that describes a retired design is removed. Two of those designs are gone: two-way project replication, and a cloud console that stored pipeline jobs. What replaced them is [Project files](../product/folder-sync.md) and [Pipelines](../product/pipelines.md). The short files under `docs/` keep the current fact and point here.

| You might have opened | Read this |
| --- | --- |
| `docs/computer-use.md` | [Computer Use](../product/computer-use.md) and [CLI](../product/cli.md) |
| `docs/task-lifecycle-and-proof.md` and the other task notes | [Tasks](../product/tasks.md) |
| `docs/chat-approval-settings.md` and the other chat notes | [Chat](../product/chat.md) and [Approvals](../product/approvals.md) |
| `docs/new-chat-voice-capture.md` | [Voice](../product/voice.md) |
| `docs/notification-event-stream.md` | [Notifications](../product/notifications.md) |
| `docs/development/folder-sync.md` | [Project files](../product/folder-sync.md) |
| `docs/development/staging-environment.md` | [Environments](../product/environments.md) |
| `docs/user-facing-proof-cards.md` and `docs/architecture/todo-visual-proof-completion.md` | [Proof](../product/proof.md) |
| `docs/saved-skills-codex.md` and `docs/root-workspace-guidance.md` | [Skills](../product/skills.md) |
| `docs/team-invitation-web-acceptance.md` | [Invitations](../product/invitations.md) |
| `docs/development/appearance.md` | [Appearance](../product/appearance.md) |
| `docs/architecture/private-device-sites.md` | [Private sites](../product/private-sites.md) |
| `docs/agent-guidance/package-pipelines.md` | [Pipelines](../product/pipelines.md) |
| `docs/development/provider-model-selection.md` | [Model proxy](../product/model-proxy.md) |
| `docs/recent-chat-filters.md`, `docs/chat-timeline-behavior.md`, and `docs/chat-card-rendering.md` | [Chat](../product/chat.md) |
| `docs/task-pause-lifecycle.md` | [Tasks](../product/tasks.md) |
| The public command guide, `packages/cli/README.md` | The feature pages in [Product](../product/index.md). That file stays the command list the public site renders. Do not add an internal pointer to it. |

> [!IMPORTANT]
> Notes that name a machine, a hostname, or a place to find a credential stay in `docs/`. They are not copied here. The public site at `aglit.ai/docs` is a third copy: it renders the CLI readme, and it does not include those notes either.

`AGENTS.md` is still the first file a linked agent loads. It stays short and points at the rules. This wiki does not replace it.

When a change alters behavior a page describes, update the page in the same change.

## Related

- [Product](../product/index.md)
- [Practices](practices.md)
- [Architecture](architecture.md)
