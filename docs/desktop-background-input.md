# Desktop background input and focus ownership

Desktop automation treats application activation as an explicit user-visible side effect. Read and input actions must not activate Aglit, Chrome, Terminal, or any other target application.

## Contract

- `view`, `click`, `type`, `key`, and `scroll` never request, restore, or fall back to foreground focus.
- App-window input requires an explicit `appId` and `windowId` and uses process-scoped background delivery.
- On macOS, a process-scoped click hit-tests the target application's Accessibility tree, assigns focus to the deepest focusable target without activating the application, and remembers that element for subsequent input.
- macOS text input first replaces the remembered element's selected text (or its UTF-16 value range) through Accessibility. Process-scoped CoreGraphics events remain the compatibility fallback when the target does not expose editable Accessibility attributes.
- If process-scoped delivery is unavailable or fails, the action returns a structured error. It must not retry through global foreground input.
- Focus-related aliases such as `focus`, `allowFocus`, and `skipFocus` are rejected before input side effects.
- Activation is allowed only through the dedicated desktop `focus` action after an explicit user request, or through the stream Focus button pressed by the user.
- Raw `appId: "desktop"` input remains an explicit screen-wide operation and is not an app-window fallback.

## Flow

```mermaid
flowchart TD
  A[Desktop action request] --> B{Explicit focus action?}
  B -- Yes --> C{User requested activation?}
  C -- Yes --> D[Activate requested window]
  C -- No --> E[Reject]
  B -- No --> F{View or app-window input?}
  F -- View --> G[Capture without activation]
  F -- Input --> H{Explicit app and window target?}
  H -- No --> E
  H -- Yes --> I[Resolve process and window target]
  I --> L[Bind the target control without app activation]
  L --> M[Deliver Accessibility or process-scoped input]
  M -- Success --> J[Return result and proof]
  M -- Failure --> K[Return error without foreground fallback]
```

Scheduled task templates and agent guidance must launch chats in the background (`focus: false`, `openWindowedChat: false`) so validation does not change the user's foreground application.
