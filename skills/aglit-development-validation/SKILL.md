---
name: aglit-development-validation
description: Build and validate changes in aglit-ai using focused checks, lean VM workflows, and existing authenticated product surfaces.
---

Proof is captured automatically: when you mark a todo done, its newest successful source tool result (a screenshot from the browser/desktop/device check you just ran, otherwise the command or file output) is attached to the todo and the task. Run the real check, then mark the todo done. A PR proof comment is optional extra context for reviewers; never keep a todo or task open, or add a todo, only to publish proof. Actual acceptance still matters: if the check itself could not run or failed, keep that todo open. Write verification as its own todo ("Verify X in Dev"), not bundled with the fix.

For local/multi-device setup, HMR and visual review, first use [Agentic Dev Swarm Setup](../agentic-dev-swarm/SKILL.md) and its bundled PR template. Evidence belongs in the current open dev-swarm-to-master PR (discover it on GitHub before posting), not report documents.

Use this skill when building or validating Aglit changes. Read [the task guidance](references/guidance.md) when its development mode applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

Do not download or install mobile simulator runtimes on employee devices or their physical hosts. In particular, `xcodebuild -downloadPlatform iOS` downloads an iOS Simulator runtime even when the intended build uses `-sdk iphoneos`. Use the installed device SDK and the existing compiled-resource fallback for the Xcode asset-compiler issue; preserve the missing-capability error instead of adding a simulator. Native setup and its children must stay under the existing resource admission and process ownership; do not detach an installer around those guards.

For missing development settings or a fresh checkout, read [development configuration](references/development-configuration.md). Use the managed-device setup skill for the Squad Google account and credential recovery.

Keep reusable executable helpers under the appropriate `scripts/` directory and authored reference material under `docs/`. Keep temporary task files and generated output in the owning session or outside-Git task workspace. Store acceptance evidence and handoff context in the canonical task/chat; do not create loose proof, evidence, handoff, `.agle*`, or agent-named artifacts in the repository root.

Before selecting a checkout or SSH target, follow [development environment identity](../../docs/agent-guidance/development-environment.md). Agle currently runs locally as `allen` on `Agle-2.local`, with Git source at `/Users/allen/Projects/monorepo`; the older `/Users/admin` managed-guest path is historical. Verify the current shell and device registration rather than SSHing to the old guest by default.

Normal production delivery after an authorized merge to master is handled by the registered [package Pipelines](../../docs/agent-guidance/package-pipelines.md#production-delivery-after-merge). Existing automatic progression does not need a separate manual deployment. Verify the live run's source and actual release outcome when reporting status; a merge or simulator build does not establish TestFlight or production availability. Preserve configured gates and holds.

Pipeline source validation must cover the complete command chain. An explicitly
included package path does not recursively admit that package's dependencies.
Public API builds the standalone Pipelines browser and the full remote renderer;
include the canonical runtime-ui package, then exercise the actual reusable source
and renderer build boundary. Schema generators must prepare their frozen workspace
tools and root lockfile patches before running; never accept a home-directory
module fallback as the intended dependency.

For iOS native libraries, resolve an existing Xcode installation per command and
bind SDKROOT to its iphoneos device SDK. A working xcodebuild version or selected
DEVELOPER_DIR alone does not override an inherited desktop SDKROOT. Verify a real
arm64 iOS15.1 object/archive with the device archive inspector; preserve failed
native cohorts and their process evidence. No simulator component is required.

Authorized local Dev work includes the focused Dev builds, compilation and guarded reloads needed to implement and verify the requested change; do not ask Allen for separate permission for those steps. Preserve resource admission, original profiles, active work and native approvals. Staging builds and releases must continue through the registered Pipelines; this Dev exception does not authorize manual Staging packaging, signing, publication or deployment. Other release operations retain their explicit authorization requirements.

## Recover the existing local Dev runtime

Treat a blocked Dev route as a recovery task, not a reason to stop after unit checks. On Agle, `scripts/dev/reload-private-dev-runtime.sh` adopts current source into the original Dev app through its own admission; if that is refused because the runtime is wedged (for example storage or settings reads fail), run it again with `--restart`. Both log to `~/.aglit-ai/development/private-dev-runtime-reload.log`. Use them yourself; do not ask Allen to restart Dev. Follow [development environment identity](../../docs/agent-guidance/development-environment.md) and distinguish the public Worker, renderer, original desktop listener and authenticated account/device flow. Healthy public /health does not establish that settings or chat work.

Discover the live profile and original listener PID. Inspect that profile's private source-watch.json, the recorded owner PID/command and a bounded tail of source-watch-events.log. The watcher may be embedded in start-private-dev-runtime.cjs under launchd; absence of a watch-computer-use-named process does not prove it is missing. Read the original supervisor's loaded log paths instead of assuming the on-disk plist matches them.

Use the existing authenticated native SDK control for status/update-status and verify sourceEntry, sourceApi and active work. A Dev CLI refusal to adopt a staging environment does not establish that this original Dev channel is unavailable: preserve both environments and use only the documented, verified profile channel. Never clear environment guards or copy credentials.

If an existing watcher owns the profile, preserve it and inspect its compilation/admission result rather than launching competing builds. With no owner, use the documented original-profile launcher or bounded --reload-native --once path. Native reload still requires its own fresh admission; busy=false alone cannot override a rejected update-prepare, pending approval or active work. Keep the guard intact and diagnose the actual hold.

A live observer with `followsNative: false` intentionally leaves native changes pending. An explicit watcher invocation can print “Existing source watcher preserved” and exit zero without adopting anything. Check the serving entry and hashes rather than interpreting that exit as recovery. Serialize a necessary handoff through the original LaunchAgent, wait for its actual unload before bootstrap, and restore normal observation afterward. Do not race KeepAlive with a second observer.

Use the original supervisor's saved private environment for native recovery. A Staging tool terminal can carry `AGLIT_CLI_ENVIRONMENT=staging` into a source Dev launch and cause “Computer Use package environment differs.” Keep that guard intact; do not clear variables, change account origins or adopt another profile to force startup. The original `start-private-dev-runtime.cjs` supports bounded `AGLIT_DEV_RELOAD_NATIVE_ONCE=1` in that original supervisor environment. Restore the temporary request after the supervisor has consumed it; never leave continuous native reload enabled as a recovery shortcut.

When preparation reports a missing signed OS-authentication helper, inspect the exact original native process's configured helper in memory and run `inspectScreenCaptureHelper` on that path. Persist only that verified original path as `screenCapture` in the existing profile root's private `native-helpers.json` (mode 0600), then verify readback through `resolveComputerUseDevelopmentNativeEnvironment`. Do not scan other apps or cohorts, copy credentials or weaken signature/capability checks. If fixed generation slots are already selected, preserve capacity. A reviewed prepared selected generation can be launched through the original supervisor with bounded `AGLIT_DEV_LAUNCH_PREPARED_ONCE=1` only after native process, listeners and observer ownership are absent; this path does not admit replacement of active work. Restore the temporary request and confirm the native SDK, source hashes and normal watcher afterward.

If an orphaned legacy observer has `followsNative: true` and its exact command includes `--reload-native`, repeated source edits can keep replacing the app while the normal LaunchAgent repeatedly reports “Existing source watcher preserved.” Verify the recorded PID and current command first. During authorized Dev recovery, gracefully stop that observer through its normal SIGTERM handler, which preserves the running app; let any admitted update finish and the original LaunchAgent reclaim observation. Confirm the replacement owner has `followsNative: false`. Do not kill the native app, remove a live ownership file, or launch a competing watcher.

Private Dev web (ports 58884, 58888, 58889) is a blue-green supervisor in front of a replaceable Vite backend. To get a fresh web graph without dropping any surface, send `kill -USR2 $(pgrep -f 'start-private-dev-web.cjs$')`: a replacement backend warms the surfaces already in use, then traffic flips. Do not `launchctl kickstart -k` the private-web job for this; that takes all three surfaces down. The private Dev Public API (port 58887) works the same way: `kill -USR2 $(pgrep -f 'start-private-dev-api.cjs$')` swaps in a health-checked Worker while the Rivet engine and bridges stay up, and source edits do this automatically. See [Dev verification reliability](../../docs/development/dev-verification-reliability.md).

Verify the serving PID and accepted source hashes after adoption, then repeat the failing action through dev.aglit.ai with its original account and device. Keep source adoption, public health, real provider response and UI acceptance distinct. Update the local skill from verified recovery findings rather than adding a generic blocked checklist.

## Load only the relevant boundary

- [Local SDK execution](references/local-sdk.md): desktop tool execution, seeding, smoke checks, and missing Dev tray/unanswered WebRTC host startup diagnosis.
- [Installer and native admission](references/installer-admission.md): desktop packaging, signed helper custody, sparse build inputs and platform qualification. Search this reference for the affected component before reading its relevant section.
- [Workspace conventions](../aglit-workspace-conventions/SKILL.md): source ownership, sparse checkout and dependencies.

Follow AGENTS.md's current no-test/no-formatting policy even when older references mention tests or lint. Use targeted syntax/compilation checks and bounded real product checks. Establish local behavior before treating packaging, signing or Pipeline success as proof. For settings changes, verify persisted readback after a real UI save, including the root assistant. Saved per-agent configuration takes precedence over workspace defaults; do not reintroduce preset overrides or strip the root assistant’s provider/model updates. A successful mutation response alone does not establish persistence. Use an isolated real VM engine/profile for Host VM setup/control; preserve existing identities and running work. Report exactly which behavior was exercised and any acceptance gap.

Settings reads should load with their section, and a memory failure must not become a banner on Models or Name. For nested provider setup, pass a dialog layer above the enclosing Agent Settings layer; reading an overlay context does not publish a parent Dialog’s own layer. Exercise the visible Switch account click and inspect provider settings plus a surfaced sign-in failure. Native memory readers need actual device acceptance in addition to fixture checks; an older native client must report unavailable rather than pretend its memories are empty.

After pnpm lockfile changes, check native autolinking against `Podfile.lock`. Dependency deduplication can move an unchanged Expo pod from app-local to root `node_modules`; compare its actual autolinker path and podspec checksum before aligning both locked source paths. Keep CocoaPods deployment mode enabled and verify the native build through the original Pipeline.

Windows Desktop imports the Host metadata in `packages/host-app/windows-store-identity.json`. Keep that exact file in its Windows release input scope and exercise the actual Electron compiler metafiles; a clean checkout alone cannot prove complete source coverage.

Unsigned Windows branding must use the pinned builder's actual resource editor.
The pinned app-builder-lib 26.15.3 needs the reviewed NSIS archive-filter backport
in its existing patch. Its bundled extractor silently omitted six ARM64-filtered
files in Desktop 15941 even though installer exit and ZIP/archive inspection
passed. Preserve the collector/uninstaller patches and matching lock/provenance
hashes. Qualify actual installed files against the complete admitted ZIP; use the
bundled Node filesystem verifier for long paths rather than changing OS settings.
Electron-builder 26.15.3 removed builder-util's executeAppBuilder export and uses
app-builder-lib/out/util/resEdit internally. Call that same editor directly with
the app's build/product versions, product strings and original icon; keep certificate
discovery and signing disabled under the existing unsigned publication policy.
Qualify a copy of the actual Windows executable before another full build, then
read its version resources natively and compare every icon payload. Preserve the
failed original package and require normal installer/ZIP and receipt verification.

Register shared packaging hooks such as windows-app-branding.cjs in the canonical
Windows release inputs. Exercise both Desktop/Host source selection and tool-input
coverage before pushing; a helper-only fix can otherwise leave CD on the old source.

Validate the saved Windows ZIP with the canonical native inspector before
pushing packaging changes; `scan-public-native-guest.py` takes the ZIP file,
platform and actual source. AfterPack success did not exercise exact Electron
resource provenance or the Windows generated-schema scope. Replay the pinned
editor/icon and require every executable byte to match. Generated schema proofs
need the same exact authored context on both platforms, with original non-email
scans retained. Check changed code/icon/ASAR and unknown email, wrong context,
plain and UTF-16 credential rejection before normal publication.

For CLI updater edits, exercise the real Git-source npm pack and complete privacy scan. Its public company-publisher predicate is admitted by an exact reviewed updater hash; update that narrow hash after reviewing the changed module, and verify a modified updater still fails at that gate. Syntax checks do not exercise this boundary.

Qualify Windows CLI bootstrap creation and its mandatory cached reconstruction on the original native runner. Deep npm vendor reads need canonical local-drive admission followed by extended filesystem paths; npm's own package-import resolver additionally needs a short private reconstruction directory within the same Pipeline artifact root. Preserve exact official archive SRI, vendor membership, the complete CLI privacy scan and deterministic archive comparison; retain failed attempts and leave OS path policy unchanged. Native control clients serialized from a minified Host must require their builtins inside the function; exercise that actual serialized function before treating compilation as proof.

CLI is the canonical Desktop installation and update path. Publish qualified
same-source Desktop runtimes before the CLI and pin them in its public manifest.
Do not publish a CLI whose required Desktop runtime is unavailable. Run real npm
pack/privacy, company-publisher and registry readback checks. Exercise aglit update
and verify native runtime adoption and required control actions, preserving device
identity, profiles, active work, signing, integrity and custody. Legacy standalone
Desktop installers and managed source deployment are retired installation routes.
Host/Store product policies remain separately scoped.

The npm-delivered Desktop policy requires the company Developer ID signature,
source/integrity/privacy inspection and native custody, without app or DMG
notarization submissions, staple validation or CLI Gatekeeper assessment. Keep
Host and Store policies separate. Retained older Apple submissions are not a
gate for a new signing-only Desktop release. Never publish a failed old build.
The original publication runner needs its existing identity-denylist policy in
the OS deployer store; use its GUI deployer context to provision/verify that
private configuration without printing values. Read exact frozen source blobs
from Git objects with path/mode/size/hash checks; keep the live reviewed-head
check against GitHub.

When handing Pipelines from a source poller to the installed runtime, verify the next actual dependency preparation and completed-receipt progression. Launch Services must receive the selected native package-manager PATH explicitly, and the owned login entry must preserve it. A ready controller alone did not prove these paths; an older installed controller also failed to save a completed receipt before preparing its next stage. Preserve original native commands and use the supported release/recovery path.

Public API publication custody uses a hashed native hardware identity and OS account. DHCP can change the network hostname mid-deployment. Keep legacy intents immutable; a mismatched legacy hostname needs explicit trusted original-occurrence evidence during protected reconciliation, including its positive native closure and actual provider readback.

Qualify signed JavaScript updates against the actual compiled native closure. Desktop 17471's retained generation supervisor transitively bundles Pipeline recovery, repair and agent admission; those source paths are not independently updateable. Its sealed native entry also bundles the application loader/control. Preserve the final byte comparison and use a native release until those boundaries are actually separated; a source-path classifier alone did not prove compatibility.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
