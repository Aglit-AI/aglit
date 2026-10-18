# Original legacy compiler cache recovery

This explicit operator operation preserves the original registered unmerged
iphone-dev-launch-20261004 checkout and its authored/dirty source. It selects
only Xcode Intermediates.noindex, ModuleCache.noindex and Index.noindex under
its original producer-bound native-build, or Gradle 8.14.3 under its tagged
local cache. Build Products, WDA, logs, other caches, downloaded modules,
credentials and device/runtime state are outside the selection.

Run the coherent source through with-heavy-deploy-lease.js with label
pipeline-legacy-compiler-cache-retention and the original runner config in
AGLIT_PIPELINE_RUNNER_CONFIG. Invoke this .cjs entry with --kind xcode or
--kind gradle for preview, review its private plan, then repeat with --apply.
The original canonical heavy lease and nonwaiting shared-store custody exclude
competing managed installers. An unrelated warm lane is not ownership of these
exact manual caches; all selected-source native guards still apply. The Gradle
selection additionally requires no Java/Gradle processes.

The same original tagged Android producer also supports two bounded kinds:
`android-native-intermediates` selects only `cxx`, `merged_native_libs` and
`stripped_native_libs`; `android-bundle-intermediates` selects only
`intermediary_bundle` and `module_bundle`. All five are beneath
`packages/mobile-app/android/app/build/intermediates`. Require the exact measured
direct layout (`RelWithDebInfo` for cxx, `release` for the other four), no tracked
content, and all original source, native, Java/Gradle, configuration and lease
guards. Final outputs, signing metadata, other intermediates and producer markers
stay outside the selection. Each kind has its own plan and intent; completed
Xcode/Gradle receipts are never replayed or cleared.

Require original Git common registry, registration, HEAD/ref, unchanged index,
tracked status/diff and producer bytes, no tracked files in the selected paths, and
no configured runtime/source/artifact pins. Full sudo-native source lsof and
process references must be clear, except one same-user Watchman read-only DIR
handle at the source root outside every selected cache. That exception requires
the original daemon's authenticated socket peer, no overlapping watches, and
empty subscriptions/triggers/asserted states. Keep its root watch and daemon;
never unwatch or kill anything. Any cache, mapped/file/cwd handle, other process
or unknown inspection protects the operation. Repeat guards before each removal.

The original October 4 checkout has no ignore rule for these native caches.
That does not authorize removal of arbitrary untracked files: require the fixed
original producer and the exact measured native directory layout as well. The
plan records each actual ignore disposition and all direct generated entries.
Unexpected entries remain protected; do not add ignore rules to hide old payloads.

Private fsynced plan/intent/progress/completion receipts stay outside Git, with
actual free bytes before/after. FD-safe removal never follows internal symlinks.
Unknown or interrupted intents stay protected; there is no replay or rm fallback.
This one-time generated-payload recovery does not retire the source, prove
automatic installed lifecycle adoption, or satisfy Agle's 200GB completion target.

Native acceptance used code cohort f919bc3c03 on the original Agle guest:
Xcode preview 16.3s, apply 37.1s, measured free bytes 71,333,441,536 to
75,540,082,688 (+4,206,641,152). Gradle preview 7.4s, apply 20.6s,
75,395,760,128 to 77,520,166,912 (+2,124,406,784). Concurrent writes mean
these intervals are not a claim about the intervening net change. Both receipts
are completed, all four selected targets are absent, every owned child exited,
and both operations retain the identical source/index/status/diff snapshot.
Products, WDA, the original producer files and modules-2 remain present.
Private readback is in
`/private/var/tmp/agle-disk-recovery-01a14ba7-20261017/legacy-compiler-cache-retention/post-recovery-readback.json`.

Android acceptance used coherent code cohort `0880f652a46` and the reviewed
read-only Git/process-group guards. Native intermediate retirement measured
84,122,025,984 to 85,392,171,008 free bytes (+1,270,145,024); bundle intermediate
retirement measured 85,389,815,808 to 85,808,955,392 (+419,139,584). Both original
kind intents are completed, all five selected paths are absent, and both retain
the identical original source/index/status/diff identity. Products and the tagged
Gradle producer remain. Final native readback is `android-final-readback.json`
in the same private audit directory. Concurrent writes remain separate from these
individual intervals; the 200GB goal and installed lifecycle acceptance remain open.
