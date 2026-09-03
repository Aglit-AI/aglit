# Browser recovery and audited reply finalization

## Browser extension recovery

Chrome profile identifiers are routing context, not proof that a safe automation target is active. When the extension connection is temporarily unavailable, recovery follows a deny-by-default policy:

1. Reinstall or rediscover the native host and reuse an already connected extension port when one exists.
2. Resolve a Chrome profile that is verified on disk to contain the Aglit extension.
3. If Chrome is already running, do not launch another process, tab, or window. The current extension-bearing window remains the only eligible target while the service waits for it to reconnect.
4. If no extension-bearing profile can be verified, fail closed.
5. Only when Chrome is not running and a verified profile exists may recovery launch that profile with background/no-focus flags.

Tab-scoped background reads preserve the same boundary. A `view` request binds its explicit `tabId` into the tracked extension session before capture, then captures that exact tab with focus disabled. It never activates another tab or falls back to an ambient active target; an unresolvable explicit tab fails closed.

```mermaid
sequenceDiagram
    participant Tool as Browser tool
    participant Bridge as Chrome extension service
    participant Host as Native host
    participant Chrome as Existing Chrome

    Tool->>Bridge: open or recover
    Bridge->>Host: rediscover connected port
    alt connected port exists
        Host-->>Bridge: authenticated extension port
        Bridge-->>Tool: reuse extension session
    else extension unavailable
        Bridge->>Bridge: verify extension-bearing profile
        alt Chrome already running or profile unknown
            Bridge-->>Tool: fail closed (no launch, no focus change)
        else Chrome stopped and profile verified
            Bridge->>Chrome: background launch verified profile
            Chrome-->>Bridge: extension reconnects
        end
    end
    Tool->>Bridge: background view(explicit tabId)
    Bridge->>Bridge: bind exact tab to session
    Bridge-->>Tool: capture exact tab without focus
```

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
