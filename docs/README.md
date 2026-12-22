# Aglit internal docs — topic map
> Readable guide: [Aglit](../.aglit/wiki/index.md). This file remains the working note.


Curated entry points. For everything else use the generated [INDEX.md](INDEX.md)
(one line per doc and skill; regenerate with `node scripts/docs/generate-docs-index.mjs`).
Repo-level orientation and hard rules: [AGENTS.md](../AGENTS.md).

Public product docs are separate: `https://aglit.ai/docs`, rendered by
`packages/web-app/src/pages/DocsPage.tsx` from [`packages/cli/README.md`](../packages/cli/README.md).
Keep internal docs (hostnames, device IDs, credential locations) out of the web-app.

## Product guide

- [Chat timeline and presentation](chat.md)
- [Task chats and lifecycle](tasks.md)
- [Employee task routing](employees.md)
- [Notifications](notifications.md)
- [Terminal sessions](terminal.md)

Read the feature pages in [`.aglit/wiki`](../.aglit/wiki/index.md). They are ordinary markdown in this checkout. [Every feature](../.aglit/wiki/product/index.md) is grouped the way a person meets it. [Where the notes live](../.aglit/wiki/code/where-notes-live.md) says which older file matches which page.

The lists below are the working notes: procedures, devices, and credentials.


## Start here
- [Standing policies](agent-guidance/standing-policies.md) — full rules (former AGENTS.md body)
- Memories (`docs/agent-guidance/memories.md`, kept on Aglit computers only) — durable facts from past sessions
- [Operational reference](agent-guidance/operational-reference.md)
- [Product and tool architecture](agent-guidance/product-and-tool-architecture.md) · [Architecture overview](../architecture.md)
- [Tool preview translation protocol](development/tool-preview-translation-protocol.md) — proposed request, result and evidence contract
- [Workspace and task conventions](agent-guidance/workspace-and-task-conventions.md)

## Devices, access and SSH
- [Registered devices and phone streaming](registered-devices.md)
- [Managed deploy and device identity](agent-guidance/managed-deploy-and-device-identity.md)
- [Remote device auth](agent-guidance/remote-device-auth.md) · [Remote scope authorization](agent-guidance/remote-scope-authorization.md)
- [SSH over the private tunnel](development/private-ssh-tunnel.md) · [Private device routing](development/private-device-routing.md)
- [Chrome Remote Desktop access](agent-guidance/chrome-remote-desktop-access.md)
- Device reservations log (`docs/operations/device-reservations.md`, kept on Aglit computers only) — check before using shared phones/input
- [Daily device maintenance](agent-guidance/daily-device-maintenance.md) · [VM restart recovery](agent-guidance/vm-restart-recovery.md)

## Pipelines (build, release, deploy)
- [Repository Pipeline polling](agent-guidance/repository-pipeline-polling.md) — how runs start today
- [Package Pipelines](agent-guidance/package-pipelines.md) · [Windows handoff](agent-guidance/package-pipelines-windows-handoff.md)
- [Device-owned Pipeline handoffs](development/device-owned-pipeline-handoffs.md) — who owns which queue
- [pipeline-app README](../packages/pipeline-app/README.md)
- [Pipeline controller restart](agent-guidance/pipeline-controller-restart.md) · [Blocked status reader](agent-guidance/pipeline-blocked-status-reader.md)
- [Pipeline native releases](agent-guidance/pipeline-native-releases.md) · [Package build observation](agent-guidance/package-build-observation.md)
- [Persistent build areas](architecture/pipeline-persistent-build-areas.md) · [Agle disk budget](operations/agle-disk-budget.md) · [Disposable build storage](development/disposable-build-storage.md)

## Desktop and Host releases
- [GitHub installer releases](agent-guidance/github-package-releases.md) · [Customer installer release](agent-guidance/customer-installer-release.md) (large)
- [Host store distribution](agent-guidance/host-store-distribution.md) · [Host platform adapter](agent-guidance/host-platform-adapter.md)
- [Native Mac development](agent-guidance/native-mac-development.md) · [Native Windows development](agent-guidance/native-windows-development.md)
- [Release credentials](agent-guidance/release-credentials.md) · [Public release channels](agent-guidance/public-release-channels.md)
- [Windows Artifact Signing (Smart App Control)](operations/windows-artifact-signing.md)

## Mobile (iOS / Android)
- [Mobile package store workflows](agent-guidance/mobile-package-store-workflows.md) · [Store API submission](agent-guidance/store-api-submission.md)
- [Mobile CD version cadence](agent-guidance/mobile-cd-version-cadence.md) · [Store review status](agent-guidance/mobile-store-review-status.md)
- [iOS CocoaPods version probe](agent-guidance/ios-cocoapods-version-probe.md) · [Metro device development](mobile/metro-device-development.md)
- [Private Dev client (Aglit Dev)](development/private-tailscale-dev-client.md)

## Development environments
- [Development and validation](agent-guidance/development-and-validation.md) · [Development environment](agent-guidance/development-environment.md)
- [Staging environment](development/staging-environment.md) · [Native development](agent-guidance/native-development.md)

For shared app UI, use [`uiText`](../packages/runtime-ui/src/components/layouts/typography.ts) instead of introducing one-off font sizes. At the default text size, use 12px captions for helper text and compact chips, 13px controls for menu rows and search, 14px body text, 16px headings, and 18px section titles. Keep hit targets independent of text size.
- [Fresh OS bootstrap](agent-guidance/fresh-os-bootstrap.md)

## Debugging the app
- [Tool transport diagnosis](agent-guidance/tool-transport-diagnosis.md) · [Logging context](agent-guidance/logging-context.md)
- [Customer host protected-chat diagnostics](agent-guidance/customer-host-protected-chat-diagnostics.md)
- [Mobile browser debugging](development/mobile-browser-debugging.md) · [Managed deploy health](operations/managed-deploy-health-diagnostics.md)
- [Sunset the Host app](development/host-sunset-plan.md) — plan: one Desktop app with "this machine" and VM computers; store builds are VM-only
- [Host sunset inventory](development/host-sunset-inventory.md) — phase 1: every Host file marked keep, port or delete, with proof, removal order and estimate
- Remote access / streaming: [remote-access/](remote-access/) (worker architecture, reconnect, stream audio/input)
- [Direct device connections and team-removal audit](remote-access/direct-device-connections.md) — WebRTC DataChannel design, key revocation gaps
- Heap snapshots: `scripts/diagnostics/analyze-heap-snapshot.cjs`
- Model GSD index (minutes per intervention, ghost rate): [benchmarks/gsd-index.md](benchmarks/gsd-index.md) · `scripts/diagnostics/gsd-index.py`

## Cloud and cost
- [Cloudflare cost controls](agent-guidance/cloudflare-cost-controls.md) — new resources need explicit approval

## Codex / agent runtime
- [Codex memory harness](../scripts/codex/README.md) · [Codex native history recovery](agent-guidance/codex-native-history-recovery.md)
- Skills: canonical in [`skills/`](../skills/); listed with descriptions in [INDEX.md](INDEX.md#skills-skills)
