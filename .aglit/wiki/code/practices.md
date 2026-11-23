---
type: practice
title: Practices
description: The working rules for this checkout. Standing policies are the full text. This page is the set that most changes have to follow.
tags: [practices, policies, wiki]
---

`AGENTS.md` states the hard rules. `docs/agent-guidance/standing-policies.md` is the full text. This page is the subset that applies to almost every change. When the two disagree, those files win, and this page should be updated to match.

## Where work runs

Pipelines are owned by the device that runs them. Definitions are committed. Queues, gates, leases, receipts, logs, and history stay on the devices. The public API is a remote view, not a second store.

Do not add a Cloudflare resource without explicit approval for that resource. Production deployment, publication, promotion, and rollback need explicit approval. Staging deploys for authorized work use the registered package pipeline and keep the existing gates. Staging is the internal team's primary environment. Production is for selected external demo teams.

## How a change is checked

Do not add an automated test runner or a formatter. Use a targeted compile check and the real product surface the change affects. A web change is checked in the browser by using the flow, not by a single screenshot. Say what you could not run.

Reuse the existing checkout. Do not create a worktree unless asked. Do not stash someone else's edits, force-push, or rebase published history.

## Secrets and the public site

Credentials stay in the password store. Do not copy secret values, hostnames, or device IDs into source, into this wiki, or into the public site. The public docs page renders `packages/cli/README.md`. Internal docs stay in `docs/`.

## Shared screens

Shared WebView UI has to work with touch, a trackpad, and a mouse. A horizontal scroller needs a swipe, a horizontal trackpad gesture, and a scrollbar that appears on hover and can be dragged. Vertical scrolling inside the content still works.

## This wiki

Pages live in `.aglit/wiki` at the project root. The format and the Wiki tab are described in [Projects](../product/projects.md). When a change makes a page wrong, update the page in the same change. A new feature explanation goes here, not in a fresh essay under `docs/`. Leave pages that are still accurate. A note that describes a retired design is deleted. Do not leave the old design next to the page, and do not paste it into the wiki. Do not regenerate this tree from `openwiki/`. [Where the notes live](where-notes-live.md) says what stayed in `docs/` and why.

Ask a person only for a real decision, an approval, or something only they can do.

## Related

- [Packages](packages.md)
- [Projects](../product/projects.md)
- [Pipelines](../product/pipelines.md)
