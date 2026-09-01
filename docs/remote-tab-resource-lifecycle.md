# Remote tab resource lifecycle

Remote web tabs use a visibility-owned lifecycle so inactive Aglit pages do not retain the full
chat application, media decoders, polling loops, or stream viewers.

```mermaid
flowchart LR
  Open[Remote route opens] --> Visible{Document visible?}
  Visible -- no --> Dormant[Dormant entry shell]
  Dormant -->|visibilitychange| Visible
  Visible -- yes --> App[Mount product application]
  App --> Stream{Primary stream selected?}
  Stream -- no --> Chat[Render chat without preview rail]
  Stream -- yes --> Primary[Render one primary stream surface]
  App -->|tab hidden| Dormant
```

The dormant entry shell preserves the browser route while unmounting the product application. It
must not fetch or decode secure media, bootstrap a remote device, poll chat or stream state, or
retain a WebRTC viewer. Returning to the tab mounts the application from the same concrete route;
the backend and bounded conversation cache restore current chat state.

Public chat pages expose one canonical primary stream. They do not render a collapsed thumbnail
rail for every historical browser, terminal, file, or desktop stream. Native mini-chat windows may
use a compact preview because that preview is their primary stream destination.

## Same-device validation

A viewer tab on the desktop being captured must remain in the background and be addressed by its
owned tab ID. Foregrounding it creates a recursive capture/decode loop: the publisher captures the
viewer, the viewer renders the new captured frame, and the next frame contains another nested
viewer. This can saturate Chrome's renderer and the desktop publisher even when application polling
and chat rendering are otherwise idle.

For a same-device check, allow one viewer, verify it without switching it foreground, then close the
owned tab. A foreground visual soak must run from another physical device or a display excluded
from the capture target.
