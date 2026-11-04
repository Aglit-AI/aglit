# Mobile output custody, upload scratch and legacy compiler caches


Pipeline and local release output belongs under ~/.aglit-ai/pipelines.
Reuse fixed target build/output folders. Automatic Pipeline, pnpm-prune,
mobile-output and guest deploy-cache cleanup jobs have been removed at Allen's
request; do not restore them or make their retired metadata checks a release
prerequisite. For an explicitly authorized purge, stop the relevant writers,
preserve authored source, device data and the running app, remove the exact
generated paths with ordinary filesystem commands, and verify actual free bytes.
Older retention case notes are historical evidence, not instructions to recreate
the removed jobs.

Mobile package builds must preserve their previous selected receipt until the new IPA/AAB is verified and atomically published. Keep exact previous/built receipts and build/upload outcomes in the bounded private `.package-operations` journal beside release-artifacts. A failed replacement, interrupted upload or changed source/selector must retain original custody; do not infer successful upload from a reserved output marker or return code without its binding. These records do not retire output or prove native child closure. Qualify actual package-command failure/success transitions, then implement separate guarded retention and migrate legacy outputs from original authority.

New mobile v2 output retention runs under the original whole-build heavy lease,
then accounts for the complete platform pool and actual free reserve before
allocation. Its explicit internal-IPA policy preserves two newer verified
TestFlight uploads, current/rollback, unknown or unfinished custody, all signed
archives/dSYM and legacy/Android output. Use the adjacent
packages/mobile-app/scripts/package-output-retention.md; a quota stop is not
migration or recovered capacity. An interrupted durable intent must reconcile
its exact original bytes and stable volume identity before new output admission.

Altool can leave a complete extracted IPA in the native user temp directory
after upload. New uploads scope only the child's TMPDIR/TMP/TEMP through
scripts/deploy/ios-upload-scratch.cjs, with bounded private custody before
allocation and exact successful-output unlink after fresh native reference
closure. Cleanup deferral must preserve the actual upload outcome. This helper
does not adopt old uninstrumented temp names; any legacy retirement needs exact
retained-IPA byte proof and atomic original-inode custody so a new upload can
reuse the old name safely. Keep descendant genealogy unknown when only current
scratch/reference or recorded command-group closure has been proven.

The seven original failed Agle TestFlight jobs retain compiler modules even
after their generated dependencies retire. Use the explicit
`scripts/deploy/retire-legacy-ios-modules.cjs` recovery and its adjacent runbook
for a fresh canonical observation, native preview and reviewed apply. It selects
only individual original `.pcm` and `.swiftmodule` cache files. Never treat a
failed resource as failed-build authority, settle publication, or purge its
products/archives. Keep the source and every unselected file; record actual free
bytes separately from the module size total and preserve interrupted intents.

Native mobile archive assembly is another copy producer. A reusable compiler
cache does not share the exported app and debug-symbol bundles when the assembler
uses plain Node copies. Use the admitted iOS-product profile of the native
`COPYFILE_CLONE_FORCE` engine; keep controller admission and the caller's device,
bundle/version and existing-output checks intact. Qualify the actual assembler's
private allocation, metadata and copied bytes. Historical debug symbols need
separate byte/UUID-preserving sharing; a reserved output marker grants no
publication cleanup authority.

A new iOS archive can share symbols with the reusable compiler while an older
archive becomes private when that compiler overwrites its donor. This is not
proof that native cloning failed, and it does not make historical symbols free.
Measure the whole retained output pool and actual free bytes. Keep signed
archives, dSYM, IPA, current/rollback and pending Store/review protection separate;
a qualified IPA-only collector does not retire archives or migrate legacy custody.

For the exact legacy `iphone-dev-launch-20261004` compiler caches, use
[the cache-only recovery runbook](../../../scripts/deploy/pipeline-legacy-compiler-cache-retention.md)
and its coherent native helpers. The original checkout predates cache ignore rules:
absence of an ignore match neither admits arbitrary untracked deletion nor makes
producer-bound generated caches permanent. Require the fixed Xcode/Gradle producer,
measured layout, unchanged source/index/ref and original heavy/store custody.
Native qualification retained the unmerged checkout, Products, WDA and download
modules while removing only three Xcode cache directories and the local Gradle
version cache. Their measured free-byte intervals were +4,206,641,152 and
+2,124,406,784 bytes. A same-user Watchman read-only handle at the source root
can remain only with its authenticated idle-peer proof and no cache/file/cwd/map
references; preserve the existing watch and daemon. This exact incident operation
is not a policy to adopt other unknown caches or retire their source.

For the original registered PackageCD Android `.gradle-local` cache, use
`pipeline-automatic-retention.cjs --plan-package-android-gradle-cache`, inspect its
exact private plan, then `--recover-package-android-gradle-cache`, each as the
original whole-machine maintenance lease child. The original runner environment
must name that same Gradle home. This scope binds the private PackageCD config,
locks the mobile package lane and shared store, requires no native owner, Java or
open cache files, and selects only `caches/8.14.3` and `caches/build-cache-1`.
Download modules, distributions, source, compiled app products and signed release
artifacts remain outside that selection. A completed global-cache cleanup does
not cover this separately configured package cache.

A later Android build may regenerate these two caches. The next explicit plan
uses a new directory keyed by that exact native plan under the private cache
retention history; apply must find that already-reviewed generation. Completed
plans and intents stay unchanged. An unresolved intent, altered plan, unknown
history, or replay of a completed cache occurrence still blocks retirement.
Never delete or move prior evidence to make a second cleanup pass admission.

An iOS Simulator runtime download is separate from reusable build folders. On
October 29 an ad hoc onboarding job ran `xcodebuild -downloadPlatform iOS` for
26.5 while a physical-device build was blocked; its 8.49 GB runtime consumed the
VM reserve outside PackageCD custody. Check the exact installer job and native
child before attributing that growth to compiler caches. Under the repository
no-simulator rule, stop that exact prohibited installer through its owning native
job, remove only its identified deletable runtime with the supported Apple runtime
remover, and measure settled free bytes. Preserve device SDKs, physical-phone
state, other jobs and release artifacts; never remove arbitrary Xcode directories.
The runtime download command is not a device-SDK repair.

For an explicitly authorized Buddies-build purge on Brian, remove exact inactive `.app` bundles rather than their `.runtime` parents: those parents also retain the existing mobile signing keychain and unlock helper. Preserve the running app, source, user containers and release receipts. Check per-bundle process, LaunchAgent and native open-file references immediately before removal. APFS app copies share blocks: 19 retired bundles recovered about 17.7 GB of actual free space, much less than summed `du` allocation.
