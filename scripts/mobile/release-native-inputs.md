# Device native release inputs

Normal iOS archives must call `release-native-inputs.py` before Xcode and apply
its `xcodebuildArgs` to every archive attempt (including signing fallbacks).
The app project must consume all three `AGLIT_MOBILE_{CODEX,VITRE,PROXY}` linker
and Swift flag pairs. `FRAMEWORK_SEARCH_PATHS` is also necessary for Vitre's Swift
import. The helper does not deploy, upload, install toolchains, or run OAuth.

```sh
python3 scripts/mobile/release-native-inputs.py \
  --cache-root "$HOME/.aglit-ai/pipelines/mobile-native-ios"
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

At most two completed cohorts are retained: the selected build and one prior
completed cohort. There is at most one incomplete cohort; retry resumes its Rust,
Gradle and Go caches and already-admitted native outputs. Go's failed source
expansion alone is recreated because its pinned builder requires a fresh output
directory. A new native fingerprint retires an older incomplete cohort. Cleanup
runs only under the exclusive lock and only for exact fingerprint directories
with this helper's owner marker. Unknown directories fail closed and are preserved.
Caches and logs live in those cohorts and retire with them. Corrupt completed
cohorts fail closed instead of silently replacing evidence. No account, source
checkout, signing keychain, simulator data or unrelated build output is retired.

SIGTERM cancels and reaps the helper's native builder process group; the nested
Go builder separately cancels/reaps its own Go process group. Completion manifests
are atomic and appear only after all three outputs pass admission.
