# Aglit VM Images

This package tracks managed demo VM image metadata and provides pnpm commands for storing large images in private Cloudflare R2.

The image bytes are intentionally not committed. Local image files live under `packages/vms/images/` and are ignored by git.

Defaults:

- R2 bucket: `aglit-vm-images`
- Cloudflare account: `8ccd8a0c0c37fbe50594937c55680004`
- Token env: `CLOUDFLARE_API_TOKEN`

Commands:

```sh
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
```

The scripts use Wrangler R2 object commands. They will use `CLOUDFLARE_API_TOKEN` when present, which avoids interactive Wrangler OAuth.

`stage:*` copies or archives the canonical host-side image into the ignored package-local `images/` directory first. `upload:*` uploads the package-local artifact to R2.
