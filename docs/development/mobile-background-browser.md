# Mobile browser execution lifetime

Browser visibility and permission to execute are separate. A website cannot
create an execution grant, approve a tool, or start background work.

## Android

User-started model work acquires the existing `MobileComputerExecutionModule`
foreground-service lease. Browser actions may continue while backgrounded only
when their in-process abort signal is bound to that live lease. Ordinary manual
navigation and restored tabs still require the foreground. Notification denial,
Stop, native expiry, cancellation and teardown revoke background execution.
Android 13 and newer request notification permission on the first explicit
computer task, before native admission. Denial retains foreground operation.
The local-only setup path does not depend on push-notification enrollment.

```mermaid
flowchart LR
  User[Foreground user starts work] --> Lease[Native execution lease]
  Lease --> Service[Foreground service and Stop notification]
  Lease --> JS[Headless task on existing React runtime]
  Lease --> Signal[Process-local browser signal capability]
  Signal --> RPC[Existing authorized browser MCP path]
  Stop[Completion, Stop or expiry] --> Revoke[Abort work and end exact Headless task]
```

React Native 0.81 pauses its JavaScript timer scheduler when the Activity pauses
unless a Headless JS task is active. The task registered by `backgroundExecution.ts`
holds the existing operation's lifetime promise; it does not start tools, create
another runtime, persist jobs or replay requests. Native cleanup finishes the
exact task ID, and JavaScript cleanup resolves its lifetime promise.
If React Native finishes the owned Headless task unexpectedly, native observation
revokes that lease too; the service must not keep claiming a timer-scheduling
grant after that task ends. Normal cleanup removes its mapping first, so ending
one lease cannot revoke another or emit a spurious interruption.

Fresh human approvals remain foreground-only. The native Vitre challenge can
settle in the background only for the exact action already admitted by the app's
existing approval policy and covered by the live lease. Sensitive fields remain
manual. A service does not guarantee indefinite browser scheduling or survival
under memory pressure, device battery restrictions, or OS service time limits.
The service does not acquire a CPU wake lock. Continuing while the user opens
another app and continuing with the screen off are separate acceptance cases.
Do not infer screen-off or Doze support from a foreground-service notification.
Likewise, a site can pause its own hidden-page media or connections even when
the app and JavaScript scheduler remain alive.

The Android RPC carries a process-local execution lease through a separate
native method, outside tool JSON. Native admission binds it to that exact tab
and call. Vitre carries the originating call through its coroutine context into
each challenge; both the app's risk/text check and the native live-call/lease
check must agree. Lease end cancels native calls synchronously, including when
background JavaScript has not yet handled the expiry event. Another task's
active service never authorizes an unrelated call.

## iOS investigation

iOS has a lease-bound implementation for already user-started work. The JS
runtime reconciles versioned native grant state; only an active `continued`
grant permits background browser calls. The initial `limited` fallback is not
a continued-processing grant. Native RPC binds each call to its exact lease,
and inactive WebView scheduling is relaxed only for live work and restored
afterward. Fresh approvals still require the foreground.

`WKPreferences.inactiveSchedulingPolicy` does not override application
suspension. A continued-processing grant protects app execution, but does not
establish reliable WebKit rendering, page timers or third-party site behavior.
The bounded physical checks below establish ordinary DOM actions under a live
grant; page timers can still stall. Loss of protected data revokes execution
in the current controller. Screen-off and protected-data
loss are different observations: a phone without passcode protection can remain
data-accessible while its screen is locked. Do not claim locked-iPhone browser
support from a continued-processing admission or a power-button receipt.

Validate native grant expiry, app background, screen lock, navigation, snapshot,
approved input, renderer loss and cancellation separately. Preserve the existing
WebView across background/foreground and authentication/navigation transitions;
do not reload or remount it to recover execution.

The native browser's `browser_capabilities` response includes an `execution`
snapshot. `ios_continued_grant_api` reports whether the installed native module
has the state query and lease-bound RPC; current source JavaScript cannot add
those native methods. `can_continue_in_background_now` reports only the live
execution bound to that call, not a lasting grant or physical acceptance.
Foreground start and fresh human approval remain required, and the OS can
revoke work. A protected-data interruption now explicitly asks the user to
unlock, return and restart; it preserves saved work and does not replay input.

## Acceptance status

Android foreground Google Apps and actual agent MCP navigate/inspect/type/click
passed in the task-owned Android 16 emulator. Immediate Home during a separate
turn produced the safe interruption message, with no foreground service observed.
After notification admission and exact native lease/challenge binding were
updated, a warm-browser background task passed: Home at 02:13:02 UTC, followed by
Selenium submission of `AGLIT-ANDROID-BG-1813` before foreground return. The
concurrent activity dump showed Aglit `STOPPED` and the launcher resumed. The
notification's actual Stop action also cancelled a separate task, removed its
service, and produced the explicit stopped message. A pending human approval
was revoked across Home/return; tapping its stale Approve button did not execute
the action, and the UI reported it was not approved.

Opening a never-created native browser view after backgrounding did not pass:
Android deferred its layout and the existing ten-second readiness deadline
failed closed. Open the browser before starting background work. Screen-off,
Doze, independent concurrent leases, system expiry and renderer-loss acceptance
remain unverified. These were private Android 16 emulator checks, not a release
or physical Android-device acceptance.
iOS foreground MCP navigate/inspect/type/click
passed on physical QA Dev build 10; that does not establish background support.

## Bounded Android acceptance

Use the task-owned app/profile on an authorized physical Android phone, preserving
the existing employee and account. Do not launch or install mobile simulators or
emulators on employee devices or their physical hosts. Confirm notification permission and the
foreground-service notification before backgrounding. Keep one device-control
owner, capture only bounded task logs, and stop the owned diagnostic capture afterward.

Record the app revision, OS/WebView versions, foreground/background timestamps,
native admission/expiry reason, actual MCP action receipts and inspected result.
Receipts must establish that the action ran while the Activity was backgrounded;
a successful page after returning to the app alone does not prove that timing.

| Case | Action and expected observable result |
| --- | --- |
| Screen on, another app open | Foreground-start one agent task. Background Aglit before its next browser action. Within a 60-second observation window, it navigates, inspects, types a unique harmless value into the Selenium demo form and submits it. The result URL and page contain that value; action timestamps precede foreground return. |
| No new authority | Background during a pending human approval. The action is denied/interrupted; no click or input executes. Repeat an already admitted action under the live service lease and verify its one native challenge settles without a new dialog. |
| Stop | While a browser call is pending, use the existing Computer work notification's Stop action. Verify native expiry, model/tool cancellation, notification removal and no later page mutation. |
| Independent leases | Start two explicit tasks, cancel one through its own chat, and verify the other retains its exact service/Headless task and can complete. Notification Stop intentionally stops all Computer work. |
| No service grant | In the isolated QA profile, deny Computer work notifications. Foreground work remains usable; backgrounding interrupts it and cannot claim continuation. Restore the profile's prior permission afterward. |
| Foreground admission race | Start work and immediately background. A grant established before background may continue; an interrupted/ungranted admission must fail closed, with no stranded service or Headless task. |
| Screen off | Repeat one bounded harmless task with the screen off for at most two minutes. Record this separately from the screen-on pass. Do not change global Doze, battery optimization, or device sleep settings to manufacture a pass. |
| Expiry and teardown | Verify service/system interruption and renderer loss produce explicit failure, release exact tasks and never replay input after foreground return or relaunch. Restore saved tabs without replaying the stopped task. |

The Selenium demo is `https://www.selenium.dev/selenium/web/web-form.html`.
Use a marker such as `AGLIT-BG-<timestamp>`; do not enter credentials or submit
real-user data. Only the specific cases described above are recorded as passed.

References: [React Native timer scheduling](https://github.com/facebook/react-native/blob/v0.81.5/packages/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/core/JavaTimerManager.kt),
[Android service time limits](https://developer.android.com/develop/background-work/services/fgs/timeout),
[Android notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission),
[WebKit inactive scheduling](https://developer.apple.com/documentation/webkit/wkpreferences/inactiveschedulingpolicy-swift.property),
[WebKit background renderer discussion](https://bugs.webkit.org/show_bug.cgi?id=283794#c4).

## November 3 follow-up

The integrated implementation was inspected on Agle at `1fa08055a38`.
Android permission admission now coalesces only an in-flight notification dialog;
each later explicit task rechecks permission rather than retaining a settled
promise for the entire process. This does not bypass native admission.

This follow-up has no new physical foreground/background/locked execution pass.
Agle's ADB inventory was empty. The default managed iPhone registry was absent,
but the existing assigned-phone helper was subsequently found. Its read-only
source request failed with an Appium MCP tools/call timeout after 24,998 ms;
no phone input, app reload or remount was performed in this follow-up. Login and
persistent-WebView QA retain first device-input priority. Historical emulator
receipts above remain historical evidence only. Physical acceptance still
requires an inspected result whose action timestamps precede foreground return.


## November 4 physical iPhone acceptance

The installed QA-only Dev16 native app (iPhone15,2, iOS 26.5.2) was tested
with the current JavaScript through the existing private Metro adapter.
This is not acceptance of the older embedded Dev16 JavaScript or a TestFlight
publication. Evidence is in
~/.aglit-ai/pipelines/mobile-background-product-20261103/ on Agle.

The reproducible foreground continuation failure was "list_turns is not supported
yet": the embedded store cannot serve default paginated history on resume.
New mobile threads explicitly select supported legacy rollout history.
The native model environment uses workspace-write permission, matching local
file editing; native shell tools remain disabled and custom-tool risk/approval
checks remain authoritative. A new chat and follow-up passed. Existing threads
created with unsupported paginated history have not been migrated.

| Actual condition | Inspected outcome |
| --- | --- |
| Foreground | Wrote and executed a Bash summation script; output QA-CODE-OK:55. A six-second browser Promise also returned. |
| Calculator foreground from 09:37:39 UTC | Browser inspection and ordinary input succeeded; terminal output QA-SYNC-CODE:55 at 09:38:06; final DOM result at 09:38:11.980 contained QA-SYNC-DONE and QA-SYNC-OTHER. These preceded foreground return. |
| Lock screen captured about 09:53:26 UTC; unlocked 09:55:29.726 | Field became QA-LOCK2; script output QA-LOCK2-CODE:55 at 09:53:37; final DOM result at 09:53:42.612 contained QA-LOCK2-DONE and that input value. The saved chat retained both results. |
| Page Promise with another app open | A six-second page timer timed out at the ten-second evaluator boundary. Do not replay it automatically: its marker appeared later. Ordinary synchronous DOM calls are a separate pass. |
| Foreground viewer return | The development WebView returned to new chat; reopening the saved QA chat recovered results. Continuous viewer/selection retention has not passed. |

The first locked-state query reported false during transition, so the visible
in-flight lock-screen screenshot is part of the proof. A later native WDA query
reported true before unlock. The first nominal lock attempt opened Siri and is
excluded. A short 50-ms power press and bottom-edge upward swipe established
real lock/unlock; the configured half-second named button is not reliable proof.
CoreDevice universal-HID touch requires iOS 27 on this device; existing Appium
touch worked.

These checks do not establish indefinite execution, background navigation to new
sites, protected-data-unavailable execution, OS-expiry recovery or third-party
login behavior. Fresh human approval requires foreground. Screen lock on this
QA profile is not proof of data-protected lock support. The terminal supplies
bounded Bash, not native binaries, Python or package installation. Work must
begin in foreground with the browser initialized and an actual continued grant.


## Standalone Dev17 physical acceptance

The canonical signed 1.0.0 (17) app passed on the same physical iPhone without
Metro (explicit AGLIT_DEV_AUTO_CONNECT_METRO=0). Its current-source snapshot is
2bc8a64cb00894fd9415f845ef922d6758e41b91. Brian reused the admitted Dev16 native
archive, built current JavaScript with one Metro worker, and signed both the
QA and internal TestFlight variants. The selected native fingerprint remains
2f67404a0fc3185d57c0d45829b325747cf5fbad09c706933e25db7ffec5f099;
this does not include the later native expiry-reason change.

Artifact bindings:

- QA IPA SHA-256: 1f81623e1c4ec72e4e2f9305e8136906ed7a8380e819c4c0e7fa08ae5189bc30.
- Internal Store IPA SHA-256: 4032ee4bb0f5b8362ff8d2953a8ddb6e923ac79e7cd2b0f67f95ec41f4e86f0a.
- Shared embedded Hermes SHA-256: ff00c1fcde39045c7b82edb6c060bf6e71c00bf5f0c0c8394e2fe2ca7cbcc738.

The earlier Dev17 projection from frozen Dev16 JavaScript was superseded before
upload: its outdated Free-account voice button exposed the source mismatch.
Only the canonical artifact above qualifies. All 128 transferred signed QA-app
files matched Brian, and strict deep code-sign verification passed on Agle.

| Condition on November 4 (UTC) | Actual result before return/unlock |
| --- | --- |
| Cold launch, saved-chat resume | QA17-READY; existing Bash script ran at 10:47:01 and the retained Selenium tab was inspected. |
| Calculator opened at 10:50:48, Aglit returned at 10:51:39 | Selenium page timeOrigin 10:50:52.793 proves new navigation; fresh inspection/input QA17-OTHER2; computed Bash sum QA17-OTHER2-CODE:55 at 10:51:07; synchronous DOM result QA17-OTHER2-DONE at 10:51:13.030. |
| Visible lock-screen screenshot at about 10:52:49, native locked=true at 10:53:11.882, wake/unlock began 10:53:50 | Selenium page timeOrigin 10:52:54.241; fresh input QA17-LOCK; computed Bash sum QA17-LOCK-CODE:55 at 10:53:11; synchronous DOM result QA17-LOCK-DONE at 10:53:15.690. |

The same native Dev PID2322 remained alive. Saved-chat accessibility readback
retained terminal and DOM outputs. The first multi-statement browser evaluation
was invalid because browser_evaluate accepts one expression; an explicit
synchronous IIFE passed. This is not a page-timer/Promise pass. Use a bounded
expression or IIFE, and never automatically replay a submitted unknown outcome.
The lock-screen task-failed notification visible in the screenshot predates the
successful final marker and is not treated as current task status.

Receipts: canonical17-delivery/acceptance.json, dev17-other2-proof.json,
dev17-other2-complete.json, dev17-lock-proof.json, dev17-lock-complete.json,
wda-lock-receipts.jsonl and the in-flight screenshots in the Agle evidence folder.
The original production app PID1282 was restored and its settled screenshot
verified before releasing phone input. No provider login, account change,
control-service restart or simulator was part of these checks. The owned QA tab
is retained as an inspection fixture; unrelated tabs remain preserved.

The grant, protected-data, approval, Bash and viewer-continuity limits above
still apply. New navigation to the Selenium demo is now a separate observed
pass; arbitrary sites, credentials and background page timers are not implied.


## November 4 recovery follow-up

Source integration `8036eb0f0d7` was exercised on the same physical QA phone
using Dev17's existing native binary and the current Metro/console development
sources. These checks qualify the shared source behavior, not a newly embedded
TestFlight build. Task evidence is under
`~/.aglit-ai/pipelines/mobile-background-product-20261103/followup-20261104/`
on Agle.

- With Calculator foreground from 16:00:50 to 16:02:04 UTC, Bash produced
  `QA17-LOCK-CODE:55` at 16:01:16. The same native process, console page and
  selected QA chat remained on return.
- The actual loaded route module recovered the existing local chat pointer.
  Explicit New chat cleared it, and explicit login navigation did not restore
  the previous chat. The pointer does not authorize native history access.
- A six-second browser Promise completed once while backgrounded in this run.
  A separate fifteen-second Promise exceeded the native ten-second evaluation
  deadline and completed only after foreground return. Its invocation counter
  remained one. The visible result now identifies the outcome as unknown and
  directs inspection before deciding whether to repeat; timeout is not proof
  that page effects were cancelled.
- A controlled app restart interrupted an actively running QA task. The original
  chat retained its saved messages and one ordinary assistant recovery notice,
  with status interrupted and no automatic replay. Explicitly asking only to
  read `/home/mobile/qa-recovery.txt` returned `QA-RECOVERY-SAVED` and completed.
  A second cold restart retained the same single notice ID and completed status.
- The phone reported `PasswordProtected:false`. No passcode or security setting
  was changed. Protected-data lock acceptance remains open; the native
  protected-data interruption boundary must remain enforced.

The older paginated-history repair initializes the existing scoped Codex state
database in native Rust. It preserves the original rollout and thread identity.
Source inspection alone does not qualify it: it still requires the rebuilt
native app and a continuation of the original affected chat. Dev17 does not
contain that native change.


## Standalone Dev18 qualification

Signed Dev18 `1.0.0 (18)` installed on the physical QA iPhone and launched with
`AGLIT_DEV_AUTO_CONNECT_METRO=0`. It embeds source `394244a668673fce6999aeaf5e13bb02f8aae50d`
and Hermes bytecode SHA256
`3c0caaad9131c62e4aa0dbc4467db563ce07c7d56bfb7760a97aa6af2118b8b2`.
Every reconstructed signed app file matched Brian's signed output, and strict
signature verification passed. The original QA chat retained its saved recovery
notice and read `QA-RECOVERY-SAVED` from the original file.

Calculator was confirmed foreground at 17:24:23.768 UTC. Bash printed
`QA18-BG-CODE:55` with timestamp 17:24:28, and the browser changed the Selenium
QA field once to `QA18-BG` at 17:24:34.217. Aglit returned to foreground at
17:25:50.217. Native PID2835 and the selected chat remained unchanged. A bounded
native collector exited normally but returned no matching receipts; this pass
uses inspected terminal and DOM timestamps rather than claiming native logs
proved it.

For the separate screen-lock check, native locked-state reads were true at
17:28:37.873 and 17:29:53.786. The browser's single DOM mutation to
`QA18-LOCK` was timestamped 17:28:41.540, inside that interval. Bash completed
at 17:28:34, after the power press but before the first affirmative lock query;
that terminal result is excluded from the strict locked-state timing claim.

The first standalone console import spent time on its existing Suspense loading
screen before opening successfully. This development-surface cold-load delay
is not recorded as a permanent startup failure or a production startup pass.

Dev18 reuses the original admitted Dev16 native binary and does **not** include
the Rust paginated-history repair. Guarded original-compiler reuse stopped
before compilation because the recorded original cohort's `rust-target`
directory is absent. Retained component folders contain final archives, not
the missing compiler objects. No native guard was relaxed and no replacement
compiler cache lane was created. The existing archive, symbols, source and IPAs
remain preserved. Passcode-protected data loss and the original affected
paginated-history continuation remain unqualified.
