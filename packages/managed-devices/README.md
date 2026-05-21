# Managed Devices

Repo-local operational package for managed demo devices.

The package owns local managed-device secret material under `packages/managed-devices/secrets/`. That directory is gitignored and should contain only locally restored copies from Google Secret Manager.

Local secret layout:

- `secrets/identities/<deviceId>/app-rsa-key.pem`
- `secrets/accounts/<deviceId>/accounts.json`

Secret Manager defaults:

- Project: `peak-tide-473203-f4`
- Device identity prefix: `aglit-managed-device-identity`
- Account credential prefix: `aglit-managed-device-accounts`

Common commands:

```sh
pnpm --filter @aglit-ai/managed-devices run identities:restore -- --tags canary
pnpm --filter @aglit-ai/managed-devices run accounts:download -- --tags canary
pnpm --filter @aglit-ai/managed-devices run accounts:check -- --tags canary
pnpm --filter @aglit-ai/managed-devices run deploy:demo
```

Use `AGLIT_MANAGED_DEVICES_SECRETS_ROOT` only for temporary test roots.
