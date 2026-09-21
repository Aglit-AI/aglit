# Browser recovery and audited reply finalization

## Browser extension recovery

Chrome profile identifiers are routing context, not proof that a safe automation target is active. When the extension connection is temporarily unavailable, recovery follows a deny-by-default policy:

1. Reinstall or rediscover the native host and reuse an already connected extension port when one exists.
2. Resolve the prepared Aglit extension bundle. If its manifest is unavailable, fail closed.
3. Launch at most one Chrome process with an Aglit-owned user-data directory. Personal Chrome profiles and processes are never restarted or modified.
4. Bind the Chrome DevTools endpoint to `127.0.0.1` on an ephemeral port and load the prepared extension at process start.
5. Treat the authenticated native-host handshake as the extension readiness gate; a process launch alone is not success.
6. Route every web task into a separately owned tab in that shared process. Recovery never creates a task-specific Chrome process or window and never falls back to Playwright.

Tab-scoped background reads preserve the same boundary. A `view` request binds its explicit `tabId` into the tracked extension session before capture, then captures that exact tab with focus disabled. It never activates another tab or falls back to an ambient active target; an unresolvable explicit tab fails closed.

```mermaid
sequenceDiagram
    participant Tool as Browser tool
    participant Bridge as Chrome extension service
    participant Host as Native host
    participant Chrome as Aglit-owned Chrome

    Tool->>Bridge: open or recover
    Bridge->>Host: rediscover connected port
    alt connected port exists
        Host-->>Bridge: authenticated extension port
        Bridge-->>Tool: reuse extension session
    else extension unavailable
        Bridge->>Bridge: verify prepared extension bundle
        alt bundle missing
            Bridge-->>Tool: fail closed
        else bundle ready
            Bridge->>Chrome: launch singleton owned profile + loopback CDP
            Chrome-->>Bridge: extension reconnects
        end
    end
    Bridge->>Chrome: open task-owned tab through extension
    Tool->>Bridge: background view(explicit tabId)
    Bridge->>Bridge: bind exact tab to session
    Bridge-->>Tool: capture exact tab without focus
```

### Prepared managed extension adoption on macOS

Managed adoption is a separate, explicit installation path from ordinary browser
reconnection. A missing extension cannot open its own update page. Adoption uses
the prepared bundle and an existing profile directory, with Chrome already running.
It opens one setup window in that profile, identifies the unique new window against
the pre-launch inventory, and retains its exact window and tab IDs. Ambiguous
ownership fails before navigation or input.

The setup tab uses Chrome's extension controls to install the prepared bundle when
its identity/version is absent or stale, then enables the extension and user-script
permission. Installation uses Chrome's native folder chooser and temporarily
focuses the owned setup window. Existing macOS automation permissions are required;
an unavailable permission is surfaced as a concrete failure. This path does not
restart Chrome, clear authentication, or modify another profile's permissions.

```mermaid
sequenceDiagram
    participant Runtime as Managed runtime
    participant Chrome as Existing Chrome profile
    participant Setup as Owned setup tab
    participant Native as Native extension connection
    Runtime->>Runtime: Check existing profile and prepared manifest
    Runtime->>Chrome: Open one setup window in selected profile
    Runtime->>Runtime: Identify unique new window and tab
    Runtime->>Setup: Inspect expected extension ID and version
    opt Missing or stale extension
        Setup->>Chrome: Load unpacked through native folder chooser
    end
    Runtime->>Setup: Enable extension and user scripts
    Runtime->>Setup: Open managed update page
    Runtime->>Native: Verify live expected ID and version
    Runtime->>Setup: Close exact owned tab if still on setup URL
```

The live connection is the success gate; opening the page or completing the folder
chooser alone is insufficient. Cleanup preserves a tab if somebody has navigated
it away from the setup URLs. Validation must additionally confirm the extension
remains connected after cleanup and the original Chrome processes survive.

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
