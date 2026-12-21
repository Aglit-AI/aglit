# Windows guest desktop CD qualification

Windows guest CD uses an explicit listener-only Pipeline job and the existing
authenticated native handoff protocol. Host reachability, a source observation,
an installed host app, and host-installer acceptance do not qualify guest CD.
Mac v2 listener jobs and Mac v1 qualification frames retain their existing scope.

## Operator admission and native ownership

The operator queues the existing `resource-release` command for `public-api`,
`public-worker`, `production`, with `listenerUpdateOnly: true` and the explicit
`listenerPlatform: win` discriminator. This creates a Windows v3 listener job;
it cannot publish a Worker. Its original device is Eglit `ecc0ab8810cb1ebf` on
`allens-windows.<tailnet>.ts.net`.

Only an exact-job native claim with `platform: win`,
`listenerCapability: guarded-windows-listeners-v1`, and the job's exact
`listenerSource` is admitted. Ordinary Windows build listeners cannot claim
this operation. Ordinary Worker releases remain Mac-only.

```mermaid
sequenceDiagram
  participant O as Authorized operator
  participant P as Pipeline state
  participant N as Original Windows native owner
  participant B as Build successor
  participant C as Command successor
  O->>P: Explicit Windows listener-only job
  N->>P: Exact source claim and live lease
  N->>P: Build prepare with frozen native publisher profile
  P-->>N: Private build ticket and plan binding
  N->>P: Build attempt after native custody and idle checks
  B->>P: Actual successor PID/birth ready receipt
  N->>P: Commands prepare with identical profile
  P-->>N: Separate private commands ticket
  N->>P: Commands attempt after native custody and idle checks
  C->>P: Actual successor PID/birth ready receipt
  B->>P: Fresh authenticated Windows build socket proof
  C->>P: Fresh authenticated Windows command socket proof
  P->>P: Qualify both original listeners; retain rollout gates
```

Both prepare stages bind the same closed profile: `configurationDigest`,
`publisherKeyId`, `physicalHardwareId`, and `runtimeSid`. The first build prepare
freezes it; the commands stage cannot replace it. Each stage has a separate
private backend ticket and immutable native plan digest. Existing policy,
approval, idle, lease, and unresolved-handoff fences apply throughout.

For a genuinely absent Windows command listener, the native owner must prove
the canonical task and matching original-account command process are absent.
Only the Windows v3 commands prepare accepts `initialCommandListener: true`
with `oldPid: null`. Build admission always needs its real predecessor. Initial
admission still needs the verified build stage, identical native profile,
explicit job and per-kind ticket; it conveys no automatic setup permission.

## Runtime qualification

The Worker keeps the existing `nativeDesktopQualification: 1` wake field and
separately advertises `nativeWindowsDesktopQualification: 2`. A Windows v2 proof
contains the original job/source/configuration/plan, actual PID/birth, timestamp,
original device/physical host, and the native publisher profile. The native
helper must verify protected files, current source, actual process/task
occurrence, physical hardware, original account, and possession of the existing
protected Ed25519 runtime-publisher key before sending this proof.

Both authenticated socket roles must be fresh within 150 seconds and match the
same fully verified Windows v3 job and profile. Their individual plan, PID and
birth must match their respective ready receipt. Admission tickets are checked
when receiving a proof and never stored in socket attachments. Every readiness
query rechecks the original job, receipt, scope and current credential/ingress
digests; a restarted process or rotated credential cannot retain readiness.

Qualified CD `managed-shell` and `managed-runtime` candidates stay on the native
platform runner, where the publisher key and sealed baseline are held. Explicit
manual GitHub build routing remains unchanged. Canary/production policies,
native baseline custody, device bindings and post-deployment acceptance remain
independent gates; qualification changes none of them.

## Remaining provisioning by the native release owner

This source change does not modify native configuration, tasks, credentials,
enrollment, VMs or live jobs. Before activation the native owner must:

1. Admit the reviewed Windows source and native helper bytes through the normal
   protected source/configuration protocol.
2. Provision an original-account protected Ed25519 runtime publisher and bind its
   public key ID into the protected configuration and native shell baseline.
   Preserve existing keys; never substitute an unsigned policy for this key.
3. Prepare the actual fixed build and command task definitions with frozen source,
   configuration, credentials and process custody. Admit their exact next task
   XML; only that owner performs the separately authorized installation/swap.
4. Wire the new asynchronous Windows startup/qualification helpers into the
   exclusively owned runner. Await them so native probes cannot block lease
   heartbeats. No qualification may be emitted from retained files alone.
5. Complete the actual source/configuration/task/PID-birth handoff receipts and
   prove both authenticated native sockets. Build and verify the managed shell
   baseline and subsequent runtime candidate through ordinary Pipeline jobs.

Missing publisher configuration or either admitted listener leaves Windows
unqualified. Do not synthesize a predecessor, publisher ID, native receipt,
backend ticket or physical host proof.

## Native command routing integration

The Windows command loop must request `{action: 'claim', platform: 'win'}`. The
backend applies this optional filter before preparing deploy workflows and
before selecting a command: every device must have exactly one original target
entry matching Windows, and empty, mixed or unknown targets are excluded.
Omitting the filter retains the existing authenticated runner behavior. The
filter narrows routing; it grants no device or physical-host authority.

The exclusive native owner must also scope background guest-feature and
host-acceptance collectors to their supported Windows/original-host targets, or
keep those collectors disabled. A qualified socket pair does not authorize an
unscoped Windows worker to consume Mac tasks or inspect unsupported hosts.
Native per-device identity, host/VM custody and all release gates still apply.

Windows collectors must likewise send `platform: win` with `feature-pending` and
`host-feature-pending`. Both selectors read each original Windows device through
a `(device_id, created_at, job_id)` index, contribute at most four candidates per
device, then merge a bounded result of four. Filtering occurs before pagination
and cursor wrapping. Omitted platform retains existing fleet-wide reads.
