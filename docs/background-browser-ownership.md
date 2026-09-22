# Background browser ownership and capture

Background browser actions operate only on an explicit Chrome extension tab owned by the current
agent session. A successful `open_tab` persists that exact Chrome tab id; subsequent `list_tabs`,
navigation, input, and `view` calls must keep using it without activating the tab or focusing its
window. `captureVisibleTab`, `switch_tab`, foreground activation, and implicit window bootstrap are
not recovery mechanisms.

```mermaid
sequenceDiagram
  participant Agent
  participant Browser as p1_browser wrapper
  participant Registry as Session ownership registry
  participant Extension as Chrome extension/CDP
  Agent->>Browser: open_tab(openInBackground=true)
  Browser->>Extension: create inactive tab
  Extension-->>Browser: retained Chrome tabId
  Browser->>Registry: persist agent + session + window + tabId
  Agent->>Browser: navigate/input/view(same tabId)
  Browser->>Registry: authorize exact ownership
  Browser->>Extension: capture exact tab with CDP
  alt navigation invalidated debugger attachment
    Browser->>Extension: reset debugger for same retained tabId
    Browser->>Extension: reacquire and capture same tabId once
  end
  Extension-->>Agent: scoped image without focus change
```

Cold operation is deterministic. If no extension-bearing Chrome window exists, `list_tabs`,
background `navigate`, and background `open_tab` return the same structured unavailable state:
`status: "unavailable"`, `code: "no_safe_background_window"`. The response must not recommend an
impossible background bootstrap. It also must not open, activate, or focus a browser window.

Focused coverage must prove repeated same-target `open_tab -> list_tabs -> navigate/input -> view`,
debugger reacquisition after navigation, exact-tab ownership across provider continuation, and an
unchanged active/frontmost application throughout. Product acceptance requires the same journey on
the loaded candidate extension and desktop API; unit tests alone are insufficient.
