# Physical mobile device tools

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

`p1_iphone` and `p1_android` are the canonical first-party tools for physical-device mobile QA. Actions remain parameters on those two tool IDs; action-suffixed first-party tool IDs are not supported.

```text
agent/tool caller
       |
       v
generated YAML schema + first-party provider
       |
       +-- p1_iphone --> authenticated host iOS bridge --> persistent Appium MCP session
       |                                                    |
       |                                                    `-> installed WDA over usbmux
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

## iPhone execution and local development

The host bridge pins `appium-mcp@1.92.2` and keeps one Appium XCUITest session per physical iPhone. Screenshots, page source, taps, long presses, swipes, pinch gestures, orientation, and text entry all use that session. There is no per-action Python/WDA or HID typing fallback. If the Appium session becomes invalid, the bridge discards it, reconnects to the already-installed WebDriverAgent through a deterministic `iproxy` port, and retries once against the same device.

Hosts without full Xcode use the signed WebDriverAgent already installed on the phone. The bridge launches it once when Appium needs a session and then releases the bootstrap session before Appium attaches through `appium:webDriverAgentUrl`. This bootstrap is startup plumbing; it is not an alternate interactive automation backend.

Managed macOS deployment stages the host bridge from the installer's exported
`requiredRuntimeSources()` list. This includes the video adapter, native capture and launcher
sources, capture metadata, and shared bridge contract. The deploy adapter fingerprints every
JavaScript runtime dependency from that same list, so adding an installer dependency cannot
silently leave the host upload or freshness check behind.

When the host already has its bridge LaunchAgent and capture launcher, deployment uses the
installer's `--update-runtime-only` path. It preserves LaunchAgent settings, credentials, and
the signed native capture identity. An incompatible video adapter fails before runtime files
change and requires a full signed capture installation. Verify the physical iPhone through
`p1_iphone` after an update; file transfer or a healthy HTTP listener alone is insufficient proof.

For local web and mobile work, run:

```sh
pnpm run dev:web-mobile
```

That command starts the minimal local runtime required by remote web, the Public API worker, the web Vite server, and Metro. It keeps simulator startup disabled and, on a managed VM, performs the lean preflight without stopping Chrome or the packaged supervisor/tunnel.
