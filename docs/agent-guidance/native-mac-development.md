# Native Mac development

Start the normal Desktop Electron app with its Vite renderer and embedded API:

```sh
pnpm -C packages/desktop-app run dev
```

From a fresh checkout, run `pnpm install --frozen-lockfile` from the repository
root. The local API also needs `certs/aglit.test.pem` and its key; use
`node scripts/dev/setup-local-aglit-dev.js` for first-time machine setup before
starting Desktop. Renderer edits reload through Vite; the Electron watcher
rebuilds and restarts the app for main-process and embedded API edits. Keep the
isolated Dev profile rather than sharing the profile of an installed Desktop app.
The default Mac command runs the embedded API; use `dev:all` when also working
on the separate Public API/Wrangler stack.

Put temporary verification worktrees under an owned, non-group-writable
directory such as `~/Projects`. The local API refuses to create its signing key
under a world-writable ancestor such as `/private/tmp`.

## Mac VM development

New VM setup needs an Apple Silicon Mac and an intact, signed Desktop VM Dev
artifact with local-source support and the checkout's Electron version.
`dev` automatically installs or refreshes its cache from a newer compatible
installed Staging Desktop. If no compatible app is installed, get the signed
Pipeline artifact, quit Desktop Dev and run:

```sh
pnpm -C packages/desktop-app run dev:install-vm-harness /absolute/path/to/desktop-vm.app
pnpm -C packages/desktop-app run dev
```

The signed app is the native VM engine's parent; the renderer, main process and
embedded API use local development output. JavaScript edits do not require a
new signature. Production and Mac App Store/Host builds are not development
harnesses. For renderer or API work that does not need native VMs, use
`AGLIT_DEV_VM_HARNESS=0 pnpm -C packages/desktop-app run dev`.

On the signing builder, `AGLIT_PACKAGE_DESKTOP_VM_DEV_HARNESS=1` opts the
existing native Desktop VM packaging flow into a directory-only development
artifact. It uses the existing VM engine and signing checks, and cannot be
selected for a GitHub release. Do not re-sign a shipping app to turn it into a
harness.

In Computers, verify a new VM by capturing the setup dialog, provisioning
progress and the running computer after its guest registers. Confirm that the
registered computer is the one created by the test. Do not copy another
account's enrollment, VM or guest identity. Check host and guest APFS space
separately; free host disk space does not prove free space inside a VM.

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

Verify a distribution/TestFlight package separately on an original device with
no development services before App Store review. For guest audio, check both
that a timed tone reaches the viewer and that microphone mute/unmute changes a
guest recording through the exact installed BlackHole output/input pair.
