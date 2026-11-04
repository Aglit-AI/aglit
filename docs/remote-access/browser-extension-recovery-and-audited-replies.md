# Browser recovery and audited reply finalization

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

## Browser extension recovery

Chrome profile identifiers are routing context, not proof that a safe automation target is active. When the extension connection is temporarily unavailable, recovery follows a deny-by-default policy:

1. Reinstall or rediscover the native host and reuse an already connected extension port when one exists.
2. Publish the signed CRX and update manifest on the loopback update endpoint before changing Chrome policy.
3. Install the force-install policy as one privileged operation. A policy-install failure fails managed runtime startup instead of being silently ignored.
4. Let Chrome install and update the extension through its normal policy mechanism. Runtime recovery never starts Chrome with extension flags, drives `chrome://extensions`, injects extension-management code, or automates **Load unpacked**.
5. Treat the authenticated native-host handshake with the exact expected extension ID and version as the readiness gate.
6. Route every web task into a separately owned tab through the connected extension. A missing or stale extension remains an explicit not-ready state while policy/update convergence is retried.

Tab-scoped background reads preserve the same boundary. A `view` request binds its explicit `tabId` into the tracked extension session before capture, then captures that exact tab with focus disabled. It never activates another tab or falls back to an ambient active target; an unresolvable explicit tab fails closed.

```mermaid
sequenceDiagram
    participant Tool as Browser tool
    participant Bridge as Chrome extension service
    participant Host as Native host
    participant Policy as Chrome policy/update service
    participant Chrome as Existing Chrome

    Tool->>Bridge: open or recover
    Bridge->>Host: rediscover connected port
    alt connected port exists
        Host-->>Bridge: authenticated extension port
        Bridge-->>Tool: reuse extension session
    else extension unavailable or stale
        Bridge->>Policy: verify signed artifact and force-install policy
        Policy->>Chrome: normal install/update check
        Chrome-->>Host: exact extension reconnects
        Host-->>Bridge: authenticated expected ID + version
    end
    Bridge->>Chrome: open task-owned tab through extension
    Tool->>Bridge: background view(explicit tabId)
    Bridge->>Bridge: bind exact tab to session
    Bridge-->>Tool: capture exact tab without focus
```

### Managed extension installation on macOS

Managed installation is separate from ordinary browser reconnection. The supervisor
builds a stable-ID signed CRX, starts the loopback update server, and then atomically
installs Chrome's force-install policy. This ordering guarantees that an immediate
policy check can download the exact advertised version. Policy writes retry bounded
transient failures and fail startup when elevation is unavailable; there is no UI
or command-line fallback.

```mermaid
sequenceDiagram
    participant Runtime as Managed runtime
    participant Update as Loopback update server
    participant Policy as Chrome managed policy
    participant Chrome as Existing Chrome profile
    participant Native as Native extension connection
    Runtime->>Runtime: Build signed CRX + update manifest
    Runtime->>Update: Start serving exact artifact
    Runtime->>Policy: Atomically install force-install record
    Policy->>Chrome: Install or request exact update
    Runtime->>Native: Verify live expected ID and version
```

The live connection is the success gate. A packaged artifact, listening update
server, or written policy alone is insufficient; validation must confirm that the
expected extension identity and version reconnect through the native host.

## Audited reply finalization

A provider completion is user-visible only after a successful `p1_system respond_to_user` handoff. The completed tool event is the source of truth for the final message and its presentation metadata. The provider request handler copies the audited payload onto `session_finalized` so live clients render the same full reply immediately; persisted history remains the recovery source after refresh.

```mermaid
sequenceDiagram
    participant Agent as Provider thread
    participant System as p1_system
    participant Handler as Provider request handler
    participant UI as Chat timeline
    participant History as Persisted history

    Agent->>System: respond_to_user(finalMessage, attachments, suggestions)
    System-->>Handler: successful tool_complete
    Handler->>UI: session_finalized with audited reply payload
    Handler->>History: completed tool execution persists
    UI->>UI: append full assistant message
    History-->>UI: hydrate identical final message after refresh
```

Provider prose or thinking text alone never finalizes the session, and failed or pending handoffs never become visible final replies. In the timeline, a completed reply renders as a response-only assistant card: it keeps the full multiline text, suppresses reasoning styling and unrelated tool previews, and isolates embedded proof/media controls so clicking them cannot open the reasoning-history dialog.
When hydrated history contains stale `thought` classification alongside an audited `respond_to_user` marker, the audited marker wins so the reply remains fully visible and is never line-clamped as reasoning.
