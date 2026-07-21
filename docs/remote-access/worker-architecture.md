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

## Regression requirements

Boundary tests must prove deterministic device routing, cookie isolation, static shell rewriting, idempotent-only retries, complete Realtime route registration, and deny-by-default unauthenticated behavior. Production validation uses the stable `app.aglit.ai` alias with explicit `workspaceId` and `deviceId`; direct tunnel hostnames are not acceptance proof.
