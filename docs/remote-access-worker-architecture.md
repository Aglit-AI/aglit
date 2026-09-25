# Remote access worker architecture

## Goal

`worker-app.ts` is a composition root, not an application layer. It registers middleware and
route modules; it does not resolve ownership, build proxy credentials, normalize product data,
serve the application shell, or implement Realtime state machines.

Every scoped request is denied by default before any tunnel lookup, fallback, asset response,
bootstrap payload, or application shell can expose metadata.

The web and mobile application shell is the only user-facing remote-access surface. The desktop
app remains the runtime bridge and must not expose a separate Anywhere Access settings page or
launcher entry. Device inventory belongs in the shared Devices surface; remote enablement and
security remain backend/runtime capabilities rather than a parallel desktop product UI.

## Target modules

| Module | Owns | Must not own |
| --- | --- | --- |
| `worker-app.ts` | Hono creation, middleware order, route registration, fatal error boundary | Business rules or response repair |
| `remote-access-contracts.ts` | Shared authenticated principal, device scope, tunnel target, proxy identity, and failure result types | Runtime behavior |
| `remote-scope-middleware.ts` | Authentication, CSRF, ownership/membership checks, signed-device verification | Handler-local auth substitutes |
| `device-repository.ts` | KV/index/managed-registry reads and deterministic merge rules | HTTP responses or UI copy |
| `tunnel-resolver.ts` | Authorized `deviceId -> current transport origin` resolution and stale-registration refresh result | Raw tunnel host exposure |
| `proxy-request.ts` | Header allowlist, cookie filtering, worker identity signing, body replay policy | Route selection or fabricated fallback data |
| `http-proxy.ts` | Idempotent retry, upstream status mapping, SSE streaming | Auth/bootstrap policy |
| `websocket-proxy.ts` | WebSocket allowlist, upgrade, relay, bounded frame validation | HTTP response rewriting |
| `bootstrap-controller.ts` | Auth/bootstrap contract and explicit metadata-free `tunnel_unreachable` response | Agents, chats, workspaces, or resources fallback data |
| `shell-controller.ts` | Authenticated shell/static assets and CSP | Scoped authorization decisions |
| `realtime-service.ts` | Typed Realtime session orchestration | Hono route declarations |
| `realtime-authorization.ts` | Device/stream/role authorization and retryable source visibility policy | Provider calls |
| `realtime-handlers.ts` | Realtime HTTP route declarations | Realtime business logic |

No module boundary may use `any`. External payloads enter as `unknown`, are parsed once, and
become discriminated results before they can cause a side effect.

## Request flow

```mermaid
sequenceDiagram
    participant Client as Web / physical iPhone
    participant Router as worker-app
    participant Auth as remote-scope-middleware
    participant Controller as typed route controller
    participant Resolver as tunnel-resolver
    participant Proxy as proxy-request / transport
    participant Device as Desktop runtime

    Client->>Router: scoped request with route identifiers
    Router->>Auth: authenticate and authorize scope
    Auth-->>Client: 401/403 without metadata (failure)
    Auth->>Controller: AuthorizedRemoteScope (success)
    Controller->>Resolver: resolve authorized device transport
    Resolver-->>Controller: reachable target or typed unavailable result
    Controller-->>Client: explicit tunnel_unreachable (bootstrap only)
    Controller->>Proxy: typed target + principal + request policy
    Proxy->>Device: sanitized, signed request
    Device-->>Proxy: upstream response
    Proxy-->>Client: streamed/normalized response
```

## Concrete-route recovery

```mermaid
stateDiagram-v2
    [*] --> ConcreteChat
    ConcreteChat --> DeviceUnavailable: 401+tunnel_unreachable / 404 / transient 5xx
    DeviceUnavailable --> ConcreteChat: same device becomes reachable
    DeviceUnavailable --> ExplicitLogin: genuine unauthenticated 401/403
    ConcreteChat --> ExplicitLogin: genuine unauthenticated 401/403

    note right of DeviceUnavailable
      Keep deviceId, workspaceId, sessionId,
      shell authorization, and mounted chat route.
      Never replace with fabricated empty data.
    end note
```

## Workspace chat visibility

Required authorization contract: authentication and workspace authorization must happen before
chat history reaches the desktop runtime.
After that boundary succeeds, chats are shared workspace records: every authenticated subscriber
authorized for the same workspace and agent can list and open them, regardless of which subscriber
created the session. The desktop chat list therefore applies `workspaceId` filtering without an
additional creator-email filter. Unscoped history queries may retain creator-email filtering.

Notification recipients and chat participant labels are presentation and delivery metadata; they
do not grant workspace access. Knowing a `workspaceId`, `sessionId`, or participant email never
bypasses the consolidated remote-scope middleware.

The creator-email filter helper is not an authorization check. Its unit tests cover only filter
selection, including blank workspace IDs; they do not prove workspace membership, session scope,
or access to another user's records. Validation must separately exercise newly created tasks and
chats as an already-authorized non-owner, deny a notification-only user and a cross-scope request,
and verify that creation does not automatically add subscribers to chat participants. The positive
control must succeed: a missing record or unavailable tunnel is not evidence of access denial.
Production account checks are supporting evidence only when the changed local runtime has not
been exercised through the same product path.

## Realtime source authorization

The transport authorization key is `deviceId + streamId`. Chat, workspace, and agent values are
orchestration context and never grant access.

- Missing source record: `409 source_datachannel_not_ready`, retryable.
- Same device and stream with complementary publisher/viewer roles: allowed.
- Cross-device, cross-stream, same-role, or self-reference: `403`, not retryable.

## Desktop stream ownership

Desktop capture has one persistent publisher per physical `deviceId + streamId`. Chat routes are
presentation context and must not create independent publishers. Any number of viewers may attach
through independent downstream SFU sessions; they all consume the same published source, so adding
a viewer never creates another device capture or publisher connection. Production and development
share neither publisher discovery nor control-plane state.

```mermaid
flowchart LR
    Capture[One device/display capture] --> Publisher[Persistent publisher]
    Publisher --> SFU[Realtime transport]
    SFU --> Prod[One active console.aglit.ai viewer]
    SFU --> Dev[One independent console.aglit.app viewer]
    Prod -. focus handoff .-> ProdTabs[Other production tabs]
    Dev -. focus handoff .-> DevTabs[Other development tabs]
```

## Connector lifecycle

The supervisor owns process liveness; `cloudflared` owns reconnection of its edge sessions. A live
connector is never rotated solely because an in-machine public-alias probe times out: hairpin access
can be unavailable while the external alias remains healthy. Any HTTP response other than
Cloudflare `530` proves the edge route is reachable, even when the origin returns `502`, `503`, or
`504`. Repeated `530` responses remain actionable, and a dead connector process is repaired
immediately. Startup promotion remains stricter and requires the stable public alias to return
`200`.

## Deletion rules

Delete, rather than relocate, code that does any of the following:

- returns successful empty agents, workspaces, chats, sessions, or resources after an upstream
  failure;
- treats a failed `/sessions/auth` request as authenticated;
- verifies the same email code in more than one layer;
- infers authorization from route identifiers, cookies without a verified session, or tunnel host;
- retries non-idempotent signed requests without an explicit replay contract;
- duplicates generated OpenAPI route/client contracts;
- catches an error only to return a success-shaped product payload.

## Migration gate

Each extraction must reduce `worker-app.ts`, preserve strong types, and pass the public API type
check before the next extraction. The task is complete only after the real authenticated Chrome
route and physical-iPhone stream/input flows recover from induced transient failures without
changing the concrete chat route.
