# Runtime and session loading performance

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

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
- Workspace reference discovery also uses one prefix-entry query. Listing keys and issuing a
  parallel read per reference flooded the shared storage worker during local startup (over 190
  queued requests and 25-second workspace reads observed). Keep bundled-resource precedence and
  access checks unchanged; reducing storage fan-out must not cache or bypass authorization.
- Stream state is sanitized when it enters the in-memory repository. Historical frame discovery is
  cached after its first hydration, and connected clients receive subsequent snapshots through
  repository events. The number of SSE viewers must not multiply filesystem scans.
- Runtime diagnostics use bounded in-memory metric cardinality plus event-loop delay/utilization and
  RSS aggregates. Set `AGLIT_PERF_LOGGING=1` for periodic diagnostics or `AGLIT_AUTO_PROFILE=1` to
  write a 30-second Chrome-compatible `.cpuprofile` under the desktop log directory. Adjust the
  duration with `AGLIT_AUTO_PROFILE_DURATION_MS` (clamped to 5–120 seconds).

## Local proxy logging

The local HTTPS proxy must not synchronously write worker logs to a terminal. A sampled loading
stall held its entire main thread in a TTY `write`; that terminal was owned by the busy packaged
runtime. The local worker runner now uses asynchronous descriptor writes with a 256 KiB bound per
output stream. If the reader stalls, it drops excess diagnostic output and reports the skipped byte
count when output resumes. Run the service in the existing `aglit-dev` tmux pane, whose rotating log
capture is independent of the product runtime.

```mermaid
flowchart LR
  Browser[console.aglit.app browser] --> Proxy[Local HTTPS proxy]
  Proxy --> Vite[Vite and authenticated API workers]
  Workers[Worker diagnostics] --> Queue[Bounded asynchronous log output]
  Queue --> Tmux[tmux and rotating logs]
  Queue -. full: count skipped bytes .-> Queue
```

### Recovery evidence (2026-09-06)

- Local authenticated `console.aglit.app` rendered the Agle workspace and recent chats after recovery.
  The isolated dev stream remained connecting. The proxy was subsequently restored to the current
  canonical supervisor target (`49118`, rather than isolated `55218`). Its fresh browser check
  reached the scoped workspace URL but still showed a blank page, despite HTTP 200 responses.
  Local recovery is therefore partial; neither consistent startup nor the local stream is verified.
- Production on device `6274c588cc041450` initially remained connecting after runtime recovery,
  then negotiated connected ICE and a 1440×900 live video. Video time advanced from 23.615 to
  170.395 seconds without a new viewer session. After Take control, a UI mouse move at normalized
  `(0.45, 0.40)` was independently verified through `p1_desktop get_cursor_position` as native
  `(648, 360)`. This establishes recovered input, not prevention of future production stalls.
- Proof is in the dev runtime's existing `root-agent/codex-cli-aglit` tool-use records:
  `5e0ee95c-2f34-4387-9147-4439928c89af` (local shell),
  `81446ee9-7a2d-4e6c-9704-398c820809b7` (production UI movement), and
  `18ddecbb-d596-409e-bd34-0a1c722f4b5f` (native position).
- The two bounded-log regression checks pass. The API type check reports unrelated errors in
  browser metadata narrowing, provider exit details, and chat tool generated inputs. No production
  deployment was performed; production recurrence and the local stream remain unverified.

Rust migration should be considered only for measured CPU-bound transforms that remain after these
I/O and payload bounds. Moving unbounded serialization or scanning to another runtime would
preserve the underlying amplification; the storage worker exists to isolate the small native SQLite
critical section, not to make unbounded work acceptable.

### Production latency follow-up (2026-09-07 UTC)

The running 5.0.82 bundle differs from the checkout: its FileStorageManager defaults to an explicit
SQLite namespace allowlist, while source defaults to `*`. Production diagnostics still show legacy
JSON reads for `agents` and `system-settings`; a 548-byte settings read reported 2629 ms. That timer
includes asynchronous scheduling delay and does not establish that disk access itself took 2.6 s.
Verify the installed artifact and effective namespace configuration when validating the migration.

Read-only measurements against the production database returned all 41 workspace rows (107 KB)
in 0.2–1.8 ms, and 1072 task rows (5.9 MB) in 33–54 ms warm, 310 ms initially. An aggregate scanning
values across the database took 7.7 seconds; it is not representative of indexed request queries.
These checks do not measure contention on the application's shared worker queue.

Runtime 68640 reported repeated 3–4.4 second maximum event-loop delays while the supervisor logged
5-second auth timeouts and 30-second chat timeouts. A three-second native sample captured 515 of
1728 main-thread samples beneath Node's synchronous child-process runner. The JavaScript caller
was not symbolicated, so attribution to a particular process-probing or icon helper remains open.
Sample evidence: `/tmp/aglit-prod-current.sample.txt`. This confirms a blocking request-thread path,
but does not establish it as the only source of stream negotiation delay.

The immediate work is to remove measured request fan-out and synchronous hot-path work, then verify
the complete SQLite migration through the real product. Keep stream/auth control responsive while
chat hydration and automation run. The durable messenger data model should use stable scoped entity
IDs, bounded cursor pages, deduplicated requests, revisions and resumable event delivery, with full
resynchronization when a retained event cursor expires. Cache keys must include authorized account
and workspace/device scope; cached IDs never grant access. Relay's normalized store can implement
the client model, but GraphQL is not required and cannot resolve a blocked runtime. Any API redesign
must preserve the consolidated authorization boundary and the OpenAPI-managed HTTP contracts.

No deployment or new successful product E2E gate followed these measurements. The debugging task
remains open; eventual stream connection is not proof of acceptable startup latency.

### Shared-device request work and search indexing

A subsequent native sample (`/tmp/aglit-dev-multiclient.sample.txt`, runtime 2535) captured FTS5
replacement work on the Electron main thread inside a timer callback. `session_id` was UNINDEXED
in `conversations_fts`, yet incremental indexing deleted by that column: changing one conversation
could scan all indexed documents. This database was separate from the migrated key/value store.

ConversationSearchService is now an asynchronous facade over one dedicated search worker per
runtime. The worker owns the existing file-backed timeline readers, backfill and SQLite connection;
it does not share the general storage queue or block authentication and stream setup. Timeline
notifications are deduplicated by path, submitted in batches of 32, and yield between sessions.
Identical in-flight searches share a query. Shutdown/HMR waits for the replaced worker to terminate.

Search schema 4 rebuilds only the derived search index once, preserving canonical session files.
Indexed metadata records the FTS row ID so subsequent replacements/deletions are point operations.
A content hash avoids tokenizing unchanged human messages after tool/frame updates; activity
timestamps still advance. Search/native-module failures are surfaced rather than reported as an
empty result or handled by moving SQL back onto the request thread. Historical search results
populate during the existing paced backfill.

```mermaid
flowchart LR
  Clients[Authenticated clients] --> Requests[Short-request proxy pool: 128 sockets per origin]
  Clients --> Streams[Long-lived proxy pool: 384 sockets per origin]
  Requests --> API[Shared runtime API]
  API --> Reads[Coalesced unfinished KV reads]
  Reads --> KV[SQLite storage worker]
  API --> Pages[Coalesced scoped chat-page hydration]
  Pages --> Files[Canonical session files]
  API --> Search[Search worker]
  Timeline[Timeline change events] --> Pending[Deduplicated session paths]
  Pending --> Search
  Search --> Files
  Search --> FTS[FTS index with point replacements]
  Streams --> Events[Shared event subscriptions]
  Events --> Bound[Per-client backlog bound and reconnect]
```

Additional shared-device changes:

- The existing StorageInterface stays unchanged. Only unfinished identical reads are shared;
  writes separate earlier/later reads, completed snapshots are not retained in a new TTL cache,
  and callers receive independently mutable values. Existing task/workspace caches remain intact.
- Identical chat detail pages share hydration by session, agent, projection and invalidation
  generation. Every request still passes consolidated authorization. Response objects are copied
  before caller-specific enrichment/filtering.
- Chat/task list config reads use asynchronous I/O in batches of 16. Chat scans reuse the config
  already read for identity rather than immediately reading it a second time.
- Scheduler process/registry checks and native app-icon lookup no longer use synchronous child
  processes. Icon callers share unfinished lookups and one installed-bundle fallback scan.
- Workspace clone/build/diff/history commands, Chrome recovery process probes and Gatekeeper
  checks run asynchronously, so one client's native operation does not suspend other clients.
- Long-lived SSE/SDK requests cannot occupy the ordinary proxy pool. The combined per-origin
  socket budget remains 512. SSE writers disconnect an individual client after its queued bytes
  exceed 1 MiB (plus the last accepted event), rather than accumulating unlimited history.
  Encryption failures close the stream; plaintext fallback is removed.

These changes address measured blocking and identified request amplification. They do not claim
that every filesystem call in the desktop codebase is asynchronous or establish a production
latency percentile without a live rollout measurement.

### Canary rollout evidence — 2026-09-07 UTC

User authorized immediate deployment and waived the physical-iPhone gate. Managed fast rollout
deployed generation `deploy-20260906-224224-dev-base` to Agle only (`6274c588cc041450`),
build fingerprint `0017d24217a1`. The packaged payload includes the conversation-search worker.
The supervisor controller update interrupted stable health briefly (7 failed samples of 31);
the rollout recovered and its final stable-alias health check passed.

Six simultaneous typed localhost HTTP requests through the production runtime returned 200:
chat lists took 629–632 ms on the first batch and 12–17 ms warm; searches took 35–37 ms
initially and 11 ms warm. These are small diagnostic samples, not internet latency percentiles.

The authenticated production page rendered and its WebRTC video had a live `srcObject`,
1440×900 decoded dimensions, and advancing time from 5.296 to 31.834 seconds. The exact
background viewer tab was closed after inspection. Proof asset:
`/session-assets/root-agent/codex-cli-aglit/browsers/ext-codex-cli-aglit/screenshots/view-1788759989169.png`.
Cursor interaction and simultaneous physical-device viewers remain unverified.

The browser still measured device-thumbnail requests at 8.9–22.6 seconds, workspace requests
at 5.2–5.5 seconds, and a user-global push-device request at 5.9 seconds during the post-rollout
load. Thus the end-to-end latency issue is not fully resolved; AGLE-28 remains open.
The thumbnail route still initiates capture on reads with a three-second capture timeout;
capture, proxy queuing, and browser concurrency need separate timing before attributing the
remaining delay. Do not infer that fast localhost chat reads prove every remote API is fast.

Local hosted chat rendered, but its stream was initially routed to packaged port 49118 because
the tmux environment supplied a stale explicit origin. Restarting the owned dev stack with
`AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN=http://127.0.0.1:55218` and matching port corrected the
runtime/proxy configuration. No persistent startup guard was added in this rollout.

### Terminal asset follow-up

The reported `terminal-b832f9d5-bbf6-443b-831f-a78a8cff227c.ansi` in session
`3626cfa2-4eed-4791-af14-eb29a308448f` exists in legacy session storage and is 194 bytes.
The actual authenticated production chat was inspected in the existing Chrome profile. Reads
through its loaded runtime client returned 200: 2,625 ms initially, 14–21 ms for three repeated
concurrent reads, and 725 ms with an explicit cache-busting query and `cache: no-store`.
Repeated reads may benefit from browser caching and must not be treated as cold network timings.
A matching Cloudflare tail event reported 385 ms wall time and 6 ms CPU. The reported 20-second
terminal delay was not reproduced in these samples.

The trace confirms session assets forward both signed worker identity and an OAuth user token.
The consolidated device middleware had an `else if (token)` branch that could reverify this token
with Google even after a trusted workspace/owner session established identity. Commit `d95121a71`
guards that branch with `!authenticatedViaOAuth`, coalesces identical pending Google verification,
and bounds Google requests to five seconds. Existing signature failures, session validation and
scope authorization remain in place; verification failure does not grant access. Focused API
type checking passed. This fixes a concrete redundant network path, but it is not yet evidence
that this path caused the user's 20-second sample.

The auth follow-up was deployed to Agle as `deploy-20260906-230123-dev-base`, fingerprint
`d34c9082a020`. The managed deploy restarted the supervisor and recorded five failed health
samples before reporting recovery. User then reported broad 5xxs. Actual browser evidence
confirmed thumbnail 522s around 10.5 seconds and WebRTC data-channel establish 502s around
5.2 seconds. Supervisor logs showed origin connection resets, 5-second auth timeouts and
30-second chat/agent timeouts. A successful health endpoint was therefore insufficient proof
of post-rollout application readiness.

During recovery, direct runtime health was 2 ms, chat lists 57 ms, and workspaces 27 ms.
A native runtime sample showed the event loop mostly waiting, not blocking in FTS. Cloudflared
metrics showed four active HTTP/2 tunnel connections and 20 concurrent requests; socket counts
showed 21 supervisor connections to the remote runtime, below the ordinary pool's 128 slots.
The tunnel recorded 20 origin 504s and 99 proxy errors since restart. These snapshots do not
prove earlier queues were empty, but do not support increasing connection caps or blaming
router bandwidth. The reported ANSI payload is only 194 bytes.

The same authenticated background page subsequently recovered: live 1440-pixel-wide video
advanced to 241.033 seconds, with no recorded 5xx resource starts in its final 60-second window.
The exact owned viewer was closed. No further restart was performed during that recovery.
The original intermittent terminal delay and rollout readiness failure remain open issues.

### Ten-tab reproduction — 2026-09-07 UTC

User requested opening ten chats to reproduce the issue. Opened ten distinct existing chat
sessions in dedicated background tabs of the authenticated Chrome profile, increasing from
one to five to ten. No user-owned tabs were changed. All ten reported hidden documents,
zero video elements, and no automation indicator. All ten owned tabs were closed afterward.

This reproduced slow ordinary requests: chat hydration took 17–30 seconds, agent requests
reached 23 seconds, and auth reached 11.8 seconds. Hidden tabs continued repeated chat,
live-stream state, auth and tool requests. Browser timings showed both origin wait and queued
duplicate reads: one agent request spent 20.1 seconds before `requestStart`, then 3.1 seconds
waiting for headers. A chat response of approximately 28 KB compressed took 24.8 seconds,
including 22.5 seconds waiting for headers. SSE lifetime measurements were excluded from
ordinary-request latency conclusions.

At the captured load, tunnel concurrency rose from roughly 16–20 to 32 across four healthy
connections, below the configured supervisor pool limits. A two-second native sample captured
230/315 main-thread samples in synchronous `uv_fs_read`/`pread` beneath a worker-message
completion callback. This confirms remaining main-thread filesystem blocking under the
multi-chat load; it does not establish which JavaScript reader accounts for every sample.
A later filesystem trace showed session ownership/path resolution examining session-config
paths under many agents, but did not overlap the same long read and cannot conclusively
attribute that sample. Evidence: `/tmp/aglit-ten-chat-evidence.json`,
`/tmp/aglit-ten-chat-sizes.json`, `/tmp/aglit-ten-tabs-runtime.sample.txt`, and
`/tmp/aglit-ten-tabs-fs-usage.txt`.

Encryption review: safe `/session-assets/` and `/session-live-streams/` reads explicitly bypass
the response encryption wrapper after session validation. Signed-worker paths can also bypass
that wrapper. Authentication and HTTPS remain applicable, but these assets are not protected
by application-level end-to-end payload encryption. The terminal asset delay therefore cannot
be attributed to encrypting that terminal payload. This audit is not a claim that all other
payloads are encrypted.

Normal desktop text uses native input dispatch with `forceHid`; clipboard updates are a
separate message type. Browser paste handling includes an async Clipboard API fallback that
can surface browser clipboard UI. The user's specific copy/paste indicator remains unidentified;
its relationship to typing lag has not been established. Earlier supervisor logs measured a
424 ms local input acceptance delay. Removing main-thread filesystem work and stopping redundant
hidden-tab hydration are the next fixes to validate against this reproduction.

### Asynchronous request hydration (2026-09-06)

The ten-chat reproduction still reached 17–30 seconds after the indexing-worker change.
A native sample placed 230 of 315 main-thread samples in synchronous filesystem reads.
Request hydration now uses asynchronous timeline manifest/chunk readers, tool records,
todo summaries, agent metadata, and stream history reads. Reverse timeline reads retain
byte/entry bounds and handle short reads without parsing uninitialized buffer bytes.

Stream repository initial loads and frame discovery coalesce concurrent readers. Hydration
preserves stream entries published or removed while disk reads are pending. Read-only state
lookups do not create directories. The state-asset fallback also reads its bounded event tail
and validates frame paths asynchronously, with one in-flight load per agent/session behind
the existing authenticated route. Synchronous writer/legacy interfaces remain available;
this change does not claim to eliminate every synchronous operation in the runtime.

Validation is in progress: the focused API typecheck passed. Local cold module loading and
runtime restarts interrupted the initial ten-tab attempt; these are not successful latency
samples. The existing local conversation `6bbb7e7f-c3c4-4b62-bf1f-0792cd3af983` subsequently rendered its history and file attachments on `console.aglit.app`. Production deployment and the repeat ten-chat comparison remain pending.

### Follow-up simplification

The first asynchronous-reader rollout (`deploy-20260906-234950-dev-base`, fingerprint
`4be722f8fa03`) did **not** pass the ten-chat gate. Startup had 12 failed health samples,
and the warm repeat still recorded roughly 12–22 second chat loads. A direct localhost
chat read also took 9.15 seconds, so transport alone cannot explain the remaining delay.

Proactive phrase generation and its UI fetch/timer/cache machinery are removed. Existing
published endpoints retain an authenticated empty response for older clients during rollout;
new clients render only static phrases from loaded agent metadata. Older tool pages use a
bounded reverse window that expands only if duplicate execution records leave too few unique
items. Paged detail requests skip thumbnail tool-file scans and avoid persisted finalization
scans when there is no pending approval to resolve. Optional diagnostic timings use the
existing bounded performance-metrics service, split by hydration phase.

These follow-up changes still require local validation, deployment and a repeat production
load check. The performance task remains open.

Local follow-up checks: the existing chat rendered after the simplification, with no proactive
requests observed. Direct typed localhost requests returned page 0 in 533 ms (21 messages,
20 tools) and offset 20 in 516 ms (8 messages, 20 tools). API typecheck passed. The scoped UI
check reported existing generated-type mismatches for executionStatus and session-prelude
fields; no errors remained in the replacement example-phrase hook.

### Intermittent input and publisher recovery (2026-09-07)

The simplification is deployed to public web version
`5cf360aa-65f0-41d2-a0dc-6b9e39273079` and Agle runtime
`deploy-20260907-002109-dev-base` (`3b19d5314f66`). Actual local older-history
navigation took 523 ms. Production still failed the latency gate: a desktop viewer
started after roughly 45 seconds, with an initial state read of 19.4 seconds and
tool execution of 11.25 seconds. The user confirms ten open chats and a refreshed
tab; mouse movement and clicks sometimes lag while typing remains fast, then all
recover. This does not establish a bandwidth, encryption, or display-lookup cause.

The viewer now replaces a closed shared input channel. Repeated missed heartbeats
trigger a coalesced source-identity probe, at most once per ten seconds, through
the existing authenticated source endpoint. Only a changed publisher identity
triggers media replacement; an unchanged source or transient HTTP failure leaves
the current media alone. Old-peer probe results cannot replace a newer peer.

```mermaid
sequenceDiagram
  participant Viewer
  participant SFU
  participant Source as Authenticated source registry
  participant Host
  Host--xSFU: Publisher disappears during rollout
  Note over Viewer,SFU: Subscriber peer may remain connected
  Viewer->>SFU: Input heartbeat
  Note over Viewer: Repeated missing replies
  Viewer->>Source: Resolve current publisher
  Source-->>Viewer: Publisher identity
  alt Identity changed
    Viewer->>SFU: Replace subscriber and attach new publisher
  else Same identity or temporary lookup failure
    Note over Viewer: Preserve media; retry probe after throttle interval
  end
```

The focused viewer checks pass (22 cases, including closed-channel recovery and
changed-publisher detection). This is supporting evidence only.

Local recovery exposed two independent causes of `publisher_not_ready`:

- The dev launcher inherited `AGLIT_IS_PACKAGED=1` and runtime mode `bundled`
  from the managed runtime. It now explicitly selects development runtime identity.
  Orchestration uses the registered local lifecycle before an explicitly configured
  supervisor; it no longer guesses a production supervisor port from managed flags.
- Renamed Electron and native helper builds had ad-hoc code identities. macOS
  retained permissions against obsolete code hashes. Builds now use the configured
  or sole local Developer ID certificate when available, preserving stable bundle
  requirements. Existing stale grants need normal System Settings removal/re-add;
  toggling an old grant alone can retain its obsolete requirement. No TCC database
  writes or authorization bypasses are used.

The native helper no longer enumerates ScreenCaptureKit content on startup or
on a 30-second background timer, including in keyboard-only helper instances.
Actual capture performs permission preflight and uses the existing on-demand cache.
The app's consent flow owns permission requests.

A real authenticated local chat displayed 1440-pixel live desktop video at
08:18–08:20 UTC on September 7. Warm local source/state requests were approximately
70–200 ms. A subsequent publisher-exit check reproduced frozen video: the source
registry still advertised the exited publisher. The lifecycle now recovers only
its exact current failed process, preserving serialized replacement and ignoring
old-process exits during handoff or shutdown. This recovery change is awaiting
its repeated real runtime gate.

A failed Vite module returned 502 after 20.4 seconds while the splash timer hid all
loading UI at 15 seconds. The shared shell now retains a metadata-free load error
and Reload button when the root is empty. Intermittent local HTTPS connection
closure was also observed; the error UI does not itself fix transport failure.

These changes are **not yet deployed**. The performance task remains open pending
local recovery/input validation and production verification under the user's
existing ten-chat load. Evidence includes `/tmp/aglit-reconnect-check.log`,
`/tmp/aglit-helper-signed-build.log`, and dev/managed runtime logs.

### Validated local follow-up (2026-09-07, 08:55 UTC)

- Screen Recording and Accessibility grants were both repaired through System Settings
  for the signed dev app and helper. Both permissions had to match the stable identity.
- The real local chat `6bbb7e7f-c3c4-4b62-bf1f-0792cd3af983` rendered history and
  advancing 1440-pixel desktop video. Background viewer movement to normalized
  `(0.46, 0.41)` yielded native `(661, 369)` through `p1_desktop get_cursor_position`
  (tool execution `3d7d1c32-7630-4910-ac01-4fbcc450d0bb`).
- Typing `12345` through the actual keyboard-capture input arrived in a writable
  TextEdit document. Receipt was 897 ms after the input event; host acceptance
  followed 76 ms later. Background browser timer throttling is included. This is
  functional proof, not proof of negligible production input latency.
- The local publisher-exit check resumed video automatically without refreshing.
  Its first measured recovery was about 40 seconds. Subsequent changes remove
  synchronous remote cleanup of the already disposed subscriber and ICE gathering waits.
- A bounded ICE probe produced a server-reflexive UDP candidate in 105 ms while
  gathering remained pending after ten seconds. Follow Cloudflare's official
  [DataChannel example](https://github.com/cloudflare/realtime-examples/blob/main/echo-datachannels/index.html):
  send SDP after `setLocalDescription` and let candidate gathering/connectivity run
  concurrently. Do not wait for every interface/STUN timeout before exchanging SDP.
  Real local video also connected successfully with this wait removed.
- Expired publisher leases are filtered in the source-membership fallback as well
  as the active-source lookup, so a dead publisher cannot reappear through fallback.
- `pnpm run dev` now starts the dev runtime and routes local proxy/wake requests to
  it on 55218. The packaged production supervisor retains its own control plane.
- Focused source-registry checks passed (21); viewer checks passed (22); lifecycle
  checks passed (14). The publisher check reports a pre-existing bitrate expectation
  mismatch (test expects 10 Mbps/24 fps, implementation is 8 Mbps/18 fps). No broad
  tests were run. Runtime proof is `/tmp/aglit-local-input-proof.png` and
  `/tmp/aglit-input-verification.rtf`.

Production deployment and ten-chat latency verification remain pending. One local
DataChannel request still took 5.3 seconds despite other negotiation requests
completing in approximately 80–330 ms; retain this as an unresolved latency finding.


### Public session and CSRF simplification (2026-09-07)

The recovery changes above shipped in `ac0df6ff3` to the Agle managed canary
(runtime fingerprint `1ac7a206274c`) and the public worker
(`9eaaefbd-38d9-4a8f-9ca8-c2672fc4d27e`). Production input-channel recovery was
measured at 8.05 seconds with advancing 1440-pixel video. A DataChannel attachment
still took 5.6 seconds; the overall performance task remains open.

The subsequent CSRF investigation found two avoidable operations:

- The browser API client checked for an HttpOnly session cookie in
  `document.cookie`, then fetched `/users/me` before mutations because that cookie
  is intentionally invisible to JavaScript. Remove this preflight; read the CSRF
  cookie at dispatch and let the consolidated server boundary validate the request.
- Device auth bootstrap created a second public session and replaced only the
  shared CSRF cookie. Remove public-session creation from device bootstrap; public
  login owns the public session, and device bootstrap reuses authenticated context.
  A valid host session cookie takes precedence over a cached public-session header,
  matching the public API. Native/header authentication remains available when no
  valid host cookie exists. No authn/authz or CSRF validation is bypassed.

```mermaid
sequenceDiagram
  participant Browser
  participant PublicAuth as Public login
  participant Boundary as Consolidated auth boundary
  participant Device as Device runtime
  Browser->>PublicAuth: Authenticate
  PublicAuth-->>Browser: Public session and paired CSRF token
  Browser->>Boundary: Device bootstrap with existing authentication
  Boundary->>Device: Authorized scoped bootstrap
  Device-->>Browser: Device session (public login unchanged)
  Browser->>Boundary: Mutation with current CSRF header
  Boundary->>Boundary: Validate session, CSRF, and scope
  Boundary->>Device: Authorized request
```

Scoped and account-page CSP explicitly allow same-origin, blob, and data media;
blob previews must not fall back to `default-src 'self'`.

Local real-product evidence: existing chat `6bbb7e7f-c3c4-4b62-bf1f-0792cd3af983`
loaded, ten concurrent cursor-position tool calls returned HTTP 200 in 799–812 ms
with no `/users/me` preflight, and ten auth checks returned authenticated in
80–175 ms without changing the CSRF cookie. This measures ten concurrent calls,
not ten independent browser clients. Blob preview opening produced no CSP
violations, but that existing recording remained at Loading video; playback is
not verified. Focused public CSRF checks passed (8). This follow-up is not yet
deployed; production verification remains required.


Production follow-up deployed at 2026-09-07 09:30 UTC from `9b8239274`:
public worker `c86ef5d9-7bc3-4b77-b6f1-e31e25e3925a`. The normal public-only
rollout also deployed the subdomain proxy and notification capabilities worker;
managed desktop guests were not restarted. The build, TypeScript compile, and
security scan passed. The focused remote route selection had six passes and
three failures; all three failures were reproduced with the baseline worker
(legacy routes returned 404 and a scoped fixture returned 502).

Fresh production chat `3626cfa2-4eed-4791-af14-eb29a308448f` loaded history and
advancing 1440-pixel desktop video. Its observed requests included no 403s:
auth GETs 100–233 ms, tool executions 572–2361 ms, and successful push registration
at 5392 ms. Initial chat reads still took 8641–8664 ms, with a later refresh at
1394 ms; state.json reads took 1932–3245 ms. These unresolved times are not
explained by the now-removed browser CSRF preflight. Do not claim negligible
latency or ten independent-client validation. Evidence is saved locally in
`/tmp/aglit-csrf-local-proof.json`, `/tmp/aglit-csrf-production-proof.json`, and
`/tmp/aglit-csrf-public-deploy.log`. The performance task remains active.


### Start video before input attachment (2026-09-07)

`Server-Timing` now splits DataChannel attachment into authorization, source
lookup, provider, and persistence phases. A real local request measured 14 ms,
1 ms, 5293 ms, and 10 ms respectively: the dominant wait was the Cloudflare call.

The viewer establishes SCTP first (required by Cloudflare), completes video SDP,
then attaches the input channel without blocking the video connection. SDP
negotiations remain serial; input failure preserves video, and abandoned input
responses cannot dispose a replacement peer. The redundant control-plane promise
wrapper was removed. A focused regression verifies video connects while the
provider input request is pending and late results are ignored after close.

Real local validation, restricted to the actual `webrtc-live-stream-video`
element and a new MediaStream: first advancing frame 2660 ms, input ready 7664 ms.
Normalized movement (0.48, 0.43) reached native coordinates (690, 386), verified by
`p1_desktop` execution `d85b0a7d-1124-445e-8c2b-f6c09a131671`. Viewer checks: 22 passed.
An earlier 1524 ms sample accidentally selected a recorded chat video and is not
stream-start proof.

A bounded diagnostic created a read-only remote channel in 190 ms, waited for it
to open, then granted reply access in 5141 ms. Granting before channel creation or
sending the handshake during the grant did not eliminate the wait. Do not add
that split as a production workaround. Cloudflare documents at most one replying
subscriber per publisher channel; the current shared input channel grants every
viewer reply access, which lets newly opened viewers displace older ones. Input
startup and multiple-viewer ownership remain unresolved architecture work.

### Independent viewer input and lazy employee previews (2026-09-07)

Cloudflare permits at most one replying subscriber per publisher DataChannel.
Each new viewer's `canReply: true` displaced the previous viewer and measured
about 5.2 seconds inside the provider. Updated publishers advertise
`inputChannelMode: per-viewer` in the generated API contract. Each viewer publishes
its input separately and subscribes read-only to the desktop's existing reply
channel. Publishing and subscribing must be separate SFU requests (mixed batches
are rejected). The desktop subscribes to each authenticated viewer publication;
the channel's authorized source fixes viewer identity, overriding packet claims.
Existing device/stream scope authorization and application input ownership remain.
Older publishers retain their existing viewer protocol during staged rollout.

```mermaid
sequenceDiagram
  participant V as Viewer
  participant A as Authorized API
  participant S as Cloudflare SFU
  participant D as Desktop publisher
  V->>A: Discover publisher capability
  V->>S: Establish SCTP and subscribe to video through API
  V->>A: Publish viewer input channel
  A->>S: Create local input publication
  V->>A: Subscribe read-only to desktop replies
  A->>S: Attach reply subscription
  V->>A: Finish channel negotiation
  A->>D: Signed exact-viewer orchestration
  D->>A: Subscribe read-only to viewer input
  A->>S: Attach authorized viewer publication
  V->>S: Input and heartbeat
  S->>D: Input bound to authorized viewer
  D->>S: Native completion and control replies
  S->>V: Replies
```

Local provider calls measured 61–217 ms instead of the shared grant's ~5200 ms.
Actual viewer mouse movement at normalized (0.48, 0.43) reached (690, 387),
verified by native tool execution `34f0d20a-d074-4398-9cb2-1463e69aa509`.
Focused viewer and publisher ACK checks passed (24 tests), including source
identity binding, separate publish/subscribe operations, and scroll delta retention.
Queued wheel deltas accumulate instead of overwriting pending distance; pointer
positions continue to coalesce to the newest position.

The employee picker previously mounted every preview while hidden. It now mounts
its contents on opening. A real local reload produced zero device-latest-frame
requests with the picker closed, removing the previous burst of snapshot captures.

These changes do not establish negligible end-to-end latency. Local bootstrap
still showed duplicate workspace/agent/chat reads and variable multi-second waits;
one subsequent refresh exceeded 20 seconds. Production baseline second refresh
showed first video at 6009 ms and input attachment 5419 ms, plus snapshot 522s.
Keep the performance task open until repeated production refresh and ten-client
latency are validated. Local evidence: `/tmp/aglit-independent-local-4.json` and
`/tmp/aglit-independent-local-5.json`; production baseline:
`/tmp/aglit-refresh-prod-2.json`.

The actual local wheel check also exposed duplicate native wheel listeners in
both the player and interaction hook. The player now owns the non-passive wheel
listener. After a fresh page load, ten wheel events produced exactly ten native
accepted acknowledgments (previously twenty), approximately 35–50 ms after each
dispatch. Evidence: `/tmp/aglit-scroll-proof-final.json`. The focused interaction
and employee-picker files passed 82 checks; publisher/viewer checks passed 24,
and the narrow publisher/viewer TypeScript check passed. The picker test now
asserts hidden rows remain unmounted while prefetched metadata is retained.

Follow-up workspace-read consolidation uses the existing TanStack Query client,
keyed by authenticated cache epoch, device/workspace scope, source mode, and scope
filters. Overlapping reads share a promise, with a two-second freshness window;
explicit workspace sync invalidates that exact query before loading new state.
The picker no longer initiates workspace synchronization on mount; opening it
still refreshes its options. Local real reload showed two workspace GETs and one
sync request, versus the earlier seven-plus GETs and three syncs. This reduces
fan-out but the remaining individual GETs still measured 2358–2568 ms, so it is
not an end-to-end latency success. Evidence: `/tmp/aglit-workspace-read-proof-2.json`.

Canary rollout completed: device `6274c588cc041450`, generation
`deploy-20260907-031906-dev-base`, runtime fingerprint `68a3c207e2bc`.
Web follow-up `1ba9c70c8` deployed with public worker version
`5df851b5-bb77-4c52-a38c-39951300c533`. The publisher was restarted once through
the authenticated localhost SDK after the new worker could persist its capability.
Production confirmed `per-viewer`, both channels open, and input delivery ready.

Warm production reload: first advancing video 6776 ms; tool requests 143–411 ms;
workspace GETs 585–1082 ms; chat reads 926–2098 ms. Push registration remained
5307 ms. Native localhost reads measured 73 ms for workspaces and 23 ms for the
same chat, so remaining remote delay needs transport/auth/hydration investigation.
Evidence: `/tmp/aglit-canary-warm-proof.json`; no ten-client success is claimed.
Production wheel proof overlapped another active viewer and contains broadcast
ACKs, so it is not a clean isolated scrolling-latency measurement. The owned
background viewer was closed after the check.

Deployment continuity remains incomplete for supervisor upgrades. The deployed
script detected a changed supervisor fingerprint, called restart-supervisor, then
booted out/reloaded its LaunchAgent. The restart endpoint preserves generations
and attempts to retain the connector, but closes the stable HTTP listener; the
connector is spawned without detachment and the installed LaunchAgent lacks
AbandonProcessGroup. App-generation promotion alone preserves the supervisor.
Do not claim zero-downtime supervisor upgrades. A transport service with a lifecycle
independent from runtime/controller upgrades is the durable boundary; do not hide
this by reporting the new controller fingerprint while continuing to run old code.

## Tasks, employee navigation, and connector lifetime (September 7 follow-up)

The Tasks board previously waited for every employee scope through one `Promise.allSettled`
query. It now observes an independent TanStack Query per device/workspace/agent, merges available
results as they arrive, and reuses the same scoped cache as the new-chat task rail. Failed scopes
show a partial-load notice with Retry. Pagination remains complete within each scope.
Task-list polling no longer persists a tool execution, and preview frames/activity timestamps no
longer invalidate task lists. Initial conversation summaries load alongside task definitions.
The five-second timer that hid loading without finishing the request was removed.

Cross-device JSON requests previously encrypted their payload using the selected page's mutable
session credentials. Devices rejected these with `Remote session is required to decrypt payload`.
Explicit non-selected device/workspace requests now use an isolated handshake and immutable crypto
snapshot per account/scope, reusing existing ECDH/AES/signing primitives and the generated auth route.
They never commit credentials or metadata to the selected page's bootstrap state. Authentication and
scope authorization still run at the existing middleware boundary; IDs grant no access.

```mermaid
sequenceDiagram
  participant UI as Tasks board
  participant Q as Scoped query cache
  participant A as Employee A
  participant B as Employee B
  UI->>Q: Observe authorized employee scopes
  par Scope A
    Q->>A: Authenticate scope if needed, then list tasks
    A-->>Q: Tasks
    Q-->>UI: Render available rows
  and Scope B
    Q->>B: Independent scoped request
    B-->>Q: Tasks or scope error
    Q-->>UI: Merge rows or show partial-load notice
  end
```

New Chat from Tasks navigates immediately to `/chats` and opens an empty mini chat with
`returnView: new-chat`. New Chat from an existing conversation preserves that conversation in the
dock and continues into the empty-chat path. Employee auth responses, errors, credential commits,
and final cleanup are guarded against a superseding device/workspace selection. The New Chat page
can remain mounted behind Tasks, but must not automatically start desktop/configured streams there.
Mini-chat visibility uses the shared visibility subscription, including the explicit automation
lease. The redundant “This desktop is also open in another tab” warning is removed; actual control
ownership and multi-account notices remain.

Local product evidence from the owned background tab on `https://console.aglit.app`:

- Final Tasks trace: six successful task-list requests at 111–176 ms; one stale employee registration
  returned missing-agent 404, isolated from the successful scopes. No desktop-start requests from
  Tasks. These are local hosted-path measurements, not production device latency claims.
- Tasks → New Chat kept the same document and created blank mini session
  `10252cb4-6d5c-4304-99c2-3c6714fc2e89`, with explicit device/workspace scope and `returnView: new-chat`.
- Agle → Brian selection retained the document and header, without the full-page loading mark.
- Browser proof execution: `ab16a82b-2851-4f10-b666-5adb9ee7e829` (Tasks view).
- Focused connector checks: 7 passed. Input-control checks: 18 passed. The scoped Tasks TypeScript
  check passed before concurrent unrelated `packages/types/src/device-registration.ts` changes
  introduced a capabilities typing error; no unrelated edits were reverted.

Connector changes separate cloudflared from the upgradeable controller's process group and output
pipes: supervisor-owned connectors use a detached process with file-backed diagnostics. A replacement
controller adopts the live connector matching its current signed device connector token, and monitors
that PID. Managed supervisor LaunchAgents preserve descendants on controller replacement. Normal
shutdown still explicitly terminates the adopted connector. Runtime promotion continues to route
through the existing stable listener and preserve generation ownership.

This removes connector teardown during subsequent controller upgrades; it does **not** establish a
zero-downtime stable-listener handoff. The supervisor still owns that listener and drains/closes it
on replacement. The first migration from the old piped connector may reconnect. Canary rollout and
actual connector-PID continuity evidence must be recorded before calling that behavior verified.

### Routine rollout identity correction

Inspection of the actual installed `/Applications/Aglit AI.app` confirmed that its package entrypoint
is `electron-bootstrap.js`, which selects the standalone `runtime-supervisor.js` for managed
supervisor mode. The previous fingerprint unnecessarily included application `main.js`. The corrected
identity hashes the actual bootstrap, bundled supervisor, and separately loaded SQLite storage worker.
The overall build identity includes the process fingerprints too. App-only changes can now use the
existing promotion/switchover without restarting the supervisor/listener/publisher. Changes to the
supervisor or its bootstrap/worker still require replacement; this is not a fingerprint bypass.

An isolated build-info check using copies of the real packaged artifacts confirmed that changing
application main changes the build identity but preserves supervisor identity, while changing either
supervisor code or bootstrap changes supervisor identity. No live artifacts were modified for this check.

Initial rollout of `50719889f` completed on the canary as generation
`deploy-20260907-042419-dev-base`, build `0ee8a77c60ac`. The first migration replaced the old piped
connector PID 80175 with detached connector PID 3006. A localhost health probe measured approximately
20 seconds of connection refusal during that controller replacement. This is evidence of the remaining
controller/listener restart gap, not a seamless-handoff success. The corrected fingerprint needs its
one-time identity migration, followed by a routine rollout with controller/connector PID continuity
verification. Hosted web deployment of the UI changes completed September 7 at 11:30 UTC.

### Progressive task pages

Production Tasks with ten persisted mini chats took 11.8 seconds to show rows. The selected
workspace list contained 1,004 tasks: the hook awaited every 100-row page before publishing
that scope. Each authorized page now updates its existing scoped query cache immediately;
remaining pages continue loading and the final response replaces the full list. Refreshes
retain existing rows until all pages arrive, and cancellation prevents stale page writes.
Task mutations invalidate scoped lists instead of inserting one result into every employee cache.

The real local hosted Tasks board renders task rows while scoped reads are still fetching,
and successful employee scopes remain visible when a separate stale employee returns 404.
The focused Tasks TypeScript check passed. Local scope sizes are smaller than production,
so production first-page timing remains a separate verification gate.

The fingerprint-migration rollout (`fbfd86dfd`, generation `deploy-20260907-043310-dev-base`)
replaced supervisor PID 2694 with 9572 while preserving connector PID 3006. Health recovered
following the expected listener restart. This confirms connector adoption, not seamless
controller replacement; the subsequent routine rollout must verify listener continuity.

### Indexed task ranges and one list implementation

`p1_task list` accepts schema-generated `range_start` (inclusive), `range_end` (exclusive),
and `date_field` (`activity`, `created`, `updated`). Both Tasks board and list request the
selected local-calendar week using UTC boundaries; moving between weeks does not depend
on downloading all history or discovering nonempty weeks. An empty current week stays empty
instead of silently switching to an older week. Activity is backend-owned: `lastRunAt`, falling
back to `createdAt`. Updating metadata alone does not move a task into a newer activity week.

```mermaid
sequenceDiagram
  participant UI as Tasks board/list
  participant Auth as Consolidated auth/scope middleware
  participant Tool as Canonical task list tool
  participant Source as TaskService / FileStorageManager
  participant SQL as SQLite worker read index
  UI->>Auth: Explicit scope + week bounds + cursor
  Auth->>Tool: Authorized request
  Tool->>Source: Reconciled task snapshot
  Note over Source: Persistent task JSON + code-owned definitions + runtime overlays
  Tool->>SQL: Authorized snapshot identity + filters
  Note over SQL: Index each snapshot once; reuse across ranges/pages
  SQL-->>UI: Matching page + count + deterministic cursor
```

The worker builds a bounded temporary SQL read index (up to 32 reconciled snapshots), with
indexes for creation, update, and activity order, including actionable-first order. It is
rebuildable, contains no independent canonical state, and adds no persistent write amplification.
The existing file-compatible storage interface and bundled-workspace precedence stay authoritative.
A cold or invalidated TaskService snapshot still requires reconciliation; this change does not
claim to eliminate that initial scan or replace the existing source-cache freshness policy.
Filtering, counting, sorting, and keyset pagination happen in the SQLite worker. Cursors bind
to the scope, range, search, status, and date ordering; task ID deterministically breaks date ties.
Cancelled UI queries cannot publish stale pages, and range keys cannot reuse all-history persisted data.

Removed the duplicate task-list branch in `remote-access-workspace-task-fast-path.ts`: it ignored
range filters and separately hydrated session metadata. Lists now use the same canonical tool
implementation through the existing authenticated execution path.

Real local hosted validation distinguished 13 prior-week tasks from the full 29-task scope;
other employee scopes returned their own counts (including zero), with the known missing-agent
registration isolated. Prior-week board/list navigation excluded the current-week task and used
explicit range query keys. Supporting checks covered both Node SQLite and better-sqlite3, range
boundaries, stable cursor ordering, and rejection of a cursor used with a different scope.
The focused hook check and lint passed; the API graph check reports unrelated existing typing
errors in `session-resource-links.ts` and no errors in the changed task/index code.

The preceding routine rollout retained supervisor PID 9572 and connector PID 3006, with 21 managed
health samples and zero failures. Production progressive loading published its first fresh 100-row
page at approximately 4.3 seconds in the measured run. The new date-range query still requires its
own canary timing check. The new separately loaded index module is copied into packaged worker
artifacts and included in the supervisor fingerprint, so this worker-code upgrade correctly
requires a controller restart; its listener gap is not claimed to be eliminated.

### Completion evidence on task cards

Task board/list thumbnails now use explicit task/run proof or evidence referenced by a
completion tool call. They no longer choose the latest desktop/browser frame, a session's
ambient preview, or the input image attached when a task was created. Without explicit proof,
the card omits its thumbnail. Legacy explicit completion image links in task records remain
renderable, and session-scoped asset paths retain their original agent/session scope.
Compact task lists preserve the small latest-run proof record while omitting workflow snapshots
and logs; no per-card run hydration is added. Both views share the proof resolver.

Local proof validation used the existing completed AGLE-12 task in the Aug 23–29 board:
its explicit completion image rendered at natural width 877; cards without completion proof
had no thumbnail. Browser capture execution `fd6e88a1-398e-49f8-ae30-7d752ba131a7`
shows the real hosted product. The same page's prior-week list excluded the current task;
returning to Sep 6–12 restored it. Local proxy aliases can point at the same runtime, so
repeated employee copies in this local check are not a production multi-device load claim.

Canary worker deployment of `b8c69cdbb` completed at 12:05 UTC on September 7, generation
`deploy-20260907-050320-dev-base`, build `79114ef50900`. Connector PID 3006 survived; supervisor
changed from 9572 to 37997. Four rollout health samples failed during the expected controller
restart and health recovered. A real authenticated canary `p1_task list` request for Sep 6–13
returned all 18 matching tasks in 769 ms, including tool dispatch. This is a direct runtime
measurement; browser timing after hosted deployment is a separate check.

Hosted deployment of `25f80889d` completed at 12:09 UTC, public worker version
`cb3b3a8f-78f3-4d43-923b-75c1b152311a`. On the real production page with ten persisted mini chats,
a selected-week list refresh took 441 ms. Switching to the previously unloaded Aug 30–Sep 5
range published the first 100 tasks at 2,627 ms (first request 2,396 ms, following requests
634 and 363 ms). This removes the all-history barrier but is not a zero-latency claim; colder
ranges and full-history completion still need further profiling under load.
Production proof images for AGLE-2135 and AGLE-2146 loaded at natural widths 1,100 and 321.
Browser proof execution: `28a9cf5a-f4ed-438f-b4ef-5627afcf138e`. No desktop video mounted on Tasks.

### Full-fleet rollout failure handling

The all-device rollout exposed an orchestration bug: a rejected host install caused Promise.all
to exit before unrelated in-flight/queued hosts could finish. The deploy queue now records
per-target errors, continues all queues, waits for their completion, and reports aggregate failure.
It never turns an individual failed install into success. A focused queue check confirmed that
a failed first host still allows both remaining hosts to run before failure is reported.

Full rollout also found that the legacy macOS host-runtime adapter accepted a runtime-only
payload as a complete application and then failed to launch the missing executable. Host
installation now rejects such a payload before stopping the installed runtime, with an explicit
`--managed-full-bundle` recovery instruction. VM adapters continue to apply deltas to their
canonical base app. Lucas requires the full-bundle recovery path; its alias was already 530
before the fleet rollout.

### Fleet rollout reliability (2026-09-07)

Orphan cleanup must not terminate a promotion candidate. Supervisors advertise
`protectsInFlightPromotionFromReaping`, suspend orphan sweeps during promotion,
and recheck PID ownership after asynchronous cleanup operations. The managed
adapter requires this capability before promoting, upgrading older controllers
through the existing durable handoff. A controller upgrade can interrupt the
stable listener; ordinary same-controller generation swaps preserve it.

Promotion consumes its staged path. An SSH error must use exact-generation status
recovery, never repeat the POST through Tart. Optional-status guest shell probes
still fall back to Tart on SSH transport failure (exit 255), while preserving
ordinary guest-command exit codes.

Managed guest seeding disables `runInVirtualMachine` and clears inherited
`vmExecutionConfig`. That setting enables outbound host-to-VM proxying; enabling
it inside the guest caused tool requests to hit an obsolete nested-VM port.

Both full bundles and runtime deltas must carry `sqlite-storage-worker.cjs` and
`sqlite-task-list-index.cjs` together. Full bundles unpack both beside each other;
the delta rebuild path checks and copies both. Full-bundle admission starts the
actual worker under bundled Node and verifies a database health response before
upload. The corrected delta was also checked through the same real worker path.
Native capture helper bytes matched their signed bundle manifests.

Host runtime installs reject incomplete runtime-only app skeletons before stopping
the existing app. A missing executable requires a signed full bundle. A guest
without a Developer ID signing identity likewise uses an already-signed full
bundle with `--no-sign`, preserving its verified signature. Slow transfers can
use the existing `AGLIT_MANAGED_HOST_TRANSFER_TIMEOUT_SECONDS=1800` setting; the
300-second default expired while these hosts were still receiving data.

```mermaid
sequenceDiagram
    participant Deploy as Managed deploy adapter
    participant Supervisor as Stable supervisor
    participant Reaper as Orphan cleanup
    participant Candidate as Replacement runtime
    Deploy->>Supervisor: Read promotion capabilities
    opt Cleanup guard capability missing
        Deploy->>Supervisor: Durable controller upgrade
    end
    Deploy->>Supervisor: Promote staged app (one POST)
    Supervisor->>Supervisor: Mark promotion in flight
    Reaper->>Supervisor: Check promotion and PID ownership
    Supervisor-->>Reaper: Defer orphan cleanup during promotion
    Supervisor->>Candidate: Launch immutable generation
    Candidate-->>Supervisor: Health, capture, and MCP readiness
    Supervisor->>Supervisor: Commit active generation or retain previous
    Supervisor-->>Deploy: Exact generation result
    opt Transport response lost
        Deploy->>Supervisor: Read exact generation status (no POST replay)
    end
```

Final fleet verification (2026-09-07): all eight stable device aliases returned
HTTP 200 with `status=ok`. Each Mac's active build was independently read through
its supervisor and generation health endpoint; all six report capture readiness
and the promotion cleanup guard. Both Windows running APIs reported the expected
build, and their installed SQLite worker dependencies were verified.

| Devices | Active build | Verification |
| --- | --- | --- |
| Agle, Lucas, Brian | `c52249000421` | Main/remote runtime, capture, supervisor guard, stable alias |
| Milly, Miki, Mike | `a676f96fa168` | Main/remote runtime, capture, supervisor guard, stable alias |
| Eglit, Iris | `dcf9a8e60c37` | Runtime build, installer/display gates, SQLite dependencies, stable alias |

Iris required a graceful VM shutdown to restore the expected Hyper-V display
configuration. Lucas required a full bundle to restore its missing executable.
Brian used an already-signed full bundle because its guest lacked a signing
identity, and its final exact promotion passed as
`deploy-20260907-070743-tahoe-base`. Both Lucas and Brian's previously failing
stable aliases recovered to HTTP 200. The final health snapshot is recorded at
`/tmp/aglit-all-devices-final-health.json` on the deployment machine.

Post-deploy production validation used the real Agle workspace Tasks route. It
rendered ten visible task tickets, and observed tool requests returned HTTP 200;
the slowest observed tool request was 1,936 ms. This is improved relative to the
reported 10–20 second requests, but does not establish near-zero latency.

Cold signed-bundle recovery waits for an active generation with healthy main and remote APIs, not just the supervisor listener. Brian demonstrated that the listener can bind before the recovery generation becomes active; checking the pointer immediately caused a false deployment failure.

### Recurring VM latency: inherited process priorities (2026-09-07)

Agle experienced event-loop pauses up to 15.2 seconds and screen captures taking 2–5 seconds (one 12.3 seconds) while its eight-core VM had load average near 101 and was swapping. Inspection found 105 app, terminal, development, and agent processes at inherited negative priority, many at nice -20. Managed macOS installation must default to normal nice 0: priority boosts propagate to child processes and cannot isolate interactive input from tool/build work. Deployment and lean-VM scripts use absolute macOS `renice VALUE`, never `renice -n VALUE` (an increment on macOS), and do not fall back to negative priorities. Repeated maintenance must not compound priorities.

Live affected current-user processes were normalized without restarting the serving generation or tunnel. Subsequent delay decreased, but Chrome independently exited/restarted during measurement, so the improvement is confounded and is not proof of ten-chat input latency. AGLE-28 remains active pending real multi-client verification.

Follow-up canary configuration rollout: persisted `Nice: 0` and `AGLIT_MANAGED_APP_NICE=0` in Agle’s existing managed LaunchAgent plist without bootout/bootstrap or app restart. The currently running supervisor, generation, publisher and dev server are verified at nice 0. Local health returned HTTP 200 in 17 ms; curl against the stable device alias returned HTTP 200 in 88 ms. The active generation remained `deploy-20260907-061639-dev-base` with one generation. launchd may retain its previously loaded job definition until the next managed bootstrap/login; the saved plist and corrected deploy adapter apply normal priority when it is reloaded. This configuration-only rollout is not proof that remaining multi-client latency is resolved.
