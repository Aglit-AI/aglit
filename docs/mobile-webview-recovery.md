# Mobile WebView recovery

The authenticated mobile shell mounts the shared web application as its primary WebView (`isRemoteSurface: false`). Bridge runtime exceptions and rejected promises are diagnostic events; they do not establish that the native renderer died.

## Recovery ownership

- Once the primary application reports `hasMainDebug` or `REMOTE_CHAT_READY`, ordinary JavaScript errors remain logged and leave the mounted chat and voice call intact.
- Before hydration, one automatic runtime/bootstrap reload is permitted per rendered target. All failure kinds share that budget, so alternating error messages cannot repeatedly recreate the WebView.
- Missing hydration becomes recoverable after 60 seconds, allowing slower mobile startup to settle. The bridge continues its existing bounded readiness polling. Recovery marks the view unavailable rather than falsely reporting a failed document as ready.
- Explicit user retry, authenticated session repair, and actual native renderer termination have separate owners. Those paths may recreate the WebView even after the generic runtime-error budget is exhausted. Automatic renderer recovery should stop if the replacement renderer also fails before hydration.
- Remote-surface readiness and failures must not consume the primary application's hydration state or runtime-recovery budget.

```mermaid
flowchart TD
  Event[Bridge runtime failure] --> Remote{Remote surface?}
  Remote -->|Yes| Log[Log diagnostic; preserve primary chat]
  Remote -->|No| Ready{Primary app hydrated?}
  Ready -->|Yes| Log
  Ready -->|No| Budget{Target already recovered?}
  Budget -->|Yes| Manual[Keep failure visible for explicit retry]
  Budget -->|No| Reload[Mark unavailable and reload once]
  Reload --> Hydrate[Wait for actual primary readiness]
  Native[Native renderer terminated] --> NativeRecovery[Separate bounded native recovery]
  Auth[Authenticated session repair] --> AuthRecovery[Existing authenticated recovery]
```

## Regression evidence

The prior helper produced 20 reloads for 20 alternating bootstrap/runtime error details and three reloads for three errors in an already hydrated chat. It also treated a three-second mobile hydration delay as a recovery trigger. Focused behavioral tests reproduce these failures and verify the new bounds, primary/remote isolation, scope changes, and preservation of the latest in-WebView route.

The recovery helper and its tests pass a narrow strict TypeScript check. The bridge change passes syntax transformation. These checks establish the source-level reload defect; actual iPhone event traces for the reported conversation were unavailable. They do not prove that this defect was the only source of that particular device's reloads or missing speech. Recreating a WebView necessarily destroys its browser microphone and playback session, so eliminating unnecessary reloads removes that interruption path.

Subresource HTTP failures (including thumbnails) do not mark the main document unavailable. Document navigation records its current URL so an HTTP error is handled only when it matches that document.
