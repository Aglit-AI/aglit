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

## Startup diagnostics

Compare process age before main, the full initialize exchange, and the `tools/list` handler. A fast handler does not establish a fast handshake or successful execution. In an existing Dev session, confirm discovery and make one scoped read-only tool call. If the bridge has no supplied config, check that startup and `tools/list` share one configuration request.

Native Codex regenerates its scoped MCP config before provider spawn, including on resume. The scoped server is required: if it is unavailable, startup fails rather than continuing without Aglit tools. Inspect the generated session config when diagnosing startup; a saved config or a successful catalog response alone does not prove dispatch works.
