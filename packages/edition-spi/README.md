# @aglit-ai/edition-spi

The boundary between Aglit's core and the commercial [`ee/`](../../ee/README.md) packages.

- **Core imports only this package.** The core builds and runs as a complete
  single-person product with `ee/` deleted. The desktop app has one optional
  loader (`packages/desktop-app/api/src/edition/load.ts`) that starts the team
  edition when the folder is present.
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
| `ui` | Shared WebView UI | `packages/runtime-ui/src/edition/` |

The package has no dependencies and ships plain JavaScript with a hand-written
`index.d.ts`, so consumers import it by relative path without a workspace
install. Check it with `pnpm --dir packages/edition-spi run type-check`.
