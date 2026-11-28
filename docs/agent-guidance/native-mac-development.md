# Native Mac development

`pnpm dev`, Host `pnpm dev`, and Desktop's Mac entry start the actual signed
Apple Development Host. That Host creates, enrolls, starts, stops and resumes
its own VMs through the normal setup UI. An existing VM, copied enrollment,
manual SSH identity or VM request JSON is not a development prerequisite.
The removed existing-VM source viewer is not a fallback.

Build the native development shell once through the existing Mac Store
signing workflow, using the original developer Keychain and matching Mac
provisioning profile. Point `AGLIT_MAC_STORE_DEVELOPMENT_APP` at that app, or
install it as `~/Applications/Aglit Host Local Dev.app`. Native changes and
changes to the signed source loader require a new shell. Ordinary JavaScript
edits do not require repackaging or signing.

The root launcher also reads app/profile selectors from the checkout's ignored
`.env.development` before choosing its native owner. Existing shell values and
explicit `--app` / `--profile-id` options take precedence.

When no signing key is configured, the Mac local Public API creates a private
session key beside that checkout's isolated Wrangler KV. It reuses the key on
restart; normal generated-code login still verifies the challenge and account.
When Gmail delivery is absent, the requested local sign-in code appears in the
Public API Worker log without requiring verbose mode.
The Mac supervisor also supplies the browser's localhost API, Console and guest
runtime routing, so sign-in stays on the same local stack without DNS setup.

```sh
pnpm dev
pnpm dev --app /absolute/Aglit.app
pnpm dev --compile-only
```

For fresh CLI bootstrap acceptance, run the same admitted signed Host with a
task-owned `--profile-id UUID` and `--cli-setup`. This keeps Host source reload
but uses the ordinary CLI installation path instead of the Desktop source/HMR
adapter. The signed source session supplies the qualified CLI capsule; this
selector grants no VM or account authority. Keep ordinary development on its
existing profile and omit `--cli-setup` to retain Desktop HMR.

A `--cli-setup` mini computer runs the published runtime, so a runtime change
cannot be seen there until a release. To check one first, commit it locally,
build the Production-identity runtime on the same Mac in a checkout separate
from any Pipeline workspace, and install it into that profile's mini computer.
Each build needs a new local commit: the version comes from the commit count,
and the mini computer only moves to a higher version.

```sh
(cd packages/desktop-app && \
  AGLIT_PACKAGE_CD_SOURCE_COMMIT=$(git rev-parse HEAD) pnpm run build:production)
node packages/desktop-app/controller-dev/install-dev-mini-computer-runtime.cjs \
  --profile-id UUID --app "/absolute/Aglit AI.app"
```

The mini computer applies its usual signature and clean-build checks to it, and
the runtime lands in a new `runtimes/` generation exactly as an update would.
The script only reaches a mini computer recorded by a development profile.

The launcher compiles the real Host controller, preload and setup renderer into
a private source session under the owned checkout's `.dev` directory. Its
read-only server binds an ephemeral IPv4 loopback port and serves only the five
fixed compiled files and their closed hash manifest. A per-session Ed25519 key
signs each snapshot; its private key stays in compiler-process memory. The
signed Apple Development Host verifies that session and public key, pulls the
snapshot and writes its own sandbox container. The external compiler needs no
access to Host enrollment, account files or protected app data. Distribution
apps reject source mode.

The transport rejects browser origins, CORS preflights and other routes. Its
only status messages identify a started Host or a requested restart; the
launcher verifies the actual process owner, selected executable and exact source
session arguments before acting. This source channel grants no VM control or
account authority. The signed Host retains the native engine, installed package
resources, account/profile and all native custody checks.

Esbuild watches imported source. Renderer changes reload the existing setup
page; controller/preload changes request normal Host shutdown. After the
verified Host process exits, the launcher reopens the same app and profile
through LaunchServices with its original source-launcher environment. It does
not inherit SDK/bootstrap variables mutated inside the prior Host. The Host
uses its normal save and reconnect lifecycle, preserving its VM. These
are Host renderer reload and controller restart. The same launcher also owns
the Desktop compiler and its guest handoff described in the
[shared source loop](native-development.md#source-handoff-inside-the-same-app).
The signed guest development wrapper is installed once, reuses the original
native dependencies and profile, and loads immutable JavaScript through the
Host's read-only VM share. Renderer HMR and backend generation replacement use
that existing wrapper; ordinary edits do not reinstall Desktop or recreate VMs.
Compilation alone does not prove either reload or VM preservation: exercise a
changed action and inspect the actual running source and native VM identity.

`--profile-id UUID` selects an isolated development profile through the Host's
existing setup flow. Leave it unset to use the original base profile. Neither
option clones or migrates another employee's VM. Ctrl-C requests the source
Host's normal shutdown; it never deletes a VM or terminates another Host.

Prepare missing JavaScript tools once in a cold, owned task checkout. Reuse an
already prepared checkout without reinstalling or relinking its dependencies.
The explicit preparation command uses the repository's public checksum-pinned
pnpm 12.6.0, pinned YAML parser and canonical Host-only dependency projection:

```sh
node packages/desktop-app/controller-dev/prepare-mac-host.cjs
node packages/desktop-app/controller-dev/start-mac-host.cjs --compile-only
```

It preserves the original manifests and lockfile, projects only the Host's
reachable frozen dependencies and patches, disables package lifecycle scripts,
and retains its own content cache and completion receipt. It does not download
another Electron runtime; the signed Host supplies that runtime. A repeated
preparation reuses the verified completed graph. Normal source startup never
installs dependencies implicitly.

Do not substitute a filtered workspace install: even pnpm 12.6.0's
`--workspace-packages` plus `--filter` and `--node-linker=isolated` restored root
dependencies in the observed cold checkout. The canonical
`scripts/deploy/pipeline-host-dependencies.cjs` projection supplies the supported
boundary. Compilation checks the prepared tools without starting an app or VM.
If global Corepack is unavailable, run the direct Node source entry instead of
repairing shared tool state:

```sh
node packages/desktop-app/controller-dev/start-mac-host.cjs
```

Run the source launcher from the existing authorized Terminal or SSH session.
Native signing uses its existing GUI Keychain job separately. Source compilation
stays in the task checkout; the Host owns container ingestion, so the old
external-compiler app-data permission failure is not a setup prerequisite.
Preserve existing permissions and verify the actual signed Host starts its
source session before beginning VM setup.

Each physical development Mac needs its own source checkout, local source
session and Host profile. The signed shell may be reused across Macs only
when its actual development provisioning profile admits each target. Signing
keys remain on the original developer Mac; transfer signed artifacts only.
A missing provisioning device is separate from an SSH Keychain-session error.
TestFlight/distribution apps reject source mode and cannot replace this shell.
Use the existing signed profile workflow for a newly admitted development Mac,
then verify its actual launch before starting setup. Never copy another Mac's
Host enrollment, VM, guest identity or accounts to make a second dev session.

Run VM setup on the original physical Mac with native virtualization support.
An employee's existing guest can compile source, but does not establish that
nested VM setup is supported. Preserve that employee's running VM and work.
Measure actual guest Data APFS free space separately from host free space and
disk image file size. Inspect and retire failed owned package caches through
their native producer commands.

Verify audio with independent evidence: a timed guest tone must raise decoded
viewer audio and recover to silence; microphone mute/unmute must change a guest
recording through the exact installed BlackHole output/input pair. Signing,
device enumeration and connection status alone do not establish success.

## Desktop permission helper compatibility

Host and Desktop release versions do not need to match. The selected Desktop
owns `customerCapturePermissionSourceSha256` and its bundled
`managed-macos-tcc.py`; packaging verifies that these two belong together. Host
does not compare this hash with its own bootstrap helper or release version.
An existing valid v1/v2 receipt with an older helper hash triggers the selected
Desktop's owner-checked migration, then an atomic helper replacement and a new
receipt. It does not require a Host update or VM recreation.

A missing or mismatched source asset, invalid receipt or lost native authority
can still block guest worker readiness. Do not bypass the hash check to handle
release skew. For package acceptance, exercise an older supported Host with an
updated Desktop on its original VM, confirm migration completes, and perform the
affected native tool action. A matching receipt or healthy broker alone does
not prove that a pending permission prompt was handled.

## Current source entry and capacity checks

The signed Host owns VM lifecycle and source handoff. The guest Desktop owns its
API entry, which serves the admitted source renderer on `/setup/local-employee`
and forwards renderer HMR to the existing loopback Vite server on 5174. A running
Vite process alone does not prove that this API route stopped serving bundled
HTML: inspect the actual route response, renderer connection and a changed action
inside the Host's original guest view.

Before initial development activation or shell migration, the original guest
checks its profile filesystem for at least 512 MiB available. A missing or
outdated shell additionally requires the signed archive and expanded candidate
sizes before staging begins. Capacity is checked again before displacement and
launch. Existing ready runtime status remains readable at low disk space.
Desktop generation replacement applies the same 512 MiB floor before calling
replacement; failure returns a readable message and preserves the current
runtime. Its control request allows 150 seconds, with a 180-second SSH deadline.
These admission checks cannot reserve space against concurrent writers.

Mike's existing 50 GB image has a constrained guest APFS filesystem; physical
host free space and image capacity do not establish guest free space. Preserve
its identity, data and Recovery partition. The future 128 GB native template
producer is source implementation awaiting actual image qualification, not an
in-place expansion or an already published default.

Whole-journey acceptance remains unproven until the actual signed app completes
setup, selects admitted renderer/backend source, preserves the original VM and
active work across a measured edit, performs an authenticated local API action,
and passes both audio directions. Verify a distribution/TestFlight package on a
separate original device with no development services before App Store review;
development build 113 is not that distribution proof.
