# Pipeline app

Pipeline owns private managed-device configuration, workspace presets, workspace exports and release operations. The desktop runtime receives the configured resources for its own enrolled device; it does not receive the complete fleet configuration as part of its code update.

`data/managed-device-workspaces.json` maps enrolled devices to their deployed workspaces; `data/managed-device-registry.json` binds device identities. `workspaces.config.json` selects the managed workspace builders. `workspaces/aglit` contains the private Aglit workspace definitions and assets. Company-specific agent presets have been removed. `data/generated-enterprise-workspaces.json` retains its legacy filename for deployed readers; it is now a checked-in identity/access roster, not generated company agent configuration. Public API builds consume that roster directly and do not compile private employee presets. `workspaces/defaults` builds/exports the shared sources owned by `root-workspace`. These directories are internal modules, not independent pnpm workspace packages; their `package.json` files only declare ESM interpretation.

- `pnpm --filter @aglit-ai/pipeline-app run build:managed-workspaces` compiles and exports the configured managed workspaces.
- `pnpm --filter @aglit-ai/pipeline-app run workspaces:defaults:build` builds generic default resources.
- `pnpm --filter @aglit-ai/root-workspace run build:tools` builds standalone tools into Pipeline's default resource staging directory.
- Device identity, account, registry and deployment commands formerly in managed-devices and managed-device-orchestrator now belong to this package.

Compiled resources live under `workspaces/<name>/dist`. Existing workspace IDs, source identities, archive names and update feeds remain stable. Public API generation and deployment consumers use these new build paths. Shared default tools and IC/Manager role profiles remain in `root-workspace`; private employee/workspace specializations stay here.

New operator secret stores default to ignored `packages/pipeline-app/secrets`. Existing ignored `packages/pipeline/secrets` and `packages/managed-devices/secrets` stores continue to resolve in place; this source migration does not read, copy, move or rotate credentials. `AGLIT_MANAGED_DEVICES_SECRETS_ROOT` explicitly selects a store; if multiple locations exist, selection is required. Never commit secret stores or publish this private configuration to the desktop release repository.

Pipeline build performance improvements are tracked separately in `docs/architecture/pipeline-build-performance-todo.md`.

Release builds share the persistent area/cache convention documented in `docs/architecture/pipeline-persistent-build-areas.md`; packages do not implement their own worktree cache copying.

## Deploy the Pipeline UI and configuration

The installed device Pipeline service polls registered Git repositories and discovers their committed package definitions. To run Pipelines with the existing checkout, use [repository Pipeline polling](../../docs/agent-guidance/repository-pipeline-polling.md). The legacy Package CD scheduler and installers are retired.

Pipeline UI changes ship through the Public API target. `pnpm --filter @aglit-ai/pipeline-app deploy:plan` describes the target without publishing. `pnpm --filter @aglit-ai/pipeline-app deploy` remains the package-owned release entry point.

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


## Employee execution

Package stages and command or agent workflows may select an employee:

```yaml
workflows:
  - id: verify-canary
    name: Fresh Windows setup
    agent: Verify the public installer and a fresh computer through the actual Host.
    runner:
      platform: win32
      employeeId: employee-ecc0ab8810cb1ebf
```

The selector resolves only within the controller's original key-bound workspace.
The selected employee runs on its registered laptop. Remote execution still needs
that destination owner's existing repository/pipeline authorization and binding,
including when both employees use the same platform. Unknown assignments or a
different bound destination are held. A workflow inherits its enclosing stage's
runner; specifying a new runner replaces that employee selection.

The original command-only PackageCD runner retains employee selectors in reports
and rejects unsupported selections when that step is reached. Ordinary Build and
publication steps proceed independently. Its sole employee-selected command
exception is Host `deploy:verify-canary`/`deploy:verify-production` on the matching
platform: these invoke the fixed physical public-installer qualifier, which must
verify the selected employee's original host, native owner and hardware. The
selector reaches that collector as `AGLIT_PACKAGE_CD_EMPLOYEE_ID`; it grants no
guest SDK or generic VM command. Agent workflows still require the registered
device task runtime; existing frozen command runs remain unchanged.

## Finite operator retries

An explicitly authorized CLI fallback using `--target <id> --retry <id>`
dispatches one admitted native attempt. After its durable `closed` outcome,
the coordinator stops admitting workers and drains the existing reservation;
it does not keep forcing builds of the same source on later polling cycles.
Busy admission may still wait. Held or interrupted native custody still needs
its original reconciliation and is never cleared to finish the command.
Normal continuous deployment, progression gates and other owners are unchanged.

## Dashboard reads

Package CD retains the manifest package name in each target's local release state.
Legacy states use the controller checkout's committed manifest for that package.
Status publication never reads an independent release checkout just to obtain its
display name: quarantining or retiring one failed target must not hide completed
releases from the other targets. This metadata does not alter release admission,
gates, retries or deployed-commit receipts.

The root package list and selected pipeline read the same current queue reports and
progression settings. Both show Blocked for a current failed build/release workflow
or disabled progression, Continuous deployment when every required stage and gate
is configured, current and enabled, and Unknown for incomplete or stale coverage.
Saved historical failures do not determine this badge. Mobile internal releases
alone do not claim production CD coverage. Native pages read the authored owners
`package-cd:agle` (Mac) and `package-cd:eglit` (Windows); Services and Mobile use
the Mac report. Target IDs, pending writes and progression settings remain scoped
to their report owner. Reports are never merged or rewritten in KV. Saved workflow
history loads separately.

Desktop/Host share one Source box branching into Mac and Windows lanes; Mobile
branches into Android and iOS. Each lane shows Build → Canary → Production with
compact status badges. Native verification stays in a dedicated Workflows box
after each release. Hosted services (Public API, Pipeline, Team, Web and Model
Proxy) show Build → Production and use the package's `default` deploy stage.
Local development servers and a model service's isolated preflight instance are
preparation details, not separate Canary release targets. Public API, Pipeline
and Team share one production Worker publication; Web's single deployment
publishes both production Pages sites. Model Proxy keeps its isolated candidate,
signed inference check and original-host promotion inside that one production
release command. The downward arrows themselves enable or disable their own
platform/stage, with existing operator, CSRF and revision checks. Missing gates
remain unavailable; a command already running finishes normally.
No retired controller dispatch or device-service control request runs.

The overview and selected page read once on entry and again only with Refresh.
Package reports load alongside employee-device discovery, and each available result
renders immediately. A selected employee device is checked first, with at most three
device reads in flight. The entire refresh has a 20-second deadline; expiry cancels
outstanding reads, retains completed results and identifies unavailable status.
Previously retained device results stay unknown until read again. Leaving the page,
losing access or starting a write cancels the sweep, so late results cannot restore
stale controls. Navigation, focus and device events do not start another sweep.
Progression writes keep the existing operator, CSRF, revision and runner gates.
Opening or closing the dashboard never starts or cancels a build or deployment.

Desktop and Host show Canary and Production GitHub releases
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

### Source choices in shared reports

Every package worker publishes the complete configured target set. For eligible
new-build targets, a reporter without its own source observation reads the
canonical committed branch through the existing read-only observer. A sibling
worker must not erase a valid source choice merely because its process did not
observe that target during admission. Failed observations remain unavailable;
this does not admit work, change gates, or weaken retained-failure checks.

A new-build selector may use the native runner’s separately recorded terminal
retry history for the exact saved retry ID and request timestamp. Earlier
occurrences are not attached to the current failure just to satisfy ingress.
Any reported running, deferred or interrupted recovery remains a hold; absent
or mismatched native history remains unknown. The native queue independently
checks recovery ownership before source preparation.

Active new-build admission re-derives the retained failure’s committed pipeline
plan from the current native configuration before comparing its saved signature.
The same canonical plan loader is used during admission. Raw target defaults
can omit command metadata; they are not a substitute for that plan. Original
state bytes, retained files, Git bindings and admitted source checks still hold.

The Mac desktop new-source checkout includes the canonical native release inputs
in addition to workspace dependency packages. The existing release-input reader
uses manifests from the selected Git revision, including shared public-API worker
sources imported by the desktop compiler. Input materialization does not alter
bundler privacy substitutions, artifact admission, or release checks.

## Command progress and external approval waits

Supporting command supervisors set `AGLIT_PIPELINE_PENDING_RESULT_VERSION=1`.
Commands that depend on pending results must require that capability before any
submission or successful exit, so an older runner cannot treat a wait as success.

Stages and command workflows can atomically replace the private file named by
`AGLIT_PIPELINE_RESULT_FILE` with a UTF-8 JSON object (mode `0600`):

```json
{"version":1,"message":"Waiting for Apple TestFlight review","pending":true}
```

Messages appear directly under the stage and in its saved output, with existing
credential redaction. While the command runs, updates are observed every two
seconds. A successful exit with `pending: true` keeps the stage pending and holds
dependent stages. The runner releases the closed command and checks the same
frozen command again after five minutes, preserving earlier observations across
controller restarts. Pending checks do not consume the failure retry budget.

A polling command must save its original operation ID and query/resume that
operation on subsequent invocations. It must not reserve another upload or repeat
submission. Once the external service confirms approval, publish a message without
`pending` (or with `pending: false`) and exit successfully. Rejection is an actual
command failure. A malformed final result fails the stage instead of advancing it.
A message never overrides a nonzero exit or uncertain native
closure, and never supplies an approval or bypasses progression controls.
