# Codex native control result bridge

## Separate registry tools (October 11 local development)

`p1_codex_browser` uses `CodexBrowserService` and the preinstalled Codex browser
extension. `p1_codex_computer` uses `CodexComputerService` for native app control.
Both expose `execute`, `start_stream`, `stop_stream`, and `close`. Browser and app
JavaScript states live in separate session-scoped app-server runtimes. No model
turn runs in either service, and no account credentials or global config are copied.
Only preinstalled plugin assets are linked into the isolated native homes.

The generated YAML schemas reject unknown inputs before execution. The existing
registry authenticates, approves, and audits calls. The provider re-reads the
authoritative agent tool permissions and profile restrictions before native calls
and every background capture. Native JavaScript requires an unrestricted terminal
profile too. Browser-only runtimes deny app access. Native access/input elicitation
is accepted only for the active native thread and registry operation, with known
connector/action metadata. Unknown requests and native filesystem/network grants
remain denied. IDs and task labels do not grant permission.

Original native images enter the existing proof asset, snapshot, event, thumbnail,
and session-resource paths; registry receipts replace duplicate native audit entries.
`start_stream` takes a bound tab/app variable and a duration of at most 120 seconds.
It captures original images on a non-overlapping 500 ms cadence and ends automatically;
stop and close cancel captures. This is continuous screenshot delivery, not WebRTC
video encoding. It does not require an OS capture-window mapping. Idle native
runtimes close after two minutes; explicit close is preferred.

Root-agent guidance prefers these tools and instructs task ticket/title labels through
the native `sessionName`/`nameSession` APIs. Task-isolated video is not a requirement
for this migration, per the user. Input and lifecycle stay with native Codex APIs.

The original Agle guest's isolated local registry passed browser/Finder discovery,
original captures, Finder Escape input plus fresh AX state, browser-only app denial,
unknown-field rejection, stream expiry, and explicit close. Eight-second native runs
persisted browser and app frames; the authenticated stream API returned 27 events
and ended snapshots. Native content images matched saved proof bytes exactly.
Warm browser proof was 180 ms end to end, with 89 ms native capture and 4 ms
projection; Finder proof was 1093 ms end to end, with 424 ms native capture. These
are device samples, not a representative benchmark. A same-target legacy comparison
could not run because `p1_desktop` was absent from the isolated API registry.

Later lifecycle/duplicate-URL checks found two blockers. MCP-only threads have no
resumable rollout. A host-generated stable native scope preserves ownership identity,
but rebinding previous tabs after app-server restart returns `Debugger unattached`.
Screenshot-only results also omit native tab IDs; multiple owned tabs with the same
URL correctly fail evidence binding and continuous capture rather than guessing.
The installed plugin's documented `Stop` hook now succeeds on explicit close
(82 ms in one sample), but does not repair debugger reattachment. Exact owned
fixtures 694861302–304 could not be closed through native ownership recovery;
694861305 closed normally. No legacy ownership checks were bypassed.
The final Finder continuous-frame first capture took 890 ms end to end, with
502 ms native capture and 6 ms projection. The isolated local resource links also
reported a device ID different from the managed registry ID; canonical remote
resource routing requires validation before rollout.

The installed native macOS API rejected `getApp({windowId:11837})`, requiring an
app name/path/bundle ID. The wrapper preserves supported native APIs rather than
inventing an alternative target. Frontend web/mobile playback, WebRTC/input routing,
other platforms and all existing custom-tool callers remain unverified. Browser
duplicate-URL evidence and restart recovery remain blocked. These local
checks do not authorize production rollout or removal of the old providers.

Codex native browser/CUA operations previously completed without publishing their original
images into Aglit's proof and stream pipeline. Recapturing them through `p1_browser` adds
another execution and capture/recovery cycle and can bind a frame to a different tab.

This migration consumes completed native `cua_repl.js` results in the Codex adapter.
`CodexBrowserExtensionService` interprets browser metadata; `CodexCuaService` interprets
app selectors. `CodexNativeControlService` serializes evidence processing by authenticated
agent/session and publishes through the existing live-stream controller and tool audit logger.
It is an in-process service, not a new public endpoint or a standalone Codex MCP server.
Native execution still requires Codex's supported runtime and existing permissions.

```mermaid
sequenceDiagram
    participant Native as Codex native browser/CUA
    participant Adapter as Codex adapter
    participant Bridge as Native control service
    participant Assets as Session proof assets
    participant Stream as Existing stream controller
    participant Audit as Existing tool audit logger
    Native->>Adapter: Completed result + target metadata + original image
    Adapter-->>Native: Continue without recapture
    Adapter->>Bridge: Queue result using trusted invocation context
    Bridge->>Assets: Atomically save original screenshot
    Bridge->>Stream: Persist snapshot, then broadcast frame
    Bridge->>Audit: Persist native completion, then emit tool_complete
    Adapter->>Bridge: Drain queue before session finalization
```

## Scope and identity

- Native browser/CUA is enabled by default for Codex invocations with auto-approval and
  unrestricted access to both `p1_browser` and `p1_desktop`. Explicit
  `AGLIT_ENABLE_CODEX_CUA=0` disables it. Missing tools, disabled tools, restricted tool
  contexts and per-action approval sessions retain the existing backend. Native permission
  grants remain necessary; enabling the plugin does not grant OS/browser permissions.
- The trusted orchestrator passes the same eligibility flag to preparation, generated
  config and execution. Preparation markers distinguish native and legacy modes so an
  existing session can materialize native assets when its configuration changes.
- Existing first-party tools remain available for integrations and recovery. Native
  control is not advertised as an equivalent replacement for restricted tool execution.
- Accept only completed `cua_repl.js` events with a supported native `codex/toolSurface`.
  Do not extract routing IDs from executable JS, titles, or accessibility trees.
- A provider turn identity namespaces native item IDs, which Codex reuses across invocations.
- Write proof only under the canonical authenticated invocation session. Publish the full
  `/session-assets/<agent>/<session>/...` reference; never reduce it to global session storage.
- Prefer the native screenshot's exact tab ID. Screenshot-only results can match one uniquely
  owned canonical URL. Duplicate URLs, missing targets, and invalid images produce evidence
  diagnostics instead of an active-tab fallback. Browser tabs cannot be adopted from another
  observed session. Explicit native open-tab inventory ends removed tab streams.
- PNG/JPEG proof is limited to 10 MiB and validated before persistence. A bounded serialized
  queue prevents frame reordering and image-heavy backlog growth. Closed/app-only invocations
  release their in-memory evidence state after draining.
- Native CUA reports app selectors without numeric OS window IDs. The runtime enumerates
  that exact app and binds capture only when there is one verified numeric window with
  positive bounds. Multiple windows remain **app snapshots** marked ended, so they cannot
  trigger a viewer that guesses an unrelated window. No frontmost-window fallback is used.
- Stream display names may use tickets resolved from the persisted task/session binding.
  Canonical agent guidance also instructs native browser sessions to call the documented
  `browser.nameSession("<ticketId> · <task title>")` API. Unticketed chats use the chat title.
  Labels do not grant ownership or authorization and are not rewritten by the adapter.

## Focus and evidence

The existing authenticated `p1_browser switch_tab` path can focus an exact tab owned by this
service. It bypasses `BaseBrowserTool` recapture for that native-owned target. The last-mile
foreground switch uses the existing Aglit Chrome native host, with recovery and Chrome launch
disabled. Failure returns an error; it does not substitute another tab. Legacy targets retain
the existing path. No additional MCP tool or HTTP route is exposed.

Original screenshots supply proof and thumbnail updates between native actions. The bridge
does **not** start a separate continuous video publisher or recapture a frame when a native
result contains no image. A uniquely bound CUA app window can use the existing Aglit viewer's
capture/WebRTC lifecycle. Browser tab IDs are not OS window IDs; native browser tabs need
tab-specific capture or separate owned windows before concurrent video can be isolated.
Native documentation/base64/executable JS are excluded
from the compact audit preview; the native item ID and code digest retain correlation with the
provider log. Native approvals remain separate from evidence observation.

## Agle experiment, October 11, 2026

Experiments ran on the original registered Agle macOS guest. The ChatGPT Chrome extension
was enabled through its normal settings UI. Other profiles and employee work were preserved.
These are individual observations, not medians or a production migration benchmark.

| Operation | Observed duration |
| --- | ---: |
| Native browser open/inspect example.com | 3,781 ms |
| Native browser screenshot | 156 ms |
| Native browser close owned tab | 14 ms |
| Native browser open/inspect aglit.ai | 6,270 ms |
| Native browser screenshot on aglit.ai | 196 ms |
| Native CUA select Finder | 5,910 ms |
| Native CUA state and screenshot | 625 ms |
| Replay five native completions into three proof assets on Agle | 18.4 ms total |
| Fresh native browser/CUA projection on Agle | 12.6 ms total |
| Exact-tab foreground focus through authenticated Chrome native host | 691 ms |
| Existing SDK/tool path to publish browser frame | 25,190 ms |
| Existing SDK/tool path to publish CUA frame | 4,383 ms |

The original Aglit baseline was 14,483 ms for tab open and 26,954 ms for browser view,
excluding extra SDK deferred waits. Native execution and asset projection are substantially
shorter in these samples, but the old frame-publication tool path remains expensive.
The new adapter publisher calls the stream controller directly instead of that tool path.
Its full viewer latency has not yet been measured in a running modified application.

Native tab `694861288` was focused, captured and inspected on the actual Chrome window.
Publication through the current authenticated `p1_livestream` API returned that exact stream
and a scoped thumbnail. The published JPEG and original native proof had identical SHA-256
`d83de73c53e48437ac79c3a499d4345db1e0dc5d7512d7f37883d86d887378ee`.
Original experiment data remain in the owning guest session
`root-agent/native-browser-experiment-20261011`; publication execution IDs were
`af11b88b-72ec-4fd9-b420-74255d377561` (browser) and
`a634235c-1b93-4ce9-91cf-df0ff44a1893` (CUA). This verified persisted proof/API output,
not mobile viewer continuity or a production rollout.

## Remaining acceptance gates

Before migrating a managed runtime, validate the integrated adapter/audit/direct-publisher
path in an isolated application; measure capture-to-viewer latency and cancellation ordering.
Verify web/mobile thumbnails and focus with concurrent chats, duplicate URLs, tab closure and
native permission errors. Native operations must retain the required approval and session
ownership boundaries before the feature can become the default.

Integrated viewer delivery, multi-window CUA binding, isolated browser-tab video, durable
native focus bindings across restarts and non-Chrome focus remain unfinished. The source
change has not been deployed, merged, or enabled for production/canary traffic.

## Continuous capture and concurrency experiment

A second bounded experiment ran on the same registered Agle guest. Two simultaneous native
Codex invocations created separate Chrome tabs (`694861291`, `694861290`), observed their
own pages and captured proof. Native clicking changed only page A. The two tabs shared Chrome
window `694861189`; ScreenCaptureKit's corresponding OS window was `15065`. A window stream
follows the active tab and cannot isolate these two concurrent browser sessions.

The existing signed ScreenCaptureKit helper reused a keep-alive stream and delivered 30
changing browser-window frames. Initial capture took 1,729 ms; subsequent frame requests
averaged 89.7 ms. This sampled capture at approximately five frames per second, not a 30 fps
viewer benchmark. Native CUA created an owned Finder window (`15196`, `NativeVideo706`) and
changed it to list view. Capture delivered 30 frames, including 11 distinct images as disposable
directory content changed; initial capture took 1,229 ms and warm requests averaged 73.0 ms.
Both captured surfaces were visually inspected. Owned helper processes exited cleanly.

The actual native `browser.nameSession` call produced `tabGroup: "PR-706 Native label check"`
in Chrome's native tab inventory. This verifies the naming mechanism with an experiment label,
not adoption of canonical task labels by a deployed runtime. The label-check tab was closed.

Replay of both real concurrent native logs through the updated core service produced five
scoped proof frames, with no binding diagnostics. Cross-session focus was denied. This replay
also exposed sanitized `toolSurface` URLs that omit paths/ports; binding now prefers the full
native `browser_use.url`. Enumeration of the original sole Finder window resolved a numeric
binding; adding the newly owned Finder window correctly rejected the ambiguous app selector.

End-to-end Aglit WebRTC validation was blocked: authenticated SDK requests returned HTTP 503
(`No healthy runtime generation is available`). Supervisor status reported no active generation,
remote health unavailable on its recovery candidate, and a publisher not ready. No unrelated
runtime, employee session or host was stopped or replaced. Continuous capture does not prove
offer/answer, ICE connection, advancing viewer video, remote input or mobile rendering.

## Legacy removal decision

Legacy removal is blocked. Native execution experiments and source replay are not integrated
application acceptance. Keep the existing browser/desktop providers and their callers until
every required row below passes on Agle through the actual application.

| Boundary | Current evidence | Required before removal |
| --- | --- | --- |
| Browser navigation, click, proof | Native guest runs passed | Integrated adapter, audit and viewer run |
| Task group labels | Native naming API passed | Persisted task ID/title applied by real chats |
| Concurrent browser video | Separate proofs passed; tabs share an OS window | Task isolation explicitly waived by the user |
| CUA video | Signed helper captured changing owned Finder window | Integrated WebRTC video, input and cancellation |
| CUA multiple windows | Installed macOS native API rejects window-ID app selection | Preserve supported Codex targeting; document native-version limits |
| Proof, thumbnails and focus | Replay, scoped assets and exact-tab focus passed | Web/mobile rendering, closure and restart recovery |
| Upload/download, history, logs, scripts and recording | Existing browser contract audited; native equivalence unverified | Supported replacements and actual caller checks |
| Menus, bounds, displays, cursor and recording | Existing desktop contract audited; native equivalence unverified | Supported replacements and actual caller checks |
| Custom Docs/Sheets and remote input | Still depend on legacy providers | Migrate callers while preserving their API and proof contracts |
| Approval and restricted sessions | Native eligibility excludes these sessions | Equivalent authorization before native side effects |
| Other providers/platforms | Native Codex runtime only | Retain compatible execution or explicitly narrow supported product scope |

Guest diagnosis on October 11 found that the supervisor controller bundle
`controllers/7ded869ef8fb22e5d8d9d7fef21488138e14907bef18f23850d373cbf9103423`
contains the storage worker but lacks its required `sqlite-storage-request-scope.cjs`
sibling. The `deploy-20261011-131929-dev-base` application bundle contains that sibling.
Controller logs report the missing-module error on runtime-generation storage writes.
Remote health withholds readiness while candidate storage discovery is pending or failed.
This identifies a concrete recovery issue; it does not prove that repairing the controller
will resolve every readiness or viewer failure. Do not patch signed bundles, bypass readiness,
or discard retained employee work to obtain a passing migration result.
