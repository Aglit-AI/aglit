# Root workspace

Owns shared IC and Manager roles, reusable guidance, default agent profiles, and default tool implementations.

- `index.cjs`, `roles.cjs`, and skills provide the reusable role/guidance API.
- `src/agents` contains concrete default agent profiles.
- `src/tools` contains default tool implementations and their contracts.
- `pnpm --filter @aglit-ai/root-workspace run build:tools` compiles the standalone tools.

## Package commands

`pnpm run build` runs `build:tools` to generate shared action-tool contracts.
This package does not export employee manifests, device assignments or agent
archives. Installed employee profiles and current account teams own their state.

## Public skills

The four public Aglit Plugin skills are bundled under `skills/` and registered by
`public-skills.cjs` in the code-managed root catalog. Avatar skill IDs stay stable.
References and the Dev Swarm proof template are exposed as on-demand skill actions,
so an installed archive does not rely on repository-relative files or runtime downloads.
`public-skills.json` records the bundled publication. Update these copies, package
allowlist and repository discovery together when publishing a new public skill version.
Package inclusion is separate from adoption by an already-running installed runtime.
