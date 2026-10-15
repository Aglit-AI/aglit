# Root workspace

Owns shared IC and Manager roles, reusable guidance, default agent profiles, and default tool implementations.

- `index.cjs`, `roles.cjs`, and skills provide the reusable role/guidance API.
- `src/agents` contains concrete default agent profiles.
- `src/tools` contains default tool implementations and their contracts.
- `pnpm --filter @aglit-ai/root-workspace run build:tools` compiles the standalone tools.

Pipeline owns resource building/publishing under `workspaces/defaults`, reading Root's shared sources. `build:defaults` calls that Pipeline builder. Workspace/tool IDs, archive contents and update feeds stay stable; build staging now lives under Pipeline. Raw tool sources are excluded from the role package's published file list.

Managed employee configuration and demo presets belong to the private Pipeline package.
