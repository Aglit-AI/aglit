# Native Mac development

From the synced project checkout, start the normal Desktop Electron app with
its Vite renderer and embedded API:

```sh
pnpm -C packages/desktop-app run dev
```

From a fresh checkout, run `pnpm install --frozen-lockfile` from the repository
root. The local API also needs `certs/aglit.test.pem` and its key; use
`node scripts/dev/setup-local-aglit-dev.js` for first-time machine setup before
starting Desktop. Renderer edits reload through Vite; the Electron watcher
rebuilds and restarts the app for main-process and embedded API edits. Keep the
isolated Dev profile rather than sharing the profile of an installed Desktop app.
If the synced checkout already has a watched Desktop Dev instance, reuse that
window. A second launcher can contend for the same Dev profile and API ports.
The default Mac command runs the embedded API; use `dev:all` when also working
on the separate Public API/Wrangler stack.
Set `AGLIT_DEV_CREATE_LOCAL_WINDOW=0` when no Desktop window is needed.

## Mac VM development

On Apple Silicon, `dev` builds and ad-hoc signs the local VM engine with the
virtualization entitlement. Xcode Command Line Tools must be installed. The
engine is cached by its native build inputs; JavaScript edits do not re-sign it.
Dev logs this mode and uses a separate VM disk directory. Packaged apps still
require the original release signatures.

For guest provisioning, point Dev at a directory with the signed vendor
bootstrap and the qualified Desktop CLI bootstrap capsule. Dev uses these
data files, not a packaged app or its engine:

```sh
AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES='/absolute/path/to/guest-inputs' \
  pnpm -C packages/desktop-app run dev
```

Copy `customer-vendor-bootstrap.zip` and `customer-vendor-bootstrap-archive.json`
from an existing Desktop build. For registration, include
`customer-cli-bootstrap.zip` and `customer-cli-bootstrap.json` from a Desktop
build or its Pipeline CLI capsule cache. The guest still verifies its bootstrap,
and Desktop checks the CLI archive against its descriptor. VM setup downloads
the same pinned vendor image as packaged Desktop.
Desktop Dev and packaged Desktop retain verified OCI layers under
`.image-cache/<manifest-digest>` in their respective native VM roots. A new VM
reuses complete layers from that cache, verifies every digest, and skips the
registry when no layers are missing. The cache keeps the compressed image on
disk; the VM still needs space for its expanded disk and the normal reserve.

To seed Dev from an existing OCI prefetch, set `AGLIT_DEV_MAC_VM_IMAGE_CACHE` to the
absolute path of a private directory containing `manifest.json` and completed
`<sha256>.blob` layers. Dev stages those layers into the new VM's source
directory and verifies their digests before importing them. An IPSW is not
used by this path.

Sign in to the local Dev app before opening Computers. The browser Console is
not a substitute for the local VM setup surface. To verify provisioning,
capture the setup dialog, provisioning progress and the running computer after
its guest registers. Confirm that the registered computer is the one created
by the test: a running local catalog entry alone does not prove registration.
Do not copy another account's enrollment, VM or guest identity. Check host and
guest APFS space separately; free host disk space does not prove free space
inside a VM.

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
