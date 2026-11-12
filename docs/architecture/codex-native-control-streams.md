# Open automation registry and historical Codex hooks

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

## Current execution path

Codex conversations use `p1_browser_use` and `p1_computer_use` through Aglit's
authenticated registry. File and terminal actions use the existing `p1_file` and
`p1_terminal` tools. The registry owns approvals, durable execution records and
original-result stream publication. Native shell, file-edit and computer tools
are disabled in the model conversation, including the direct-search exception,
so they cannot bypass this approval boundary. Retired `p1_browser` and
`p1_desktop` execution remains unavailable.

The active automation backends are the open-source Open Browser Use and Open
Computer Use services. The model provider remains independent of those drivers.
Only `p1_browser_use` and `p1_computer_use` are registered for these operations;
the old `p1_codex_*` names are retained only when reading historical records or
migrating saved capability configuration. There is no proprietary automation fallback.
Each native action rechecks the admitted employee/session context before execution.
Aglit projects trusted native results into its existing audit and stream pipeline.

`OpenAutomationProvider` owns the active registration and shutdown lifecycle.
The shared Aglit Browser Use extension implements task tab groups through
`browser.nameSession`; grouping does not identify the model provider. Legacy
`p1_codex_*` IDs remain rejected, with compatibility for saved configuration and
historical evidence. Codex-named observation adapters also read actual Codex
provider events; they do not select the current browser driver.

An installed extension, a force-install policy, and a successful browser action
are separate evidence; do not claim fresh unattended installation on every host
from one existing installed profile. Driver packaging and platform UI acceptance
must be verified independently of generated schemas.

## Why the approval-hook experiment was not merged

The native-tool experiment is preserved separately on
`codex/native-approval-hooks-20261020` at `13f24f4c4` and is not part of this path.
Pre/post observation hooks successfully projected native results, but observation
alone did not enforce Aglit's existing approval requirements before execution.
A blocking pre-hook prototype passed live terminal allow/reject/cancel checks,
but its first live check exposed an intelligent-policy bypass when native calls
had no risk score. The proposed blanket host-assigned score of 100 was explicitly
rejected by the user. Do not restore that score or silently approve missing scores.

Codex 0.159.2 exposes experimental Auto-review risk levels, authorization levels,
rationale and outcomes. These are not a numeric risk score. Auto-review applies
to eligible approval requests rather than every tool call; Computer Use app
approvals remain separate. Its completed-review notifications are not a verified
score-only preflight that waits for Aglit's UI decision. Reviewer latency and an
end-to-end integration with Aglit's approval policy were not measured or qualified.
See [Auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review) and
[native approval requests](https://learn.chatgpt.com/docs/app-server#approvals).

That historical wrapper preserved the established approval and stream integration
while the native approval design remained unqualified. It depended on pinned vendor
RPC, plugin, permission and result contracts. The open-source driver migration
replaces those automation dependencies rather than treating the old plugin as a fallback.

## Previous native conversation experiment

Codex conversations execute the vendor tools directly. The Codex MCP catalog omits
`p1_codex_browser` and `p1_codex_computer` and rejects explicit calls to them; there
is no wrapper fallback in those conversations. Existing registry IDs remain only
for non-Codex callers and saved configurations during their separate migration.

Agent tool IDs select model-visible registration independently of execution access.
Authenticated agents may invoke any currently registered active tool, including a
known tool omitted from their initial catalog. Unknown and retired tools remain
unavailable. The same workspace/session checks, resource profiles, action limits,
credential ownership and approvals still execute. MCP discovery does not expand
all tools into every model prompt, and Codex sessions omit the old `p1_codex_*` wrappers.

The trusted orchestrator admits native computer/browser access only for an
already auto-approved invocation with unrestricted configured tool contexts and
authoritative browser/desktop profiles. Native shell and file editing additionally
require unrestricted file and terminal access. A restricted agent receives no
broader permission through the migration. Runtime enrollment, guest identity,
session authorization and native sandbox admission remain in place.

```mermaid
sequenceDiagram
    participant C as Codex conversation
    participant T as Vendor native tool
    participant H as PreToolUse / PostToolUse
    participant A as Aglit audit and streams
    C->>H: Before native call (existing guard)
    C->>T: Native tool arguments
    T-->>C: Original result
    C->>H: PostToolUse with original result
    H->>A: Invocation-scoped observation
    A-->>A: Persist audit, original frame / terminal output
```

The runtime writes and trusts only its own generated hook commands. Each launch
has a separate bounded atomic receipt directory inside its scoped Codex home.
The provider drains only that directory, requires the actual native thread and
turn identity, and supplies the authenticated Aglit session context itself.
Hook payload IDs do not authorize another device, agent or session. Hooks never
invoke the control tool again, replay shell commands or recapture files.

`PostToolUse` is the common observation boundary for browser/computer results,
terminal output and file edits. Native browser/app metadata and original images
flow into the existing projection service, preserving app icons and favicon
metadata. Terminal output is saved as a session-scoped ANSI frame. This observes
completed commands; hooks alone do not provide a continuous PTY output transport.
Actual viewer rendering, connected browser inventory and native controls require
local product acceptance; source checks are not that acceptance.

Normal native conversations also materialize and install the existing reviewed
credential-free browser plugin for managed employees. Customer-local guests retain
their existing private session relay. The adapter does not copy a provider account
or modify the installed plugin. Known browser-origin and computer-app elicitation
requests are accepted only for the admitted native runtime and exact current
thread/turn metadata; unknown requests and additional login requirements fail closed.

The former standalone wrapper architecture and its historical measurements follow.
They describe those explicit registry callers, not the current Codex execution path.

## Historical standalone Codex browser and computer control

`p1_codex_browser` executes through `CodexBrowserService` and the preinstalled Codex
browser extension. `p1_codex_computer` executes through `CodexComputerService` and
native CUA. These are separate registry tools and services, without a model turn,
legacy browser ownership records, or legacy browser recovery/recapture dispatch.
The registry retains authentication, approval and audit. Unrestricted native code
requires authoritative browser/terminal profiles (and an unrestricted desktop
profile for the computer tool); unknown inputs and unsupported native requests fail
before side effects. Caller IDs and labels grant no access.

## Contract

Both tools expose `execute`, `capture`, `start_stream`, `stop_stream`, `focus`, and
`close`. Each persistent runtime has one native turn; each registry call has a
separate audit/proof invocation ID. Changing the native turn on every call clears
Codex handoff marks and can strand debugger state. Explicit close, idle close,
dev API shutdown and HMR send the documented native Stop hook with that actual
turn before terminating the child. Abrupt crashes and hard cancellation of arbitrary
input code are not equivalent to graceful cleanup.

`capture` and `start_stream` accept a bound native variable, not arbitrary repeated
code. Host-generated capture code returns a private nonce receipt containing the
native Tab ID, or the current native app window title. Arbitrary execute output
cannot supply that receipt. This resolves duplicate URLs without URL guessing.
Window titles bind only to an exact, unique enumerated OS window. Duplicate titles
or missing windows do not select the first/frontmost window.

Original image bytes enter the existing proof assets, live events, snapshots,
thumbnail history and session-resource paths. The snapshot repository retains
`captureTransport: native-screenshot-frames`, tab identity, URLs and stream type,
including terminal snapshots. The shared viewer uses original frames rather than
sending native tab IDs to an OS-window WebRTC endpoint. Existing desktop WebRTC
and controls remain available through their existing paths.

`start_stream` delivers non-overlapping captures on a bounded 500 ms target cadence,
for at most 120 seconds. Actual cadence depends on native capture duration. Stop
cancels publication and drains an in-flight screenshot without killing the debugger.
This is continuous image delivery, not encoded 30 fps video or verified remote viewer
input. Native-frame viewers do not dispatch legacy input using native IDs.

`focus` accepts the returned stream ID. Durable `native-control/targets.json` stores
routing receipts under the authenticated session; these are not ownership grants.
Current registry permissions are revalidated on every focus request. The viewer
calls the separate native tool directly, without `p1_browser switch_tab` or
`p1_desktop focus` dispatch.

Agle's installed Codex extension advertises neither management nor tab CDP. Exact
Chrome foreground focus therefore uses a small macOS platform adapter: it requires
Chrome already running, matches its string tab ID, focuses only that tab/window,
and verifies the selected ID. It does not depend on the Aglit Chrome extension,
launch/recovery, or legacy ownership records. Chrome Automation permission remains
necessary. Desktop focus currently reuses the exact-window OS primitive underneath
DesktopService, not the legacy registry tool. Windows/Linux/non-Chrome focus has not
been verified or implemented by the Chrome adapter.

Root guidance supplies task ID/title naming through the native naming API. Final
user-facing pages are marked deliverables; unfinished pages use handoff marks.
Marks must precede idle/explicit cleanup. No task-isolated video requirement is imposed.

## Agle local development evidence, October 11, 2026

Validation used the original Agle guest and an isolated API on ports 57317–57321,
plus an owned renderer on 57322. No production/canary promotion or physical-host
operation was performed. The isolated development device namespace differs from
the managed device ID by design; the managed identity guard was not bypassed.

Verified through the authenticated registry and stream API:

- Native browser and Finder discovery, original screenshots and Finder Escape/AX input.
- Exact browser foreground focus: Chrome reported the requested tab ID and `frontmost=true`.
- Exact Finder focus between original window 11837 and owned window 15284; the native
  AX guard verified the owned title before closing only the fixture.
- Native handoff survives intervening captures, Stop cleanup and fresh runtime rebind
  for tab 694861324. Native focus bindings survive API/module restart independently.
- Exact bounded capture with duplicate example.com URLs, cancellation followed by capture,
  non-overlapping browser/Finder frame delivery, expiry and ended events.
- Original browser and Finder content images match saved proof SHA-256 bytes exactly.
- Persisted snapshots retain native transport, browser tab ID and stream type.
- Concurrent browser/Finder capture publishes through a serialized session projection,
  avoiding shared target-receipt write races; both captures passed on Agle.
- Browser-only app denial, unknown-field rejection and missing/closed focus-target rejection.
- Focused source syntax, generated contracts/types compilation, and renderer module
  transformation with the native focus dispatch. These do not prove rendered product QA.

Five successful warm captures per tool, including SDK/registry delivery:

| Operation | Median | Range |
| --- | ---: | ---: |
| Browser proof | 75 ms | 71–118 ms |
| Finder proof with native AX window binding | 944 ms | 892–1,098 ms |

Observed browser focus was 598–1,464 ms; owned Finder focus was 920 ms. These are
small device samples, not a representative benchmark or capture-to-viewer latency.
A later matched local-dev comparison restored `p1_desktop` by replacing the isolated
launcher's retired helper-generation path with the currently installed signed helper.
Both tools ran through the same authenticated registry, session and Finder window
11837. Three alternating successful repetitions gave:

| Task | Legacy median | Codex median | Ratio |
| --- | ---: | ---: | ---: |
| Screenshot proof | 5,060 ms | 757 ms | Codex 6.7× faster |
| Escape then screenshot proof | 5,745 ms | 1,530 ms | Codex 3.8× faster |

Legacy view used `visionMode: skip` with normal enrichment. Native input included a
fresh AX read because legacy input invalidates the native observation; an initial
attempt without that refresh was rejected and excluded. Both proof images were
visually inspected and show the same Finder window. These are small warm task
samples, not encoded-video or capture-to-viewer measurements.

A separate alternating three-sample comparison of legacy `fast: true` gave:

| Task | Legacy fast median | Codex median | Ratio |
| --- | ---: | ---: | ---: |
| Fresh screenshot proof | 802 ms | 715 ms | Codex 1.12× faster |
| Escape then fresh screenshot proof | 1,696 ms | 5,632 ms | Codex 3.32× slower |

Legacy fast proof paths had advancing capture timestamps. The later native input
calls took 4,205–4,691 ms and proof calls 1,129–1,495 ms. Earlier native input-plus-proof
was much quicker; the slowdown is observed, not attributed to a proven root cause.
Do not present default-view ratios as a universal native speedup. Native state refresh
and input latency remain an observed performance limitation.

After explicit approval, the isolated dev runtime temporarily authenticated to the
existing installed Aglit extension host (pinned extension
`fkjcbdidifphmbaegopaofhomoflgbmi`, version `1.2.66.143`). Installed profiles and
native-host manifests were preserved. Both browser tools then passed on an owned
loopback HTML fixture, avoiding external network variability.

| Browser task | Legacy median | Codex median | Ratio |
| --- | ---: | ---: | ---: |
| Screenshot proof | 559 ms | 366 ms | Codex 1.53× faster |
| Counter button click then proof | 1,735 ms | 686 ms | Codex 2.53× faster |
| Batched fill, click, assertion and screenshot | 2,074 ms | 784 ms | Codex 2.65× faster |

Three alternating completed warm samples were measured through the same registry.
The individual click task used two calls per backend; the batch used one call each:
legacy `run_sequence` and native persistent REPL execution with documented locators,
read-only assertions and `getAXStateAndScreenshot`. Final screenshots were visually
inspected: both showed count 4 and `PR706 sample 3`. The initial legacy batch exceeded
the soft timeout and its deferred receipt stayed executing despite visible successful
outcomes; that receipt was excluded and was never replayed. A new sequence with a
new ID and new expected result supplied the third completed warm sample.

Desktop batching also passed on the same Finder window: legacy `run_sequence`
Escape plus view had median **5,951 ms**, versus **1,236 ms** for one native call
with state refresh, Escape and final AX/screenshot (**4.81× faster**), three warm
samples each. The desktop sequence schema does not expose the legacy view's fast
option, so this is the default enriched sequence, not the optimized fast path.

Native batching does not automatically preserve the existing sequence contract's
idempotent sequence IDs, named tabs or structured per-step audit/timings. Retain
those higher-level semantics in a thin adapter if existing callers require them;
free-form native execution is not drop-in sequence API parity.

One cold browser create exceeded the registry's 10-second soft timeout; its deferred
receipt remained pending although subsequent native capture succeeded. Warm failures
were excluded from timings.

## Complete legacy tool retirement

The requested sunset removes both legacy provider implementations, bootstrap registration,
exports and automatic legacy Chrome native-host installation. Authoritative schemas mark
`p1_browser` and `p1_desktop` retired and identify the native replacements. Generated active
catalogs, registry discovery and standalone MCP catalogs exclude them. Registry execution
rejects the old IDs before stream interception or provider side effects; there is no legacy
execution fallback. Existing agent tool IDs map to native replacements while retaining
security profiles and restriction contexts. Historical schemas/types remain for saved audit
records. Shared streaming, OS focus and remote-input services remain infrastructure.

Agle local dev verified that neither old ID is discoverable or executable and both native
replacements still capture original proof. This is source retirement, not a production release.
Custom tools that call the retired APIs require an explicit native rewrite; their old calls
now fail rather than execute. Native batching is the native `execute` contract, without a new
compatibility `run_sequence` API.

## Remaining native limitations

The following remain unverified or unresolved despite retiring the old registry tools:

- Authenticated canonical web/mobile viewer rendering, focus-button interaction and
  capture-to-viewer latency against the modified source. The canonical console navigation returned `net::ERR_CONNECTION_CLOSED` on Agle.
  The owned renderer module transformation and actual backend/device operations passed.
- Native-frame remote user input, packaged-runtime shutdown, crash recovery and the
  unresolved deferred-result completion path under slow cold startup.
- Upload/download, logs, scripting/recording, menus/bounds/displays and existing custom
  tool callers, restricted profiles and other supported platforms.
- Managed remote routing/readiness and any required WebRTC video migration. Native
  screenshot frames do not establish offer/answer, ICE or advancing remote video.

The managed readiness/controller repair belongs to the other active owners. Preserve
those services, signed bundles and retained work. The previously observed missing
`sqlite-storage-request-scope.cjs` controller sibling is a historical blocker, not proof
that all current readiness issues have the same cause.

## Caller abstraction and source migration

The SDK owns `native-control-adapter.ts`. `executeNativeControl` runs its generated native
requests through the authenticated HTTP registry; custom-tool packagers emit that same
adapter into their dependency-free local runtimes. Per-tool TypeScript re-exports keep one
authored implementation. Public native tool inputs remain execute/capture/stream/focus;
structured legacy-shaped actions are a client abstraction, not revived registry tools.

Source migration covers bundled custom-tool calls and shared runtime helpers, default and
enterprise agent/task guidance, new custom-tool scaffolds, OAuth/Google Workspace operational
callers, native capability detection and live-stream focus. Restriction contexts remain
authoritative. Stored task sequence nodes adapt retired browser/desktop IDs at their caller boundary,
using the existing node authorization and cancellation context; the registry still rejects
retired IDs. Persisted custom-tool files and agent records are not backfilled by this source
change, and production has not been deployed. The stored-node integration needs a product
execution check before rollout.

On Agle, both the adapter and compiled public SDK passed owned-fixture navigation, type,
click, read-only inspection, DOM-plan click/fill with actual changed-state assertions,
browser/Finder original proof saved into the session, and pre-dispatch unsupported-action
rejection. Contracts and SDK compile; one selected custom-tool package generates its local
native helper. The installed macOS CUA does not accept getApp({windowId}); app binding plus
a private capture match now verifies exact window requests before input.

Upload code reached native file selection but native permission was declined. The file
was an owned loopback fixture; no workaround or retry was attempted. Native downloads,
menus, rendered viewer focus and every provider-specific business action are not acceptance
tested. Encoded-video recording, legacy download progress IDs, arbitrary browser mutation
and restricted control profiles remain unsupported; do not report universal parity.

The actual generated custom-tool runtime also passed the owned browser/Finder fixture.
That check exposed endpoint guessing: the runtime ignored the published SDK httpBaseUrl
and called an installed API instead. It now selects one authoritative SDK endpoint, with
no guessed-port fallback or mutation replay after HTTP failure.
