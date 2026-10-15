# Mobile pipeline caches and timing

Pipeline jobs share compiler/task caches under the configured artifact cache directory,
outside each job's source checkout and immutable release outputs. Cache lanes separate OS,
architecture and Node major version. Gradle's build cache is enabled for Android release compilation; its user home persists
across jobs. ccache uses compiler-content checks and a 5 GiB bound. Source, writable
node_modules, private keys, provisioning profiles and signed release artifacts are not shared
through these compiler caches. Existing committed-source and action-tool caches retain their
source/provenance admission checks and retention rules.

The unsigned EAS iOS recipe explicitly restores and saves its compiler cache and enables
ccache before CocoaPods generates its build project. Only the unsigned compiler cache is
saved to EAS; signing remains on the authorized release Mac. Agle's local cache cannot warm
an EAS worker, and enabling a cache does not establish a measured cache hit or speedup.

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
Source and native archive admission are unchanged; completion returns before local
export or Store operations. Use a fresh source worktree/output for each intentional
cold or warm run; never replay an uncertain submission or relabel an accepted IPA.
