# Pipeline app

Pipeline owns private managed-device configuration, workspace presets, workspace exports and release operations. The desktop runtime receives the configured resources for its own enrolled device; it does not receive the complete fleet configuration as part of its code update.

`data/managed-device-workspaces.json` maps enrolled devices to their deployed workspaces; `data/managed-device-registry.json` binds device identities. `workspaces.config.json` selects the managed workspace builders. `workspaces/aglit` and `workspaces/enterprise` contain the private workspace definitions and assets. `workspaces/defaults` builds/exports the shared sources owned by `root-workspace`. These directories are internal modules, not independent pnpm workspace packages; their `package.json` files only declare ESM interpretation.

- `pnpm --filter @aglit-ai/pipeline-app run build:managed-workspaces` compiles and exports the configured managed workspaces.
- `pnpm --filter @aglit-ai/pipeline-app run workspaces:defaults:build` builds generic default resources.
- `pnpm --filter @aglit-ai/root-workspace run build:tools` builds standalone tools into Pipeline's default resource staging directory.
- Device identity, account, registry and deployment commands formerly in managed-devices and managed-device-orchestrator now belong to this package.

Compiled resources live under `workspaces/<name>/dist`. Existing workspace IDs, source identities, archive names and update feeds remain stable. Public API generation and deployment consumers use these new build paths. Shared default tools and IC/Manager role profiles remain in `root-workspace`; private employee/workspace specializations stay here.

New operator secret stores default to ignored `packages/pipeline-app/secrets`. Existing ignored `packages/pipeline/secrets` and `packages/managed-devices/secrets` stores continue to resolve in place; this source migration does not read, copy, move or rotate credentials. `AGLIT_MANAGED_DEVICES_SECRETS_ROOT` explicitly selects a store; if multiple locations exist, selection is required. Never commit secret stores or publish this private configuration to the desktop release repository.

Pipeline build performance improvements are tracked separately in `docs/architecture/pipeline-build-performance-todo.md`.

Release builds share the persistent area/cache convention documented in `docs/architecture/pipeline-persistent-build-areas.md`; packages do not implement their own worktree cache copying.

## Deploy the Pipeline UI and configuration

The current package release queue builds and deploys integrated changes through the Public API target. `pnpm --filter @aglit-ai/pipeline-app deploy:plan` describes the target without publishing. `pnpm --filter @aglit-ai/pipeline-app deploy` remains the package-owned release entry point. See [package CD](../../docs/agent-guidance/package-cd.md) for current release ownership and progression controls.

The UI and release catalog share the existing `aglit-public-api` Worker and authentication boundary. Current queue reports and progression settings use the existing KV namespace. Historical controller records remain stored independently; their original device service is not a dependency of the current dashboard or queue.

## Frontend ownership

`src/` owns the Pipeline browser controller and nonce-protected HTML renderer.
`@aglit-ai/shared-ui/management` supplies the common page, theme, buttons, dialogs
and status badges used by Teams. `pnpm --filter @aglit-ai/pipeline-app build:ui`
compiles only this frontend to `dist/`; managed workspace builds stay separate.

The public API imports `@aglit-ai/pipeline-app/ui` after its existing authentication
and operator checks. Backend policy helpers and generated API route metadata stay
authoritative. The package rename preserves `/pipeline`, hosted URLs, flow IDs,
runtime state, device identities and historical release artifact directories.


## Dashboard reads

Package CD retains the manifest package name in each target's local release state.
Legacy states use the controller checkout's committed manifest for that package.
Status publication never reads an independent release checkout just to obtain its
display name: quarantining or retiring one failed target must not hide completed
releases from the other targets. This metadata does not alter release admission,
gates, retries or deployed-commit receipts.

The root page is a simple package list from the authenticated server's closed page
catalog. A selected pipeline independently reads the exact authored report owners:
`package-cd:agle` (Mac) and `package-cd:eglit` (Windows), with each owner's
progression settings. Services and Mobile use the Mac report. Target IDs, request
retention and gate writes stay scoped to their report owner; reports are never
merged or rewritten in KV. Native pages also read saved workflows separately. Source,
Build and configured deployment rows show the current
report's actual stages with compact state badges in the original bounded workflow
layout. Fresh active stages animate, with reduced-motion support. Build/deployment
activity remains independent of whether automatic progression is enabled.
The downward arrow entering each stage is its compact enable/disable control.
Source → Build is editable only when the runner exposes a build gate; unconfigured
native workflow arrows remain unavailable. Changes apply before the next command
and do not cancel a command already running.
No retired controller dispatch or device-service control request runs.

The selected visible page refreshes its small KV report every 15 seconds, on return
to a visible tab and after an action or Refresh. Hiding or leaving stops the timer
and cancels reads. An authentication denial stops automatic reads until reload.
Progression writes keep the existing operator, CSRF, revision and runner gates.
Opening or closing the dashboard never starts or cancels a build or deployment.

Desktop and Host always show Canary GitHub release and Production GitHub release
as their two publication targets, with their exact public repository links. Mac
and Windows are required build platforms within those targets. The workflow is
Publish canary →
Agle tool checks → Publish production → Demo update checks. These are planned
requirements, not synthetic jobs or deploy controls. A fresh queue report without
native targets says **Not configured · awaiting native activation**; unavailable
or stale reporting stays unknown independently for each platform. Mac freshness
cannot make missing Windows status current. Both owners must report the same
completed source and all four required stages before the whole native package
shows Deployed. The five vertical boxes are Build, Canary, Aglit team workflows, Production,
and Production workflows. Source metadata sits within Build. Platform-specific
progression arrows connect each subsequent box and retain their actual owner. Verification
stages show Checking, Passed or Failed according to their actual reported phase.

The collapsed Saved records archive retains the previous Feature acceptance, Host to VM control, Runtime
sanity check, Device cleanup and Release gates entries, registered team/device
context (not new deployment destinations), saved progression/rollback settings,
manual QA/release-window steps and
historical outcomes. The authenticated `GET /api/pipeline/workflow-history` reads
only existing saved policies and at most 100 jobs including linked workflows;
it exposes named outcomes, source and timestamps without raw errors, logs,
profiles, transports or keys. Historical controls remain read-only and never
affect the current queue badge. Existing records are neither migrated nor reset.
This read bypasses retired controller initialization, qualification probes, lease
expiry and wake logic. Missing tables return unavailable without hydration.
Current reports and saved history load independently, so either can remain useful
when the other is unavailable. No retired dispatch/control handler is reattached.
The outer device-authority wrapper serves this read directly from its preserved
cloud archive, even when execution authority was moved to the retired device.
It never forwards the archive read or initializes that device engine. Later
device-only records may be absent; the UI identifies this archive explicitly.
