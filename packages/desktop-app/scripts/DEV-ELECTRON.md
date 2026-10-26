# Electron development lifecycle

## Fast Desktop iteration

Keep the existing signed sandbox Host, original VM, signed native helpers,
development account and profile for ordinary Desktop JavaScript changes. Reuse
the running development owner; do not start a second API against its profile or
ports. Host rebuilds, native signing and notarization belong to native changes
and release validation, not the renderer/API edit loop.

General Desktop source entries, with their development configuration (these do
not replace the Host-enrolled launcher):

```sh
pnpm run dev:lean
pnpm --dir packages/desktop-app run dev:web
pnpm --dir packages/desktop-app run dev:api
```

`dev:lean` selects the existing Desktop stack without native-helper bootstrap;
missing native artifacts fail explicitly. The other two commands are individual
service entries, not additional processes to run beside that stack. `dev:web`
serves Vite renderer HMR. `dev:api` starts the standalone `api/dev-server.ts`
watcher: router and first-party tool changes reload in place; service changes
reinitialize services. Normal Electron development instead bundles the embedded
API into a replacement JavaScript generation, as described below. An `rs` on the
existing watcher requests that lifecycle. These are existing source-development
entries, not a command to replace an installed customer runtime or its account.

The current Host-enrolled signed guest has a narrower boundary. The
[Host guest source launcher](../../host-app/dev/source-runtime.ts) launches
`run-dev-electron.js` with
`AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER=1`, a pinned `AGLIT_DEV_PREBUILT_ENTRY`, the
existing `Aglit Customer Guest/profile`, and `AGLIT_DEV_AUTO_RESTART=0`. Its Host
already owns Vite and the guest UI forward. The [prebuilt watcher](dev-electron-watcher.js) skips source
compilation and file watching; `rs` reuses that same entry, so it does not load
edited API/tool source. Renderer HMR is available, but a guest-local JavaScript
generation/reload adapter is still needed for that signed prebuilt backend. It
must preserve the signed container/helper bytes, original account/profile,
source admission and generation drain guards. Do not patch an admitted
`host-builds/<hash>` directory, overwrite its launcher, or rebuild Host as a
substitute. This adapter gap does not change final native release acceptance.

## Existing watcher lifecycle

The default `pnpm run dev:electron` runner uses `dev-electron-watcher.js`.
It watches the source patterns in `nodemon.json`, debounces edits, and runs one
build pipeline at a time. The current Electron launcher continues serving local
HTTP while the replacement builds into an immutable generation directory. The
watcher sends a successful build to the existing supervisor over IPC; the
supervisor selects the candidate only after readiness passes and retains existing
session owners for draining. A failed build or candidate readiness check retains
the current selection and waits for the next edit or `rs` on stdin.

Edits arriving during compilation are coalesced into the next build. When an
app is already running, replacement waits until the pending batch has compiled.
During initial startup, the first successful build starts the app immediately;
any pending edits then build with that app still available.

```mermaid
sequenceDiagram
    participant Source
    participant Watcher
    participant Build
    participant Supervisor
    participant Electron
    Source->>Watcher: Source edit (debounced)
    Watcher->>Build: Serial build pipeline
    Note over Build,Electron: Existing Electron continues serving HTTP
    alt Build succeeds and edit batch is current
        Build-->>Watcher: Immutable candidate artifacts
        Watcher->>Supervisor: Request candidate over existing IPC
        Supervisor->>Supervisor: Start candidate and verify readiness
        alt Candidate ready
            Supervisor->>Supervisor: Select candidate for new requests
            Note over Supervisor,Electron: Retain existing session owners until drain gate
        else Candidate fails
            Supervisor->>Supervisor: Stop candidate; retain current selection
        end
    else Build fails
        Build-->>Watcher: Error
        Note over Watcher,Electron: Retain running app; wait for edit or rs
    end
```

`AGLIT_DEV_AUTO_RESTART=0` defers automatic rebuilds for explicit validation
sessions. `AGLIT_DEV_STRICT_ELECTRON_TSC=1` adds the existing blocking type checks.
The runner takes no CLI arguments; both development launch modes use this lifecycle.
Stopping the runner closes its watcher and shuts down only its own build and
launcher processes. The existing launcher handles bounded Electron crash recovery.
Watcher and supervisor source changes require coordinated owner replacement;
candidate application edits use the running supervisor. Real hosted chat, tool,
and stream continuity across the full edit/failure matrix remains unverified.
See `docs/local-sdk-managed-runtime-handoff.md` for the acceptance gate and evidence.

The bundled Electron entry includes API code, so its changes still need a bundle
replacement in this path. UI Vite HMR continues independently. A runner-script
change requires restarting the existing dev command to load the new lifecycle.

Dev startup and UI recovery reclaim TCP listening processes only, after verifying
this repository through their command or working directory. Connected clients and
unrecognized listeners are preserved. Cleanup never kills Electron processes by
global name; packaged runtimes and other dev sessions may run concurrently.

`dev:desktop-only` uses the Electron esbuild bundle for API transpilation and
skips the redundant full API TypeScript startup build. Full development retains
its API build/watch behavior. Set `AGLIT_DEV_STRICT_ELECTRON_TSC=1` to require the
blocking API check in desktop-only mode as well.

The watcher passes concrete directory roots to Chokidar and applies the configured
ignore patterns through Node.js `path.matchesGlob` (Node 22.5+). Chokidar 4+ (including the package-local Chokidar 5) no
longer accepts glob watch paths: explicit script paths work while API glob paths
silently watch no files. The root workspace can resolve a different Chokidar
version, so validation must use the package-local module and exercise a nested
API source edit, not only an explicit build-script edit. Native `fs.watch` is used
without polling (`useFsEvents: false` also avoids older macOS traversal issues).

Desktop-only port cleanup preserves the independently managed Public API and HTTPS
proxy ports. Their existing service lock owns reuse and recovery.
