# Teams app

`src/` owns the responsive frontend for https://team.aglit.ai. The existing public
API Worker authenticates each page/API request and only returns teams for which
the signed-in user is an accepted team admin. Invitations, acceptance, revisions
and team-wide permissions remain in the backend. This package creates no new
public routes or static fallback.

`@aglit-ai/shared-ui/management` owns the common page shell, theme, buttons,
dialogs and status badges; each app retains its own layout and controller.
Generated `public-api-client/generated-routes` supplies API URLs.

Build the renderer module with `pnpm run build:module` after types,
public-api-client and `shared-ui build:management`. Public API prerequisites
perform this sequence;
the workspace development supervisor also watches the frontend packages.
The Worker consumes the compiled `dist` entry, preserving its TypeScript source
boundary and nonce/CSP behavior.

Team definitions remain simple JSON at
`packages/pipeline-app/workspaces/aglit/src/workspace.json`. Human grants and
invitation status are live backend policy, never editable client configuration.

```mermaid
flowchart LR
  Shared[shared-ui management] --> Teams[team-app renderer]
  Shared --> Pipeline[pipeline-app renderer]
  Auth[Public API authentication] --> Teams
  Auth --> Pipeline
  Teams --> API[Scoped team API]
  API --> Policy[Accepted-admin team policy]
```

`pnpm run build` delegates to Public API build, which includes this renderer
through `build:module` and creates the Worker artifacts that serve it.
`pnpm run deploy` delegates to Public API deploy and delivers those artifacts.
