# Backend HMR by registered path

A module is live when it is part of the loaded import graph. Importing a handler
makes it live even before the first request. Unloaded source files do nothing.

## Explicit registration

The standalone source API runs with `tsx api/dev-server.ts`, without an enclosing
process watcher. Every hot router factory declares its source alongside its
mounted path and aliases in `buildRouterFactories`. Only those registrations
accept replacement. Directory membership is not registration.

```text
changed source -> live importers -> registered path -> candidate handler
                                                     |
                                       successful construction
                                                     |
                                  atomic HTTP and IPC publication
```

An edit to an exclusive router dependency replaces that registered router and its
aliases. A dependency shared by several registered routers affects those paths;
it does not replace unrelated routers. Changes with an unregistered/global
consumer are deferred for an explicit restart rather than updating some consumers
and leaving others stale. Service instances, the native container, gateways,
listeners and unrelated routes are never rebuilt as an automatic fallback.

Replacements are serialized. Every affected candidate is built before it is
published. IPC route registration is transactional with HTTP replacement, and
removed IPC endpoints are retired only for the replaced source owners. A failed
candidate leaves the prior handlers registered. Failed dependency edges are kept
so a corrective edit remains observable after cache invalidation. Existing
requests retain their previously selected handler.

Changing global middleware, shared service/runtime code, bootstrap composition or
the registry itself requires an explicit owned restart. This restriction protects
other tasks while they share a development branch. This implementation operates
at registered router mount paths; it does not separately compile individual
endpoints that share one router factory.

## Bundled Computer Use profile

`scripts/dev/watch-computer-use.cjs` does not automatically replace the running
Electron generation. It reports relevant changes and preserves the app. Native
generation replacement requires an explicit `--reload-native` invocation, retains
normal busy-work checks, and records the compiler's actual esbuild inputs in
`source-inputs.json`. This avoids native rebuilds for unused files once a graph is
available. Renderer changes continue through Vite.

The bundled profile has no mutable source-API boundary in its current generation;
it must adopt that boundary before it can use registered-path HMR in process.
Disabling automatic generation replacement is not proof that the bundled API has
adopted new backend source. Do not restart the running profile solely to claim a
hot replacement passed.

The private Public API has a separate owner and compiled snapshot. Desktop path
HMR must not restart that owner or the model service.
