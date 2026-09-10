# Electron development lifecycle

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
