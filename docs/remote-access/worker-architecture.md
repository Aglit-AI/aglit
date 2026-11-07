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
console.aglit.ai request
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

## Routing failure recovery

For an authorized GET, HEAD, or OPTIONS request that receives Cloudflare 530, the HTTP
proxy resolves the approved device origin once more. A changed origin is retried immediately.
An unchanged managed alias retains one short retry (750 ms for a signed read), because its
connector can reconnect without changing the alias. A second 530 returns through the existing
error response path. The proxy does not repeat the full 10.25-second backoff against a failed
origin. Signed mutations retain the existing no-replay rule; other transient statuses retain
their existing retry policy. Local loopback requests do not refresh or retry.

```text
authorized safe read -> 530 -> resolve approved device origin once
                                  |                 |
                              changed           unchanged
                                  |                 |
                         retry immediately    one short retry
                                  |                 |
                                  +---- 530 --------+ -> existing error response
```

## Local development

Normal local development starts the Public API worker because remote-scoped requests must cross the
same signed identity boundary as production. The Vite proxy never supplies worker identity itself.
It forwards `/remote-access/api` to the local Public API, which authenticates the user, signs the
device-bound request, and only then proxies to the desktop runtime.

```text
desktop UI on :5174
        |
        v
Vite /remote-access/api proxy
        |
        v
local Public API on :8787 -- authenticate + sign worker identity
        |
        v
local remote-access runtime -- verify signature + authorize scope
```

The acceptance surface is the authenticated web application: `https://console.aglit.ai` in production
and `https://dev.aglit.ai` for the equivalent local stack. Electron supplies the local device,
capture, and control bridge only; its renderer is not acceptance proof for chat or stream behavior.
The local Public API proxies the authenticated shell to the web-app Vite server on port `6173`, not
the desktop renderer on `5174`, so Google OAuth and remote chat use the production-owned surface.

`pnpm run dev`, `pnpm run dev:web`, and `pnpm run dev:desktop-only` enable this path by default. The
desktop-only launcher runs Electron as the bridge plus the local authenticated web app, and skips
the duplicate local model proxy while retaining the Public API signer.
`pnpm run dev:lean` remains an explicit reduced-stack option and cannot validate remote-scoped
desktop streams.

On managed VMs the default `pnpm run dev` leaves Electron off so it does not collide with the
packaged runtime. In that mode the local Public API must proxy device tunnels to
`AGLIT_LOCAL_REMOTE_ACCESS_PORT` (49118, the packaged deploy supervisor), not the unused 55218
Electron port. Use `https://dev.aglit.ai` as the canonical browser entry. The legacy local stack below retains its original runtime bindings until an owned migration is verified; its worker uses
`DEV_REMOTE_ACCESS_ORIGIN` instead of `https://{deviceId}-api.aglit.app`.
The local Public API worker executes locally so `/remote-access/api/auth` can reach the
packaged supervisor at `DEV_REMOTE_ACCESS_ORIGIN` (`127.0.0.1:49118`). Wrangler `--remote`
would run that worker on Cloudflare's edge, where localhost device proxying returns
Cloudflare 1003 and leaves remote bootstrap frozen. Default local-dev KV is isolated
(persisted under `.wrangler/state/dev`), including users and Realtime publisher records.
Sign in on `dev.aglit.ai` creates that local account through the normal public auth flow.
Packaged publishers normally create the Cloudflare Realtime session on
`https://console.aglit.ai`. Packaged production publishers ignore any development callback and remain on `console.aglit.ai`. Only an unpackaged development publisher may accept a reachable HTTPS origin-only callback from authenticated worker orchestration; it validates that origin and never substitutes its own loopback address.
When local `pnpm run dev` is also healthy, the host replicas the same publisher
session into isolated local KV so `https://console.aglit.app` and `https://console.aglit.ai`
can both find the live stream. Unpackaged desktop-dev may still probe `8787` as
its primary store.
An empty local source list must not `forceRestart` the host publisher; that tears
down a healthy session registered in a different store.

## Employee scope switching

Device and employee selection is client-side navigation. The selector updates the canonical route
with the remote route store and browser history; it does not navigate the document. If the current
workspace shell is already authorized, that shell stays mounted while bootstrap fetches and binds
the selected device/workspace runtime session. Target-scoped runtime calls remain paused until the
new runtime authorization is ready.

Client resource reuse and invalidation rules are defined in
[Remote Client Cache Architecture](./client-cache-architecture.md).

The transition still clears stale session material and resolved workspace context before changing
scope. A direct URL or initial load does not receive this optimization and remains behind the
metadata-free authentication gate. An authorization failure during a selection drops the retained
shell and returns to the normal login/error boundary.

```text
authorized employee selector
        |
        v
push remote SPA route + clear stale scoped context
        |
        +------ keep authorized shell mounted
        |
        v
fetch target auth, workspace context, and runtime keys
        |
        +------ authorized --> render target scoped data
        |
        +------ denied ------> metadata-free login/error boundary
```

## Mini-chat stream continuity

Mini-chat minimize is a layout-only state change. The chat dialog and its active media viewer stay
mounted while the body is hidden, so minimizing and restoring cannot tear down WebRTC.

Changing between thumbnail, split, stacked, and fullscreen layouts within one `ChatDialog` keeps
the live-stream React subtree, media element, viewer peer, and input channel mounted. A stable host
owns the subtree and moves its bounds between layout targets. The move may animate, but it never
creates a competing viewer or renegotiates the stream.

```text
one mounted ChatDialog + viewer + video + input channel
                         |
        +----------------+----------------+
        |                |                |
   mini target      split target    fullscreen target
        ^                ^                ^
        +-------- move the same portal host --------+
```

Expanding a docked mini chat into the concrete chat route, or returning that route to the dock,
changes `ChatDialog` ownership. Before navigation, the presentation requests a bounded handoff
keyed by device and stream. All source owners in that React cleanup batch may offer their reusable
viewer; the cache retains the candidate with a live video track. The destination claims that same
viewer, peer, `MediaStream`, and input channel and replaces only its React event handlers. Claiming
ends the handoff window. Closing a chat or navigating away without a matching destination closes
the viewer normally.

Cloudflare input and video share one viewer peer, while the device publisher remains persistent and
shared across all viewers. If the negotiated input DataChannel never opens or later closes, SCTP
cannot be re-established on that viewer session. Recovery replaces only that subscriber session
and reconnects even while a browser tab is hidden; it does not restart device capture or the shared
publisher. Take-control requests remain pending and are resent until the publisher acknowledges the
new controller.

Production uses the same auth bootstrap path: the public API worker proxies
`POST /remote-access/api/auth` to the device alias. Cloudflare origin pages such as
`error code: 1003`, 1033, and 5xx tunnel statuses are retryable `tunnel_unreachable`
failures, not login/verification failures. Bootstrap must keep the scoped chat route and
show a device-unavailable retry instead of remounting `needs_email`.

## Browser route canonicalization

The static shell accepts legacy incomplete entry paths so Cloudflare can serve the same SPA asset,
but those paths are never distinct visual surfaces. The client replaces them with a canonical chat
path after authenticated scope discovery:

```text
/ or /devices
  -> first authorized device
  -> first authorized workspace
  -> /devices/:deviceId/chats

/devices/:deviceId
  -> first authorized workspace on that device
  -> /devices/:deviceId/chats

/devices/:deviceId/workspaces/:workspaceId
  -> /devices/:deviceId/chats
```

The suffix-less device and workspace routes remain OpenAPI-declared static-shell entry points only;
their page type is `new-chat`, so they cannot mount the retired remote home shell while resolution is
in progress. Route identifiers still provide routing context and do not bypass authorization.

The Public API worker must route `/` and `/devices` through the same remote handler as
`/remote-access`; it must never return the raw asset-binding `index.html` for these entry points.
The handler canonicalizes them to `/remote-access`, applies public authentication, and only then
mounts the metadata-bearing shell that resolves the first authorized device and workspace.

Workspace primary assistants are also implicit route context. Once the authenticated workspace
bootstrap resolves its backend-provided primary assistant, the client removes a matching `employeeId`
query parameter. Explicit non-primary employee deep links keep their `employeeId` parameter.

## Regression requirements

Boundary tests must prove deterministic device routing, cookie isolation, static shell rewriting, idempotent-only retries, complete Realtime route registration, and deny-by-default unauthenticated behavior. Production validation uses the stable `console.aglit.ai` alias with explicit `workspaceId` and `deviceId`; direct tunnel hostnames are not acceptance proof.
