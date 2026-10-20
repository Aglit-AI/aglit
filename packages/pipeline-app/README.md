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

`pnpm --filter @aglit-ai/pipeline-app deploy:plan` describes the target without publishing. `pnpm --filter @aglit-ai/pipeline-app deploy` is the package-owned release entry point, called by the authorized Public API Pipeline adapter after common cached dependency preparation. Queue **Public API → Build and deploy** for the reviewed master revision in Pipeline.

The UI, policies and release catalog currently share the existing `aglit-public-api` Worker, authentication boundary and durable state. This command updates that existing deployment; it does not create a second Worker or reset operator policies, enroll devices, rotate secrets, publish private workspace data to the UI, or make the release repository public. The current Worker quarantine must be reconciled through Pipeline before another release can run. Per-job receipts, source revision and production verification remain owned by the existing adapter.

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

The operator page loads its snapshot on entry, navigation, return to a visible tab,
and after an operator action or explicit Refresh. It does not periodically reload
the full dashboard. Leaving or hiding the page cancels outstanding read requests;
command requests keep their existing execution and authorization semantics.
A page left open needs Refresh to show subsequent background changes.

Runner GitHub source observations and job coordination have independent lifecycles;
opening the dashboard does not start them, and closing it does not stop authorized
builds, lease heartbeats, or deployment safety checks. Source observation continues
at its existing one-minute cadence. Automatic read-only publication inspection
is idempotent per source head and original publication version; an expired proof
does not continuously append jobs. An operator can still request fresh inspection
explicitly, and existing freshness/ownership gates continue to hold publication.

Host history lookups use the partial `jobs_host_action_created` index, installed
before snapshot handling, so device and receipt filtering cannot scan unrelated
guest job history. Historical records and receipt selection semantics are retained.
