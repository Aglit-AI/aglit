# Windows input automation

Managed Windows runtimes disable RobotJS and inject full-desktop input from the interactive Aglit desktop process through User32 and `System.Windows.Forms.SendKeys`.

## Input paths

- Full-desktop clicks, pointer movement, scrolling, drags, typing, and key chords follow the Windows session's current OS focus.
- App- or window-isolated automation continues to resolve and verify an exact HWND before dispatch. It does not fall back to the full-desktop target.
- The full-desktop hot path uses one resident PowerShell process. It loads the User32 and SendKeys helpers once, accepts base64-encoded commands over stdin, and acknowledges every command by ID.
- Windows WebRTC desktop capture excludes the native OS cursor. The interactive viewer is the sole cursor owner and renders its locally predicted cursor immediately; carrying both the captured cursor and prediction produces a visibly separated double cursor whenever a Windows video frame is late. macOS retains its existing captured-cursor behavior.
- User32 click dispatch has no artificial pre-focus sleep and uses an 8 ms minimum button hold. Do not add human-scale sleeps to this path; responsiveness is determined by viewer-to-host transport and the resident bridge acknowledgement.
- A command timeout or bridge exit rejects all in-flight commands and tears down the bridge. The caller does not automatically replay an uncertain click or key action, because the first dispatch may already have reached Windows; the next explicit input starts a fresh bridge.

```mermaid
sequenceDiagram
  participant Viewer as WebRTC viewer
  participant Host as Desktop input dispatcher
  participant Bridge as Resident PowerShell bridge
  participant Win as Interactive Windows session

  Viewer->>Host: click / key / type
  Note over Viewer: Render predicted cursor immediately
  Host->>Bridge: command ID + base64 script
  Bridge->>Win: User32 / SendKeys input
  Win-->>Bridge: dispatch returns
  Bridge-->>Host: command acknowledgement
  Host-->>Viewer: persisted dispatch evidence

  alt bridge timeout or exit
    Bridge--xHost: command failure
    Note over Host: Do not replay uncertain input
    Note over Host,Bridge: Next explicit input starts a fresh bridge
  end
```

## Performance evidence

Windows runtime logs emit `[WindowsAutomation][InputPerf]` entries for both successful resident dispatch and bridge failure. Real validation must pair those durations and the persisted WebRTC dispatch record with visible focused-application results for click, double-click, ordinary typing, and a modifier chord such as copy.
