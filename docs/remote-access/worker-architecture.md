# Remote Access Worker Architecture

`packages/public-api/src/worker/remote-access-api-worker.ts` is the stable public facade. It exposes the existing route-registration contract and delegates to the internal worker assembler. The assembler must install the scoped service middleware before registering any route.

## Security boundary

All remotely scoped requests pass through one deny-by-default middleware before a handler, tunnel, static fallback, bootstrap payload, or shell can return device or workspace metadata. Route identifiers are routing context only; they never establish identity or authorization. Standalone workers terminate unmatched routes at the worker boundary.

## Module ownership

- `remote-access/device-registry.ts` owns normalized device identity, aliases, deterministic device API origins, and tunnel-origin validation.
- `remote-access/auth-session.ts` owns remote-session cookie parsing, normalization, and clearing semantics.
- `remote-access/static-shell.ts` owns Vite shell URL rewriting and immutable/static cache policy.
- `remote-access/proxy-transport.ts` owns transient status classification, idempotent retry policy, timeout handling, and proxy request markers.
- `remote-access/realtime-handlers.ts` owns Cloudflare Realtime route paths and registration.
- `remote-access/worker-app.ts` assembles middleware and route handlers without changing the OpenAPI-managed paths.

## Request flow

```text
app.aglit.ai request
        |
        v
remote-access-api-worker facade
        |
        v
scoped service middleware ---- unauthorized/unknown ----> 401/403/404
        |
        v
route assembler
   |       |       |       |       |
 device   auth   static   proxy   Realtime
 registry session shell transport handlers
        |
        v
device-scoped runtime / Cloudflare Realtime / metadata-free response
```

## Browser route canonicalization

The static shell accepts legacy incomplete entry paths so Cloudflare can serve the same SPA asset,
but those paths are never distinct visual surfaces. The client replaces them with a canonical chat
path after authenticated scope discovery:

```text
/ or /devices
  -> first authorized device
  -> first authorized workspace
  -> /devices/:deviceId/workspaces/:workspaceId/chats

/devices/:deviceId
  -> first authorized workspace on that device
  -> /devices/:deviceId/workspaces/:workspaceId/chats

/devices/:deviceId/workspaces/:workspaceId
  -> /devices/:deviceId/workspaces/:workspaceId/chats
```

The suffix-less device and workspace routes remain OpenAPI-declared static-shell entry points only;
their page type is `new-chat`, so they cannot mount the retired remote home shell while resolution is
in progress. Route identifiers still provide routing context and do not bypass authorization.

The Public API worker must route `/` and `/devices` through the same remote handler as
`/remote-access`; it must never return the raw asset-binding `index.html` for these entry points.
The handler canonicalizes them to `/remote-access`, applies public authentication, and only then
mounts the metadata-bearing shell that resolves the first authorized device and workspace.

Workspace primary assistants are also implicit route context. Once the authenticated workspace
bootstrap resolves its backend-provided primary assistant, the client removes a matching `agentId`
query parameter. Explicit non-primary employee deep links keep their `agentId` parameter.

## Regression requirements

Boundary tests must prove deterministic device routing, cookie isolation, static shell rewriting, idempotent-only retries, complete Realtime route registration, and deny-by-default unauthenticated behavior. Production validation uses the stable `app.aglit.ai` alias with explicit `workspaceId` and `deviceId`; direct tunnel hostnames are not acceptance proof.
