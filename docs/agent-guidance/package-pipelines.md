# Package-owned pipelines
> Readable guide: [Pipelines](../../.aglit/wiki/product/pipelines.md). This file remains the working note.


## Device-only persistence

Allen requires all Pipeline state to remain on authorized devices. Cloudflare
serves the existing authenticated, encrypted Remote Access transport; it must not
store Pipeline queues, gates, leases, definitions, logs, history, publication locks
or reporting mirrors. The current management UI uses the authenticated
`/users/me/remote-pipeline-devices` account route to discover authorized devices,
then `/remote-access/api/pipelines?deviceId=…` to read each device's encrypted controller.
Legacy `/api/pipeline` operations return terminal `410` responses without KV or
Durable Object access. Current Desktop publication uses npm with native custody;
Host and Mobile use their existing store pipelines. A missing legacy cloud lock
never authorizes a retained GitHub writer to publish.

Historical migration readers use only the private local archive at
`~/.aglit-ai/pipelines/legacy-cloud-archive/kv.json`. Missing or inconsistent
archives remain unavailable; they never fall back to Cloudflare. Importing history
does not start execution, release a gate or replace an uncertain original owner.
The original application KV values are included in the private retirement
archive. After export, the temporary `/api/pipeline/retirement-archive` download
returns `410` alongside the other legacy cloud endpoints.
Use `scripts/deploy/retire-cloud-pipeline-storage.cjs` to archive the Pipeline SQL
tables and allowlisted KV records. Delete Pipeline records only after verifying
their local archive and removing the original Durable Object binding/namespace.
The shared KV namespace and unrelated remote-access resources remain intact.

```mermaid
flowchart LR
  UI[Authenticated Pipelines UI] --> Proxy[Existing encrypted Remote Access proxy]
  Proxy --> Device[Authorized device controller]
  Device --> State[Device-local queues, gates, runs and logs]
```

No new or expanded Cloudflare resource, including free-tier resources or bindings
that create a resource during deployment, is authorized without explicit human
approval for that resource and purpose. See the root `AGENTS.md` rule.

A project owns its pipeline in `.aglit/pipelines.yaml`. The registered Git branch
supplies the source revision. A version 1 step runs a literal `command` or a `task`.
Commands use the step’s `employeeId`. Tasks declare `task.employeeId` and
`task.message`. A step's optional `workingDirectory` is relative to the repository
root. The default is the directory that owns the definition.

```yaml
version: 1
name: Library
stages:
  - id: build
    command: make build
    employeeId: 00000000-0000-4000-8000-000000000001
  - id: staging
    command: ./deploy staging
    employeeId: 00000000-0000-4000-8000-000000000001
  - id: production
    command: ./deploy production
    employeeId: 00000000-0000-4000-8000-000000000001
    manualApproval: true
```

The controller keeps a reusable local checkout and coalesces pending source
revisions. The build command decides what it can reuse on its runner.

Queue rule: pushing never cancels, one run works at a time, and a gate never
blocks newer commits. A pipeline keeps **open runs** (`openRunIds` in
`state.json`, newest first; `activeRunId` is the newest). While a run is working,
newer commits wait and coalesce: when it finishes, only the newest commit starts.
A run whose remaining steps all wait at a closed gate (manual approval or paused
stage) is parked: it does not count as working and holds no source lane, so newer
commits keep running earlier steps and the same step. In a pipeline whose
steps all sit in platform lanes (one root `parallel` group, such as Desktop and
CLI's mac and windows), a lane closes when its steps are all finished or parked
at a gate. A working run whose lane has closed lets the newest commit start;
that run's steps in a lane the older run still works in wait ("Waiting for run
… to close its <lane> lane"). A deployment of an existing candidate, or a bypass, holds only its platform when
every included step belongs to that platform and is still one of that platform's
steps in the registered configuration, even if the run was admitted under an
older one (since 2026-12-13: a Windows deployment no longer stops Mac builds).
A deployment spanning platforms, or one with a step the platform no longer has,
still blocks admission of another run until it closes or parks. Approvals stay bound to their own run.
Steps share a lane (one source directory, either the controller checkout or
a target's package directory) one attempt at a time; a run's later local step
restores its own commit first.

Each independent platform finishes its started work through the ungated
stages, then builds only the latest waiting commit. A Mac or Staging step
can start while Windows is busy. That step does not reserve a future Windows
build for the same commit. An iOS build that started still reaches TestFlight.
Approvals, retries, repairs and explicit deployments keep their original owners.
Pipelines with shared steps or cross-platform dependencies keep the whole run
together.

**Stage candidates.** A commit becomes a candidate for a stage when every stage
before it succeeded (`progressed`) or when a person bypasses the workflow
(`bypass`). The controller keeps the last 20 per stage in
`stageCandidates[stage]` (commit id, commit message, origin, deployments) and
the stage's current commit in `stageDeployed[stage]`. Each stage card in the
Console lists its candidates with **Deploy** / **Redeploy**; the CLI lists them
with `aglit pipelines candidates PIPELINE_ID [--to STAGE]` and deploys with
`aglit pipelines promote PIPELINE_ID --to STAGE --source COMMIT`. Deploying a
closed candidate starts a small run of that stage and its successors from the
candidate's frozen definition (`run.deployment`); `--rebuild` also reruns the
stages before it, for when a newer build replaced the artifact (deploy steps
check source-bound build receipts and fail rather than ship the wrong build).

Approval rules do not change: deploying to a manual-approval stage **is** that
stage's one-time approval for that commit, with the same request binding and
receipt as `promote`. A paused stage must be resumed first. **Bypass**
(`--bypass --reason TEXT`, or *Deploy another commit…* in the Console) deploys a
commit the workflow never progressed: it needs a reason, the commit must be on
the tracked branch and define the stage, a Pipeline workflow task can never
bypass, and every deploy/bypass is recorded in the run file and the bounded
`candidateAudit` log in `state.json`. Use a
source-bound artifact handoff when separate devices build and deploy a release.
The schema is `packages/types/schema/pipeline-config.schema.json`. The installed
Desktop generation supplies the controller through its signed updater.

Normal app profiles, including Staging, keep their queue beneath their own user
data directory. The original production Computer Use installation retains its
existing `~/.aglit-ai/pipelines/device` queue and history. Opening Staging must
not acquire that production store's worker lease.

## Queue execution

The scheduler observes each active run once per tick, records completed job
results, and starts pending jobs whose dependencies have succeeded and whose
gates are open. A failed job affects its dependants. An uncertain execution
waits for its original result; independent ready branches keep running. The
scheduler never retries an uncertain execution or marks it complete without its
result. Existing build outputs, logs and run history remain in place.

Queue failures do not create repair or cleanup agents. Previously admitted repair
tasks are observed until they finish, without new repair admissions or automatic
repair retries. Explicit retries and per-candidate production approval use the
existing controls.

When a Pipeline candidate fails and a newer revision has merged on the watched branch, use the latest merged revision for the next candidate. Confirm closure through the original run’s record, let the normal Pipeline pick up the new source, and verify the new run’s revision and approval status.

Use **Cancel run** to skip the selected run’s queued steps and retries. The
controller keeps observing any admitted or uncertain work until it has confirmed
closure. The run then becomes **Cancelled**, and a separately queued build can
start. Use **Cancel task** to request interruption of a specific agent workflow.

## Staging and explicit production approval

Staging deployment, TestFlight and internal testing run automatically after merges.
As of 2026-11-19 Pipelines are plain build and deploy commands: Host and Mobile agent
QA workflows are commented out, and post-deploy verify workflows (Public API
`staging-readiness`, Mobile and SDK `verify-production`, Mac App Store publication
wait) are removed. Desktop and CLI releases use the direct Mac and Windows
branches. Mac App Store and Microsoft Store publication are retired. Keep
historical receipts for reference and leave mobile releases unchanged.
Existing operator pauses remain authoritative.

Production boundaries declare `manualApproval: true`. In Account → Pipelines,
inspect the candidate source and staging results, then select **Approve** on the
production step only when Allen requests promotion. The step identifies the
candidate commit; approval is checked against the current control revision. Each
new build resets those approvals, including a previously enabled production gate.
Once any production boundary is approved, later merges preserve that candidate
while its remaining production steps or approvals are pending. That covers every
step the approved stage needs, not only the one right before it: an early
Production approval keeps its run's unstarted Build and Staging, including a
Build still queued on its runner (an approval was lost that way on 2026-12-14).
Approve each pipeline on its own. Public API and Web take minutes; do not hold
their approval until a Desktop release is ready (they waited 45 and 130 minutes
for one on 2026-12-16).
Approving one candidate never grants future candidates permission to publish.
Store review submission, npm publication and screenshot listing updates wait for
approval; do not cancel pending reviews or resubmit from a blocked-repair agent.
The installed controller must support the updated contract before these new
package definitions can execute. Older controllers reject the unknown field
rather than silently advancing production.

## Hotfix runs

A hotfix ships one commit that Dev already verified straight to Production
(gate G1, approved by Allen on 2026-12-17; see
[fast Production path](../development/fast-production-path.md)). Allen, or
whoever he asks to in chat, starts it:

```sh
aglit pipelines hotfix PIPELINE_ID --source FULL_COMMIT [--to mac|windows] [--reason TEXT]
```

- Starting it **is** the Production approval for that commit. A Pipeline
  workflow task can never start one; other agents start one only on Allen's
  explicit request.
- The commit must already be on the tracked branch (master). The controller
  refuses anything else, including Staging snapshot refs.
- Each lane gets its own run (`run.deployment.origin: 'hotfix'`): Build →
  Production → Publish CLI. Production needs only that Build. Build makes only
  the production identity (`AGLIT_PIPELINE_HOTFIX=1`), so the Windows Build is
  about half as long.
- Runners put hotfix steps ahead of other queued steps for the same source and
  wait only for the step already running (G2). They learn a run's origin from
  the controller (`aglit-pipeline-run-origin-v1`); when they cannot, the step
  is ordinary: a full build in normal order.
- The commit's normal run still builds and deploys Staging. If the hotfix
  shipped first, that run's Build does not build the production identity
  again, and its Production step finds the commit already published.
- Lanes do not wait for each other on a runner. Each lane has its own checkout,
  so the Windows Publish CLI runs on Brian while a Mac Build or Verify is
  running. Steps of the same lane, or of the same package (the two Publish CLI
  steps, which move the same npm tags), still take turns.
- Every other run keeps its manual approval. Real-device checks still apply:
  read the hotfix run's step logs on Mike and the npm readback, as for any
  Production release.
- Build steps log `desktop-build-child`, `desktop-build-phases` and
  `desktop-native-inputs` JSON lines. The last one is a hash of the native
  build inputs: two builds with the same hash could share native parts (G5,
  incremental Production builds, not built yet).

## Production delivery after merge

The registered scheduler follows repository changes and package specs without
waiting for legacy queue, gate or history adoption. Only the automatically
created `Waiting for verified adoption of original queues, gates and history`
hold is retired; explicit holds, current gates and admitted execution ownership
remain intact. Historical import is an optional reader and never a delivery gate.
Earlier migration checkpoints below describe the predecessor implementation.

The installed runtime reads optional private local build configuration from
`~/.aglit-ai/pipelines/execution.json`, validated against
`packages/pipeline-app/src/device-pipeline-local-execution.schema.json`.
It binds one repository to its standalone Node, operator files, native state and
package/branch/platform input descriptors. The detached command revalidates the
frozen configuration hash and exact environment.

A Staging runner with no `execution.json` writes one itself before its first
step, from its own layout: the newest standalone Node 22+ in `~/.local/runtime`
or on PATH, operator files in `~/.aglit-ai/pipelines/operator`, its Staging
state directory, and one native input per
`~/.aglit-ai/pipelines/native-inputs/<package>/<branch>.json`. Windows runners
write the Desktop input (`desktop-app/windows.json`, unsigned Staging builds)
themselves; the Host Windows input names machine assets, so place it at
`host-app/windows.json`. An existing `execution.json` stays authoritative. If a
runner cannot derive one, it refuses the step and says why. No running legacy controller,
original launch receipt or source-owned private parent is required. Existing
native descriptor and artifact qualification still belongs to each package.

Build leases are per invocation. Separate packages can build concurrently;
compiler worker limits such as `buildMaxProcs: 1` apply within each build.
Destructive maintenance retains its separate mutex. A missing ownership receipt
is recoverable only for an empty unborn source with all five original Git setup
commands positively closed; authored files, refs, indexes and uncertain commands
remain protected. Repository workspace manifests are validated before source
mutation, including Persona `apps/*/package.json` layouts.

Registered package Pipelines own normal production delivery after reviewed changes merge to master. The configured runner observes relevant changes, builds the selected source and advances through enabled release stages. Agents should verify that existing automation instead of starting a separate manual release. Preserve user pauses, progression gates and original execution ownership.

The [Mobile definition](../../packages/mobile-app/.aglit/pipelines.yaml) runs iOS Build → TestFlight → App Store, and Android Build → Internal testing → Google Play. Production publication follows store approval. A successful merge, local native build or TestFlight upload does not establish production availability.

For release questions, open Account → Pipelines in the authenticated [Console](https://console.aglit.ai/) and inspect the package's source-bound live run, stage outcomes and store/publication evidence. The consolidated settings view shares Console's origin, session and device keys. Verify that production actually serves this view; a working local Console or the older standalone dashboard does not prove production adoption. Report queued, running, blocked, uploaded and published states separately. A later source can include the merged change; verify ancestry. If the live reader is unavailable, say the release state is unverified rather than assuming it is idle because this chat did not start a build. Historical checkpoints below do not replace a current observation.

Manual deployment, retries, progression changes and release-hold overrides retain their explicit-request requirements. This delivery policy does not register a new pipeline, enable a disabled stage or certify an installed runner's health.

### Committed activation recovery

A `prepared` selection is not necessarily an uncommitted activation: the worker
can save its activation before the parent checkpoints `ready`. If that exact
activation also has a saved drain, reopen the selected installed worker, inspect
its actual owner custody and close through the normal handoff protocol. Admit the
installed successor only after the receipt, SQL closure and actual child exit.
Never replace this state using the uncommitted-activation recovery path. After
restoring a selected worker, automatic adoption must still reconcile the current
installed candidate; restoring an old worker alone does not finish adoption.

An interrupted parent can also leave a newer prepared intent over an earlier
committed activation of the same worker. When the exact prepared catalog digest
and generation still match, reopen the catalog's saved binding for the normal
drain/owner handoff. This path preserves nonempty repositories, queues and gates;
it never activates the stranded intent or uses the empty-catalog replacement.
Verify the worker-issued handoff receipt and actual child exit before successor
admission. A live prior parent or worker remains protected.

For the original Agle's empty-catalog case, the source-owned
`packages/pipeline-app/scripts/reconcile-agle-controller.cjs` supports
`--inspect <selection-sha256> <catalog-sha256>` and the explicitly authorized
`--close` equivalent. Run it on the original guest with the selected package's
bundled Node. It verifies the existing device identity, private snapshot hashes,
installed worker closure, empty catalog/external state and actual drain proof.
It never activates a worker or admits a command. The worker creates the handoff
receipt; the helper checkpoints that receipt and waits for actual worker exit.
Changed snapshots, nonempty work and uncertain closure remain protected.

Controller readiness and deployment automation are separate checks. On October
28, Agle's controller resumed after this guarded close, but its generalized
catalog had no repositories and the original deployment LaunchAgent was
explicitly disabled. Preserve that disabled state until restoration is
authorized; a cleared controller error does not prove a build or deployment.

## Assigned release runners

Allen assigned these roles on November 2, 2026. Configure new work through the
released Aglit CLI; preserve each computer's existing profile, employee identity,
original physical host and active command receipts. Allen cancelled Agle’s local
builds on November 2; keep local build admission disabled while provisioning the
assigned runners. Preserve the interrupted builds and receipts. These assignments do
not claim that credentials, disk capacity or authenticated runner bindings have
already been provisioned.

| Surface | Assigned computer | Execution policy |
| --- | --- | --- |
| Windows Desktop/CLI | Joe | Isolated native Windows build profile; preserve the employee runtime |
| iOS / TestFlight / App Store | Brian | Existing device SDK; no simulators |
| Android / Google Play | Mike | Use a separate Android lane and Mike's own compiler caches |
| Android emulator QA | Brian | Explicitly authorized task-owned emulator; stop after verification |
| Installer acceptance | Miki | Canary only; no source builds or development Host installs |

Run independent computers concurrently. Bound compiler workers on each computer
so native builds leave memory and CPU available for the interactive desktop.
Brian may run iOS builds and explicitly requested Android emulator QA when measured
memory and disk capacity allow it. Mike may run his separate Android lane alongside
other releases only while actual compiler, memory and disk capacity permit it;
otherwise wait without interrupting the existing owner. Reuse his
pnpm store and platform-specific Cargo, Gradle, CocoaPods and compiler caches;
never share mutable compiler outputs between computers. Keep one pipeline/run
view and one publication owner for each exact source, version and store target.
A runner must finish with positive native closure before its work is reassigned.
Mike needs disk headroom before admission. CLI installation on Miki must preserve
its submitted TestFlight Host and original canary identity. Joe runs the Windows Demo Host and released-installer acceptance alongside its separate native Pipeline build profile.

## Installed-app regression gates

Desktop's canary publication checks are followed by agent workflows on original
Agle that exercise the installed candidate on Miki (submitted TestFlight Host)
and Joe (released Windows installer). Host Mac upload runs Miki acceptance before
App Review; Windows retains its signed Joe acceptance and publication hold.
Mobile's TestFlight and Play internal releases run on an existing registered
physical phone before production submission. No build/source services run on
canaries and no simulators are permitted. These checks use the [canary acceptance
runbook](../../skills/aglit-remote-qa/references/pipeline-canary-acceptance.md).

Agent workflows may declare `acceptance: {target: miki}` (`joe`, `ios`, `android`
are the other targets). The frozen controller requires a complete source-bound
`aglit-canary-acceptance-v1` report after actual provider closure. A task that
finishes successfully while reporting a failed/blocked check, missing evidence,
or a different installed version fails that workflow and stops its dependent
promotion. Existing workflows without acceptance retain their current behavior.
Access/channel waits are distinguished from regressions in the saved case report;
neither is a passing test. Do not automatically retry a failed test on unchanged
source or replace the original workflow task.

The config/parser and installed controller must be released together before
claiming these gates are active. A merged definition or passing local fixture is
not proof of live task admission, device access or a passed installed-app journey.
Record the actual Pipeline run, canary build and evidence after activation.

## Pipeline definition

A `pipelines.yaml` defines one pipeline (`name` + `stages`) or a list of them
(`pipelines:`). Each pipeline is a straight sequence: stages run in order, and a
stage's workflows run after it and before the next stage. Independent targets,
such as iOS and Android, are separate pipelines in the same file, so one
platform's failure never blocks the other. A listed pipeline's `id` prefixes its
step keys (`ios/build`), which name its work folders and native inputs.

```yaml
version: 1
pipelines:
  - id: ios
    name: Mobile (iOS)
    stages:
      - id: build
        command: pnpm run build:ios
        employeeId: 00000000-0000-4000-8000-000000000001
      - id: testflight
        command: pnpm run deploy:testflight
        workflows:
          - id: acceptance
            task:
              employeeId: 00000000-0000-4000-8000-000000000002
              message: Open the deployed app and verify sign-in.
  - id: android
    name: Mobile (Android)
    stages:
      - id: build
        command: pnpm run build:android
        employeeId: 00000000-0000-4000-8000-000000000003
      - id: internal
        command: pnpm run deploy:internal
```

`parallel` is being retired: listed pipelines reject it, and existing
single-pipeline files keep it only until the controllers that parse them (the
Staging app on the repository's controller device) run a release that reads
`pipelines:`. Then the files move to lists and `parallel` is removed.

Each stage or attached workflow has one literal `command` or `task`. A command
can inherit its employee from the preceding stage in the branch, or from its
own stage when attached as a workflow. A task names its employee explicitly and
uses the device’s model settings unless it specifies `task.model`. Attached
workflows run together after their stage. The durable task runtime records task,
run and session references. Confirm the outcome of an uncertain command or task
before retrying it.

`retry: automatic` opts an individual command into automatic retry of a confirmed failure; the default is `manual`. Existing backoff and native-closure requirements apply. An absent process handle or a timer alone never proves command closure. Submission and publication commands must not be repeated without their actual native/store outcome.

The runner uses a reusable checkout on its assigned device. Build commands choose
which outputs to reuse. Runs record immutable source revisions, and the controller
stores queue, gate and task history locally.

The six original binary/service deployment configs are Public API, Web, Model proxy, Mobile, Desktop and Host. Pipeline and Team are shipped by Public API and remain dependencies of that pipeline rather than independently publishing the same Worker three times.

Approved store screenshots and their catalog live in
[`packages/store-screenshots/images/`](../../packages/store-screenshots/images/catalog.json).
Mobile and Host prepare the approved images on the matching store draft and
submit the listing with their existing store releases. The
[store screenshots package](../../packages/store-screenshots/README.md) describes
draft verification, receipts and continuation for locked placements.

An optional `watch` list narrows subsequent automatic source admission to literal
package-relative files/directories. An entry with a leading `/` names a
repository-root path instead (for example `/packages/shared-ui`, `/pnpm-lock.yaml`,
`/scripts/deploy`), so a package can watch the workspace packages and root inputs
its build reads. Without `watch`, every commit to the branch admits a new candidate.
Initial discovery admits the current source; the watch list filters later changes.
Older controllers reject `/` entries as invalid configuration, so add them to a
`pipelines.yaml` only after every device that discovers the repository runs a
Staging app that includes root watch support.
Inputs remain available in the frozen source; `watch` changes trigger selection,
not source custody or access. Native publishers always retain mandatory publisher
input freshness, and `selfUpdate: false`/existing operator gates still take priority.

```mermaid
flowchart LR
  Config[Committed package pipeline] --> Compile[Freeze config revision and command graph]
  Compile --> Queue[Package source admission]
  Queue --> Split[Parallel native branches]
  Split --> Command[Package script and bounded command logs]
  Split --> Agent[Existing durable employee task]
  Command --> Join[Following ordered stage]
  Agent --> Join
```

## Migration and acceptance

### Feature-sized release QA

Installed-app acceptance belongs to the candidate being released. Each agent
workflow names one `acceptance.feature`, its original `acceptance.target`, and
an earlier native `acceptance.candidate` command in the same branch. Workflows
run sequentially; promotion follows their successful closure. Existing operator
holds and Store approval remain authoritative.

The native predecessor saves a closed candidate descriptor containing source,
package, platform, channel, version/build and artifact SHA-256. The backend
resolves that descriptor before dispatch and checks it again against the final
single-case report. An agent cannot select a candidate by reporting two matching
versions. Remote dispatch uses the authenticated origin read bound to this run,
configuration, native attempt and receipt; missing capability blocks admission.

For newly admitted non-Iris QA tasks, the native adapter also checks the bound
task session after provider closure. Each passed case must cite an original
session screenshot in a successful device tool's native capture fields, within
that task run's timestamps. Prose, a URL in a tool title, another session's image
and a successful agent task alone are insufficient. This establishes capture
provenance; the feature action and visible result still need actual device QA.
Iris retains its separate native CLI lifecycle acceptance contract.

An agent workflow can select `agentModel: {provider: codex, model: gpt-6-luna,
reasoningEffort: low}` for that workflow alone. All three fields are required
when the override is present; unknown fields, a command workflow override and
unsupported effort values are rejected before admission. Omission inherits the
executing device's configured provider, model and reasoning effort. The override
travels in the frozen configuration to the native task; it does not rewrite
device or agent defaults. Confirm the actual run's recorded provider settings
and token usage before judging model cost or reliability.

Agent workflows time out after 5 minutes by default. Set `task.timeoutMinutes`
(an integer from 1 to 1440) to change it for that workflow. On timeout the controller
sends the same cancellation as a user cancel to the original task (local or
remote), waits for closure and then fails the step with "Agent workflow timed out
after N minutes without reporting an outcome". The run is not marked cancelled,
so the step can still be retried.

In Console or the standalone Pipelines viewer, open a workflow's acceptance
proof to inspect its feature status, candidate/installed build, source, task and
screenshot. Screenshot reads revalidate the saved report and use the original
device's encrypted asset transport. Failed and blocked observations remain
visible alongside the command logs; displaying a report does not approve a
release. Syntax checks or a locally rendered panel do not establish that the
installed controller adopted these changes or that a candidate passed on a
physical device.

The migration must retain old native lane IDs, source custody, active jobs, user gates and historical logs. A new registration begins held while a legacy execution owner still admits that package; active work is not moved or cancelled. Imported historical success requires its original exit/task evidence and source, never a newly fabricated attempt or success for the new config revision.

The launcher originally installed at controller-entry/b6bc9c14f91f0246f826a801338e7df65e6baab5 still requires automatic launcher-source adoption. PR #2204's child-controller policy and PR #2199's UI changes being merged does not establish installation. The separately prepared e114d0422bc93b2a3996a9bc504f89c538156490 refresh helper must not be replayed or run against changed bindings.

Acceptance requires device-authorized New Pipeline registration using the existing encrypted Remote Access transport, the rendered sequence/parallel/workflow UI and working logs, config adoption without altering an active run, native Windows routing on the original host, and migration of the six existing pipelines under Agle. Mobile acceptance uses real native command/store outcomes; unavailable reviewer text remains unavailable. Preserve historical GitHub Actions logs while removing current authored runtime references.

At initial implementation review, live native Public API, Desktop and Host workers were present on Agle. A subsequent read of the original ownership journal still showed Host running. No service/launcher changes had been made by this migration. The device runtime currently keeps this repository held until a controlled migration certifies adoption of original queues, gates and history; stopping the old launcher alone cannot authorize a fresh run. Host/Desktop release completion remains excluded; preserving their work does not.

## Remote viewing and registration

Projects → Pipelines keeps the project picker available and reads the selected
registered project on the chosen computer. The read uses the project ID and
matches repository records against the original project's Git origin. A separate
controller can verify the origin with the source computer over the existing
encrypted project catalog channel. It receives a digest and the exact project
binding. Setup runs on the original project computer. A held controller's local
history is viewable with a hold notice and disabled controls. Select the active
controller to view live runs.

The New Pipeline dialog selects an authorized employee device and a Git repository URL (SSH preferred), with an optional tracked branch. The device uses its existing SSH identity and host verification; the browser does not collect Git credentials.

The dedicated `GET /users/me/remote-pipeline-devices` account endpoint returns only freshly authorized device destinations and the authenticated account. The browser uses the shared scoped Remote Access transport to authenticate each destination, verify its enrolled identity, and decrypt its pipeline catalog. `GET /remote-access/api/pipelines?deviceId=…` routes the protected encrypted catalog read to that exact device; the old unscoped remote route returns `410`. Runtime definitions, run records, agent references, and terminal logs never become Worker-readable plaintext. Offline and unreadable devices remain explicitly unavailable.

The consolidated device middleware separately mints a pipeline management capability from the authenticated human and the device's canonical key-bound owner. Device viewing permission alone cannot register repositories, request new runs, or change deployment authority. Legacy Aglit release APIs retain their existing operator policy.

Current pipeline snapshots carry a bounded latest-run projection; history loads only when opened. An active run renders its frozen config rather than a newer config waiting for admission. Account changes and revoked device access invalidate the aggregate's device/run/attempt ownership caches. The shared browser transport keeps account/device identity pins and session repair behavior identical to the other remote surfaces.

```mermaid
sequenceDiagram
  participant Viewer as Pipeline browser
  participant Worker as Authorized remote boundary
  participant Device as Selected employee runtime
  Viewer->>Worker: List authorized pipeline destinations
  Worker-->>Viewer: Account and accessible device catalog
  Viewer->>Device: Verified signed encrypted scoped request through Worker
  Device->>Device: Admit device scope and separate owner management capability
  Device-->>Viewer: Encrypted definitions, runs and logs
  Viewer->>Viewer: Decrypt and render existing pipeline UI
```

## Mobile observation checkpoint — 2026-10-21 04:47 UTC

This checkpoint records read-only store and original runner observations, not a new release or completed pipeline migration.

| Platform | Authoritative observation | Limit |
| --- | --- | --- |
| iOS | App Store Connect returned version `1.2.13512`, build `393`, `WAITING_FOR_REVIEW`, with `releaseType: AFTER_APPROVAL`. Its retained upload checkpoint binds source `0340f72d1c3102cd0b066014c732a201f54dc31a`. | Automatic publication is configured; approval/publication has not happened for this candidate. No reviewer rejection text was returned. |
| Android | The already authenticated company Chrome profile showed production `v1.2.13644` (version code `93`) Active in 178 countries/regions. Publishing overview showed managed publishing off, no unpublished changes, and last publication October 20, 2026. | This is the existing live release. The newer retained `1.2.13656` candidate has no saved production-submission checkpoint; publication of that candidate is unverified. |

The original runner's later `6aa7a048cab8f0e6dc51a844d2aab6b2b433366d` mobile executions did not succeed: the iOS build recorded exit `1`; Android recorded `SIGTERM`. Their later store stages were not attempted. Existing deployment/source markers are insufficient to replace these command outcomes.

The existing Google Play read credential returned HTTP `403 PERMISSION_DENIED`. Store verification used the existing signed-in Chrome profile without changing credentials, access, submissions, or publication settings. The optional `observeStore(config, store)` internal reader preserves bounded HTTP/provider status and reason codes for diagnosis; it never returns provider messages, raw response bodies, credentials, or invented reviewer text. Inventory readers retain their existing explicit unknown-state behavior on unavailable observations.

Sources: [App Store Connect review submissions](https://appstoreconnect.apple.com/apps/6754395814/distribution/reviewsubmissions), [Play production](https://play.google.com/console/u/0/developers/6130251203413683381/app/4974019664912457771/tracks/production), original private package-CD state and retained candidate/upload checkpoints. These observations must be refreshed during live acceptance.

## Live migration checkpoint — 2026-10-21

The read-only canonical evidence reader successfully fetched all 20 original Agle gate selectors; five are paused. Native Desktop and Host owners remain active, and the original Eglit `Aglit-Package-CD` scheduled task is running. No launcher/task retirement, native authorization grant, migration activation or deployment has been performed by this work.

The live Public API pipeline still displayed the completed **New build: First cycle completed** card in its main view. The newer History cleanup and New Pipeline UI are therefore not live yet. Original command logs were readable: the iOS build exited 1 with **Existing App Store release must finish before a new mobile build**. This is the existing release-window guard, not an App Store rejection. The Android attempt recorded SIGTERM after real Gradle output; its termination reason has not been established.

The source audit found no tracked `.github/workflows` files and no current authored runtime Actions references in the pipeline/deploy/mobile/host scopes inspected. A fresh repository Actions-permission check returned 404, so the disabled setting has not been independently reconfirmed.

Native dispatch uses signed, encrypted requests between the same account’s enrolled devices with Anywhere Access enabled. The stored route binds the source and destination keys to the repository, branch, configuration and pipeline. The destination rechecks Anywhere Access before starting queued work and derives each command or instruction from the exact committed source. When delivery is uncertain, the controller keeps the original attempt and checks its receipt.

Original Agle adoption runs only after ordinary owner-authorized repository registration and positive retirement/idle evidence. Dependency-install gates inherit the original build gate; existing commands/workflows map to exact original gate selectors. Unmapped stages stay paused. A committed migration receipt must restore custody across API updates without reimporting or overwriting newer generalized runs, gates or queues. Windows work remains held until its original task, journals and native-input custody are independently transferred.

## Required parity and legacy removal

Allen explicitly requires exact parity and complete removal of the old pipeline implementation **after every pipeline is migrated and working live**. Source completion, merged commits, disabled predecessors, and successful compilation are not acceptance evidence.

| Boundary | Current evidence | Required before cutover |
| --- | --- | --- |
| Package-owned definitions | Six real configs compile; ordered lists, named parallel branches, command/agent workflows, cache directories and frozen plans are implemented. | Render and execute those exact definitions through the installed runtime. |
| Remote Access and New Pipeline | Generated contracts, browser bundle and focused runtime boundary compilation pass. | Actual authorized device/repository registration, encrypted reads, scope revocation and live UI/log verification. |
| Native build/cache/deploy behavior | Canonical source scopes, native capacity wrappers, install proofs and compiler/content caches remain in the source implementation. | Real command outcomes and signed artifact/dependency reuse on the original execution machines. |
| Existing control state | All 20 Agle gate selectors were readable; five are paused. The guarded importer retains original queues, revisions, histories and log evidence. | Import and compare every actual queue/gate/history/log, including Eglit's original Windows state. |
| Windows | Original physical-host identity and running task verified; generic guest execution is explicitly denied for the original repository. | Enrolled host-controller execution, original native input/signing/cache authority, durable receipts and companion state import. |
| Self-update | New scheduler belongs to the managed API runtime and has custody restoration code. | Safe predecessor retirement, installed managed-runtime adoption and verified independent package progress across updates. |
| Mobile | Existing iOS review state and Android live release verified; newer blocked builds and unattempted store stages recorded honestly. | Actual migrated command/store outcomes and configured automatic publication behavior; never invent reviewer text. |

After all rows pass, finalize the new durable state as the sole queue, gate, history and log authority. Finalization must remove the runtime dependency on original files, SQLite journals, old gate endpoints and migration readers. Retire old control routes before releasing that dependency so a late pause cannot be silently discarded. Then remove the obsolete launchers/tasks, config, source adapters, old runner/report credentials and compatibility code. Preserve imported historical evidence, original identity, and unrelated active work; historical GitHub Actions logs remain history.

Stage `metadata` rows carry generic labels, HTTPS links and text alongside optional `url`/`text` shorthand. They preserve multiple deployment URLs, release/store links and publication notes in the package config; they are display values, never evidence of release success. Repository links are projected by the backend against the frozen source and package path. The browser renders those values without provider-specific URL inference.

A bounded command comparison found exact original command order for Public API, Web, Model Proxy, Desktop macOS, Host macOS and original Desktop Windows. Mobile retains the same store verification implementation with explicit iOS/Android selectors. Original Host Windows has no predecessor target; it must remain visibly paused until explicitly configured and authorized.

Private configuration is a separate parity boundary. Both original mobile workspaces reference the very same existing production/local/mobile-local environment files as the canonical operator store (`samefile` verification; no secret contents were displayed). Frozen build sources must keep that private configuration/signing binding without copying keys or redirecting native source/project paths into the operator checkout.

## Controller integration checkpoint — 2026-10-21 07:03 UTC

All six package configs explicitly set `selfUpdate: true`. A newer tracked source/config becomes the latest pending source while an admitted run retains its frozen graph and commit. Package updates do not authorize replacing privileged controller code with code from an arbitrary registered repository.

The API source now composes the durable service through a separate controller worker and a stable parent facade. The parent retains canonical task/native adapters and execution custody across compatible worker changes. The candidate manifest includes the actual source/script/registry closure; readiness, durable state revision, original SQL closure and actual old process exit precede replacement activation. Reads remain available during bounded drains. Unknown retained work remains held rather than being replayed.

Every device bootstraps from its real packaged worker and native build receipt. Device Pipeline uses that verified installed controller; it no longer fetches or builds controller source from master. The legacy PackageCD launcher starts its configured installed watcher without allocating generation worktrees. Its durable watcher intent survives launcher failure and blocks replacement until original custody is reconciled. Existing signed native updates and positive underlying owner closure remain required. Historical source generations retain their existing recovery ownership; this policy does not certify installed adoption or cross-package live progress.

```mermaid
sequenceDiagram
  participant API as Stable device API parent
  participant Old as Current controller worker
  participant New as Verified candidate worker
  participant Native as Existing native updater
  API->>Old: Drain bounded controller operations
  Old-->>API: Frozen state and retained execution references
  API->>Old: Close SQL and acknowledge handoff
  Old-->>API: Actual process exit
  API->>New: Initialize exact state revision
  New-->>API: Readiness receipt
  API->>New: Commit selection and activate
  Note over API,Native: Installed parent promotion additionally requires execution owners closed
  API->>Native: Existing signed promotion after worker closure
```

Fresh canonical reads corrected the earlier incomplete 20-selector Agle observation: the original runner also reads seven build gates even when the UI adapter omits them. All **27 Agle** and **five Eglit** selectors were read. Five Agle gates and all four Eglit deployment/verification gates are paused; Eglit's build gate is enabled. A later read found the original Windows scheduled task disabled externally, while its latest canonical run still recorded running. Disabled task state alone does not certify command closure or handoff. No service/task retirement was performed by this task.

The actual registered Agle launcher environment was captured under installed RSA identity, native argv and kernel occurrence checks into an immutable private context receipt. Inspection exposed only names and digests. The names are the original OS/session settings plus the explicit memory override, with no API provider variables. The original Node executable remains `/Users/admin/.hermes/node/bin/node`. The receipt alone is not command admission or a completed migration; its exact private binding must be consumed by the trusted execution policy before cutover.

The retained Agle context has now been bound to the private active launch policy after reviewing its exact environment-name digest. This writes only the fixed private context policy; it does not change the original service, grants, queues or jobs. Local native package commands resolve that reference again in the detached supervisor and use the original standalone Node. Generic Git/source preparation receives a bounded session environment. Windows command context uses the original Limited task user's OS environment block with inheritance disabled and the protected task's exact PATH/Node, explicitly a fresh-task baseline rather than a historical process capture; that Windows source still requires actual read-only verification before handoff. Build-cache fingerprints now include bound operator-file provenance, loader/expansion inputs and the actual build runtime.

A subsequent read-only Eglit archive page listed eight canonical index records, eight run packets and seven log packets (previously six/six/five). The page enumeration completed for that read, with all five gates readable. Each parsed index and its digest is now retained as provenance, including alongside an unavailable run packet. This source enumeration is not a completed durable import, proof of native command closure or a migration certificate; the changing count requires fresh native/evidence validation at handoff.

Following the default-policy clarification, the parser now normalizes an omitted `selfUpdate` to `true`, and all six package files use that default without redundant opt-in lines. Only an explicit `selfUpdate: false` disables automatic new runs. Previously captured admitted plans keep their frozen source/config.

The latest read-only physical Windows observation at 07:19 UTC found the original task Running and enabled, with 13 finite/native candidate owners. This supersedes the earlier Disabled observation; those changes were external to this migration. Direct SSH for the original account currently has an elevated token, so the Limited-user environment inspector correctly refuses. No environment names/digests or idle certificate were inferred from that token or the earlier timeout. The existing enrolled Limited host-controller channel must supply the remaining context proof; no impersonation or replacement scheduled task is authorized by that observation.

## Incremental history transfer

The original adoption archive retains the exact private configuration bytes and their original digest, the native snapshot, frozen package definitions and canonical gate/index/run/log records. An internal archive request selects one target and the last committed cursor from those receipts. The API parent performs the bounded canonical read outside the scheduler's mutation lock; the worker rechecks the adoption receipt, request digest and cursor before publishing the page. No Remote Access endpoint accepts history writes or archive paths.

Page projection selects only actual run packets from that target while still validating the full original native snapshot. New occurrences enter the private all-history index under an uncommitted page digest. Immutable packet/index/log evidence precedes the catalog commit, and index visibility follows that commit; initialization repairs a crash between those last two steps. Existing original occurrences must retain their exact source/config/native-definition bindings and are never replaced by a page, nor are newer live runs, gates or source intents changed. Conflicting, unavailable or oversized pages retain the saved cursor for later inspection.

Enumeration completion remains distinct from full projection/log visibility and sole-authority finalization. The implementation deliberately leaves `historyArchiveComplete` false until those requirements are verified. Initial projections with partial evidence may still require enrichment from the retained complete page evidence; that limitation must be resolved before legacy removal. Companion Windows state transfer and authority finalization remain unfinished.

At 07:45 UTC the Android production UI still showed v1.2.13644 (93) Active in 178 countries/regions; managed publishing was off and last publication was October 20. The new App Store tab could not restore its session, and a bounded company-mail search returned no matching Apple/Aglit submission message for October 20–21. This does not establish a current iOS review outcome or a rejection reason. No release/store setting was changed.

The configured Agle LAN SSH route became unresponsive during source checks. The same VM remained Running on its original physical host; accessing its current Tailscale address with the existing SSH host-key alias restored access and the original private-key-derived device fingerprint was verified again. No VM, service, identity, queue, gate or production setting was changed. Interrupted source commands were inspected before continuation, and unconfirmed checks were rerun only after their source state was known.

### Automatic blocked-command repair

Package configurations default to original-device repair and owner notifications:

```yaml
repair:
  enabled: true
  notify: true
```

The existing controller admits one durable repair task per blocked command/run on
its original execution device. It reports task creation, verified repair, source
changes requiring a new run, unresolved blockers, and a failed repair retry through
the authenticated owner's task notifications. Delivery failures remain recorded in
the repair state; notification preferences still apply. Set `enabled: false` to
stop new repair admission, or `notify: false` to silence these notifications.

Repair preserves failed native receipts and frozen source. A source-bound structured
outcome, positive native closure, positive repair-provider closure, and verified
local evidence are required before one fresh ordinary command attempt. Unknown
closure permits read-only diagnosis. Uncertain task admission is retained without
replay. Normal capacity waits, operator pauses and Store review/processing do not
create repair loops. Missing original-device agent capability stays blocked; the
controller does not substitute another computer. Physical-host delegated commands
require an agent on that physical host; they cannot use a guest repair agent.

This behavior requires the updated installed Desktop/controller runtime. Merging
configuration alone does not activate it on older runners or prove notification
delivery. Installer canaries remain reserved for released-app acceptance, never
source builds or repair development.

Native Mac builds allocate an output directory for the build under the existing artifact root. Retained artifacts and publication readers do not consume a global four-slot admission pool. Existing outputs, receipts and reader records stay intact; native disk and workload admission still apply. Production promotion continues to require the candidate approval.
