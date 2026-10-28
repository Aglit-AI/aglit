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

```sh
pnpm dev
pnpm dev --app /absolute/Aglit.app
pnpm dev --compile-only
```

The launcher compiles the real Host controller, preload and setup renderer into
a private source session inside the Host's sandbox container. A fixed selector
allows only an actual signed Apple Development Host to load those owned,
hash-checked source outputs. Distribution apps reject source mode. The signed
native engine, installed package resources, account/profile and all native
custody checks remain unchanged.

Esbuild watches imported source. Renderer changes reload the existing setup
page; controller/preload changes request normal Host relaunch. The Host uses
its normal shutdown/save and reconnect lifecycle, preserving its VM. These
are renderer reload and controller restart, not guest Desktop API HMR. Guest
Desktop changes still require their own supported development or update path.
Compilation alone does not prove either reload or VM preservation: exercise a
changed action and inspect the actual running source and native VM identity.

`--profile-id UUID` selects an isolated development profile through the Host's
existing setup flow. Leave it unset to use the original base profile. Neither
option clones or migrates another employee's VM. Ctrl-C requests the source
Host's normal shutdown; it never deletes a VM or terminates another Host.

Prepare missing JavaScript tools once in a cold, owned task checkout, using
repository-pinned pnpm 12.6.0. Reuse an already prepared checkout without
reinstalling or relinking its dependencies. Host source iteration needs the
Host package's compiler and UI dependencies; it does not need Desktop's full
dependency graph or an additional Electron installation.

From the task checkout root, inspect the selected projects before installing:

```sh
pnpm --version
pnpm --workspace-packages packages/host-app \
  --filter '{./packages/host-app}' list --depth -1 --json
pnpm --workspace-packages packages/host-app \
  --filter '{./packages/host-app}' install \
  --frozen-lockfile --ignore-scripts --node-linker=isolated
pnpm --dir packages/host-app dev --compile-only
```

The version must be 12.6.0 and the list must contain only
`@aglit-ai/host-app`. `--workspace-packages` limits the discovered workspace
projects; `--node-linker=isolated` avoids the repository's broad hoisted install.
A frozen install with only `--filter` can still restore unrelated root and
workspace dependencies. The same explicit project-scope pattern is used in
`scripts/deploy/package-build-dependencies.cjs`. Keep the frozen lockfile and
workspace overrides; do not use `--ignore-workspace` or regenerate the lockfile.
Scripts stay disabled because the signed Host already supplies the native
runtime. Compilation checks the prepared tools without starting an app or VM.

Run the source launcher from the existing authorized Terminal or SSH session.
Native signing uses its existing GUI Keychain job separately; that job does not
establish permission for a source compiler to write the Host container. If macOS
denies container access, use the normal Terminal launch and its scoped app-data
consent flow, then retry the exact failed write. Preserve existing permissions.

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
