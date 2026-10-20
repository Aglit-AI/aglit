# Pipeline native releases

Pipeline build scratch belongs under `~/.aglit-ai/builds/pipeline/`: each job has
`jobs/<job-id>/source`, `outputs`, and an ownership manifest `build.json`. The
bounded reusable committed-source cache lives under `cache`. Operator configuration
may set an absolute `buildDirectory`. Legacy candidates remain readable in place;
new builds do not write generated output into employee source worktrees.

Sealed candidates and admitted release archives remain in Pipeline state, outside
the scratch folder. After native archive admission succeeds, the runner removes
only that job's isolated `outputs` directory. It retains the source checkout,
job manifest, sealed candidate and admitted archive. Cleanup must preserve active
builds, source edits, release pins and installed rollback generations. An `admitted`
build manifest is evidence that its standard archive was verified, not
authorization to delete a release.
Heavy build leases share one machine lock root regardless of scratch folder;
changing an output directory must never admit a second simultaneous heavy build.

Manual **Clean builds** requests use the existing device-bound Pipeline cleanup
task with a per-run build-only objective. Automatic pre-deploy maintenance retains
the capacity objective. A verified active cleanup run receives an exact task/run/chat
follow-up instead of a duplicate run; paused or unknown runs remain protected.
Quarantined deployment commands do not prevent independent scratch cleanup, but
running device operations, concurrent maintenance and all native release pins remain
protected. Cancelled deployments keep their history without showing failed gates as
current deployment blockers.

Build selects a registered Staging device and produces its native platform without deploying it. A native runner claims only jobs for its platform; legacy claims default to macOS. The ingress and generated API contract accept the same platform enum and reject unknown inputs.

A sealed candidate targets only devices for its admitted platforms. An explicit incompatible device is rejected. Demo promotion requires every Squad device on those platforms to have served that exact candidate and passed post-deploy sanity. Independent native candidates never borrow another candidate’s canary proof.

Queued top-level commands can be cancelled through Pipeline using their exact observed update revision. Running, dispatching, uncertain and active workflow operations cannot be cancelled through this control. The cancellation and operator are retained in job history; device processes and native maintenance tasks are untouched.

An operator may record a capacity-only exception for one deployment and device after its sanity workflow succeeds and a fresh guest sample proves it is below 50 GB. This preserves the cleanup task and its native approval, does not claim completion, and retains the native installation disk, signing, identity and health checks. Stale or unavailable capacity and non-cleanup workflows cannot use this exception.

Cleanup workflows ship the canonical `skills/aglit-computer-cleanup/SKILL.md`
and their native compiler collectors from the same reviewed runner source. Each
file is hash-verified and stored immutably under the device maintenance tools
directory for that commit. Artifact-only devices read that shipped code directly;
they need no repository clone or preinstalled development skill catalog. Continue
cleanup reuses the exact original task/run/chat and preserves paused runs and
pending native approvals. New requests record their original workflow job IDs.

A standalone operator Continue cleanup may reopen the original active cleanup
task after its provider turn paused with no wait reason, condition or pending
input/approval. It uses the normal task continuation API and exact run/chat.
Automatic deployment workflows and explicitly paused task records retain their
pause; conditional, blocked and unknown durable states are not resumed.

A failed iOS preparation may reserve an empty private `outputs/native` directory
before compilation starts. Recovery treats only that exact empty layout like an
empty output directory, after the existing frozen source, source-owner, idle lane
and Apple absence checks. This reservation precedes recipe creation and source
admission; the exact generated API route file and pre-existing local compiler
cache may remain in the retained source. Authored inputs and native metadata
must still match frozen Git. Recovery never reuses or removes these caches.
Files, archives, upload markers, additional entries,
symlinks or non-private directories keep the original job quarantined. The old
preparation stays in place; a new release builds from its selected frozen source.

A resource attempt rejected before source-lane admission can retain only an empty
output directory and its acknowledged lifecycle record. The inspector uses a
point read of that exact record, its source/job/completion revision, absent native
owner, and zero admitted children or lane to report no preparation. Unknown or
changed records, extra files, active owners and any admitted native child retain
quarantine. This ends only the stopped attempt and never certifies publication.

A source-only preparation may also retain the modern resource lifecycle record
beside its provenance. Recovery requires its exact acknowledged failure revision,
finished original owner, closed and absent native children, bound idle source lane,
and no publication settlement or receipt. The adapter marks publication pending
before dependency installation; that intent alone never proves an upload. Existing source-owner,
frozen Git, native identity and empty output checks still apply. The record is
preserved; recognizing it does not authorize candidate reuse or publication.

Stopped Android attempts expose a read-only preparation check. It releases only a
finished original failure with acknowledged completion, absent owner and children,
exact frozen Git and native identity, a bound idle Android lane and empty outputs.
Provenance, source-owner and lifecycle records are reread before reporting. Any
artifact, changed source, extra file or active/unknown process retains quarantine.
Publication remains unknown; the check never adopts, retries or certifies a Play
upload. A new release still requires the normal policies and immutable source.

The native source observer can verify `--verify-mobile-source <exact SHA>` for a
revision still present in GitHub's current bounded master history. It fetches that
revision's actual mobile adapters and reports only its verified capabilities;
the observed master head stays unchanged. This allows a retained frozen release
to be retried without forcing a new source/dependency generation. It does not
claim a job, bypass policies or borrow another revision's release capabilities.

Mobile automatic targets remain pinned across unrelated master changes. A real
mobile dependency/source change advances the target normally. Scheduling an older
pin still requires its exact SHA in fresh verified master history and the adapter
capability observed for that SHA; omitted optional capability fields retain only
the same commit's prior observation, while explicit false revokes it.

Mobile Production has an independent **App Store publication** choice. With
automatic mobile delivery enabled, `manual` submits the supported iOS build for
Apple review with manual publication; Android retains its paired internal and
production delivery. `after-approval` also authorizes publication after Apple
approval and requires the source's verified automatic-publication capability.
Existing policies without this field retain their after-approval behavior. Only
the existing authenticated operator configuration control may change the choice,
and only for mobile Production. Omitted fields preserve an existing choice.
Changing to manual blocks automatic-publication jobs at admission and subsequent
authorization; it does not rewrite a store version or claim a prior publication.
Apple review, source capability, native custody, policy and quarantine gates still
apply. Upload, review submission, tester availability and publication remain
separate evidence.

```mermaid
flowchart LR
  Source[Verified mobile source] --> Gates[Existing native and release gates]
  Gates --> Build[Signed build and TestFlight]
  Build --> Review[Apple review submission]
  Review --> Approval[Apple approval]
  Approval --> Choice{Production publication choice}
  Choice -->|manual| Operator[Operator publishes in App Store Connect]
  Choice -->|after-approval| Store[App Store publishes]
  Gates --> Android[Same Android bundle to internal and production]
```

After operator reconciliation proves an automatic attempt stopped idle with
absent/source-only preparation and no Apple build (or no Android publication
claim), CD may create a distinct retry job. Original failures and inspections
remain immutable. Active, uncertain, retained artifacts and verified publication
never trigger this retry. Each retry needs its own failure inspection before
another attempt; ordinary native admission, policy and quarantine gates apply.

Native pnpm 12 defaults to cloned package files. Mobile installs explicitly use
`--package-import-method=hardlink` and include that choice in their dependency
fingerprint, sharing package content across source revisions. The idle build
listener may use `pnpm_config_package_import_method=hardlink` while older frozen
runner tooling remains enrolled. The `npm_config_` variant was ignored by the
installed native manager; verify real file link counts rather than config intent.


Guest desktop continuous deployment uses the existing desktop transition policies.
Enabling automatic Staging delivery admits an exact current-master managed-shell
native build through the canonical Mac GitHub workflow. Production automatic
delivery promotes that same sealed platform candidate after every original
Staging device has passed its deployment-bound post-install sanity and native
feature acceptance. Cleanup, source/signature admission, native approvals, manual
QA and release-window gates remain authoritative. Native feature checks retain
original audited execution ownership and their visual/manual acceptance gaps.

Each platform has an immutable rollout and original physical-host/device bindings.
A changed head never replaces an active or uncertain attempt; closed failed builds
require a later explicit desktop policy revision before a retry. Failed or unknown
deployment outcomes remain held for their original recovery. New native candidates
do not infer a managed-runtime baseline from a legacy installed guest.

The current desktop build workflow is Mac-only. Windows desktop CD explicitly
reports missing native builder qualification and dispatches no Windows build.
Neither a host installer recipe, signing configuration nor an enrolled legacy VM
qualifies a Windows guest builder. Its future capability must come from a separate,
closed, authenticated native observation before that route can be enabled. The
Pipeline CD summary retains this blocker and public-download/store publication
limitations rather than claiming Full CD from a policy toggle.

Automatic iOS publication is an explicit immutable review intent. CD selects it
only for an exact verified source and enabled automatic production with no gates.
Production and staging remain checked at admission and before provider mutations.
The native uploader verifies the exact build and AFTER_APPROVAL provider mode
before submitting review; Apple approval remains external. Manual review jobs
keep MANUAL publication. The separate “Build → publish after Apple approval”
Pipeline action requests automatic publication for a selected supported source
under the same enabled automatic production policy. An explicitly authorized standalone submission can use
`--submit-only --submit-for-review --automatic-publication` for an already uploaded
build; it never rebuilds or uploads that build.

Upload/status tooling and erased public API interface changes do not change an
installed app. They update deployment tooling or the public Worker without
advancing mobile CD. Native/app/shared/client runtime inputs still advance mobile
targets. This prevents republishing a reserved native build number for a tooling
change; a subsequent app release includes the latest reviewed upload adapter.


The native build listener claims only one build/resource worker at a time. Later
requests remain queued without a runner lease, rather than consuming a running
job's ten-minute package-store wait while another job installs dependencies.
An existing shared package-store lock also defers claims; a bounded five-second
wake rechecks it without deleting or settling any live or unknown owner. Native
worker completion wakes the next claim immediately. The original store-lock
custody and bounded timeout remain enforced for external contention.

This behavior is loaded listener code. Merging it does not update an installed
listener: use the normal exact-source guarded listener update after active native
work settles, then verify its installed source/PID and queued-to-running behavior.
Frozen older job tooling retains its original dependency paths and behavior. New
normal native lanes use the persistent release-pipeline source/dependency/store
roots; temporary diagnostic or task checkouts are not admitted as substitute
release/dependency caches by this change.


Desktop CD treats a closed failed or cancelled native deployment as a terminal
failed rollout. A later changed source or explicit same-source policy revision
can admit a new guarded attempt; the original failure remains in history. An
uncertain deployment stays blocked and cannot be replayed through this path.

Desktop CD production promotion reads its frozen canary job IDs directly and
reuses the exact deployment-bound sanity/feature checks. Sanity must follow the
immutable native install time; later feature observations do not make that sanity
obsolete by advancing the deployment's update timestamp. Original canaries and
sanity remain eligible outside the recent-job page, and subsequent permission
resets still require new canary proof. Legacy promotion gates remain unchanged.


### Original guest product evidence producers

Guest feature verification preserves each original execution ID across observer
restarts. New plans append `aide-hello`, `recent-chats`, `aide-work`, and
`proxy-response` after the owned terminal has closed. Upgrading an older plan adds
only never-dispatched intents; existing attempts, outcomes, approvals and holds
are preserved. A missing original response stays uncertain and is never resent.

The protected `featureAcceptanceContexts[deviceId]` must bind the intended existing
QA task and its canonical agent/chat, plus the bounded search fixture. Verification
sends the ordinary message `hello` and one release-specific artifact goal in that
QA task. It does not send work to the migration conversation. Hello runs before the one-shot recent-chat read so a new QA chat has a real
message before it must appear in Recents. Hello requires a real finalized reply. Work reads only the exact controller run returned by the
original admitted message; `get_run.aideEvidence` must bind the raw message digest,
original task/run/session/device, immutable criterion and actual inspected
artifact bytes, a separate subsequent reviewer, and the authoritative acceptance
event owned by the current deployed generation and PID. A succeeded run summary
or a model-authored JSON assertion cannot satisfy this gate.

Configure `proxyPort` and `proxyModel` in the same protected context using the
actually installed signer and configured model. Missing configuration is a
pre-dispatch prerequisite blocker. The probe preserves one exclusive private
intent and actual response receipt, checks the original native Node process and
loaded installed signer hash, performs authenticated public gateway preflight,
and requires a completed response containing the deployment marker. It never
reads a signing key, changes provider configuration, restarts the signer or
retries an unconfirmed inference. Private receipts stay in the original SDK IPC
directory; Pipeline receives only bounded hashes, identities and status.

`terminal-lifecycle` uses the original owned open/view/close audit, including idle
process, exact marker, exit status and actual `sessionClosed` receipt. Native
control reuses only fresh, fully reviewed host control/reconnect evidence bound
to this exact guest deployment, generation, original device and QA task. Its
indexed projection is maintained by triggers for every host job writer. An older
guest's host review never carries forward. A new guest needs its own original
control proof. Delegation, browser thumbnails and chat visual proof remain open
until their own real producers and observations pass; no toggle or enrollment
marks these checks verified.

Worker publication and native command-listener adoption are separate. The new
collectors run only after a guarded listener update loads the reviewed source;
the Aide SDK proof also requires the new guest build. Source checks do not prove
any installed device has passed acceptance.


### Review original product images and renew a guest-bound host check

The backend exposes at most eight `currentGuestDeployments`, using the indexed
original-device deployment projection and fresh matching live inventory. It does
not find a canary through the recent job page. Pending or failed replacements do
not expose an eligible proof-renewal target.

A new guest generation needs a fresh host control plan. `renew-host-features`
requires the exact new successful current guest deployment, the current host
check revision, no unresolved original execution, no active feature observer and
no unresolved bound native security operation. It archives the old immutable
check before creating new execution IDs; the check revision remains monotonic.
It does not reuse the old guest's visual pass, resolve approvals, change accounts
or restart a VM. Re-reading identical original frames can retain an existing
review only while every original execution/image/target/bridge receipt remains
unchanged and native source and scope checks continue to pass.

`review-guest-ui` is a scoped review of actual original native images, not a
standalone verification flag. It binds the exact guest and host revisions,
source, generation, original QA task, completed native execution IDs, image
hashes and native target/bridge receipts. At least two distinct actual frames of
the same target are required, plus the complete current host control acceptance.
A reviewer must inspect browser thumbnail decoding and the matching opened page,
or the actual QA chat's user and finalized assistant messages and interaction.
Generic disposable-app frames, source presence, queue/health status and image
links alone cannot establish either product journey. The Pipeline control records
the reviewer and concrete visible observations. Changed source, guest, target or
image evidence invalidates the current visual gate. Native tools keep their
ordinary permissions and approvals.

Mobile CD source pins remain available beyond GitHub’s latest-20 commit page.
The authenticated runner cursor supplies at most two desired native source SHAs.
The observer fetches each missing commit by exact SHA and proves it is an ancestor
of the verified master head using GitHub’s comparison merge base. It keeps at most
20 displayed commits including those pins. Diverged, missing or malformed source
proof stops observation; an unrelated head never substitutes for the native pin.

A stopped Android job whose lease expired before completion acknowledgement can
be reconciled as failed preparation only after its original native lifecycle is
finished, every tracked child has closed, the owner and source users are absent,
the lane is unlocked, and no output or signed bundle remains. The target revision
must follow native closure. This separate case also requires exact reviewed
pre-upload adapter/uploader bytes: compilation retains a bundle and reauthorizes
before any store submission. No acknowledgement, publication or lease is invented;
retained candidates and unknown adapters remain quarantined.

The tracked API route file may be regenerated during dependency preparation.
Native recovery reproduces its exact bytes from the frozen schema with the
reviewed frozen generator and closed read-only ports. Any other tracked change,
unknown generator or mismatching route bytes remains protected. A later native
job may checkpoint those proven generated bytes and restore only that file's
frozen Git bytes while holding its original lane and fresh authorization. It
retains the checkpoint, dependencies and compiler caches; it never resets source.
Older observers retain already verified pins only when their fresh master page
contains the previously verified head, preserving the original ancestry chain.

Windows build-only source observers first negotiate
`platformHostSourceObservationSupported` through the existing read-only CD cursor.
Without that acknowledgement they publish no source observation. Adopt the Worker
before the revised Windows listener and keep older Windows observers paused during
that handoff. Windows publishes one actual native host-producer summary; its
existing per-platform summary and master records update independently, while the
Mac `github-source` record, release adapters and freshness timestamp remain intact.
Windows summaries cannot advertise Mac resource, mobile or model-proxy capability.
The legacy Mac observation sequence remains compatible with older Workers.

Original guest health inspection uses the same loopback HTTP fallback as inventory
when legacy SDK metadata has no `httpBaseUrl`. This compatibility does not repair
or replace SDK socket credentials: a refused socket or denied handshake remains
explicitly blocked even when the authenticated supervisor reports a healthy runtime.

Legacy website publication may finish successfully with an acknowledged native
receipt while its lifecycle still says `pending` because Worker settlement does
not apply to Pages. Keep that historical record immutable. A new, distinct-source
website production lease can reuse its canonical site lane only after checking
its completion ACK and retained receipt digest, exact source/tree/owner, closed
native owner and children, no output/source users, and exclusive current lane
ownership. Both fixed HTTPS endpoints (`aglit.ai/release.json` and
`aglit-home.pages.dev/release.json`) must still identify that original website
revision. A fresh authorization and unchanged custody are required after those
reads. No Worker, app Pages, App Store or Play uncertainty is relaxed.

The website retry that stopped before obtaining a source lane can use the normal
read-only reconciliation: only its finished acknowledged failure, empty outputs,
absent native owner and descendants, and null source/lane/publication settlement
qualify. This closes failed preparation without claiming publication or deleting
its original evidence. Adopt the listener containing these guards before retrying.

```mermaid
sequenceDiagram
  participant P as Pipeline
  participant N as Native website lane
  participant H as Both fixed website origins
  P->>N: New authenticated production lease
  N->>N: Verify old ACK, receipt, closure and exclusive source custody
  N->>H: Read original release revision
  H-->>N: Both match the old source
  N->>P: Reauthorize current lease
  N->>N: Recheck custody, then prepare the new source
```

A Mac build-listener handoff can stop after its authenticated preparation ticket
is saved but before any selector copy or native attempt exists. Its original
`staging-build` revision 1 may use the same explicit read-only unmutated inspection
as an attempted handoff. The native inspector requires the original live PID,
birth, selected executable, selector digest, credentials, configuration, frozen
source and ticket-bound plan, no original/next selector copies, no command-stage
files, no successor occurrence and idle original owners. The canonical backend
still verifies the exact expired target and its single original stage ticket.
Historical files and records remain untouched; the inspection records a separate
proof and never replays the prepared ticket. Windows preparation is unchanged.

The updater waits for two native idle samples before attempting its prepared
handoff. After the attempt is recorded it verifies custody without requiring an
instant idle sample, saves both selector copies, then obtains the existing stable
idle proof before replacing the selector. Short-lived native work can settle
inside the bounded idle wait; unknown ownership and custody changes still fail.

### Store observer configuration

Read-only Apple and Google review observations load existing credentials from the absolute configured operatorConfigRoot, matching native release adapters. The frozen Pipeline repo is intentionally credential-free. Standalone observer calls may pass an absolute repo when no separate operator root is configured. No credential is copied into a source checkout, logged, or returned in the observation. Store status never authorizes an upload or publication.

Mobile Production workflows show a separate approval check for App Store and Google
Play. The existing Mac source observer reads both store APIs on its normal cycle;
the card's checked time is that original observation, including when history is
refreshed. An upload receipt never proves approval. Apple observations prefer
`appVersionState` and accept the existing `APP_STORE_CONNECT_*` credential aliases;
older responses can still use `appStoreState`.

The current public review APIs expose lifecycle decisions without reviewer-message
text. Google's [ReleaseSummary](https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases)
contains the review state and active version codes. Apple's
[review submission items](https://developer.apple.com/documentation/appstoreconnectapi/reviewsubmissionitem)
contain a state; Apple directs rejected-app owners to the
[App Review messages](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/reply-to-app-review-messages/)
in App Store Connect. A rejected workflow therefore explicitly marks the reason as
unavailable from the API and links to the store console. A verified Pipeline
operator can record that console message through the existing review-note action,
which requires the exact rejected version/build and fresh original checked time.
Workflow history retains the message and its operator attribution for that exact
version/build. Multi-line reviewer messages remain intact. This action writes only
Pipeline's note; it never replies to a reviewer or changes the store release.

```mermaid
sequenceDiagram
  participant O as Existing Mac source observer
  participant S as Apple / Google read-only APIs
  participant P as Pipeline
  participant U as Verified operator
  O->>S: Read current version / production release
  S-->>O: Exact version, build and review decision
  O->>P: Save original observation and checked time
  P-->>U: Approval workflow and console link
  U->>P: Record console message for fresh rejected version/build
  P-->>U: Display saved message with operator source
```
