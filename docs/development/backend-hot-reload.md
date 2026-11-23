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
and leaving others stale.
The source chat, task, todo, employee and pipeline tools also use explicit method
boundaries. Handler edits reach their existing instances without replacing the
native runtime or their backing controllers. Each changed file is prepared and
published independently; a rejected candidate retains its prior methods and does
not block another boundary. Native update-status reports errors by source file.
Tool dependencies and other tools are not implicitly admitted. Constructorless,
fieldless classes are valid boundaries; adding state still requires an update.

After installing the source service hook, add another already-loaded service with
one explicit registration (use an absolute resolved path):

```ts
registerServiceHmr(require.resolve('./src/services/example-service'), 'ExampleService');
```

Import `registerServiceHmr` from `api/source-service-hmr`. Registration is
idempotent for the same file/export and inert outside a verified Dev profile. It
does not instantiate services or recursively opt their dependencies into HMR.
Register from the source bootstrap, not from a candidate module being evaluated.

While saving incomplete edits, syntax/import/evaluation errors, removed methods
and constructor/state changes retain the last accepted methods. Correcting the
file retries automatically. A 150 ms debounce coalesces editor writes; it is not
a correctness check. Valid code with an incorrect method body can still be
accepted, and errors thrown later during a request are not automatically rolled
back. Keep multi-file contract changes coordinated or use an explicit update.
Constructor/state-layout changes are rejected. Service instances, the native
container, gateways, listeners and unrelated routes are never rebuilt as an automatic fallback.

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

The normal `scripts/dev/dev-computer-use.cjs` entry starts and retains the
profile's backend watcher, including when it reuses an existing app and Vite
server. The managed private Dev runtime selects the same guarded reload mode.
Each original profile has one watcher owner; another Dev invocation reuses that
owner rather than starting competing replacements.

The watcher reconciles the selected generation's recorded input hashes at startup
and recompiles relevant loaded backend inputs when they change. It constructs a
candidate before waiting for executing work to finish, then uses authenticated
native update controls for normal shutdown and verifies the replacement listener
and original process identity. It preserves the profile, enrollment and accounts.
Renderer changes continue through Vite without rebuilding the native generation.

Local Dev always replaces the native generation automatically (blue-green):
the managed private Dev launcher and `dev-computer-use.cjs` both watch with the
guarded native update path, and the former `AGLIT_DEV_RELOAD_NATIVE` variable is
ignored. Registered routers and service methods still adopt first through their
affected-module HMR; unrelated chat processes and pending approvals do not delay
those replacements. This is not an instruction to enable automatic replacement for
installed production apps.

When the working-tree build fails, typically because of another agent's
unfinished change, the long-running watcher builds the checked-out branch's
committed tree instead and serves it, so committed work still reaches Dev. The
snapshot lives in the profile root at `committed-source/`
(`scripts/dev/committed-source-snapshot.cjs`). It is a separate minimal repository
on a detached HEAD that borrows objects from the checkout, has its own index, and
reuses installed dependencies through symlinks. It never touches the shared
checkout's files, index or refs. The next relevant edit retries the working tree;
a failure with an unchanged commit keeps the serving generation without a
retry loop. `--once` updates never fall back.

A long-running `--reload-native` watcher remains armed after each successful
replacement. Compiled runtime-api Node inputs are mapped to their authored
TypeScript sources, including device-owned symlinked build outputs.

For a bounded native update, add `--once` to `--reload-native`. It waits for the
original SDK/listener readiness, retries transient startup timeouts within the
existing deadline, then exits without stopping the native app. The detached
launcher writes to the original profile root's `source-native.log`; do not stop a
console-attached long-running watcher merely to finish a QA command. A selected
compiled generation alone is not evidence that its original process is running.

Verified source profiles load registered API handlers through the native source
loader. Native and standalone API entrypoints use the same replacement transaction;
native services, protected callbacks and listeners retain their existing instances.
The authenticated native `update-status` reports the watcher state and accepted
source hashes. The outer watcher skips compilation/restart when those hashes
match the changed files. Existing requests retain their original handler snapshot.

The source compiler records both bundled inputs and the external source module
graph. Startup loader and handoff changes therefore cannot silently disappear
from watching. Installed releases retain their sealed bundles and signature/native
compatibility checks; this source loader is never enabled for them.

Global/service/native changes still use the existing guarded generation reload,
which is distinct from registered-path HMR and can reconnect viewers. That path
still waits for executing work; full Computer Use supervisor integration remains
separate work. Verify the serving PID, selected input hashes, original identity and
changed behavior before claiming adoption. Source sync or a live renderer alone
does not establish backend source adoption.

The private Public API has a separate Wrangler owner watching its loaded source
graph. Desktop path HMR must not restart that owner or the model service.

## Registered Dev devices

Backend watching starts only after the normal source launcher verifies its
original profile and renderer. A one-shot `run-computer-use.cjs` invocation does
not install a watcher. Existing fleet services must invoke the normal Dev entry
with their own source root, profile and renderer ports; a running Vite process
alone is insufficient.

Source synchronization and runtime adoption are separate. If a device's source
projection is paused, stale or blocked by employee-identity migration, repair its
original admitted synchronization path before compiling it. Do not overwrite a
projection, unpause a migration group, or copy account credentials to manufacture
HMR acceptance. Check the source revision, watcher ownership and serving native
generation on each original device.
