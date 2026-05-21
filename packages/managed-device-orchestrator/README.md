# Managed Device Orchestrator

Compatibility entry points for managed demo device identity, registry, and rollout work.
Use `@aglit-ai/managed-devices` for new commands and local secret storage.

Device IDs remain stable by default. Rotation means generating fresh device keypairs, storing the private identity payload in GCP Secret Manager, and updating the public key metadata in the managed-device registry.

Common commands:

```sh
pnpm --filter @aglit-ai/managed-device-orchestrator run identities:rotate
pnpm --filter @aglit-ai/managed-device-orchestrator run doctor:secrets
pnpm --filter @aglit-ai/managed-device-orchestrator run registry:sync:demo
pnpm --filter @aglit-ai/managed-device-orchestrator run deploy:demo
```

New package commands:

```sh
pnpm --filter @aglit-ai/managed-devices run identities:restore -- --tags canary
pnpm --filter @aglit-ai/managed-devices run accounts:download -- --tags canary
pnpm --filter @aglit-ai/managed-devices run accounts:check -- --tags canary
```

Secret Manager defaults:

- Project: `peak-tide-473203-f4`
- Secret prefix: `aglit-managed-device-identity`
- Override project with `AGLIT_MANAGED_DEVICE_SECRET_PROJECT`
- Override prefix with `AGLIT_MANAGED_DEVICE_SECRET_PREFIX`

Local restored secrets live under the gitignored `packages/managed-devices/secrets/` tree.

Demo devices:

- Mac: `6ff440cb793a8849`
- Windows: `7ff0961a4b103a28`
- Linux: `17c125cde5b5f413`
