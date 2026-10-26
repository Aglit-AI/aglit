# Device native release inputs

`packages/mobile-app/scripts/deploy-ios.js` calls `release-native-inputs.py`
before Xcode and applies its `xcodebuildArgs` to every archive attempt,
including signing fallbacks and device-product assembly.
The app project must consume all three `AGLIT_MOBILE_{CODEX,VITRE,PROXY}` linker
and Swift flag pairs. `FRAMEWORK_SEARCH_PATHS` is also necessary for Vitre's Swift
import. The helper does not deploy, upload, install toolchains, or run OAuth.

```sh
python3 scripts/mobile/release-native-inputs.py \
  --cache-root "$HOME/.aglit-ai/pipelines/mobile-native-ios" \
  --consumer-pid <deploy-node-pid>
```

Required provisioned inputs:

- Rustup/cargo in `~/.cargo/bin`, Rust1.95.0 and its `aarch64-apple-ios` target.
- Official Go1.26.10 darwin-arm64 at
  `~/.aglit-ai/toolchains/go1.26.10/bin/go` (`--go` overrides).
- JDK21 discoverable through `/usr/libexec/java_home -v21` (`--java-home`
  overrides; an existing `JAVA_HOME` is checked and must also be21).
- The pinned CLIProxyAPI source tarball at
  `~/.aglit-ai/toolchains/cliproxyapi-ceb045a129d43f805e93a5e4aef3a59b108f34f7.tar.gz`
  (`--proxy-source-archive` overrides). Its hash is checked before any build.
- Xcode/iPhoneOS SDK. The three upstream builders may download their pinned
  source/compiler dependencies during the first build; they never reuse host
  account credentials for OAuth or make a provider login request.

Stdout is exactly one JSON manifest; progress and failures go to stderr. Pass
`manifest.xcodebuildArgs` as individual argv entries, or shell-quote each entire
entry if the caller uses a shell. Do not expand `$(inherited)` through a shell.
The returned `consumerPinPath` is an exact cohort-owned file bound to the native
consumer PID plus birth seconds/microseconds from macOS libproc. Pass the deploy
Node PID explicitly (the default is the helper's immediate parent; a shell wrapper
is not the lifetime of an archive). A caller may unlink that exact pin only
after all its archive attempts and native child processes have closed. The normal
deploy command retains the pin until its process exits. A later helper may expire
the pin only after native observation proves
that exact occurrence absent or replaced. Native observation errors preserve it.
The deploy owner must also terminate/reap archive children before exiting; its
consumer pin does not claim to inventory unrelated orphan descendants.

Absolute paths in these settings refer to the original build host and must not be
copied as portable config. Manifest `artifacts` includes SHA256, byte count,
ARM64/iPhoneOS evidence and paths. Simulator, foreign architecture and native
objects requiring newer than iOS15.1 are rejected. This is build admission, not
proof of account login, tool execution or successful installation.

The helper uses the existing pinned Codex release builder, Vitre's static
`iosArm64` framework builder, and the Go device C archive builder. Vitre currently
uses its debug Kotlin framework configuration; this is independent of the app's
Release configuration. Go's deployment target is15.1 to match the app. Existing
simulator archives remain diagnostic inputs and cannot enter this device cache.

## Cache ownership and retirement

Only an empty or exact owner-marked external cache is admitted. A per-cache file
lock prevents concurrent native builds/cleanup; this is not a machine-wide queue.
Fingerprints cover native source/build scripts plus exact compiler and SDK
versions, rather than app Git SHA or JavaScript. App-only merges reuse a validated
cohort. Every reuse rechecks artifact SHA256 and Mach-O architecture/platform.

At most three total cohorts are admitted, including at most two completed
cohorts. This permits a new native input fix while retaining an earlier failed
cohort plus a completed fallback. Independent Xcode consumers are
protected by occurrence-bound pins; the helper never assumes a global exclusive
build lease. It retires only an owner-marked completed cohort whose consumer pins
are all proven absent/replaced or explicitly released. Unknown pins and live
consumers are preserved. If the capacity bound cannot be met safely, the new build
fails closed until those consumers finish.

Incomplete cohorts are always preserved. A different native fingerprint can
proceed while the three-cohort bound permits; the same incomplete fingerprint
requires explicit reconciliation before retry. A dead build helper alone does not prove its compiler
or separate process groups closed. Each builder records its PID/process group, native birth observation, return
status and observed process-group absence beside its log. These are bounded
recovery evidence, not proof that unknown separate descendant groups closed.
Inspect their native closure before explicit owner-authorized retirement; the helper does not infer closure or auto-delete
incomplete work. Within a first live attempt, admitted substeps and compiler
caches stay in one cohort. Unknown directories fail closed and are preserved.
Caches and logs retire with their admitted completed cohorts. Corrupt completed
cohorts fail closed instead of silently replacing evidence. No account, source
checkout, signing keychain, simulator data or unrelated build output is retired.

SIGTERM cancels and reaps the helper's native builder process group; the nested
Go builder separately cancels/reaps its own Go process group. Completion manifests
are atomic and appear only after all three outputs pass admission.
