# Runtime and session loading performance

Remote chat availability depends on keeping the Electron main event loop responsive. Health,
bootstrap, and recent-chat requests therefore use bounded projections rather than full runtime or
session state.

```mermaid
flowchart LR
  UI[Remote chat UI] -->|metadata + newest page| Proxy[Bounded supervisor proxy]
  Proxy --> Runtime[Active runtime]
  Runtime --> Index[Canonical session path lookup cache]
  Runtime --> KV[Async storage interface]
  KV --> Worker[Dedicated SQLite worker]
  Worker --> WAL[(WAL key/value store)]
  Runtime --> Recent[Reverse bounded timeline reader]
  Recent --> Chunks[Byte- and entry-bounded timeline chunks]
  UI -->|older page on demand| Recent
  Runtime -->|explicit tool details only| Artifacts[Full tool-use artifacts]
```

## Invariants

- Hot health responses contain build identity and aggregate file counts only. Full build manifests
  are restricted to explicit deploy/diagnostic routes.
- Remote proxy admission is bounded. When the short-request backlog is full, callers receive a
  retryable `503` instead of allocating another upstream socket.
- Session lookup checks the canonical `sessions/<sessionId>` path first and caches legacy or missing
  resolutions. Repeated missing-session requests must not rescan every agent directory.
- Normal chat hydration requests a finite newest-first message/tool window. Older pages are loaded
  on demand; full tool payloads stay in `tool-use` artifacts.
- Timeline chunks rotate by entry count and byte size. Individual timeline projections are capped;
  oversized legacy lines are skipped by the bounded reverse reader rather than loaded wholesale.
- UI retries use finite exponential backoff. A missing existing session is a terminal `404`, not a
  reason to create a request storm.
- Tool timing and startup profiling logs are bounded with one retained rotation. Profiling must not
  become an unbounded write path during long-running sessions or repeated managed generations.
- Hot mutable namespaces use per-key SQLite rows in WAL mode. The synchronous SQLite driver runs
  only in a dedicated worker thread; request and Electron main loops communicate with it
  asynchronously. Legacy JSON is imported once per namespace and retained as a rollback snapshot,
  but normal writes never parse or rewrite the complete JSON object.
- Task-list hydration uses one prefix-entry query rather than a key listing followed by thousands
  of worker messages. UI list requests retain their stale-while-revalidate cache, so warm page loads
  render immediately while a single bounded snapshot refreshes in the background.
- Stream state is sanitized when it enters the in-memory repository. Historical frame discovery is
  cached after its first hydration, and connected clients receive subsequent snapshots through
  repository events. The number of SSE viewers must not multiply filesystem scans.
- Runtime diagnostics use bounded in-memory metric cardinality plus event-loop delay/utilization and
  RSS aggregates. Set `AGLIT_PERF_LOGGING=1` for periodic diagnostics or `AGLIT_AUTO_PROFILE=1` to
  write a 30-second Chrome-compatible `.cpuprofile` under the desktop log directory. Adjust the
  duration with `AGLIT_AUTO_PROFILE_DURATION_MS` (clamped to 5–120 seconds).

Rust migration should be considered only for measured CPU-bound transforms that remain after these
I/O and payload bounds. Moving unbounded serialization or scanning to another runtime would
preserve the underlying amplification; the storage worker exists to isolate the small native SQLite
critical section, not to make unbounded work acceptable.
