# Route continuity during reconnects

The address-bar device/workspace route owns navigation. A refreshed device selector list may temporarily omit a device during registration or transport recovery; its first entry must not replace the current explicit route. The bootstrap synchronization effect restores selector state from the matching explicit route. Explicit user device/workspace selection still uses `pushRoute` and triggers the existing scope authentication check.

For an authenticated shell, device-unavailable feedback is a sibling overlay. Adding or removing it must not change the shell's React tree position and remount the current page. The existing error, login and two-factor gates remain ahead of this render path. Route identity does not establish authorization; middleware and runtime authentication remain authoritative.

```mermaid
sequenceDiagram
  participant URL as Explicit route
  participant Bootstrap
  participant Selector
  participant Shell
  Selector->>Bootstrap: Refreshed list / selected device
  Bootstrap->>URL: Read current device and workspace
  URL-->>Bootstrap: Existing explicit scope
  Bootstrap->>Selector: Restore route-selected device
  Note over URL,Shell: No navigation from selector refresh
  Bootstrap->>Shell: Authenticated transport unavailable/recovered
  Note over Shell: Same component position; toggle sibling feedback
  Bootstrap->>Shell: Login / 2FA / authorization gate
  Note over Shell: Existing gate removes protected shell
```

## Validation checkpoint

Implementation is not yet verified against the reported periodic home redirect. The shared browser recovery task (`be1a1cfc-7831-468b-a9f5-39795b86bae0`) reports debugger-busy/native-messaging failures and owns the visual slot. No reproduction, recording or real-product completion claim is available yet.

Pending gate on the existing authenticated `https://console.aglit.app/` surface: record a concrete chat or Tasks route before, during and after transient device recovery and device-list refresh; verify URL, selected scope and active page remain unchanged. Exercise intentional device/workspace navigation and confirm unauthenticated/2FA states still gate the protected shell. Save an inspected recording and matching route-event evidence. Do not deploy from this checkpoint.
