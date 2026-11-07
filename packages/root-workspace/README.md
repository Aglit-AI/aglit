# Root workspace

Owns shared IC and Manager roles, reusable guidance, default agent profiles, and default tool implementations.

- `index.cjs`, `roles.cjs`, and skills provide the reusable role/guidance API.
- `src/agents` contains concrete default agent profiles.
- `src/tools` contains default tool implementations and their contracts.
- `pnpm --filter @aglit-ai/root-workspace run build:tools` compiles the standalone tools.

Pipeline owns resource building/publishing under `workspaces/defaults`, reading Root's shared sources. `build:defaults` calls that Pipeline builder. Workspace/tool IDs, archive contents and update feeds stay stable; build staging now lives under Pipeline. Raw tool sources are excluded from the role package's published file list.

Managed employee configuration and demo presets belong to the private Pipeline package.

## Package commands

`pnpm run build` calls the existing defaults builder, which consumes Root's
shared sources and exports the default resources. `pnpm run deploy` calls the
existing Pipeline defaults publisher to upload the built agent archives and
metadata to AGENT_STORE. Pipeline retains its ownership of that publishing
implementation; there is no separate role-package service.

## Public skills

The four public Aglit Plugin skills are bundled under `skills/` and registered by
`public-skills.cjs` in the code-managed root catalog. Avatar skill IDs stay stable.
References and the Dev Swarm proof template are exposed as on-demand skill actions,
so an installed archive does not rely on repository-relative files or runtime downloads.
`public-skills.json` records the bundled publication. Update these copies, package
allowlist and repository discovery together when publishing a new public skill version.
Package inclusion is separate from adoption by an already-running installed runtime.
