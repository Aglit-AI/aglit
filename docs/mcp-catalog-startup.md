# MCP catalog startup

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

The standalone MCP bridge connects to the authenticated localhost HTTP runtime endpoint supplied
by its launcher, normally the stable supervisor. Agent and session IDs remain routing context;
catalog/settings reads and tool execution continue through the SDK's authenticated transport.

## Startup ownership

Runtime constants must use the `@aglit-ai/types/tool-types` subpath. The root types package is
a CommonJS barrel: importing only `ALWAYS_ENABLED_TOOL_IDS` from it still evaluates generated
schemas, documentation examples, and all locale translations. Type-only imports may continue
using the root package. The narrow subpath reuses the canonical constant without copying tool
IDs or changing the available catalog.

```mermaid
sequenceDiagram
    participant Provider
    participant MCP as MCP bridge
    participant Runtime as Authenticated local runtime
    Provider->>MCP: Launch with effective agent config file and session
    MCP->>Runtime: Prefetch deduplicated configured tool metadata
    MCP-->>Provider: Initialize stdio
    Provider->>MCP: tools/list
    par Resolve catalog
        MCP->>MCP: Reuse prefetched metadata
    and Resolve descriptor approval mode
        MCP->>Runtime: Read settings
    end
    MCP-->>Provider: Scoped tool descriptors
    Provider->>MCP: Close stdin
    MCP->>MCP: Close owned stdio and SDK connections; exit
```

The orchestrator supplies `AGLIT_AGENT_CONFIG_FILE` from its effective session configuration.
External MCP clients without that file share one in-flight configuration request between startup
and `tools/list`. The bridge initializes without waiting for the display name. It must not race
the configuration request against a naming timer and then launch another request while the first
is still running. Failed configuration resolution rejects the catalog request.

Settings resolution overlaps catalog resolution, using the existing approval policy. Runtime
generation changes still invalidate prefetched schemas. Catalog discovery remains scoped and
must not be replaced with a global or unauthenticated cached catalog.

An individual bridge's EOF/SIGINT closes its own connections. It does not call global cleanup.
The current system cleanup handler prunes stale global session directories, with defaults of
14 days and 200 entries; this maintenance does not belong to each provider turn. This finding
does not establish that cleanup caused active browser disconnections.

## Timing and validation

`Process age before main` includes Node and bundle loading, which the original `total startup`
timer omitted. The connected log now reports both main startup duration and process age.
Correlate those values with parent spawn/initialize timing and `Total tools/list handler` rather
than interpreting a fast main function as a fast complete handshake.

On 2026-09-07, existing production logs showed an external `codex-cli-aglit` bridge launching a
second configuration request after the two-second naming timer while the first remained active.
The first request took 6,409 ms and the duplicate took 4,760 ms; catalog handling took 7,593 ms.
The observed missing-config starts belonged to that external client, not ordinary task turns.

The updated source-built bridge was exercised through the existing local development runtime
and session `6bbb7e7f-c3c4-4b62-bf1f-0792cd3af983` for `aglit-agle-agent`. With configuration
intentionally omitted, it issued exactly one configuration request, returned 27 tools, and
successfully executed a read-only `p1_task` list. That loaded run still took 14,869 ms for the
catalog (11,819 ms configuration request, 3,040 ms metadata fetch), so removing duplicate work
does not establish that all backend contention is resolved. A supplied-config run returned 27
tools in 340 ms, with 2,404 ms before main, and exited cleanly on EOF. Its subsequent tool read
failed and is not treated as a successful end-to-end result.

Using the exact orchestrator-generated temporary config file returned the same 27 tools in
51 ms (45 ms handler time), with 1,712 ms before main and zero configuration requests. The
subsequent tool read returned `Tool execution failed: fetch failed`; EOF still exited cleanly.
These measurements preceded narrowing the runtime constants import.

After narrowing that import, the source-built bundle fell from 5,987,947 to 1,979,231 bytes
(67% smaller), with the generated schema/docs/locale modules absent. The final real MCP run
returned 27 tools in 82 ms (74 ms handler), reported 1,480 ms before main and 2,112 ms for the
complete initialize exchange, and exited gracefully on EOF. The read-only task execution
still returned `fetch failed` in 63 ms. This is a verified catalog and bundle reduction,
not a claim that full task execution or sub-second initialization has been repaired. Runtime
transport recovery and a successful final tool read remain required for feature completion.

Machine-local timing artifacts are under
`~/.aglit-ai/maintenance/mcp-catalog-20260907/`. No new agent, provider, or development server was
started for these checks, and no deployment was performed by this change.

Follow-up after dev transport recovered (21:28:25 UTC): the final narrow-import bundle
completed initialization in 1,979 ms, returned 27 tools in 236 ms, and successfully executed
the real existing session's p1_task list in 365 ms. No fallback configuration request was
made. EOF exited gracefully and the owned process exited. This closes the tool-read
runtime gate; sustained concurrency and production rollout remain separate checks.
Evidence: maintenance/mcp-catalog-20260907/narrow-import/proof.json.

### Concurrent runtime checkpoint, 2026-09-08 UTC

The existing native task session `eec7e93c-64fd-43fb-bf8e-9709e3422d66` loaded
its packaged catalog at 06:30:31 UTC while other task providers were resident.
Main startup took 25 ms, supplied configuration resolution 0 ms, metadata prefetch
33 ms, and the tools/list handler 21 ms. Its first p1_system call completed in
47 ms (06:30:46.499–06:30:46.546 UTC). The gap before that call includes provider
work and is not catalog latency. This packaged generation lacks process-age logging,
so these logs cannot establish its full spawn-to-initialize duration.

A focused build of the current standalone source completed successfully into
`/private/tmp/aglit-mcp-eec7-build`; it did not replace the runtime bundle or restart
any service. Real MCP initialize, tools/list, and read-only p1_task list exchanges
used the existing development runtime on localhost port 55217, its SDK authentication,
and existing agent/session `aglit-agle-agent` / `6bbb7e7f-c3c4-4b62-bf1f-0792cd3af983`.
Two bridge clients then started concurrently while existing task providers remained
resident. No new provider session or task was created.

| Measurement | Current source, single | Concurrent A | Concurrent B |
| --- | ---: | ---: | ---: |
| Process age before main | 234 ms | 145 ms | 143 ms |
| Initialize round trip from spawn | 323 ms | 195 ms | 194 ms |
| Configuration resolution | 1 ms | 0 ms | 0 ms |
| Catalog round trip | 72 ms | 53 ms | 46 ms |
| Catalog handler | 58 ms | 47 ms | 41 ms |
| First task read | 237 ms | 81 ms | 83 ms |

All three current-source runs returned 27 tools, made zero fallback configuration
requests, completed the task read without an MCP error, and exited gracefully on EOF.
Timing artifacts are `/private/tmp/aglit-mcp-eec7-{current,concurrent-a,concurrent-b}/`
with `proof.json` and `timing.log`. Build size is not compared with prior runs because
current dependency/build inputs differ. These bounded results support keeping the
existing deduplication, overlapping settings read, and narrow import; they do not
justify another speculative optimization. This verifies concurrent native MCP
clients, not simultaneous full Codex task launches or a sustained saturation test.
Root subsequently audited three concurrent native provider processes (3951, 4566,
and 6364), all Astra Medium/Fast, during this measurement. The existing AGLE-2183
and AGLE-2176 tasks made real tool calls concurrently with this task. Together with
this task's packaged first-call log and the direct local MCP measurements above,
that satisfies the bounded concurrent-startup gate. It does not establish behavior
under sustained saturation or validate a new production rollout. No code owned by
AGLE-2176 or AGLE-2183 was changed by this task.


### Native Codex catalog checkpoint, 2026-09-08 19:24 UTC

AGLE-2194's existing session
`task-1290fb71-562f-408d-a3fe-7dffc06dc18f-7d191360-d500-49bc-84f3-d4154bde5182`
started a native Codex invocation at 19:23:52.390 UTC. Its MCP process (21247)
loaded at 19:24:09.439, connected stdio at 19:24:09.849, and returned 27 tools
at 19:24:10.765 (766 ms tools/list handler). Codex nevertheless finished the
turn without an Aglit tool call and exited at 19:24:16.572. This establishes
that the bridge returned its catalog during the invocation; it does not support
blaming a catalog handler timeout. The interval before script load is not
measured Node startup alone. Logs do not expose the native model request's
tool snapshot, so they cannot by themselves prove precisely when it was frozen.

That persisted config came from generation `deploy-20260908-120151-dev-base`
and did not mark the scoped MCP server required. The current adapter sets
`required = true` in both generated config variants, retaining the 60-second
startup timeout. Native turns must wait for the required server and surface a
startup failure instead of proceeding with only provider-native resource discovery.
An existing session's old config is not evidence that this current generator
setting has been applied; inspect the regenerated session config when validating.

The same real native session resumed thread
`01a08275-6b74-7713-a2fa-c2bee70ac751` at 19:26:47.383 and subsequently completed
`p1_system`, `p1_browser`, `p1_todo`, and `p1_chat` calls. This confirms recovery
of actual native Aglit-tool dispatch; it does not establish that the current
required-server setting caused the recovery, nor complete the task's browser
acceptance checks. Earlier resumes of its previous thread failed with a missing
custom-tool output; that history corruption is separate from catalog discovery.
Evidence is the session's `codex-cli.log` and userData `logs/mcp-stdio.log`.
No additional provider, task, or test process was started for this audit.

The Codex config reference documents a 1,000 ms shared initial catalog wait for
optional servers and startup/resume failure for an unavailable required server:
https://learn.chatgpt.com/docs/config-file/config-reference. This behavior is
consistent with the observed optional-server race. The orchestrator writes
config through `adapter.writeConfigToHost` before provider spawn for every
invocation, including native resumes; `CodexAdapter.writeConfigToHost` regenerates
both session config locations. Required-server behavior is therefore not
restricted to new native threads.

The adapter also now emits the `[model_providers.aglit]` table after root
settings and the other tables. Previously root reasoning, service tier, tool
settings, and developer instructions followed the provider table header and
were incorrectly scoped inside it by TOML. CLI overrides are unchanged.
The actual current generator was loaded directly and its output accepted by
`codex mcp list --json` using an isolated temporary CODEX_HOME; TOML parsing
confirmed root `model_reasoning_effort = "medium"`, `service_tier = "default"`,
root developer instructions, and the required scoped server. Native parsing
listed two records (disabled generic alias and scoped server), without starting
MCP or model work. No unit tests ran. Artifacts are under
`/private/tmp/aglit-codex-config-20260908/`. This parser gate validates config
structure, not deployment or a native turn running the new table placement.
