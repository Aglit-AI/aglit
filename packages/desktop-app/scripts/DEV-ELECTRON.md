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

## Physical compilation for a Host-created guest

The existing watcher accepts an internal `guestAdapter` with `prepareBuild`,
`stageGeneration`, `activateGeneration`, and `close` methods. The normal Host dev
entry supplies this adapter after its original VM is enrolled. There is no
second operator command, guest watcher, guest dependency installation or VM
creation path here.

`prepareBuild({changedFiles})` returns a private current `sourceManifest` path.
The original source workspace can add or edit JavaScript, TypeScript and schema
files; the source-handoff owner validates public source closure and pins native
ABI/dependency inputs separately. The watcher never treats an initial exact
source-file list as a permanent native baseline.

One owned physical compiler process retains esbuild contexts for the Electron,
MCP and publisher renderer bundles. Compiler output goes to a private mutable
scratch tree that no runtime executes. Each completed build is cloned into a
fresh immutable candidate; native helpers, runtime Node and dependency trees are
excluded. The guest reuses its original installed signed resources.

`stageGeneration({directory,sourceManifest,initial})` returns an admitted guest
candidate. `activateGeneration(candidate,{initial})` must resolve only after the
existing guest supervisor reports actual readiness and selection. Copying files
or writing a descriptor is insufficient. Capacity refusal retains the same
compiled candidate until old session owners drain. Compile/admission failures
leave the serving generation selected. Shutdown closes the owned compiler and
transport; uncertain compiler closure retains its scratch files.

Release builds keep their existing cold compiler behavior. The incremental
worker is development-only. Its compilation sequence and elapsed milliseconds
are logged; actual API/tool behavior and Codex/stream continuity still require a
live original-guest check before this path is accepted.

### Unchanged runtime output

The direct Electron watcher fingerprints the complete compiled candidate before
requesting a replacement. If every file byte, path and permission matches the
last ready generation, it discards the unused candidate and preserves the current
runtime, chats and terminal owners. Duplicate file notifications and edits that
produce identical output therefore do not consume a generation or wait for drain.
No metadata or asset files are excluded; unsupported file types or read failures
fall back to the normal readiness path. A manual `rs` always requests replacement.
Renderer edits continue to use Vite HMR. The signed-guest adapter retains its
source-manifest admission and is not deduplicated by this optimization.
