# Mobile pipeline caches and timing

Pipeline jobs share compiler/task caches under the configured artifact cache directory,
outside each job's source checkout and immutable release outputs. Cache lanes separate OS,
architecture and Node major version. Gradle's build cache is enabled for Android release compilation; its user home persists
across jobs. ccache uses compiler-content checks and a 5 GiB bound. Source, writable
node_modules, private keys, provisioning profiles and signed release artifacts are not shared
through these compiler caches. Existing committed-source and action-tool caches retain their
source/provenance admission checks and retention rules.

New iOS Pipeline releases compile unsigned iPhoneOS archives locally on the managed
release Mac through `pipeline-local-ios.cjs`. The shared heavy lease and low-resource
compiler runner remain mandatory. Clang compiler objects persist across jobs, while
DerivedData, source recipes, unsigned archives and signed exports remain job-owned.
No EAS account, upload, build quota or cloud worker is involved in a new compile.
The cloud adapter remains only for explicit recovery of already-admitted cloud archives.

The local compiler receives an allowlisted environment without Apple/signing credentials.
It verifies frozen input bytes, native app identity and the unsigned binary, then emits a
source/run-bound completion receipt. The existing local exporter rechecks that receipt
and binary before signing with the unchanged provisioning profiles and keys. Store
upload, internal TestFlight processing and physical-device acceptance retain their
separate checks. A compile-only measurement receipt cannot authorize signing.

```mermaid
flowchart LR
  P[Authorized Pipeline job] --> L[Shared heavy build lease]
  L --> C[Local unsigned Xcode compiler]
  K[Persistent compiler objects] <--> C
  C --> A[Source and native artifact admission]
  A --> S[Existing local signing and security checks]
  S --> U[Apple upload and processing]
```

Build scripts emit structured `buildTiming` records and Pipeline jobs retain them in
`outputs/build-timings.jsonl`. They contain product, stage, UTC start/end, monotonic elapsed
milliseconds and success/failure only; command arguments and credentials are excluded.
Native mobile compilation is timed separately from upload and Store processing.
A cloud compile/export stage can contain a native compile stage; never sum nested rows
to calculate a release's duration.

Calculate observed minimum, median and p95 from explicit retained logs:

```sh
node scripts/deploy/build-timing-report.cjs /absolute/job/outputs/build-timings.jsonl
```

Failed/incomplete stages are excluded from completed-build statistics. Duplicate records
copied into a parent log are counted once. Cold and warm build comparisons require the same
toolchain, native dependencies, target and worker settings plus observed cache diagnostics.
Store processing, queue waits, deployment and device acceptance are not compilation time.
The existing heavy-build lease remains mandatory; do not change worker throttles or restart
an active release to introduce caching.

When Pipeline is unavailable and a human explicitly approves a CLI release, the cloud
compiler can use a private, expiring `ios-cli-cloud-v1` operator scope. It binds one reviewed
source, native version/build, fresh output directory and existing internal TestFlight groups.
This is recorded as an operator CLI execution, never as a Pipeline job or lease. Signed
export rechecks the original unsigned archive digest; App Store submission, beta review,
cleanup of earlier releases and other groups remain outside that scope. An existing
submission marker prevents duplicate cloud requests after an uncertain outcome.

The Xcode compiler launcher must inherit React Native's shipped `ccache.conf`;
its normal shell wrapper supplies module/dependency settings that a bare launcher
would omit. Retain verbose cache diagnostics before and after compilation. A
successful build with every call uncacheable is a cache failure, not proof of
population or reuse. This cache covers Clang compilation, not Swift or asset catalogs.

No age-based expiry is added by this feature. The 5 GiB ccache limit can evict
entries by capacity; EAS retains its own provider eviction policy. Gradle also
has its own unused-entry cleanup defaults. None of these imply indefinite storage.
The operator scope's two-hour expiry is authorization expiry, not cache retention.

A failed Pipeline TestFlight attempt may be reconciled after an explicitly approved
retained release completes externally. The read-only inspector requires the original
unsigned admission, completed operator scope, unchanged signed IPA, equivalent native
source and fresh Apple internal availability. It ends only that stopped attempt as
failed and records external completion separately; it preserves every artifact and
never resubmits a build or infers publication from an upload marker alone. An active
runner or incomplete/mismatched evidence retains quarantine.

For an authorized unsigned-only cache measurement, the compiler accepts
`--compile-only` with a separate private `ios-cli-benchmark-v1` scope. That scope
cannot authorize the iOS signing/upload script and contains no TestFlight groups.
The local adapter accepts the same measurement scope without contacting EAS and
returns before signing or Store operations. Use a fresh output for each intentional
cold or warm run; preserve the frozen source and identify any same-source comparison
explicitly. Never replay an uncertain submission or relabel an accepted IPA.


## EAS retirement

New iOS Pipeline jobs use the local unsigned Xcode compiler and existing local
signing/export/upload path. New Android builds use local Gradle; `--eas` is
rejected before build/version/upload side effects. The historical iOS cloud
adapter accepts only an authenticated, exact admitted archive recovery. It cannot
submit a new EAS build or cloud benchmark. Existing archive provenance and
read-only historical EAS status checks remain available for recovery.

Persistent Pipeline build areas retain dependency installations, package stores,
compiler caches and native intermediates. iOS intermediates are separated by
Xcode/device-SDK/architecture; immutable job outputs and signing stay separate.
The local asset compiler currently fails without an available simulator runtime,
even for an iPhoneOS archive. Simulator installation is prohibited, so a full
local archive and warm release timing have not yet passed. Native physical-device
prompt acceptance from a retained archive is a separate result and does not prove
local compilation.
