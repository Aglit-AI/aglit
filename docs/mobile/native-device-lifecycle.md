# Native device lifecycle

Ordinary app launch means bring the existing app forward. It must not silently kill the application, replace its automation session, clear data, reinstall it, or retarget Metro. Explicit dev-client URL/reload operations remain separate.

## iPhone

The installed `pymobiledevice3 developer core-device launch-application` defaults to `--kill-existing`. The bridge previously inherited that default during ordinary `p1_iphone launch`, so a Home/return test actually cold-started the app and discarded in-memory navigation. The physical-host CLI help confirmed this default on 2026-09-07.

Ordinary launch now passes `--no-kill-existing`. It also retains the reusable WDA runner and Appium session instead of destroying them before every foreground operation. Deliberate dev-client payload-URL launches retain their existing explicit reload path. Home uses the native Appium background operation. Input with an unknown outcome after a socket failure is not replayed automatically or used to destroy the control session. Explicit invalid-session rejection can recover once; read-only source and screenshot requests can recover in the same device. While a mobile action is active, screenshot requests report busy instead of wrapping an old cached frame as a successful new capture. Fifteen focused Appium tests cover these policies.

The local host bridge helper was updated and restarted to load this change; no phone application was restarted, reinstalled, or deployed by that update. AGLE-1962 owns the physical same-PID Home/return check, draft/route preservation, and remaining WebView/control acceptance. These remain open until fresh matching screenshots and dispatch evidence pass.

## Android

Normal launch previously invoked Monkey, Android's test-event runner. It now asks Package Manager for the requested package's launcher activity and invokes Activity Manager with MAIN/LAUNCHER and the exact resolved component. An unresolved or mismatched package fails before launch. No force-stop or replacement app instance is requested.

Ten focused Android tool tests pass. The actual local SDK `p1_android launch` call on the physical Pixel XL returned that the intent was delivered to the already-running top activity (`WaitTime: 8ms`), and `pidof ai.aglit.mobile` remained `1525` before and after. Dispatch: `a110f9fd-006b-43dc-b6f2-5a8bb0b88c86`.

Fresh inspected physical screenshot from dispatch `9314b68a-f796-4ed7-8beb-cf979d59fe04`:
`/session-assets/sessions/09dc662b-8ddb-4a2f-bb94-8f62e34e74f0/android/aglit-agle-agent-android-1788782312185-uezx33.png`.
The frame shows the real Aglit login screen and a Google Sign-In configure warning. It proves the displayed state after native activation, not successful authentication or full mobile stability. Authentication and end-to-end workflow validation remain open.
## WDA runner lifetime

The host readiness timeout applies only to startup. Do not pass it to
`pymobiledevice3 developer dvt xcuitest --timeout`: that flag ends the entire
XCTest execution, disconnecting an established Appium session. The managed host
configured 60 seconds, so an otherwise healthy control session could disappear
between QA steps. The bridge's existing idle and shutdown cleanup own the runner
lifetime. Validate physical control beyond the previous 60-second boundary.

On September 7 the local helper was reloaded with this correction. Runner PID
93570 survived beyond 87 seconds. Physical screenshots at 12:29:57 and 12:31:05 UTC
both succeeded through Appium session `42ea4a83-0c5b-41a3-b38c-cc23f6ad03dc`.
Dispatches: `79e7d424-a22d-457d-9839-7132298f152c` and
`9590c48c-b358-4ed6-8005-f313798e4dfc`. The first frame was inspected and shows the
existing authenticated task chat with a Metro-disconnection notice. Six focused
bridge routing tests pass, including the runner lifecycle regression. This
verifies capture beyond the old deadline; full Home/return and stream-control
acceptance remains with AGLE-1962.

AGLE-1962 subsequently exercised the actual warm lifecycle: baseline draft
`AGLE1962-WARM-1235` is visible in capture `eed637f9-1288-4eb8-ac94-f7fc16587a2c`;
Home is visibly confirmed by `646eac6a-ebb1-492f-a6c9-3661f9b8f36c`; normal launch
`ab245b94-3268-49af-ab4e-a573d7440a3f` returns the original app PID `52872`;
capture `1604df17-6d4b-41a1-9cdc-2555bcfea4af` shows the same chat and draft after
return. Root inspected all three frames. Stream-control acceptance is still open.

## Selector clicks

Native accessibility selectors now use Appium's native `elementClick` via
`appium_gesture` with an explicit element ID. The bridge no longer turns that
identity into a WDA rectangle center and a synthetic coordinate tap. Explicit
coordinate requests still use coordinates; WebView selectors retain their
existing context-aware element click. All 15 focused Appium tests pass.

Physical dispatch `291f4278-8b3b-4ac7-a2fa-e41ee6475f0c` confirmed the installed
helper used the native element-click path. The following capture still showed
the clipped stream/chat layout, so this is not proof of successful viewer
expansion. AGLE-1962 continues the actual layout/hit-testing and input checks.
