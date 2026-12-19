# System prompt actions

`p1_computer_use` exposes `inspect_system_prompt` and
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

## Automatic Windows installation

Desktop packages the native helper with its source/artifact hash pair compiled
into the API. Guest enrollment or an original physical Computer Use installation
selects startup. Physical installations validate their private installation receipt,
original executable, OS-user custody and current hardware identity; they do not
adopt a guest identity or require VM hardware. Startup validates the helper identity,
checks the installed receipt and asks the installed helper for readiness. A
healthy installation is reused. A limited client may start the existing SYSTEM
task using its read/execute task grant; it cannot change that task or its image.

Initial managed-VM provisioning invokes the Desktop-owned installer through the
existing elevated guest transport before launching the limited Desktop process.
Both helper files must belong to the verified application roster. The installer
receives the executable hash from that frozen roster, and a read-only source
lease holds the image and its canonical directory chain through installation.
This uses provisioning's existing authority and requires no extra UAC click.
A physical installation or older enrolled guest without that installation requires
one initial administrator setup approval at Desktop startup. Setup does not change UAC or
Application Control policy, create certificates, or automate its own approval.

The installer validates the original private native owner (guest enrollment or
physical installation), hardware and account profile, then copies the exact admitted executable into an
Administrators/SYSTEM-owned ProgramData directory. A persistent boot task runs
the broker as SYSTEM. The enrolled account receives read/execute access to the
image and task, plus a private random HMAC capability in the versioned profile
receipt. SID and device identifiers alone grant no access. The limited native
relay verifies protected image bytes, private receipt custody and the
SYSTEM-owned pipe; the broker checks the kernel peer SID, original installed
relay image, interactive session, authenticated timestamp and replay nonce.

Only fixed health, inspect and respond requests are admitted. Each prompt action
runs in a bounded worker on the relay's actual interactive Winlogon desktop.
Before input, the worker rechecks the original relay's PID/birth/session and
the original consent dialog. Cancelling the backend operation kills its relay,
invalidating that worker's authority to respond. App exit leaves the installed
broker available for the next Desktop process.

When the admitted source/artifact pair changes, the installer compares the old
private receipt with the protected old configuration and task. Authenticated
administrative retirement waits behind any current action; a ready replacement
gets a new capability before the receipt is atomically replaced and the old
task is deleted. Failed staging restarts the previous task. A failed health check
on the same installed generation reports unavailable without repeatedly opening
setup approvals. Unknown receipt versions or mismatched enrollment fail closed.

For Windows Artifact Signing releases, the compiler signs the helper before
pinning its exact bytes. Signed generations are separated by publisher profile
and verified on reuse. The generated identity participates in both compiler
cache keys. Desktop checks the image and descriptor again after tree signing.
A mismatch must fail packaging. Never edit a device's receipt to make it match.

The Windows inspection result in chat displays the original UI Automation text
from a verified consent dialog or a bounded status. It does not replay a previous
desktop frame, capture the secure desktop as video or show credential fields.

`prepare-windows-system-prompt-identity.cjs` runs before API compilation;
`after-pack.js` copies the same helper and descriptor before resource sealing.
Both direct compiler entries prepare it, and Pipeline prepares it after interface
cache restoration but before hashing API/Electron inputs. Native source, compiler
recipe and installer transport participate in those inputs; cached interface
outputs cannot supply or remove the identity used to select compiled artifacts.
The installer logic and migrations belong to Desktop updates; Host only invokes
the sealed Desktop installer during initial guest provisioning. Existing
installations do not depend on reconnect rerunning guest tool bootstrap.

## Finite Windows development admission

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
enrollment. This finite adapter does not install a permanent service.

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

To exercise installed startup, use the same entry with
`node driver.cjs <packaged-PromptBroker.exe> --installed <private-control-directory>`.
An optional final absolute profile argument selects an original physical Computer
Use profile; run the entry using that installation's original Electron executable
in Node mode. The initializer checks that executable against its private receipt.
It calls the exact Desktop initializer and shared `SystemPromptService` rather
than issuing a finite backend admission. The operator process still has a bounded
development lifetime; `close` ends that process while preserving the installation.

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

Each native worker is bounded by a 12-second subprocess deadline and a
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

The initial finite-admission source generation was
`e5ef1b082a3022f571a0ca1ff645cb428560fa9dced16c4f0b9972781fffc23e`.
The guest and physical host have independent Application Control state: a blocked
physical-host build does not establish the same block in its enrolled guest.
Always inspect the actual target without changing either machine's policy.

Permanent installation was subsequently exercised on that same VM through the
existing elevated transport. Separate limited interactive processes called the
exact startup initializer, reused the installed broker without approval, and
completed real secure-desktop Allow and Deny requests. Allow's requester exited
0; Deny's requester reported cancellation. Challenge reuse was rejected and final
inspection reported `no_prompt`. Automatic source/hash migrations retired the old
task and installed its replacement without clicks. After stopping only the idle
task owned by this change, a fresh limited client restarted it and reached
readiness without another setup approval. The original VM and running Desktop
were preserved throughout.

The final native source generation is
`06032de3a06d45ab176839a5ceb1a89ad78775d0fdcb64c5c54d3f7ca62afbbc`,
with executable SHA-256
`612a5a1844cb04fd3efa3e048a0db51c0f20512c6f7fdb728a067c3d93032be7`.
The packaging resource helper was exercised against those bytes. The final
generation passed Allow and Deny, requester completion/cancellation, replay
rejection and final `no_prompt`. A later pre-merge verification repeated Deny
and its cancellation/replay/no-prompt checks after integrating current master.

This establishes local component behavior, persistent enrollment, startup reuse,
helper restart and versioned native migration. Activation through the normal
running Desktop API, a newly packaged Desktop journey and a guest reboot have
not been verified. Do not describe the unmerged change as shipped or the existing
running Desktop as updated. On Windows, read/execute filesystem grants include
Synchronize; peer role checks need token query and duplicate access. Rejecting
either normal behavior previously made valid limited clients unavailable.
