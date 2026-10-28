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

Select dependency installs by directory with `--filter '{./packages/desktop-app}...'`
from the repository root. The root and Desktop package share a name; a name
filter also admits the root mobile/build graph. Measure actual guest Data APFS
free space separately from host free space and disk image file size. Inspect
and retire failed owned package caches through their native producer commands.

Verify audio with independent evidence: a timed guest tone must raise decoded
viewer audio and recover to silence; microphone mute/unmute must change a guest
recording through the exact installed BlackHole output/input pair. Signing,
device enumeration and connection status alone do not establish success.
