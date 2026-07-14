# Physical mobile device tools

`p1_iphone` and `p1_android` are the canonical first-party tools for physical-device mobile QA. Actions remain parameters on those two tool IDs; action-suffixed first-party tool IDs are not supported.

```text
agent/tool caller
       |
       v
generated YAML schema + first-party provider
       |
       +-- p1_iphone --> authenticated host iOS bridge --> USB iPhone / WDA
       |
       `-- p1_android -> argument-safe local ADB -------> USB/Wi-Fi Android
                              |
                              `-> one reusable, load-limited scrcpy proof window
```

## Android execution and proof

The Android provider validates a requested serial against the current `adb devices -l` result before performing a device action. If exactly one ready device exists, the serial may be omitted. Multiple ready devices require an explicit serial.

Desktop runtimes do not rely on an interactive shell `PATH`. Binary discovery checks `AGLIT_ANDROID_ADB_PATH` / `AGLIT_ANDROID_SCRCPY_PATH`, Android SDK environment roots, and the standard platform SDK/package-manager locations (including `~/Library/Android/sdk/platform-tools/adb` on macOS). This keeps the same tool contract working in packaged, supervised, and local-development app processes.

Screenshots use `adb exec-out screencap -p` and default to a session-scoped `sessions/<sessionId>/android/` proof artifact. `stream` opens at most one reusable scrcpy process per serial, capped by default at 15 FPS and 1024 pixels, with a hard ceiling of two concurrent Android streams per desktop runtime. The visible scrcpy window is the audit surface and can be inspected through `p1_desktop`. Repeated stream calls reuse the existing process instead of increasing host load.

Touch-and-hold uses one ADB swipe with identical start/end coordinates and a duration. Hardware buttons use `input keyevent`; durations of at least 0.5 seconds request Android's native long-press form. `source` returns the UIAutomator XML hierarchy rather than a synthesized element inventory.

The recovery ladder for callers is:

1. Retry against the same validated ADB serial.
2. Inspect/control the same visible scrcpy window with `p1_desktop` when direct UI input is insufficient.
3. Surface the structured ADB error alongside the latest session-scoped screenshot proof when one is available.

Android device authorization and secure lock-screen credentials remain device-controlled boundaries. The tool does not bypass either boundary.
