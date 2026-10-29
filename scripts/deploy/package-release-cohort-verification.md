# Public release tool checks

The package stages run serially: publish canary, verify canary, publish the same
built bytes to stable, then verify production. A verification failure fails that
required stage. Publication and a successful HTTP response are not tool proof.

```sh
node scripts/deploy/verify-package-release-cohort.cjs \
  --package desktop-app --channel canary \
  --build-receipt /absolute/checkout/.deploy-state/desktop-app-package.json
```

Use `--channel stable` for the post-production check. Package wrappers validate
the saved build and its unchanged local assets before calling this command. The
verifier fetches the unauthenticated public, version-pinned
`v<version>/github-release-<platform>.json` from the selected stable or canary
repository and requires its source, version, platform and all three payload
names/sizes/SHA256 values to match that build. There is no channel fallback.
The verifier also rehashes the exact inspected Mac Desktop ZIP through a held
file descriptor, reads its bounded build-info with the existing closed ZIP
inspector, and recomputes the canonical build fingerprint. The adopted runtime
must match that fingerprint as well as source/version, including final and
reused proof. A different build of the same source/version cannot pass.

Every member of the matching platform's cohort is required:

| Channel | Mac | Windows |
| --- | --- | --- |
| Canary | Miki | Joe |
| Stable / production | Agle, Mike, Milly, Brian | Eglit, Iris |

Miki and Joe are reserved for installer acceptance and carry the `canary` tag.
Do not run local source development, development services or development Hosts
on either physical device or its guests. Miki uses the submitted TestFlight app;
Joe uses the released Windows installer. Other development sessions use separate
profiles on their authorized original devices and preserve employee workloads.

The reviewed registry supplies device IDs, original host/VM assignment and RSA
fingerprints. By default the package reads `~/.aglit-ai/package-cd/verification.json`
from the original operator user; the scheduled queue needs no extra environment
setting. `AGLIT_PACKAGE_VERIFICATION_CONFIG` selects an alternative **existing private**
operator JSON connection inventory; the existing
`AGLIT_PIPELINE_RUNNER_CONFIG` path may also select that data. Only its `devices`
connection records are used. No retired runner, job, policy or controller is
started or imported. No credentials, account files or identities are copied.
Mac connections use the original local Agle process, existing guest SSH, or the
registered Tart VM's vmnet SSH on its original physical host. Tart lookup only
reads `tart ip`; it never boots or relocates a VM. SSH host-key checks remain
enabled. Physical-host and guest SSH users must be explicit valid names in the
existing connection metadata (`physicalHostSshUser` or existing `sshUser`, and
the existing Tart `admin` guest default).

## Implemented proof

The initial supported collector is the managed **Mac Desktop** runtime. It
checks the actual private profile's public-key fingerprint and reads its SDK
token in place. SDK requests stay on its configured loopback HTTP endpoint.
The active supervisor inventory must name the original device, live PID,
generation and expected source. The generation's actual main port must belong
to that PID. Its own `/health` must return the expected version/source, clean
build identity and generation; supervisor health alone is insufficient.
Before creating an attempt, chat or task, it waits up to ten minutes for a
healthy original runtime to adopt the expected public source/version, reading
the bound runtime every fifteen seconds. Identity, authorization and process
mismatches fail immediately. It never forces an install, quit or restart.
Tart's inner SSH has an eighteen-minute bound and the outer SSH nineteen minutes,
covering adoption, the four-minute one-time tool window, bounded cleanup and
the final one-minute task-completion window.

The normal SDK `POST /chats/init` creates a fresh agent/device-owned verification
chat. `p1_system set_chat_title` with `createTask:true` creates its real linked
task; `p1_task get` verifies the canonical device/agent/chat link. These calls do
not send a provider message, run a task, resume a paused chat, or change approval
settings. The Mac `managed-mac-native-tools-v2` checks then:

1. Read the current native computer action schema and require actual running-app
   inventory from the documented first `p1_codex_computer` call.
2. Open one owned terminal. Use `p1_file write`, an exact single replacement with
   `p1_file update`, and `p1_file view` on a new file under this verification
   session's artifact directory. Require the real bytes after each mutation and
   the backend's complete-file inspection receipt for the edited result.
3. Open a dedicated native Chrome tab on a nonce-bound loopback page. Inspect
   its rendered controls, fill an input and click its button through native
   locators, then require the changed page value. Capture the original browser
   screenshot into the canonical tool proof. The image is read and hashed from
   its exact retained agent/session/tab artifact; audit records intentionally
   omit inline base64. This checks actual input and its
   visible outcome, beyond browser inventory or page inspection alone.
4. Download the page's unique text file through the documented native download
   API. Read the exact returned local file occurrence and require its nonce
   bytes and SHA256. A URL, acknowledgement or download-start event cannot pass.
5. Submit a command through the owned terminal to read the edited file and
   compare its content. Require actual idle output, a unique source/version
   marker and exit status zero.

The loopback page serves only its two exact nonce routes, binds to `127.0.0.1`
and has a finite lifetime. Native browser documentation must expose the APIs
before they are used. No external site, user file or existing tab is changed.
Finally, the collector closes only its owned tab, scoped native runtimes and
terminal, stops its loopback server, and removes only verified new temporary
file occurrences and their empty owned artifact directory. Changed or uncertain
occurrences are retained for inspection and fail the gate. Canonical tool,
screenshot, edit-backup and verification records remain as audit evidence.
After successful cleanup, the collector verifies that its exact fresh linked
task still has no provider run, completes it through normal `p1_task update`,
and reads back its completed state. The chat is journaled as SDK-only and never
dispatched to a model. Changed tasks, new runs or uncertain completion hold
the gate; no task mutation is replayed.

Each requested tool execution ID is persisted **before** its request. HTTP 200
or a deferred acknowledgement never passes: the collector reads the exact
canonical tool-use record until its final completion, requires matching
agent/session/tool/arguments and successful structured output, and preserves
the record's SHA256. Pending approval, a final tool error, unknown outcome,
missing proof, changed runtime or offline member fails the gate. Normal tool
approvals remain authoritative. This is bounded native browser/download/file/terminal
acceptance, with exact execution and result hashes; it does not cover every custom
tool or external business workflow. All required checks and confirmed cleanup must be present.

```mermaid
sequenceDiagram
  participant Package as Package stage
  participant Public as Selected public release
  participant Guest as Original managed Mac
  participant SDK as Existing local SDK
  Package->>Public: Read pinned platform receipt
  Package->>Guest: Verify source/version/device/runtime
  Guest->>SDK: Create real chat and linked task
  Guest->>SDK: Native browser input, capture and download
  Guest->>SDK: File write/edit/readback and terminal command
  Guest->>Guest: Inspect exact final tool-use records
  Guest-->>Package: Actual task, session, execution and proof IDs
```

Private guest attempts live under the existing profile's
`ipc/public-release-verification/`. An incomplete attempt remains an inspection
hold; rerunning the stage does not resend its mutations or assign replacement
IDs. Completed proof may be reused only for the identical public receipt,
required suite/check set and still-current runtime generation. Earlier
inventory/terminal proofs never satisfy the v2 Mac suite. An unresolved earlier attempt still holds
the same artifact/device/generation; upgrading the suite does not replay or
replace that attempt. The package writes the full required-cohort
result to `.deploy-state/<package>-<channel>-verification.json` only after every
member passes. Partial guest proof remains available when a later member fails.

## Native qualification still required

Source support is not an adoption or tool qualification receipt. Old or missing
native owners, unresolved intents, pending approvals, changed source/bytes and
unavailable original transports fail their required gate. Windows uses the
current VBox/DPAPI owner described below; old Hyper-V transport or the old guest
profile is not a substitute. The verifier does not broaden local SDK grants.

Mac Host collection first verifies the original **physical Mac**, independently
of its guest Desktop runtime. It reads the existing private native update-owner
record without sending or exposing its capability. The original UID, actual
hardware, root-enrolled device/key/VM, private socket and current native
PID/birth must agree. Both the executable's kernel text mapping and the held
ASAR file descriptor must name the actual installed device/inode. Missing
loaded-file custody fails; source/version metadata alone cannot replace it.

The exact inspected public Host ZIP supplies hashes for the executable, ASAR,
source entry, Info.plist and CodeResources. The installed signed bundle must
match those bytes, version and source, and pass the existing Developer ID
requirement. Original physical-host SSH requires explicit
`physicalHostSshUser`, the registry's exact `physicalHost`, strict existing host
keys and identities-only authentication; there is no user/host/key fallback.
Only fixed `/usr/bin/python3` read-only system queries run on that host.

The initial physical observation waits up to ten minutes for the client's
five-minute release poll to adopt the published Host. Failed observations never
count as adoption; only the complete exact public-byte proof admits the stage.

After that physical observation, the existing authenticated original guest
collector proves its complete v2 browser/download/file/terminal checks and
confirmed owned-resource cleanup. Host mode records the guest's actual healthy
generation/source;
it does not require or assert that the guest Desktop source equals the Host
release. A second physical observation must match the same native Host owner,
loaded bytes and enrollment. An old running Host cannot pass by pointing to a
new guest or by reading new files over its old loaded image.

Actual canary and production execution on the original installations remains
required before claiming an automatic Mac/Windows or Host cycle. This collector
never installs, activates, quits, restarts or changes an app or VM.

The Windows collector retains its separately qualified computer/terminal checks;
it does not claim the v2 Mac suite. Windows uses the existing installed Host's fixed
`--aglit-public-release-check=<base64url closed selector>` single-instance handoff.
The verifier config selects `transport: "windows-host"`, the registry's original
`physicalHost`, and its existing `physicalHostSshUser`. It sends no SDK credential,
provider command, shell input, approval or arbitrary path. Hosts without a live
supported native protocol owner fail before a new Host instance can be started or
focused as a substitute.

When the Windows package runner is on the original physical cohort host, its
private verification connection may instead select `transport: "windows-host-local"`
with the same `physicalHost` and `physicalHostSshUser` fields. The closed local
connection schema rejects extra inputs. This invokes the same fixed installed
Host client through native Windows PowerShell, after checking the current account
and that the registry's exact host address belongs to this computer. It needs no
self-SSH key, server or access grant. A remote host cannot use this connection:
its address must match a local interface, and the original live Host still admits
SID/physical-host/DPAPI/VBox custody and the selected employee key independently.
This changes transport only; the original public artifact, runtime/tool checks
and unresolved-intent rules remain the same.

The native owner re-fetches the exact public GitHub receipt and hashes the
receipt's retained public ZIP. Desktop checks derive and recompute that ZIP's
build manifest fingerprint and bind it to the actual original serving generation,
PID/birth/port and health identity. Host checks compare the public ZIP's EXE,
ASAR and source entry to this actual running Host occurrence. Accepted unsigned
Windows releases retain the existing explicit public signing policy.

Only the existing native SID/physical-host/DPAPI/VBox owner can start the fixed
normal configured-agent conversation. Its ordinary approvals and tool restrictions
remain enforced. Completed canonical private tool artifacts must prove computer
inventory JSON (separate from API documentation) and close, terminal marker output, idle exit and close, and normal
completed session state. A pending decision, error, source drift, missing owner,
interrupted transport or unresolved intent fails the verification stage. Neither
a download nor an HTTP acknowledgement is acceptance.

The private `public-release-check-v1` journals retain the original one-use intent
and exact session. Do not remove them or resend an uncertain check. This source
support requires a normally installed new Host and actual native qualification;
source review and focused compilation alone do not demonstrate a Windows cycle.
