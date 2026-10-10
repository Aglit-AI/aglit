# Aglit VM Images

This package tracks managed demo VM image metadata and provides pnpm commands for storing large images in private Cloudflare R2.

The image bytes are intentionally not committed. Local image files live under `packages/vms/images/` and are ignored by git.

Defaults:

- R2 bucket: `aglit-vm-images`
- Cloudflare account: `8ccd8a0c0c37fbe50594937c55680004`
- Token env: `CLOUDFLARE_API_TOKEN`

Commands:

```sh
pnpm run bootstrap:managed-mac -- --host-id <host>
pnpm --filter @aglit-ai/vms run ensure-bucket
pnpm --filter @aglit-ai/vms run list
pnpm --filter @aglit-ai/vms run stage:mac
pnpm --filter @aglit-ai/vms run stage:windows
pnpm --filter @aglit-ai/vms run stage:linux
pnpm --filter @aglit-ai/vms run upload:mac
pnpm --filter @aglit-ai/vms run upload:windows
pnpm --filter @aglit-ai/vms run upload:linux
pnpm --filter @aglit-ai/vms run download:mac
pnpm --filter @aglit-ai/vms run download:windows
pnpm --filter @aglit-ai/vms run download:linux
pnpm --filter @aglit-ai/vms run restore:mac -- --target-host <host> --target-path Projects/aglit-mac/tahoe-base --replace --bootstrap --via-r2
pnpm --filter @aglit-ai/vms run restore:windows -- --device-id <device-id> --replace --bootstrap --via-r2
```

The scripts use Wrangler R2 object commands. They will use `CLOUDFLARE_API_TOKEN` when present, which avoids interactive Wrangler OAuth.

`stage:*` copies or archives the canonical host-side image into the ignored package-local `images/` directory first. `upload:*` uploads the package-local artifact to R2.

Windows capture is VM-attached-disk based, not manifest-path based. Before `stage:windows` or a direct R2 upload, the source VM must be stopped. The tool resolves the disk Hyper-V has actually attached, follows any AVHDX checkpoint chain, and uses `Convert-VHD` to flatten that complete state into the dedicated capture path from `vm-images.json`. It records capture provenance beside the VHDX and includes that provenance in the R2 chunk manifest. The tool refuses to capture a running VM or to overwrite any member of the active disk chain. This prevents a stale checkpoint parent from being published as the current VM image.

Windows chunk uploads put every capture in a provenance-derived, immutable R2 part namespace. Equal part length is not proof that a chunk belongs to the same capture, so a new capture can never reuse an older image's parts. Use `--resume 1` only when retrying the exact same immutable capture artifact; the shared final manifest is published only after all capture-specific parts and the complete SHA-256 are ready.

If an upload fails after capture preparation, `--reuse-capture 1` skips another `Convert-VHD`. The command validates the immutable capture sidecar, confirms its source disk remains in the VM's current disk chain, and checks capture path and byte size before reuse. Because it reads the separate capture artifact, the source VM may be restarted after capture completes even when Hyper-V adds a new automatic-checkpoint child. This does not enable R2 chunk reuse.

Use `--reuse-capture 1 --optimize-capture 1` to run Hyper-V `Optimize-VHD -Mode Full` on the detached capture before upload. Optimization updates capture provenance and therefore creates a new immutable R2 part namespace.

`restore:mac` downloads the package-local artifact from R2 when missing, uploads it to the target host, restores it under the host-side Tart image tree, creates the `~/.tart/vms/<vmName>` symlink, and validates `tart get <vmName> --format json`. Use `--replace` when intentionally overwriting an existing restored VM path. Local artifact paths are package-root relative when not absolute; remote restore paths are target-host home relative when not absolute or `~`-prefixed.

`restore:windows` restores the captured VHDX for a Hyper-V managed Windows VM. Use `--via-r2` for managed hosts so the host downloads the image directly from R2 instead of relaying the large VHDX through the local machine. The restore verifies the manifest size and SHA-256 before attaching the disk. Use `--replace` when intentionally overwriting the current VM disk, and `--bootstrap` to run the managed Windows guest bootstrap after the restored VM starts. By default, the restored guest receives all host logical processors except two; use `--host-processor-reserve` to change the host reserve or `--processor-count` for an explicit guest count. Hyper-V requires an existing running guest to be shut down before its processor count can change; the restore path already powers it off before enforcing this policy. Bootstrap enforces the fleet display contract at 1440×900. Managed app installation then fails closed unless the canonical `C:\Users\User` runtime, Chrome, the enabled Aglit extension, its native host, a live extension connection, and the 1440×900 display are all present.

Windows bootstrap also sizes VM memory from the physical host's available RAM. It reserves the greater of 8 GB or 20% of host RAM for the host, then gives the VM a dynamic range from its startup RAM to the remaining whole-GB budget, with a 75% demand buffer. When less than 2 GB of safe expansion remains, it keeps fixed startup RAM. Bootstrap gracefully shuts down a running VM before changing memory bounds and starts it again as part of the normal bootstrap; development-toolchain-only mode does not change VM memory.

For large Mac Tart exports, prefer `--via-r2`. It uploads chunks directly from the source host to R2 with the existing Cloudflare API token, downloads those chunks directly on the target host, verifies size and SHA-256, then runs `tart import`. This avoids slow local relay transfers while keeping the workflow in `@aglit-ai/vms`.

From the repo root, `pnpm run bootstrap:managed-mac -- --host-id <host>` bootstraps an existing macOS Tart guest without downloading or restoring an image. Install the OS and prepare guest SSH first, then run bootstrap and a full managed app deploy. For Windows, use `pnpm run bootstrap:managed-windows -- --device-id <device-id>` after OS installation. See [fresh OS setup](../../docs/agent-guidance/fresh-os-bootstrap.md).

Captured images are optional recovery artifacts. An intentional captured Mac restore uses `pnpm run restore:managed-mac -- --target-host <host>`; this replaces the target VM and uses R2. Existing `@aglit-ai/vms` stage/upload/download/restore commands remain available. Physical Mac hosts do not need Xcode Command Line Tools: bootstrap installs a user-space CPython at `~/.local/bin/python3`.

When a managed Mac host owns a configured physical iPhone, the managed deploy also verifies the
root `ai.aglit.ios-tunneld` LaunchDaemon and the user-level host iOS bridge. Provisioning tunneld is
idempotent and automatic when non-interactive sudo is available. A new host without root bootstrap
must run the installer once from the staged bridge directory:

```sh
sudo node install-host-ios-device-bridge.js --install-tunneld
```

After that one-time host trust step, launchd starts and recovers tunneld across reboots and regular
managed deploys require no sudo interaction.

Managed Mac bootstrap remains in the deploy tooling:

```sh
scripts/deploy/bootstrap-remote-mac-vm.sh --host-id <host> --skip-app-install
```

For pre-registry host setup on an already installed OS, call `bootstrap-remote-mac-vm.sh --ssh-host <user@host> --vm-name <vm-name> --skip-app-install`. Optional `restore:mac -- --target-host <host> --bootstrap` also calls that bootstrap after an intentional captured restore. Once the restored guest passes health and identity checks, update registry targeting and use the normal managed deploy command for app rollout.

If a restore, migration, or image update needs different behavior, update this package or the existing bootstrap/deploy scripts instead of adding a one-off transfer script.

## Archival when the source host is full

For a stopped Mac VM, `restore --device <archive-image-id> --via-r2 --source-only --stream-export` exports through a private FIFO into bounded 64 MiB R2 chunks, with at most four chunks in flight. No full temporary archive is written on the source host. Each capture uses a fresh part namespace, and every uploaded chunk is read back and checked before publishing the final size/SHA-256 manifest. A running VM, failed export or failed read-back never publishes a new manifest. Failed capture parts remain in their unique namespace for later audited cleanup. Use `--resume-part-prefix <printed-capture-prefix>` only for an interrupted, unpublished capture: the source is exported again and every existing chunk must match the regenerated bytes. A matching partial tail can be extended; any differing bytes fail closed. Published captures are immutable. Run long captures with durable process ownership and saved output; an interactive SSH connection is insufficient recovery evidence. This operation never deletes or boots the source. Incident entries set `archiveOnly: true` and require their exact image ID; platform and device-ID defaults exclude them. Keep source metadata and a distinct archival object key in `vm-images.json`; never replace the fleet baseline with incident evidence. Verify the archive before separately authorizing removal of any original.

Tart exports are not guaranteed to regenerate identical bytes: an actual stopped-VM retry differed at chunk one. For reliable retryable recovery when source disk space permits, add `--prepared-export-path /absolute/path/capture.tvm`. This creates one completed local export with source config/disk provenance and full size/SHA-256 metadata before uploading. Later attempts reuse only that exact verified file; use its new capture namespace with `--resume-part-prefix` after an upload failure. Missing provenance, changed source disk/config, changed archive bytes, insufficient allocated-disk space plus reserve, and paths inside the VM fail closed. Failed exports remove their own partial file; completed local captures remain available until separately authorized cleanup. A failed FIFO capture cannot be combined with a newly prepared export; use a new namespace and restart only its private target import.


## Restore without a full temporary archive

For a new, empty destination, use `restore --device <exact-image-id> --via-r2 --target-only --stream-import --target-host <authorized-host> --target-path <destination>`. This requires a completed streaming capture with an immutable capture manifest, source configuration SHA-256, logical disk size and CPU/memory/disk specifications. Earlier captures remain compatible with the ordinary download/import path. Existing destinations are preserved even when `--replace` is supplied to the streaming path.

To overlap an ongoing canonical capture with its private target import, add `--follow-part-prefix <exact-printed-capture-prefix>`. The tool first reads the selected source VM's stopped state, configuration checksum and specifications over trusted SSH. It receives available chunks into private Tart storage and waits for missing future chunks. The capture must eventually publish matching complete immutable and image-pointer manifests, with the same source snapshot and the full archive size/SHA-256, before the target is accepted or promoted. An incomplete capture times out without promotion; cancellation stops the waiting readers and private importer. This mode requires target-only streaming import and refuses `--bootstrap`. Keep the source stopped and its startup disabled throughout. Monitor both capture and import jobs; a failed source capture is not a completed backup or a reason to boot an unverified candidate.

The target downloads at most four bounded chunks concurrently and feeds them to `tart import` through a private FIFO. Import uses private `TART_HOME` storage on the destination filesystem. Only after the complete archive size/SHA-256, unchanged hardware configuration and stopped VM specifications pass does the tool promote the directory and register the Tart name. A conflicting registered MAC address is rejected instead of changing the captured hardware identity. The target must have room for the full logical disk plus an 8 GiB reserve; no full downloaded archive is retained. This operation does not boot the VM, start the app or change registry targeting.

Failures before promotion clean up only private import storage. A verified directory already promoted is preserved if registration or final inspection fails; inspect the reported directory before retrying. Keep source startup disabled before booting the restored identity, and complete identity, app, alias and actual UI acceptance on its assigned physical computer before changing rollout targeting.
