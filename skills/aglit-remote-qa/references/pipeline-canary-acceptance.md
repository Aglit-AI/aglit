# Pipeline installed-app acceptance

This is the agent workflow for an admitted release, not source development. Read
AGENTS.md and the owning Pipeline's successful source/version/artifact receipts.
Use the same durable workflow task through processing, installation and test waits.
Do not create another chat, replace the candidate, replay an uncertain install,
reset permissions/accounts, or modify product code to manufacture a passing test.

Miki (`9ebc83c5d85d7b0e`, original `miki.tailnet.ts.net`) and Joe
(`ac89116073c26299`, original `joe.tailnet.ts.net`) are the only installer
canaries. Miki uses the submitted TestFlight Host, Joe the released Windows
installer and supported updater. Preserve their original hosts, VMs, accounts,
profiles and employee identities. Never install a development Host, start source
services, run a local source build, or move an employee to another computer.
Build machines Iris, Mike and Brian do not substitute for these canaries.

Mobile acceptance uses an existing authorized, registered physical iPhone/iPad
or Android phone. Resolve its actual bridge/UDID/serial and inspect a fresh screen
before interaction. Do not retag it as an installer canary. No simulator/emulator
is allowed anywhere. A responsive website or Mac TestFlight Host does not prove
iOS/Android native startup. Missing physical access is Blocked, never Pass.

## Candidate and device setup

1. Resolve the exact predecessor's selected artifact and version. Read the live
   TestFlight, supported updater or Store candidate details. Never choose the
   newest directory/file or an unrelated currently installed version.
2. Verify the original physical host and existing canary employee. Reuse the
   released application and native setup/update flow. Use existing sign-in and
   required Screen Recording/input permissions; grant only the scoped permissions
   Allen authorized. Preserve the access policy and employee identity. Do not
   create a replacement Personal employee to get around an unavailable canary.
3. Install/adopt only the exact released/uploaded candidate through its supported
   channel. TestFlight processing, certification and update availability can be
   pending. Keep the original task and continuation; do not report success while
   waiting. A candidate unavailable through its permitted channel stays Blocked.
4. Read the installed version/build and original source/artifact binding. For a
   Desktop run, this is the guest Desktop candidate inside the existing Host/VM;
   record the retained TestFlight/Store Host build separately. For Host/mobile,
   test the exact Host/native app build. Preserve all existing mini computers.

## Required visible journeys

Use harmless unique markers, an existing authorized account and disposable task
files. Collect original screenshot/recording/tool result links in this task.

| Case ID | Pass requires |
| --- | --- |
| version | Installed target version/build matches this run's selected predecessor artifact; record the source/artifact binding and actual host/device. |
| cold-launch | Quit/reopen only the tested app/profile through its supported UI. Signed-in product renders without a startup crash, error or indefinite loading. Reopen/foreground the physical mobile app again. |
| chat | Send a harmless message in a visible chat and observe a real streamed model response completing once. |
| follow-up | Send a follow-up in the same chat; verify a useful reply and persisted turns after reopening Recents. |
| tools | Run a harmless browser lookup, terminal command and disposable file read/write through the actual product; inspect their visible results and final bytes. |
| approvals | Exercise fresh allow and reject paths for harmless scoped actions; allowed execution occurs once, rejected execution has no side effect. Preserve original pending identities and approval boundaries. |
| clarification | Trigger and answer a real clarification in the visible chat; the same turn resumes and completes. |
| stream-input | Observe advancing live frames, then click/type harmless content on the intended target and inspect its visible effect. A thumbnail, pointer move or input acknowledgement alone fails. |
| reconnect | Reload/reopen/background/foreground as appropriate; reconnect the same employee/chat/stream, preserve authentication and verify another visible input and reply. |
| pipelines | Open the real Pipelines UI, inspect this run and an existing deploy result, expand command/workflow logs and confirm the displayed source/status. An empty/error shell or fabricated success is not a pass. |

Run the affected reproduction first when this candidate fixes a known regression,
including native startup crashes. Record additional findings and timings using the
full journey checklist. Do not invent performance budgets or repeat unaffected
heavy builds. Serialize interactive checks on each canary; independent builds may
continue on their assigned computers. Stop exact owned temporary servers and
bounded collectors afterward. Leave continuous iPhone syslog off.

## Result and promotion

Record Passed, Failed, Blocked or Not verified for every case. A reproducible
product failure is Failed; missing channel/device/auth/evidence is Blocked.
Preserve evidence, actual error and the original task. Do not submit/promote a
candidate when a required journey does not pass. Existing Store holds and release
ownership remain in force. Coordinate neither a replacement build nor another
chat unless explicitly instructed.

The Pipeline checks the following final JSON after the original agent/provider
has closed. Output this object alone, without code fences or a prose wrapper.
Use the admitted run's exact 40-character `sourceCommit`, its configured target
(`miki`, `joe`, `ios`, `android`), and actual candidate/installed versions. Include
all ten case IDs exactly once. Every passed case requires at least one original
inspected evidence reference. Never use placeholder links or report an older
installed app as the new candidate. Failed/blocked/not-verified cases may have
empty evidence only when access prevented collection. Explain their blocker in
an original task/log evidence link when available.

    {
      "kind": "aglit-canary-acceptance-v1",
      "sourceCommit": "<this run's source>",
      "target": "miki",
      "expectedVersion": "<selected predecessor version/build>",
      "installedVersion": "<observed installed version/build>",
      "cases": [
        {"id": "version", "status": "passed", "evidence": ["<original proof>"]}
      ]
    }

The example abbreviates the cases array; the real report must include every row.
Valid statuses are `passed`, `failed`, `blocked`, `not-verified`. Only matching
versions and ten passed, evidenced cases can pass the gate. Task completion,
compilation, health checks and publication receipts do not replace this outcome.
The existing release owner handles a failed/blocked result; do not repeatedly
relaunch tests or rebuild unchanged source to hide it.
