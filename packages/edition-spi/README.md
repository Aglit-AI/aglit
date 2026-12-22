# @aglit-ai/edition-spi

The boundary between Aglit's AGPL core and the commercial [`ee/`](../../ee/README.md) packages.

- **The core builds and runs as a complete single-person product with `ee/`
  deleted.** Core code reads team features only through the areas below.
- **One optional loader per app names `ee/`** and does nothing when the folder is
  absent: `packages/desktop-app/api/src/edition/load.ts`,
  `packages/runtime-ui/src/edition/index.ts` (plus `InvitationRoute.tsx` beside it,
  which the website also uses) and
  `packages/mobile-app/edition/index.ts`. The cloud API is the other way round:
  a hosted build starts from `ee/packages/team-api`, and
  `packages/server` builds it with `--edition ee`.
- **Defaults are the free tier:** one person on up to five computers. Actions
  that need a second person return `403 {"error":"team_features_unavailable"}`.
- **`ee/` entry points** call `registerEdition({ policy, extensions })` before
  any core module reads `edition()`. The official hosted builds always start
  from those entries, so hosted behaviour does not change.
- **Limits only log for now** (`LIMIT_ENFORCEMENT = 'observe'`): the Worker logs
  `device_limit_would_block` and `person_limit_would_block`. Turning enforcement
  on is a separate, approved Production deploy.

Each core package reads its own typed area:

| Area | Read by | Defined in |
| --- | --- | --- |
| `publicApi` | Cloudflare Worker | `packages/public-api/src/worker/edition.ts` |
| `desktop` | Desktop API | `packages/desktop-app/api/src/edition/` |
| `ui` | Shared WebView UI, resolved by Vite at build time | `packages/runtime-ui/src/edition/` |
| `mobile` | Phone app, resolved by Metro at build time | `packages/mobile-app/edition/` |

The package has no dependencies and ships plain JavaScript with a hand-written
`index.d.ts`, so consumers import it by relative path without a workspace
install. Check it with `pnpm --dir packages/edition-spi run type-check`.
