# @aglit-ai/edition-spi

The boundary between Aglit's AGPL core and the commercial [`ee/`](../../ee/README.md) packages.

- **The core builds and runs as a complete single-person product with `ee/`
  deleted.** Core code reads team features only through the typed extensions
  listed below.
- **One optional loader per app names `ee/`** and does nothing when the folder is
  absent: `packages/desktop-app/api/src/edition/load.ts`,
  `packages/runtime-ui/src/edition/index.ts` (plus `InvitationRoute.tsx` beside it,
  which the website also uses) and
  `packages/mobile-app/edition/index.ts`. The cloud API is the other way round:
  a hosted build starts from `ee/packages/team-api`, and
  `packages/server` builds it with `--edition ee`.
- **Defaults are the free tier:** one person on up to five computers. Actions
  that need a second person return `403 {"error":"team_features_unavailable"}`.
- **Only the cloud API and the Desktop API use the registry.** Their `ee/` entry
  points call `registerEdition()` (the cloud API with its policy and extension,
  the Desktop API with its extension) before any core module reads `edition()`. The official hosted builds always start from those entries,
  so hosted behaviour does not change.
- **The shared UI and the phone app do not register.** Their loader imports the
  `ee/` extension by file path, and Vite or Metro includes it at build time only
  when the folder exists.
- **Limits only log for now** (`LIMIT_ENFORCEMENT = 'observe'`): the Worker logs
  `device_limit_would_block` and `person_limit_would_block`. Turning enforcement
  on is a separate, approved Production deploy.

Each core package reads its own typed extension. `publicApi` and `desktop` are
registry areas, read with `editionExtension(area)`. `ui` and `mobile` are
build-time file imports and never enter the registry:

| Extension | Read by | Defined in |
| --- | --- | --- |
| `publicApi` | Cloudflare Worker | `packages/public-api/src/worker/edition.ts` |
| `desktop` | Desktop API | `packages/desktop-app/api/src/edition/` |
| `ui` | Shared WebView UI, imported by Vite at build time (no registry) | `packages/runtime-ui/src/edition/` |
| `mobile` | Phone app, imported by Metro at build time (no registry) | `packages/mobile-app/edition/` |

The package has no dependencies and ships plain JavaScript with a hand-written
`index.d.ts`, so consumers import it by relative path without a workspace
install. Check it with `pnpm --dir packages/edition-spi run type-check`.

## Check the core without `ee/`

`node scripts/dev/check-core-only-build.cjs` checks the first point above for the
current commit. It exports the tracked files without `ee/` into a temporary
directory and never moves or deletes `ee/` in your checkout. There it type-checks
this package, builds the self-host server with the default `core` edition,
type-checks and bundles the cloud API's core entry, type-checks the Desktop API and
confirms that only the optional loaders import `ee/`. Use `--ref <rev>` for another
commit, `--only spi,imports` for the quick steps and `--keep` to keep the export.
Dependencies and built workspace outputs come from your checkout, so install and
build there first.
