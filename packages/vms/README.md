# Aglit VM Images

This package tracks managed demo VM image metadata and provides pnpm commands for storing large images in private Cloudflare R2.

The image bytes are intentionally not committed. Local image files live under `packages/vms/images/` and are ignored by git.

Defaults:

- R2 bucket: `aglit-vm-images`
- Cloudflare account: `8ccd8a0c0c37fbe50594937c55680004`
- Token env: `CLOUDFLARE_API_TOKEN`

Commands:

```sh
pnpm run bootstrap:managed-mac -- --target-host <host>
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

`restore:mac` downloads the package-local artifact from R2 when missing, uploads it to the target host, restores it under the host-side Tart image tree, creates the `~/.tart/vms/<vmName>` symlink, and validates `tart get <vmName> --format json`. Use `--replace` when intentionally overwriting an existing restored VM path. Local artifact paths are package-root relative when not absolute; remote restore paths are target-host home relative when not absolute or `~`-prefixed.

`restore:windows` restores the captured VHDX for a Hyper-V managed Windows VM. Use `--via-r2` for managed hosts so the host downloads the image directly from R2 instead of relaying the large VHDX through the local machine. Use `--replace` when intentionally overwriting the current VM disk, and `--bootstrap` to run the managed Windows guest bootstrap after the restored VM starts.

For large Mac Tart exports, prefer `--via-r2`. It uploads chunks directly from the source host to R2 with the existing Cloudflare API token, downloads those chunks directly on the target host, verifies size and SHA-256, then runs `tart import`. This avoids slow local relay transfers while keeping the workflow in `@aglit-ai/vms`.

From the repo root, `pnpm run bootstrap:managed-mac -- --target-host <host>` is the canonical one-command managed Mac bootstrap. It restores the captured `tahoe-base` Tart image via R2, replaces the target image intentionally, runs the existing bootstrap in direct VM-only mode, and leaves app install/upgrade to the managed deploy path after registry targeting is verified.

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

For pre-registry host setup, `restore:mac -- --target-host <host> --bootstrap` calls bootstrap in direct VM-only mode after restore. Once the restored guest passes health and identity checks, update registry targeting and use the normal managed deploy command for app rollout.

If a restore, migration, or image update needs different behavior, update this package or the existing bootstrap/deploy scripts instead of adding a one-off transfer script.
