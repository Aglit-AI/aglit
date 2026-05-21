# Managed Device Orchestrator

Operational pnpm entry points for managed demo device identity, registry, and rollout work.

Device IDs remain stable by default. Rotation means generating fresh device keypairs, storing the private identity payload in GCP Secret Manager, and updating the public key metadata in the managed-device registry.

Common commands:

```sh
pnpm --filter @aglit-ai/managed-device-orchestrator run identities:rotate
pnpm --filter @aglit-ai/managed-device-orchestrator run doctor:secrets
pnpm --filter @aglit-ai/managed-device-orchestrator run registry:sync:demo
pnpm --filter @aglit-ai/managed-device-orchestrator run deploy:demo
```

Secret Manager defaults:

- Project: `peak-tide-473203-f4`
- Secret prefix: `aglit-managed-device-identity`
- Override project with `AGLIT_MANAGED_DEVICE_SECRET_PROJECT`
- Override prefix with `AGLIT_MANAGED_DEVICE_SECRET_PREFIX`

Demo devices:

- Mac: `6ff440cb793a8849`
- Windows: `7ff0961a4b103a28`
- Linux: `17c125cde5b5f413`
