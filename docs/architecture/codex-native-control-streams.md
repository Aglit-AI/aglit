# Codex native control result bridge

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
- Native CUA currently reports app selectors without numeric OS window IDs. Those results
  publish **app snapshots**, not window-control bindings. Existing WebRTC app input rejects
  their nonnumeric window IDs; no frontmost-window fallback is introduced.
- Stream display names may use tickets resolved from the persisted task/session binding.
  This does not rewrite native Chrome tab-group names or treat task IDs as authorization.

## Focus and evidence

The existing authenticated `p1_browser switch_tab` path can focus an exact tab owned by this
service. It bypasses `BaseBrowserTool` recapture for that native-owned target. The last-mile
foreground switch uses the existing Aglit Chrome native host, with recovery and Chrome launch
disabled. Failure returns an error; it does not substitute another tab. Legacy targets retain
the existing path. No additional MCP tool or HTTP route is exposed.

Original screenshots supply proof and thumbnail updates between native actions. The bridge
does **not** start continuous video capture, create a WebRTC publisher, or recapture a frame
when a native result contains no image. Native documentation/base64/executable JS are excluded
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

Continuous video, numeric CUA window bindings, durable native focus bindings across application
restarts, non-Chrome focus, and task-ticket Chrome group labels remain separate work. The
source change has not been deployed, merged, or enabled for production/canary traffic.
