# Package-owned pipelines

Each independently deployed package owns one `.aglit/pipelines.yaml`. The version-one JSON Schema is `packages/types/schema/pipeline-config.schema.json`. The public OpenAPI config types are generated from it by `scripts/sync/sync-pipeline-config-schema.cjs`; the dependency-free parser/compiler is `packages/pipeline-app/src/pipeline-config.cjs`.

Self-update defaults to true for every version-one config: omitting `selfUpdate` enables automatic runs when the registered Git branch changes this package or its config. The parser persists the normalized boolean, so no package needs an explicit opt-in. An admitted run keeps its frozen source/config; later observations coalesce to the latest pending source for that package while independent packages continue. Setting it false disables automatic new runs, while the current definition remains visible and an explicit New build can request it. Device controller software comes from the verified installed Desktop generation and its signed updater. The legacy PackageCD service runs its configured installed entry. Pipeline never creates controller source generations or Git worktrees; registering another repository never changes controller authority.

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
frozen configuration hash and exact environment. No running legacy controller,
original launch receipt or source-owned private parent is required. Existing
native descriptor and artifact qualification still belongs to each package.
On macOS, optional `macNotaryProfile` selects an existing local Keychain profile
for native children. Only the public profile name enters the frozen configuration;
passwords and Apple credentials remain in Keychain. Unknown settings are rejected.

The npm native publisher accepts the current selected signed build receipt and
performs the full native inspection without requiring the retired controller's
source-admission record. If an existing admission is present it is still checked;
without one, publication must pass normal latest-source relevance checks.
An explicit New build with the observed run ID can retire an idle failed run
only after every prior attempt has confirmed closure. Unstarted branches are
recorded as skipped; executing or uncertain work is preserved.

Native Mac dependency preparation uses the pinned standalone pnpm executable
from the official `@pnpm/exe` platform package, selected on the runner PATH. A
Corepack JavaScript shim does not satisfy the native package-manager image check.
Keep this tool installation under the Pipeline tools directory.

Desktop npm verification checks the qualified public runtime channel against the
selected inspected build. It does not require a managed fleet installation. Host
rollout and its device acceptance remain separate checks. Public Desktop builds
consume committed branding assets on both native platforms.

Build leases are per invocation. Separate packages can build concurrently;
compiler worker limits such as `buildMaxProcs: 1` apply within each build.
Destructive maintenance retains its separate mutex. A missing ownership receipt
is recoverable only for an empty unborn source with all five original Git setup
commands positively closed; authored files, refs, indexes and uncertain commands
remain protected. Repository workspace manifests are validated before source
mutation, including Persona `apps/*/package.json` layouts.

Registered package Pipelines own normal production delivery after reviewed changes merge to master. The configured runner observes relevant changes, builds the selected source and advances through enabled release stages. Agents should verify that existing automation instead of starting a separate manual release. Preserve user pauses, progression gates and original execution ownership.

The [Mobile definition](../../packages/mobile-app/.aglit/pipelines.yaml) runs iOS Build → TestFlight → App Store, and Android Build → Internal testing → Google Play. Production publication follows store approval. A successful merge, local native build or TestFlight upload does not establish production availability.

For release questions, inspect the authenticated [Pipelines dashboard](https://pipelines.aglit.ai/) and the package's source-bound live run, stage outcomes and store/publication evidence. Report queued, running, blocked, uploaded and published states separately. A later source can include the merged change; verify ancestry. If the live reader is unavailable, say the release state is unverified rather than assuming it is idle because this chat did not start a build. Historical checkpoints below do not replace a current observation.

Manual deployment, retries, progression changes and release-hold overrides retain their explicit-request requirements. This delivery policy does not register a new pipeline, enable a disabled stage or certify an installed runner's health.

### Low-capacity maintenance

The registered Darwin launcher admits its original source and closed ownership
before giving a low-space startup one nonallocating maintenance opportunity. It
then rechecks the unchanged capacity floor before starting its watcher. Existing
runner, package lanes, native custody and collector eligibility still apply;
unknown inventory or unresolved owners remain protected. A successful hourly
maintenance record does not suppress another visit below the native pnpm prune's
12 GB home-volume pressure threshold, while the 60-second retry throttle remains.
Ordinary healthy visits remain hourly. Stronger configured admission floors and
original physical-host checks remain enforced; a maintenance visit does not
guarantee recovery to those floors. Actual recovered bytes and installed native
execution must be verified separately.

The Darwin idle guardian proves the existing heavy-owner boundary first, then separately walks up to the canonical PackageCD caller above it for prune only. Both native PID/birth/argv chains remain live owner checks throughout the operation. A bounded missing, foreign or changed caller still defers cleanup; a maintenance visit or source merge does not prove pruning or recovered space.

The current idle guardian derives every configured and current build-source root from the original read-only journal. It retains each native directory identity and checks all roots, the CAS and metadata cache with its own frozen native auditor before and after pruning, alongside the continuous package-manager writer census. Retained sources need no helper upgrades: changing an old source would invalidate its frozen build provenance. Missing or changed roots, changed journal selection and any native use still defer pruning; this grants no source or graph retirement authority.

### A new Host cycle after a closed failure

An original Host checkout can already have advanced for installed-controller maintenance while its target still retains an older, genuinely closed command failure. The ordinary Darwin Host successor archives that exact failure unchanged and binds the current clean checkout's native directory identities and held Git HEAD/index controls to its real, unadmitted package worker. This is a new source cycle; the receipt does not claim how the old failed source advanced or authorize retrying it. Original predecessor closure, recovery ownership, build gates, capacity and the normal exact fetch/fast-forward remain required. Unknown closure or changed source controls preserve the failure.

A Darwin `host-mac-store` target can also begin a **new native build cycle at the same source** when the only full release-signature change is its native-input selector. Both original and replacement selectors pass canonical native-input admission; their vendor resources and all release descriptor fields must match except a strictly higher Apple build number. The new Store work and controller output must be entirely absent. The original failed state is archived byte-for-byte with a typed native-input-cycle receipt, a positively closed per-target native predecessor, and the actual unadmitted package worker. Recovery, build gate and capacity checks still apply. The exact original provisioning bytes are retained for continuity; normal packaging separately qualifies the current company/distribution signature and profile. Other signature changes, partial replacement outputs and unknown native closure remain held; this never retries or overwrites the old output.

### Committed activation recovery

A `prepared` selection is not necessarily an uncommitted activation: the worker
can save its activation before the parent checkpoints `ready`. If that exact
activation also has a saved drain, reopen the selected installed worker, inspect
its actual owner custody and close through the normal handoff protocol. Admit the
installed successor only after the receipt, SQL closure and actual child exit.
Never replace this state using the uncommitted-activation recovery path. After
restoring a selected worker, automatic adoption must still reconcile the current
installed candidate; restoring an old worker alone does not finish adoption.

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

## Pipeline definition

Lists run in order. A list entry is a command stage or a `parallel` object whose user-named branches each contain another ordered list. The following list entry joins every branch. Branches are execution paths, not deployment metadata. IDs identify commands inside their branch path; display names can change independently.

```yaml
version: 1
name: Mobile
cache:
  directory: ~/.aglit-ai/pipelines/mobile-app
stages:
  - parallel:
      ios:
        - id: build
          runner:
            platform: darwin
          command: build:ios
        - id: testflight
          command: deploy:testflight
          workflows:
            - id: verify
              command: verify:ios:review
            - id: acceptance
              agent: "Open the deployed app and verify sign-in."
      android:
        - id: build
          runner:
            platform: darwin
          command: build:android
        - id: internal
          command: deploy:internal
```

A stage's `command` names a script in that package's `package.json`. A workflow has exactly one `command` or `agent` instruction. Workflow lists are sequential and remain attached to their owning stage. Agent workflows use the employee's existing durable task runtime and retain original task/run/session references. Task completion is not a terminal exit code. An uncertain command or task is not successful and must not be replayed merely because its observer restarted.

`runner.platform` selects the required native platform and carries forward within that sequence. It does not grant access to another device or relocate an employee. Agle can own a repository registration while Windows work remains on its original registered Windows machine.

`retry: automatic` opts an individual command into automatic retry of a confirmed failure; the default is `manual`. Existing backoff and native-closure requirements apply. An absent process handle or a timer alone never proves command closure. Submission and publication commands must not be repeated without their actual native/store outcome.

`inputs` entries resolve relative to the owning package and supplement package/workspace dependency inputs. The config itself, lockfiles and package command definitions are build inputs. The cache directory is local to each execution device and is namespaced per pipeline/branch. Source snapshots and run plans remain bound to immutable commits; queue, gate and task history is durable state, not disposable cache. New configs include a visible Dependencies stage using a frozen filtered install and the existing dependency-install reuse proof. Build commands reuse one standalone source checkout per target/branch and platform/architecture/Node ABI under their original execution custody. They advance the frozen source in place only after predecessor closure, preserve ignored dependencies/compiler outputs, and refuse authored edits. Commit changes must not allocate another source or dependency tree. Existing admitted legacy sources retain their original recovery bindings. Content stores and platform/architecture/Node-scoped compiler caches persist across source revisions; native artifact and installed dependency-tree reuse retain their original signed job/lane authority.

The six original binary/service deployment configs are Public API, Web, Model proxy, Mobile, Desktop and Host. Pipeline and Team are shipped by Public API and remain dependencies of that pipeline rather than independently publishing the same Worker three times. The separate [Store screenshots](../../packages/store-screenshots/.aglit/pipelines.yaml) agent workflow runs on Agle without building app binaries.

### Image-only agent delivery

Approved iPhone, iPad, Android, Mac and Windows images live in
[`packages/store-screenshots/images/`](../../packages/store-screenshots/images/catalog.json).
Its catalog specifies order, captions, locale and device groups. The package
Pipeline prepares the pack and runs an Agle agent using the store-screenshot skill.
It reconciles existing uploads, updates only changed groups, saves and reads back
actual placements, and submits screenshot-only metadata through normal store review.
Locked reviews are deferred in the same task; automatic delivery does not cancel
certification or alter existing release settings. Read the package README for
receipts and the distinction between library staging, placement and publication.

An optional `watch` list narrows subsequent automatic source admission to literal
package-relative files/directories. The image pipeline uses `watch: [images]`, so
code, root dependency and definition-only changes update its definition without
starting a delivery run. Initial discovery still admits the current pack once.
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

The migration must retain old native lane IDs, source custody, active jobs, user gates and historical logs. A new registration begins held while a legacy execution owner still admits that package; active work is not moved or cancelled. Imported historical success requires its original exit/task evidence and source, never a newly fabricated attempt or success for the new config revision.

The launcher originally installed at controller-entry/b6bc9c14f91f0246f826a801338e7df65e6baab5 still requires automatic launcher-source adoption. PR #2204's child-controller policy and PR #2199's UI changes being merged does not establish installation. The separately prepared e114d0422bc93b2a3996a9bc504f89c538156490 refresh helper must not be replayed or run against changed bindings.

Acceptance requires device-authorized New Pipeline registration using the existing encrypted Remote Access transport, the rendered sequence/parallel/workflow UI and working logs, config adoption without altering an active run, native Windows routing on the original host, and migration of the six existing pipelines under Agle. Mobile acceptance uses real native command/store outcomes; unavailable reviewer text remains unavailable. Preserve historical GitHub Actions logs while removing current authored runtime references.

At initial implementation review, live native Public API, Desktop and Host workers were present on Agle. A subsequent read of the original ownership journal still showed Host running. No service/launcher changes had been made by this migration. The device runtime currently keeps this repository held until a controlled migration certifies adoption of original queues, gates and history; stopping the old launcher alone cannot authorize a fresh run. Host/Desktop release completion remains excluded; preserving their work does not.

## Remote viewing and registration

The New Pipeline dialog selects an authorized employee device and a Git repository URL (SSH preferred), with an optional tracked branch. The device uses its existing SSH identity and host verification; the browser does not collect Git credentials.

The dedicated `GET /remote-access/api/pipelines` aggregate endpoint returns only freshly authorized device destinations and the authenticated account. The browser uses the shared scoped Remote Access transport to authenticate each destination, verify its enrolled identity, and decrypt its pipeline catalog. Supplying `deviceId` routes the protected encrypted catalog read to that exact device. Runtime definitions, run records, agent references, and terminal logs never become Worker-readable plaintext. Offline and unreadable devices remain explicitly unavailable.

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

Generalized native dispatch now uses signed encrypted endpoint requests plus a distinct target-owner grant bound to the source key, workspace, repository, branch, config and pipeline. Terminal commands and agent instructions are derived again from the exact committed source at the destination. Queued grants are revalidated immediately before opening execution; uncertain delivery retains the original attempt instead of replaying it.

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

## Original Mac host custody

The managed Mac Host can answer an original guest's private custody challenge
through its existing administratively enrolled SSH transport. The guest signs
the nonce and boot-session request with its existing device key. Native Host
validates that proof against its root-owned enrollment, collects the same bounded
process/cwd inventory as the original fence, and signs only the closed custody
namespace with the existing host-to-guest SSH key. The guest verifies its pinned
public key, original physical UUID and immutable root-enrollment digest, nonce,
boot session and five-second freshness before accepting an
inventory. Command lines, paths and credentials stay on the host; only a count
and digest cross this boundary. Any active or unconfirmed owner still holds
adoption. Missing native support retains the prior authenticated SSH path;
invalid or stale native evidence never authorizes fallback.

```mermaid
sequenceDiagram
  participant Guest as Original guest custody fence
  participant Host as Root-enrolled native Host
  Guest->>Guest: Persist nonce and boot-session challenge
  Host->>Guest: Read challenge over enrolled SSH
  Guest-->>Host: Device-key signature
  Host->>Host: Verify enrollment and collect native inventory
  Host->>Guest: Signed bounded observation over same SSH
  Guest->>Guest: Verify host key, freshness and zero owners
```

The Host owns and joins its observer children during normal cleanup, and resumes
the observer after a vetoed quit. This requires an actual signed Host update;
syntax, signature diagnostics and a running guest do not establish that the
native observer is mounted or that original queue adoption has completed.

If the native installer stops at its historical inactive-payload cap, rerun its
same exact installer/manifest/enrollment inputs with `--inspect-history` instead
of `--launch` and `--history-plan` pointing to a private closed plan. The plan
pins only the named stages, inode identities, entry/ack hashes and current native
owner digest; it grants no retirement authority. This read-only path returns the closed
`host-installer-history.schema.json` record and exits 75. Retain that output in
the original task's private Pipeline maintenance directory. It binds each exact
stage inode, signed payload entry, old quiescent acknowledgement and the current
native Host process/socket/enrollment without copying the socket capability.

An old Host's quiescent acknowledgement does not prove that its installer and
all descendants finished. This inspection deliberately records
`historicalDescendantClosureVerified: false`, preserves every payload and keeps
the installer cap. Neither elapsed time, an absent PID, a newer running Host nor
an empty current path-reference search supplies missing historical terminal
ownership. A stage without that original lifecycle evidence remains held;
moving it out of the Applications directory is not reconciliation.

## Retained native pnpm namespace recovery

A successful pnpm child is separate from its custody wrapper's final reference
check. If a Desktop or Model dependency attempt retains the original store and
metadata locks after its wrapper closes, inspect the exact retained attempt:

```sh
python3 scripts/deploy/recover-native-pnpm-owner.py <attempt-id>
```

The recovery accepts the original joined Desktop or Model install shape, or an
interrupted pre-prune visit with three package-manager discovery commands and an
optional fourth exact Node `writerRoots` query. Every recorded command must have
joined successfully. A fifth command, prune result or unknown member protects
the interrupted prune. Its frozen controller inventory must still match every
original writer root; held native identities and complete process/open/mapped
closure protect those roots through each namespace rename. It checks the private
unchanged records, original
protocol hashes, kernel process absence, a complete package-manager census and native
store/cache references. Live, reused or uncertain processes and other command
shapes remain held. Use `--apply` only after inspection succeeds. It records the
intent and renames the exact closed owner directories (including the bound outer
retention owner for prune), retaining all owners
and every original receipt. Repeating that exact recovery settles its own prior
claim; it does not delete cache contents, accept the old install, create a native
closure receipt, report a successful prune, or authorize source retirement.
Capacity recovery still requires a new ordinary guarded prune. Resume through
normal Pipeline
admission afterward; a wrapper failure never becomes a successful release.

Native pnpm idle maintenance first retries qualified namespace recovery. A closed
Desktop or Model install, or an interrupted idle prune with exactly its three
joined discovery commands, can release its original namespace locks only after the
recorded caller, guardian and children are absent and a fresh native reference
census passes. For interrupted prune, the exact outer retention store owner is
also retained by exclusive rename. Original records and payloads stay intact;
recovery neither accepts an install nor authorizes source retirement. Unknown
commands, incomplete child joins and live owners remain protected.

A retained native owner may predate the installed controller. Recovery loads
only its exact committed native protocol after verifying the request-recorded
SHA-256; never update the retained source or accept a newer interpretation.

Install attempts that closed exactly version/store/config discovery without
starting installation use the same recovery path for the existing frozen Public,
Web, Desktop and Model producer grammars. Any additional or incomplete command
record stays protected unless its separate install recovery is explicitly supported.

### Independent builds during original queue adoption

Original adoption fences queue admission, not all native activity on Agle. The retired launcher, exclusive original dispatch leases, active-owner rows and unresolved snapshot records remain mandatory checks. The process inventory holds on original queue controllers, detached pipeline supervisors and host takeover; unrelated finite builds, development shells and browser helpers do not own the whole repository. Each command still uses its original target/source, native resource admission and publisher guards. Existing jobs are neither stopped nor moved by adoption.

The v1 enrolled Host census is deliberately broader: a fresh verified zero is sufficient, while a fresh verified nonzero uses the existing authenticated SSH inventory to distinguish queue admission from independent work. Invalid or stale signed observations still deny admission without fallback. Never clear original journals, gates or receipts to enable concurrency.

A journal build intent marked `active` can outlive a failed command. Adoption may retain that intent as closed history only when the exact source and state digest bind a terminal blocked run, explicit native-command closure, complete terminal attempt timestamps, and a matching original dispatch worker birth/exit with its `workflow-closed` event. Preparing, live, incomplete or unmatched intents remain held. This classification never rewrites the original intent or invents success.
