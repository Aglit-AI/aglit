# Desktop background input and focus ownership

Desktop automation treats application activation as an explicit user-visible side effect. Read and input actions must not activate Aglit, Chrome, Terminal, or any other target application.

## Contract

- `view`, `click`, `type`, `key`, and `scroll` never request, restore, or fall back to foreground focus.
- Every action that observes or changes a concrete app window requires an explicit numeric `windowId`. This includes window `view`, `screenshot`, accessibility/menu reads, focus/close/bounds changes, and all pointer/keyboard input. Whole-display `view` accepts an explicit `display` identifier or `appId: "desktop"`. Explicit screen clicks and keys with `appId: "desktop"` are the system-dialog input exception. `appId` may be derived only by resolving the exact window ID.
- Missing, blank, nonnumeric, or unknown window IDs fail before the action can use the frontmost window. There is no frontmost-window fallback.
- On macOS, visible SecurityAgent dialogs remain discoverable by their exact window ID even when macOS places them above the ordinary application-window layer. This permits a scoped capture and dismissal of a blocking keychain prompt without an unscoped desktop click; other nonstandard window layers remain excluded.
- Discovery alone does not establish input readiness. Modal Accessibility windows can be absent from `AXWindows`; the native input helper also searches the app's focused/main window and bounded child tree, requiring the exact PID and window number before acting. No global-input fallback is introduced.
- Secure-field replacement acknowledges the observed mask length and caret, rather than comparing the mask with plaintext. This proves insertion only; successful credential consumption or login is still required before claiming authentication recovered.
- On macOS, a process-scoped click hit-tests the target application's Accessibility tree, assigns focus to the deepest focusable target without activating the application, and remembers that element for subsequent input.
- macOS text input first replaces the remembered element's selected text (or its UTF-16 value range) through Accessibility. Process-scoped CoreGraphics events remain the compatibility fallback when the target does not expose editable Accessibility attributes.
- Browser omnibox replacement is the one explicit activation exception: `focus_address_bar=true` requires `replace_existing=true`, activates and re-verifies the exact browser PID/window, resolves the top-chrome Accessibility text field, selects its complete UTF-16 range, replaces and verifies the value, and optionally submits in one operation. Ambiguous targets fail closed without Command-L or global-input fallback.
- If process-scoped delivery is unavailable or fails, the action returns a structured error. It must not retry through global foreground input.
- Focus-related aliases such as `focus`, `allowFocus`, and `skipFocus` are rejected before input side effects.
- Activation is allowed only through the dedicated desktop `focus` action after an explicit user request, or through the stream Focus button pressed by the user.
- Untargeted desktop operations are limited to discovery, opening an application, display-level recording, capture-helper management, cursor-position inspection, and explicit desktop screen/key input.

## Browser tab ownership

- `open_tab` is the creation boundary and returns the stable numeric `tabId`; `list_tabs` is the discovery boundary.
- Navigation, tab switching/closing, clicks, typing, scrolling, DOM/JavaScript access, views/logs/assets, and tab-backed file operations require that exact `tabId` in the OpenAPI schema and again at the provider execution boundary.
- A malformed tab ID is rejected. It is never deleted, repaired, or replaced with the active tab, even when an agent/session browser context exists.
- Browser tabs open in the background by default. Callers retain the returned `tabId` and pass it on every later action; concurrent tasks never share an implicitly active target.
- Electron automation uses an explicit `windowId` only for the Electron target path. That exception does not permit Chrome/Safari browser actions to omit `tabId`.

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

## Native dialog recovery

A native permission overlay can belong to a system process absent from the foreground-app list. Capture the whole display and inspect the image before attempting recovery. Whole-display views return image resource links for both fresh captures and reused live frames, with display bounds for mapping screenshot pixels to screen points. Fresh captures request the display dimensions so the native helper does not letterbox a non-16:9 display into its 1280×720 default. Default whole-display views take a new capture so dismissal verification cannot reuse an earlier frame; `fast: true` explicitly permits live-frame reuse, filtered to the requested display.

Use explicit `appId: "desktop"` with `coordinateSystem: "screen"` for a visible system control; this existing global-input exception does not change app-targeted background-input policy. Desktop keys use `appId: "desktop"` to follow current OS keyboard focus. Permission grants retain their existing authorization requirements. Prefer an appropriate dismissal control or supported Escape when the task needs dismissal. Never quit a system app or reset TCC to clear an overlay.

After each action, capture and inspect the whole screen again. A delivered event is not proof of dismissal. Handle stacked prompts one at a time and resume browser input only once the blocking overlay is gone.

```mermaid
flowchart LR
  A[Native overlay blocks task] --> B[Capture and inspect whole display]
  B --> C[Choose authorized visible control]
  C --> D[Explicit desktop screen input]
  D --> E[Capture and inspect again]
  E --> F{Blocking overlay gone?}
  F -- No --> B
  F -- Yes --> G[Resume original task]
```
