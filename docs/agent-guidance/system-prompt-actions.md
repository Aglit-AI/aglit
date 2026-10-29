# System prompt actions

`p1_codex_computer` exposes `inspect_system_prompt` and
`respond_system_prompt` under its existing unrestricted browser, terminal and
desktop authorization. Browser-only execution cannot use these actions. Risk
metadata is not authorization. Neither action accepts credentials, coordinates,
window identifiers, scripts or an executable path.

Inspection reports `no_prompt`, an explicit unavailable reason, or `pending`
with a summary and an opaque UUID challenge. A challenge belongs to the
current agent/session, expires after 30 seconds, and is replaced by another
inspection from that session. Response accepts `challenge_id` and `response`
(`allow_once` or `deny`). The backend consumes the challenge before attempting
input. Failed native attempts cannot be replayed. Closing a session or disposing the
provider invalidates its challenges and cancels its native operation.

```mermaid
sequenceDiagram
    Agent->>Provider: inspect_system_prompt
    Provider->>Authorization: Validate current unrestricted profiles
    Provider->>Native OS: Observe trusted process and exact dialog
    Provider-->>Agent: Summary and expiring session challenge
    Agent->>Provider: respond_system_prompt(challenge_id, response)
    Provider->>Authorization: Recheck current permission
    Provider->>Provider: Consume challenge
    Provider->>Native OS: Revalidate original process/window/content, press once
    Native OS-->>Provider: Original window dismissed or explicit failure
    Provider-->>Agent: Result
```

Mac dispatch preserves the separately maintained `DesktopService` implementation
for Keychain and Passwords prompts, including its existing device-credential
handoff. The Windows service in this directory does not replace that handler.

The Windows implementation verifies the system `consent.exe` Microsoft
signature, original process creation time, interactive session and window. It
handles accessible English Yes/No UAC dialogs on the existing `Default` desktop
through UI Automation. Without native broker admission, secure desktop returns
`secure_desktop_unavailable`. Unavailable UI Automation access, credentials,
unknown layouts and ambiguous windows fail closed.

## Windows secure-desktop development admission

The native `windows-system-prompt` broker has an explicit administrator bootstrap.
It copies the exact compiled executable and its hash-bound plan into a new
SYSTEM/Administrators-only directory, registers a task with a six-minute hard
execution limit, and admits only the original backend PID, process birth, SID
and session for five minutes. IPC also requires an ephemeral HMAC capability,
fresh nonce and timestamp; identifying metadata alone grants no access. The
bootstrap never changes UAC policy or the existing desktop's permissions.

Only the fixed `inspect`/`respond` operations reach a short-lived SYSTEM worker
on that session's Winlogon desktop. The worker verifies Microsoft's signature
on system `consent.exe` and uses the same original-dialog validation as the
ordinary handler. It never targets LogonUI, editable credential fields or
caller-specified processes. Native workers run inside a kill-on-close job. Backend
exit, expiry or authenticated close ends the admission; the retained elevated
installer then removes the exact task and staging files it created.

`build-windows-system-prompt-broker.cjs` compiles the native source and prints its
public hash. `dev-windows-system-prompt.ts` is an interactive development entry:
bundle it with the task's compiler and run it with the compiled executable path
in a console that retains stdin. It requests the initial administrator approval,
then accepts JSON lines for the actual `inspect_system_prompt` and
`respond_system_prompt` actions. Its fixed `open_uac` command requests only the
Windows-signed `whoami.exe /?` help command; `close` tears down the admission.
The source entry's local operator admission is separate from production agent
enrollment. A normal provider has no broker authority until its native bootstrap
explicitly admits the current process. This development adapter does not install
a permanent production service or qualify production packaging.

For an already authorized Windows VM, invoke the development entry as
`node driver.cjs <compiled-PromptBroker.exe> --provisioned <private-control-directory>`.
It emits `provisioning_admission_pending` with the public plan pathname, plan
hash and backend PID; the HMAC key stays in the private plan. The existing
owner-bound elevated guest provisioning channel verifies the plan hash, original
backend PID/birth/SID/interactive session and exact executable hash, then invokes
`PromptBroker.exe --install <plan> <plan-sha256>` directly. This uses the channel's
existing privilege and opens no bootstrap UAC prompt. It neither grants privilege
to the limited backend nor makes an environment flag an authorization capability.

The explicit development control directory must have a protected owner/SYSTEM-only
DACL. The operator atomically publishes one closed interface request at a time as
`command.json` and waits for its receipt before another request. `open_uac` remains
the fixed `whoami.exe /?` request. `close` ends the original admission. Retain the
normal six-minute task limit, observe actual child completion and remove only the
exact completed operator tasks. No automatic response loop is provided.

The native executable must also meet the host's existing Application Control
signing policy. A UAC approval is not code-integrity admission. Windows launch
error `4551` (`ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION`) means the executable is
blocked; inspect the exact CodeIntegrity event and use the approved native
signing/admission path. Do not treat changing launch wrappers, output paths or
repeated UAC clicks as a way to resolve a signing-policy block. Unsigned native
compilation alone does not qualify execution on such a host.

Windows catalog signatures must be verified with the system Authenticode
implementation; an embedded-signature-only check rejects valid catalog-signed
copies of system `consent.exe`. Native prompt selection counts only verified
interactive Yes/No dialogs, while ignoring noninteractive consent backdrops and
still rejecting ambiguous interactive windows. Failures expose only closed
native stage/error metadata, without credentials or raw native error text.

Each native operation is bounded by a 12-second subprocess deadline and a
bounded accessibility tree. Native process/window identity stays in backend
memory. Only the summary and opaque challenge are exposed. Successful dismissal
does not establish that the requesting application completed its operation;
exercise the affected original action separately.

Platform acceptance requires an actual supported prompt, both response choices,
stale/replayed challenge rejection, and the original affected operation afterward.
Syntax checks and a `no_prompt` result do not qualify prompt interaction.

## Windows local guest verification

On October 29, 2026, the original enrolled Windows VM on the developer PC admitted
the helper through its existing elevated provisioning transport while a separate
limited process in interactive session 1 called `SystemPromptService`, the same
handler used by provider dispatch. A real secure-desktop `whoami.exe /?` UAC
prompt was inspected, `allow_once` returned `responded`, the prompt disappeared
and the requesting process exited successfully. Reusing its challenge returned
`invalid_challenge`. A second real prompt was inspected and `deny` returned
`responded`; that requester reported cancellation. A final inspection returned
`no_prompt`. Neither setup nor response required a human click. These checks were
repeated with the final shared `pending` status and `expires_at` receipt.

The native UI/broker source generation was
`e5ef1b082a3022f571a0ca1ff645cb428560fa9dced16c4f0b9972781fffc23e`.
The guest and physical host have independent Application Control state: a blocked
physical-host build does not establish the same block in its enrolled guest.
Always inspect the actual target without changing either machine's policy.

This establishes local native-handler behavior through the development adapter.
It does not establish activation through the running Desktop API, permanent
install-once service enrollment, versioned migration/update delivery, or packaged
product acceptance. Those remain separate integration gates; do not advertise
this finite development admission as a completed production installation.
