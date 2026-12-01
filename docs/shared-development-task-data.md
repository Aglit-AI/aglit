# Shared task data during local development

Development uses isolated task data by default. Shared mode routes to the running packaged app without opening its database.

## Configuration and ownership

`AGLIT_DEV_USE_PACKAGED_USER_DATA=1` (also `true` or `yes`) selects the packaged runtime as the data owner for hosted development. The default, `0`, `false`, and `no` leave development isolated. This existing option now means API-backed access, not opening packaged SQLite from a second runtime.

The packaged application stays running. Its stable remote-access listener on loopback port 49118 retains task scheduling, provider admission, session ownership, notifications, and proof assets. The existing scoped remote API forwards to that owner. Local development still uses `Aglit AI (Dev)` and the isolated 552xx listeners for its own runtime state. No database is copied, no task is recreated, and no session identifier is changed. Development must never read or overwrite packaged generation state or SDK discovery files.

`packages/desktop-app/scripts/dev-user-data.js` exports `resolveDevRemoteAccessOrigin(env)` for the hosted worker and Vite configuration. In shared mode it selects `http://127.0.0.1:49118`. Existing `AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN` / `AGLIT_LOCAL_REMOTE_ACCESS_PORT` overrides must identify that same loopback listener; conflicting values fail configuration instead of silently looking up tasks in isolated data. Disabled mode retains explicit development origin overrides and otherwise selects isolated port 55218. It rejects an explicit loopback packaged port 49118 unless the shared-data flag is enabled; inherited packaged origin/port settings must be removed for isolated mode. Launcher setup validates this rule in both modes. If the packaged owner is unavailable, requests fail; they must not fall back to isolated storage.

PathManager and Electron early startup always choose the development directory in development. They no longer rewrite a dev directory into the production store when the flag is enabled. The launch helper, PathManager and early Electron setup share `shared/user-data-isolation.js`. It resolves real filesystem paths, including the nearest existing ancestor for new directories, and rejects the packaged root or any descendant used as development runtime/profile storage. Symlink aliases cannot bypass the check; dangling symlinks and filesystem errors fail closed. Default development paths are checked too. Electron checks its profile override before directory creation and outside the best-effort setup catch, so an ownership rejection cannot become a silent profile fallback. This protects owner separation; it does not grant filesystem paths any remote authorization.

The standalone `pnpm --filter @aglit-ai/desktop-app run dev:api` launcher also
forces development mode and calls the same isolation helper. The helper removes
inherited managed deployment generation, supervised-generation, and generation
priority flags before launch. Starting this command from a packaged agent terminal
must not open production storage or enter deployment-candidate readiness. Explicit
`AGLIT_DEV_*` path/port configuration retains the helper's existing validation.

## Provider invocation ownership

Provider setup rejects session paths outside the current runtime's real user-data root before writing startup evidence or preparing provider configuration. Symlink paths are resolved before this containment check. Codex repeats the guard before preparing its home and writing config. Shared hosted requests must reach the packaged owner; they cannot launch a local provider against a packaged session directory.

Each invocation resolves the MCP executable again and pins symlinks to the concrete generation. Codex also pins its Node executable and serializes the owner's explicit `NODE_ENV` with its user-data path, avoiding mode inference from a `dist-electron` executable name. Supervised development uses its injected stable supervisor endpoint (55218), not a candidate generation port; packaged ownership uses its own stable endpoint (49118). Generation lifetime remains the supervisor's responsibility. Existing persisted configs require coordinated owner-side repair if an earlier dev runtime wrote a mutable cache executable into them; these source guards do not silently rewrite live production providers.

## Request lifecycle

```mermaid
sequenceDiagram
    participant UI as Authenticated dev.aglit.ai UI
    participant Proxy as Existing local hosted proxy
    participant Owner as Packaged stable supervisor
    participant Runtime as Selected packaged generation
    participant Store as Packaged task and session store
    participant Dev as Isolated development runtime
    UI->>Proxy: Scoped task/session request with authentication
    alt Shared data enabled
        Proxy->>Owner: Existing remote API request, original scope and credentials
        Owner->>Runtime: Existing generation/session owner routing
        Runtime->>Runtime: Consolidated authentication and authorization
        alt Authorized for explicit device/workspace/session
            Runtime->>Store: Read or mutate existing task identity
            Store-->>UI: Task, todo and scoped proof state
        else Unauthenticated or unauthorized
            Runtime-->>UI: 401/403, no metadata or asset fallback
        end
        Note over Dev: Separate database; no ownership of packaged tasks/providers
    else Shared data disabled
        Proxy->>Dev: Existing isolated remote API
        Dev->>Dev: Same consolidated security contract
    end
```

Shared mode also requires the Vite scoped proxy to use the local Public API even when `AGLIT_DEV_WITH_PUBLIC_API` was not separately set. A direct device request lacks the signed worker identity and is not a valid shared-data path. If the public worker is unavailable, the request fails rather than bypassing it. Hosted session media must retain the existing authenticated `/remote-access/api/session-assets/...` path and explicit scope; the raw `/session-assets` desktop route remains local and must not be repurposed using ambient scope inference.

This changes only local proxy target configuration. It does not add routes, credential bypasses, handler-local authorization, workspace fallbacks, or task-ID remapping. Public user-global APIs stay on the public API surface. Session assets must use the same selected owner and retain their exact agent/session-scoped references.

Shared mode checks local frontend behavior against packaged backend data. Use isolated mode to check a local backend fix. When switching modes, reload the existing hosted proxy and Vite owner together; don't start a second server or scheduler against the packaged database.

For routing changes, open the same authenticated Staging task through the hosted and packaged paths. Compare task and session identity, history, todos, and proof. Check that a reload does not duplicate runs or notifications, isolated mode keeps its own data, and an unauthenticated request returns no session data.
