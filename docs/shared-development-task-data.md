# Shared task data during local development

Status: shared hosted lookup observed on 2026-09-08; full continuity acceptance remains open.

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
    participant UI as Authenticated console.aglit.app UI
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

Shared mode validates local frontend behavior against packaged backend data. It cannot validate a local backend fix: use isolated mode for development generation/readiness checks. Switching the flag requires a coordinated reload of the existing hosted proxy/Vite owner, not a duplicate server or a second scheduler on production SQLite. AGLE-2181 coordinates that lifecycle; AGLE-2182 owns public worker integration.

## Current evidence and remaining gates

### Shared-owner reload, 2026-09-08 04:43–04:50 UTC

Reproduced `Failed to load — Not found` for existing session `c4f8e7b2-6a91-4d35-8c2e-1f709b463da8` on the authenticated hosted device/workspace route. Live web/public processes used flag `0` and port `55218`. Configured `.env.development.macos` with the existing shared flag `1` and matching `49118` origin/port, then reloaded the existing hosted launcher with explicit matching values because inherited environment overrides dotenv. Vite PID `65310` and public owner PID `65332` both reported those settings; hosted HTTPS returned 200 (`d2869750-a8e8-428a-b7c1-87a5c22e8bd7`).

Packaged runtime PID `33716`, native provider PID `60916`, and local desktop supervisor PID `46522` retained their original start times (`ecd39bf1-7090-4cfb-93d7-48bb85de9f8f`). The desktop supervisor was reused; its internal state remains separate from API-backed hosted data. This configuration reload restarted the hosted launcher and is not evidence of zero-downtime host-owner replacement.

The same background tab then resolved AGLE-2174 with original history and four terminal proof files (`c142e135-5032-4827-8466-fdc70a787858`). Inspected proof: `/session-assets/aglit-agle-agent/1b5192e5-091b-4d9a-adf3-747b036dea2b/browsers/694852989/screenshots/view-1788842951007.png`. A later inspected capture shows rendered terminal cards: `/session-assets/aglit-agle-agent/1b5192e5-091b-4d9a-adf3-747b036dea2b/browsers/694852989/screenshots/view-1788843027940.png` (`db86b56a-c9f7-49b2-b6ce-391dfaf64d8e`). Owned tab `694853175` was closed.

Remaining gate: desktop stage remained connecting/black; task-error overlays partly obscured the first loaded chat. A supplemental cookie-only fetch returned 401 and is not authenticated API success evidence. UI/nested API/overlapping edits, failed build and retry with continuous HTTP/events and provider ownership remain unverified. Shared routing exercises packaged backend data, not local backend replacements. Verification reported CPU 91–96% and memory pressure; no further build or recording was started. Keep continuity acceptance open. The older checkpoints below describe pre-reload evidence.

- The existing packaged task `67ce23fa-46eb-4eba-a66f-5e88bf843ab7` was returned by the real task runtime (execution `c0915db4-09d6-467b-a8bc-70d533e52c17`).
- Source inspection confirmed the launch helper selected isolated paths while PathManager and Electron early startup rewrote them to packaged SQLite based on the flag and database existence. This is a configuration defect, not yet proof of the reported scoped lookup failure.
- Hosted repro uses the same existing run/session `task-67ce23fa-46eb-4eba-a66f-5e88bf843ab7-10a638a2-db41-4d84-88db-43ccf261d982`, device `6274c588cc041450`, workspace `5c380cb04542b8c3a1d56ae108cd7c7d`, owned background tab `694852921`. Browser capture and same-target recovery failed with native messaging/host timeouts (`50f7689c-1dfd-42c4-a4d5-45a9555bfbd8`, `5cd3a246-efc0-4735-8496-3ebdc37b83cb`). No screenshot has been accepted as reproduction or completion proof.
- Worker and Vite consumer wiring is implemented. AGLE-2182 integrated the shared resolver into dev-local.js, preserving URL/port parsing and its lifecycle edits; it reported syntax success in execution `3e0a4bc4-89eb-471e-81dc-68e95f2f74ae`. After AGLE-2181 released the configuration edit window, vite.config.ts was changed to use the same resolver for `command === 'serve'`; build behavior stays unchanged. The flag has not been enabled in the live owners. Coordinated mode loading and real hosted validation remain pending.
- Actual Vite config loading passed in isolated mode and shared mode without starting a server. The final shared config selects owner `http://127.0.0.1:49118` and scoped API `http://localhost:8787` (`162b9f42-e355-407f-914d-107049321357`), preserving the public-worker boundary. These config-process environment values did not enable shared mode in live services. Both loader processes exited.
- Supporting checks passed: `node --check` for dev-user-data.js (`b9202b24-2450-4b82-b7d9-133cea89fef9`), TypeScript parse diagnostics for PathManager and Electron main (`e2eb14d5-2002-4848-a447-c1d582173f77`), and scoped `git diff --check`. These are syntax/patch checks, not type checking or product acceptance. Both commands exited with their success sentinels and no persistent process.
- Packaged task lookup with explicit workspace `5c380cb04542b8c3a1d56ae108cd7c7d` also returned the same task (`945e2232-a0ee-4dcb-b5e1-36fa5d51e04f`). The local hosted comparison is still missing.
- Unauthenticated GET of this existing task session through the contracted `/remote-access/api/chats/{sessionId}` route, with explicit agent/workspace/device scope, returned HTTP 401 and only the generic missing-authentication JSON on production (`46ca7a57-6384-4bb3-b3ed-42b0d44ed4c4`) and hosted development (`5a832894-2a57-4bf8-8e5a-1e1c3643609c`). The development check used curl with normal certificate verification after Node fetch failed before an HTTP response. This is a session-read boundary check, not task/asset completeness or authenticated identity proof.
- Required before completion: compare the same task in authenticated production and hosted development, inspect matching task/session identity, todos and scoped proof; exercise edits/reloads and verify no duplicate runs, native provider processes or notifications; check disabled-mode isolation and unauthenticated 401/403 behavior; record fresh hosted visual evidence with matching runtime dispatch evidence.

No unit tests, broad builds, Chrome restart, independent dev restart, or deployment were performed for this checkpoint.
