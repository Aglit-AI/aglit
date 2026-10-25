---
name: aglit-managed-mac-rollout
description: Use when deploying, starting, inspecting, debugging, or validating Aglit managed macOS demo/canary devices, Tart guests, Mac Anywhere Access, or Mac production desktop runtime.
---

# Aglit Managed Mac Rollout

## Independent original listener work

A quarantined Windows listener handoff retains its native process, stage tickets,
profile and uncertain history while the separately qualified original Mac pair
can update. Ownership requires the canonical version, source, original device and
physical host; Windows also requires its frozen native publisher profile. Missing,
legacy, mixed or malformed ownership remains a global fence. The paired build and
command stages stay one owner, with the same policy, lease and childless guards.

Only an authenticated original Mac **build socket** with its current admitted
PID/birth/source/plan qualification can claim an independent artifact across that
fence: a frozen managed-existing-VM Mac host admission, or the exact persisted
Mac guest managed-shell build command. HTTP fallback, implicit/legacy recipes,
runtime deltas, publication, installs, device commands and feature work retain the
global fence. This permits artifacts, not guest activation or host acceptance.
An explicit Mac guest managed-shell request queues for this existing qualified
native producer instead of a GitHub/HTTP one-shot; the same artifact predicate
governs its automatic and exact-ID claims.

```mermaid
flowchart LR
  Socket[Authenticated native build socket] --> Pair[Original pair and ticket qualification]
  Pair --> Recipe[Frozen Mac artifact recipe]
  Recipe --> Fence[Check every held original listener owner]
  Fence -->|known independent Windows pair| Artifact[Normal artifact claim]
  Fence -->|same or unknown owner| Hold[Preserve quarantine]
```

Use the shared release archive path for internal Mac desktop deploys. The native
physical-host controller owns local UI and guest transport; the desktop/agent
runtime and employee task execution run inside the originally assigned Tart VM.
Host-controller installation and guest-runtime promotion are separate releases;
verify each installed source and its actual behavior.

An old generation's `aglit-codex-io-*` native `codex app-server --stdio` child is
the shared terminal/file executor, not a conversation provider. Its opaque
`command/exec` handle is not an OS PID. Native terminals must use the backend's
explicit liveness and idle-release capability; requiring a nonexistent PTY PID
silently disables the thirty-minute cleanup. Preserve recent activity/views,
pending commands, alternate screens, subscribers and every shell with jobs.
Unknown native inventory holds cleanup. For existing old runtimes, bind exact
native shell occurrences to their source-defined agent/session/bootstrap tags,
verify canonical task/run state, and use normal authenticated `p1_terminal`
list plus audited exact-handle close. Never reap the shared executor merely
because provider records are released. Mike's October 19 recovery closed 82
completed-task shells this way while preserving 11 active, paused or unresolved
shells and all three original held runs.
The unscoped retirement check must retain a generation while its own verified
native I/O app-server occurrence remains alive, independently of that registry.
Wait for normal handle closure and the backend's thirty-second idle shutdown.
Never apply this shared-helper hold to a session-scoped MCP routing lookup:
the helper does not identify which conversation owns a request.

For a SecurityAgent keychain dialog during app updates, follow
[the VM-password procedure](../aglit-managed-device-setup/references/machine-authentication.md#securityagent-during-app-updates)
and verify the failed operation succeeds before reporting recovery.

## Commands

For public Host/Desktop update migration, inspect each app separately. A running
new Host does not establish that the guest can consume releases. Verify the
private channel preference in `Aglit Customer Host` on the original physical
host and in the shared `Aglit AI` guest profile. Squad uses the exact package's
canary repository; demo devices use stable. Existing launch overrides win and
processes freeze channel selection on their first check.

Inspect the guest's canonical LaunchAgent and actual supervisor policy as well.
Legacy managed deployments persisted `AGLIT_DISABLE_AUTO_UPDATER=1` and
`AGLIT_AUTO_INSTALL_UPDATES=0`; a channel file cannot override those values.
New managed Mac deployment defaults are checks enabled and automatic install;
explicit operator startup overrides remain supported. A changed policy belongs
to a warm candidate first through the closed `updaterPolicy` contract, advertised
by `supervisor.capabilities.warmUpdaterPolicyVersion: 1`. Verify actual policy at
`supervisor.process.updaterPolicy` after serving proof; a native `ps` environment
can still reflect the owner's original launch snapshot after service adoption.
For an authorized public-update migration, explicitly request checks enabled
(`0`) and automatic install (`1`), preserving deliberate operator holds.
Adopt policy changes through the existing preserving controller
handoff, retaining pinned work and the original VM/device. Source defaults,
installed Host metadata and a healthy old generation do not prove adoption.
Never reload launchd or stop an old runtime to make an unready replacement fit.
Compatible service adoption keeps the listener and enforces loaded native
wrapper/storage hashes and state-layout guards; incompatible artifacts defer.
Two occupied runtime slots also defer until actual owned work drains. RTC-only
retained owners do not authorize a pre-bootstrap signal or forced retirement.
Use the required public-release cohort checks before stable publication; keep
unresolved native or publication attempts intact for inspection.

- Install the reviewed Mac release ZIP on an explicitly authorized device:
  `node packages/desktop-app/scripts/deploy.js --managed-rollout --no-pull --managed-release-archive <absolute.zip> --managed-release-sha256 <sha256> --managed-release-source <commit> --os mac --managed-device <deviceId>`
- Validate that same ZIP without changing a device: append `--build-only` to the archive command.
- Source builds with `--managed-rollout --build-only` prepare artifacts only. The legacy source/delta installation route, including `--reuse-managed-fast-payload`, is retired for Mac/Windows activation. A successful Developer ID seal does not establish notarization or acceptance by the shared archive installer.
- Follow the current native policy in `scripts/deploy/package-cd-public-releases.md`: public Mac Desktop and Host packaging requires notarization. Internal managed VM Desktop archive installs use signed-VM admission by default, verifying the registered original target, archive hash, Aglit Developer ID team, hardened runtime, strict signatures, clean source and native helper hashes without a notary ticket. `--managed-release-signed-mac-vm` remains a compatible alias. This exception does not relax Host installer, identity, authorization or active-work admission. Validate the exact archive with `--build-only` before activation.
- Fast access grant (no desktop restart): `pnpm --filter @aglit-ai/desktop-app run deploy:managed:access:add-email -- --managed-device <deviceId> --email <allen@aglit.ai>`
- Include all workspaces on that device too: `pnpm --filter @aglit-ai/desktop-app run deploy:managed:access:add-email -- --managed-device <deviceId> --email <allen@aglit.ai> --include-workspaces`

`--skip-checks` is acceptable for rapid internal iteration only. Run the smallest relevant modular type check before landing correctness changes.

Independent build invocations may run concurrently. Keep each invocation's exact
source, output directory, native children and lifecycle ownership separate;
capacity and signing admission still apply. An external notarization wait does
not authorize replaying an uncertain submission or releasing another job's
ownership. Deploy only the latest relevant changed source after its required
acceptance gates pass.

Keep a frozen customer signing/notary checkout protected across release phases
with the existing `git worktree lock --reason <owned-operation> <owned-checkout>`.
Read back that exact lock reason and retain it through native child settlement;
unlock only the owned reason when the checkout is no longer needed. A measured
missing working directory caused pre-spawn `ENOENT`, before any Apple operation.
Recheck the exact checkout/source and dependencies before the next phase; do not
report that failure as an Apple delay or replay an uncertain native operation.

## Customer Mac signing and notarization

- Set electron-builder `CSC_NAME` to the publisher suffix, such as `Aglit AI, Inc. (8DVJD3J343)`, without the `Developer ID Application:` prefix. Keep native signing admission pinned to the full certificate subject and reviewed certificate fingerprint; the builder selector does not replace that guard.
- With explicit authorization, unlock the existing signing/login keychains and perform native notary-profile enrollment in the same SSH session. The observed successful enrollment followed that sequence; an unlock in a separate SSH session did not establish usable Keychain context. Preserve the caller's invocation and native signing ownership through their normal lifecycle.
- The shared notarization hook accepts an existing native Keychain profile only. Use reviewed private stdin/PTY handling for authorized unlock/enrollment; never fall back to passwords in argv, environment variables, credential files, or raw diagnostic logs. Keep account identifiers and credential values out of receipts and guidance.
- Native profile validation establishes credential enrollment, not release acceptance. Verify the final app and DMG signatures, Gatekeeper acceptance and applicable stapled tickets, plus archive provenance, before claiming the installer is accepted. Installation/startup checks do not satisfy a requested visible setup journey or E2E video.

Signing readiness belongs to the actual execution session. An SSH login keychain
can be locked while the same user's existing GUI session can sign. Verify the
original UID, audit/session context and existing store before changing credentials
or repeating packaging. Use the already-authorized native execution route and
canonical queue/entrypoint; do not spoof its parent, argv or signing identity.
The October 18 GUI-context package sealed in 252.344 seconds after SSH-context
attempts failed. That proves the signed package only; notarization, physical
acceptance and native execution remain separate gates.

Six successful `tooling.isolatedTool` admissions do not prove a complete package
input. Before the customer identify build, run the existing esbuild bundle with
`write:false`, then `tooling.bundleSourceClosure` and `tooling.frozen` for the exact
revision. Materialize missing tracked imports from that revision in the owned
checkout: `packages/desktop-app/electron/customer-mac-factory-contract.ts` and
`packages/desktop-app/electron/customer-tart-lifetime.ts` were required by
`customer-factory-qualification/input.ts`. Verify the host-app importer's canonical
dependency projection/link as well; the six root tool links did not supply its
`protobufjs` import. Preserve frozen-lock/COPY/integrity checks and old outputs.

Admit the sealed native vendor-bootstrap packet before the full guest archive
scan. The current vendor-bootstrap resource bundle uses four detached `_CodeSignature`
leaves, rather than only `CodeResources`; validate the exact admitted set and
publisher seal without changing those files. The October 20 native Host build
passed this admission, canonical compilation, signing, notarization, stapling
and Gatekeeper assessment. These results do not establish device setup.
Before signing a new setup consumer, compare its exact record namespaces with
`createCustomerControllerStorage`'s fixed allowlist. Compilation accepted the
vendor consumer while that store still rejected its first `current()` read;
the installed app's setup journey must prove the corrected runtime path.

## VM Image Bootstrap

- Managed Mac provisioning starts from the public Tahoe base image. Do not capture, export, upload, or retain derivative VM images or snapshots. The captured Mac image entries in `packages/pipeline-app/data/managed-vm-images.json` are not the provisioning source.
- Use the base image only to provision a new guest. For an existing managed device, preserve its VM and guest data, stable `deviceId` and seeded identity keypair; routine app updates must use the reviewed shared release ZIP path above and preserve supervisor-managed active and rollback generations. Never replace an existing device VM with a fresh base image as part of an app rollout.
- Complete the existing managed Mac bootstrap on the assigned guest before treating a new device as ready. Keep the guest on its originally assigned physical host and verify its original identity after bootstrap.
- Do not create one-off image-transfer scripts. If the public-base provisioning flow needs code changes, update the existing bootstrap/deploy tooling while keeping ordinary application releases separate from VM provisioning.

Fresh customer Host setup downloads the pinned official vendor image into its
private Tart home and bootstraps it locally with the signed native helper.
Keep Tart headless and use the Host's owned console for visible guest setup.
Do not resume the retired Aglit factory export or ask for physical-host sudo to
prepare a normal customer image. Preserve legacy factory attempts and receipts;
they do not qualify the vendor flow. Verify the actual installed Host, native
bootstrap, guest permissions, Codex and cold reopen on the requested device.

## Host And Guest Rules

- For visible validation of an existing assigned VM, first inspect its existing Screen Sharing service. An SSH tunnel through the original physical host to the address returned by `tart ip <vm>` can display that guest directly in Apple's Screen Sharing app, without enabling physical-host Screen Sharing, restarting the VM or changing guest permissions. Use the documented guest machine account, keep the local forward bound to loopback, and never save its password in the viewer. This path was verified on Miki's original running guest.
- Enabling the physical host's launchd Screen Sharing service does not establish usable screen access on modern macOS. Apple's viewer can still reject it pending System Settings or MDM activation; [Apple documents the command-line restriction](https://support.apple.com/guide/remote-desktop/enable-remote-management-apd8b1c65bd/mac). After a failed authorized temporary attempt, restore the original disabled/service state and remove its exact tunnel forward. Prefer working SSH and existing guest access for installation diagnosis; do not add host Screen Sharing to the installer.
- Preferred VM path: Tart.
- Managed macOS devices run from a VM image under `~/Projects/aglit-mac`.
- New managed Mac guests start from the public Tahoe base image. Do not capture or retain per-device derivatives. Bootstrap the guest in place with its assigned device identity and required managed setup; never replace an existing assigned guest during an app rollout.
- Do not validate managed prod remote access against a host-installed `~/Applications/Aglit AI.app`.
- Bootstrap/compatibility guest app path: `/Applications/Aglit AI.app`. Serving runtimes use immutable bundles under `/Applications/.aglit-deploys/generations/<generationId>/Aglit AI.app`.
- Resolve the live supervisor's active generation for version checks. Recovery retains the last promoted immutable generation even after process rows are retired; it must not silently fall back to an older compatibility bundle.
- Candidate staging and retained rollback generations are managed deploy state. Do not create independent installations in `~/Applications` or launch a staged candidate by hand.
- Current verified guest image: `tahoe-base`, guest `admin/admin`.
- Current managed Mac host convention: non-`allens-*` Tailscale devices use SSH user `aglit`.
- For the existing Aglit team Macs, use the exact assigned physical host's configured administrator credential through its canonical Keychain selector. The `AglitVM` credential in `scripts/vm/windows/README.md` belongs to a Windows guest; it does not establish a Mac host credential. If the configured Mac entry is absent, preserve the host and record that authentication blocker while continuing independent release work. Keep credentials out of output, arguments, task messages and source changes. Verify the original host and guest address before connecting; the Tart guest has separate credentials.
- Do not assume the host password unlocks the guest or vice versa.
- Physical Mac hosts get a user-space CPython at `~/.local/bin/python3` during bootstrap/deploy. Do not require Xcode Command Line Tools on the host; `/usr/bin/python3` is a GUI installer stub when CLT is missing.

A healthy host process and working SSH tunnel do not establish native Console
control. Adopted hosts expose the existing authenticated release page through
`Mini computer → Open Console` (PR1571), using `https://console.aglit.ai/pipeline#host-app`
and the existing main-frame bridge. An older installed wrapper needs a normal
host artifact to gain that menu. Do not inject renderer code or replace the
bridge; external Chrome or a guest admin command does not create host audit proof.

If the native release page stays on “Continue to Aglit sign-in” without issuing
an email challenge, inspect the wrapper's navigation allowlist before changing
credentials or OS permissions. The same window must admit the ordinary
`https://aglit.ai/?login=1&redirectTo=...` page with a Console return origin;
Pipeline must return to that origin and preserve the known flow fragment.
The login origin does not gain native IPC authority. Verify the ordinary native
sign-in and return after installing the corrected signed host artifact.

For an existing Codex login, reuse the canonical existing-login importer and its
normalized private copy. A measured control returned CLI login status 0 for both
the copy and a symlink, but the app correctly rejected the symlink through its
no-follow custody guard; do not weaken that guard. An empty `CODEX_HOME` returned
not logged in without creating credentials. Preserve the original login and
remove owned diagnostic copies. Login status proves cached credential loading
only; verify actual host-to-original-VM handoff and inference separately.

## Identity And Registration

- `deviceId` is the stable remote desktop identity.
- Managed VM `deviceId` must be backed by the seeded managed-device keypair.
- Runtime private key path on macOS: `~/Library/Application Support/Aglit AI/app-rsa-key.pem`.
- Registry public key/fingerprint, local managed private key, and runtime private key must match.
- Use `scripts/deploy/seed-managed-device-identities.mjs` and redeploy if they diverge.
- Refresh device registration when the alias points at a stale tunnel.
- Never expose raw tunnel URLs as user-facing success criteria.

## Deploy Shape

1. Package the unpacked Mac app bundle locally.
2. Upload the bundle to the physical host once.
3. Host deploy adapter installs into all rollout-enabled guest VMs under that host.
4. Guest deploy stages, verifies the existing Developer ID signing identity for the app/capture/renderer helpers, smoke-launches with real capture readiness, promotes, verifies the active immutable generation, and rolls back on failure. Do not ad-hoc sign managed production apps.

## Debugging

- If native permission bootstrap fails before staging, run the same helper on the assigned guest and retain its stderr. Browser bootstrap pins must match a reviewed, signed installed Codex plugin. Prefer `Codex.app` when an older `ChatGPT.app` also exists; preserve exact version/hash and OpenAI signing checks. Missing native apps are a guest setup prerequisite, not a transport failure.
- Verify host reachability over Tailscale SSH before guest debugging.
- Verify `tart --version`, `tart list --format json`, and `tart exec <vm> whoami`.
- Guest payload HTTP uses the Tart/vmnet gateway discovered on that host (and the guest default route), not a hardcoded `192.168.64.1`. Miki's `bridge100` is `192.168.2.1`. `tart exec -i` is required for stdin tar fallback.
- If Tart is running but no VM window is visible, try `open -a Tart` before restarting the VM.
- If app is alive but Anywhere Access reports `tunnel_unreachable`, check guest app logs and stale alias registration before changing public routing.
- If local/prod mismatch appears, consolidate shared code paths; do not branch behavior.
- If dev/runtime feels slow, check CPU, memory, process growth, and logs before changing app logic.

### Original guest access and display recovery

When SSH resets before authentication, an already-installed Tart Guest Agent is
an independent existing admin route. On the verified original physical host,
use its admitted Tart executable: `tart exec <original-vm> /usr/bin/id -u`; for
stdin scripts use `tart exec -i <original-vm> /usr/bin/python3 -`. This returned
UID 501 on Agle's original `dev-base` while both SSH routes dropped new sessions.
Verify the original host UUID, enrollment/configuration, Tart/VZ occurrence and
guest identity before mutations. Preserve the native operator's credentials,
lease and source admission; do not install an agent or reassign a VM as fallback.

For service recovery, discover the actual installed guest-agent plist, its Label
and launchd domain before acting. Agle's original guest used
`org.cirruslabs.tart-guest-daemon`; do not infer a label from the executable name
or a different installation. Inspect its current PID/birth, last exit and owned
commands. A stopped existing service can use `launchctl kickstart` without `-k`;
restarting a live agent must preserve active commands and existing identity.
Require the resulting service occurrence and a bounded successful `tart exec`
before claiming recovery; a launchctl exit code alone is insufficient.

A capture timeout does not authorize restarting WindowServer, the app, OS or VM.
Before a specifically authorized recovery, retain the exact guest service PID,
UID and birth plus VM/configuration/enrollment and active work checkpoints.
Include fresh durable runs with NULL provider PIDs and native Pipeline/signing
owners; zero session pins or a missing capture-status field does not prove idle.
Do not stop a shared capture helper without authoritative ownership/idle proof.

Signal exit 0 proves delivery, not service recovery. After an authorized graceful
stop, verify the old occurrence closed and a new service PID/birth appeared.
Preserve a failed graceful attempt; forced escalation requires applicable explicit
authorization. Recheck console UID, original VM/data/identity, runtime health and
original task/run identities and their actual owners, then inspect a real captured frame/input outcome
before claiming display recovery. Do not automatically replay deployment or
approval actions after a restart.

An authorized guest WindowServer restart can log out Aqua, stop its managed
supervisor and leave an orphan runtime alive with the SDK unavailable. A new
WindowServer PID is insufficient: verify the actual console UID, `gui/<uid>`
domain, Dock/Finder, supervisor and serving runtime separately. The configured
autologin did not reapply after this logout. The managed login-keychain helper
requires the account already logged in; it cannot restore the GUI session.
Do not enable Screen Sharing, decode `/etc/kcpassword`, guess loginwindow
operations or adopt factory-only private VNC custody to recover this managed VM.

If the original running headless VM has no existing graphical login transport,
report that boundary. In the verified recovery, a normal reboot of the same
original guest restored its already-configured autologin under explicit recovery
authorization. This is not general reboot permission: preserve active work and
native owners, stay within applicable recovery authorization, and reverify the original guest,
boot and enrollment after any authorized reboot.

After console ownership, Aqua and Dock/Finder return, inspect the existing
managed LaunchAgent's actual label/domain, enabled state, runs and PID. An enabled,
loaded agent with `runs = 0` and `pended nondemand spawn = speculative` required
one normal `launchctl kickstart <gui-domain>/<actual-label>` **without `-k`** in
that recovery. Recheck absence of a running occurrence before requesting startup;
do not bootstrap duplicates or repeatedly restart a slow cold launch. Verify the
new supervisor, its actual serving child and fresh API/SDK health; old log tails
and SDK metadata do not prove current startup. Keep diagnostic collectors bounded
and close only their exact owned occurrences when they exceed the useful budget.

Prove restored video with fresh changing guest content, such as actual guest
clock advancement, and verify input separately. Successful recovery does not establish binary
corruption, explain the original green frame, or prove the fault cannot recur.

A live Tart/VZ process does not prove the guest OS stayed up. After an unexpected
disconnect, compare the guest boot time and machine UUID, pinned SSH host key and
enrolled public-key fingerprint before restoration. In the October 18 incident,
the guest kernel panicked while the original Tart process and VM configuration
remained unchanged. Retain the bounded panic report; do not infer a VM move or
lost tasks from missing old PIDs or temporary files. Verify the original durable
task/run IDs and their normal supervisor lease recovery separately.

For native Tart input returning `noWindowsAvailable`, inspect the current View
menu and actual window state. A menu cancellation is not an exit from fullscreen.
Use the exposed Exit Full Screen action and verify normal window geometry before
retargeting input. Enter commands only after the actual guest Terminal is visible.

Read fresh launch-agent state and current logs after login; RunAtLoad/KeepAlive may
restore services automatically. Do not repeatedly kick a crash loop. A completed
Pipeline handoff can retain the previous boot's filesystem device number even
when every other credential stat and byte is unchanged. A restarted listener may
recover authenticated but unqualified; the old handoff never qualifies its new
PID. Preserve old records and use the normal paired update for fresh native proof.
Pending/attempted handoffs and already acknowledged occurrences retain the full
credential custody comparison.

## Validation

For authorized deployment, select targeted checks for the changed surface; full-app E2E is not a default gate. Runtime promotion must still pass signing/identity, main/remote health, capture/extension readiness and preservation of active chat/tool work. When the change requires these journeys, use `aglit-remote-qa` against the stable scoped URL and verify chat, follow-up response, task launch, approval, desktop WebRTC, remote input, and terminal.

## Recovery and release evidence

If a source-only native recovery consumer install leaves an intent and admission
fence while the new proxy already listens, preserve the uncertain attempt. A
client timeout does not prove that launchd failed to start it. Use the reviewed
installer's `--observe-install <targetSHA> <absolute-before.json> <sha256>` with
the original private, source-specific before checkpoint. This verifies the
frozen target independently from the observer's tooling source, exact prior
selector bytes reconstructed by reversing only its two source-root substitutions,
old native occurrence closure, the new childless proxy and port, unchanged
listener occurrences, configuration, credentials and native history. It writes
an observation-only source installation receipt, then archives the exact empty
unheld fence inode. Unknown custody or a live holder remains blocked. This does
not launch/reinstall, publish a Worker, update listeners, or prove VM continuity;
retain the separately measured original VM/work comparison.

- Freeze one reviewed source commit per authorized release and assign one release owner per target. Record public UI/worker and each employee runtime separately: requested commit, artifact fingerprint, start/end time, result, live version/active generation, observed commit and health. A push, public release or staged bundle does not prove fleet delivery. Explicitly report failed/pending targets.
- Read authenticated live supervisor status at /\_\_aglit/deploy/status through the SDK transport. Resolve its active generation and read that generation's build-info commit. Checkout HEAD and generation disk caches are not evidence of the running revision. Record expected and active commits per device plus main/remote health.
- For shared UI-only fixes, force a fresh production UI build with `AGLIT_FORCE_DESKTOP_CHAT_BUILD=1 pnpm --filter @aglit-ai/public-api run deploy:production`. Avoid restarting employee runtimes unnecessarily. Runtime, tool, or bundled prompt changes still require managed runtime rollout and active-generation verification.
- Public deployment snapshots entry asset hashes before upload and checks production bytes before reporting completion. A mismatch, missing asset, login HTML, or pending response fails the deploy verification; do not claim rollback occurred. Diagnose the published state before retrying. This check is delivery evidence, not authenticated UI acceptance.
- After another public release, revalidate a fresh authenticated page's entry and relevant feature modules before claiming the earlier UI is still delivered. An old open tab can retain removed assets, and a newer build can omit unmerged feature code. Preserve current reviewed master in any authorized restoration; keep guest activation separate.
- After terminal/file recovery, run an actual disposable file write/read and a short command through the canonical tools on the assigned device, then close the exact owned shell and remove the probe. Listing tools or passing a build does not establish execution capability. Distinguish provider sandbox policy from the managed tool transport; record the actual failing operation before declaring the whole device read-only.
- Check the live advertised tool schemas: first-party IDs are canonical, actions belong in arguments, and unknown scope fields must fail before side effects. History-only compatibility never justifies restoring legacy executable aliases. Keep compact business results while preserving audit/proof references.
- Verify employee task controls using their authenticated task/receipt scope, including a denied mis-scoped request. File delivery uses the shared signed team relationship plus exact existing destination session ownership; an unticketed manager inbox must not require a synthetic parent task or historical outbound receipt. Check a real employee-to-manager transfer and a same-manager teammate transfer through production, compare receipt byte count/SHA-256 to the destination file, and confirm a wrong-session request is denied. Never fabricate task receipts or loosen task-control authorization to fix file delivery.
- Verify saved session device/workspace/agent identity and the UI's resolved device together. Moving a session must use the supported authenticated migration path and preserve proof scope; copying an ID or selecting another device is not migration.
- For stalled work, record a timestamped baseline of pending/completed/cancelled todos and the latest meaningful artifact or acceptance result. After recovery, compare the same task at the employee's next reasonable check interval. More calls or a running badge are not delivered progress. Keep failed verification open, give one concrete correction, and preserve pauses/cancellations.
- Root prompt resource cleanup and the manager assign/wait/audit/feedback loop are code-owned in `packages/default-workspace/src/agents/root-agent.ts` and `packages/desktop-app/api/src/services/agent/manager-role-prompt.ts`. Maintain those sources, not runtime prompt patches. Keep the explicit resource-cleanup todo last and verify owned resources actually closed.

- When auditing missing todo notifications, compare persisted completion timestamps with delivery logs. Ordinary chats and migrated manager sessions may have no task ticket: ticket metadata enriches a notification but must not suppress it. Preserve authenticated recipient scope during migration; do not infer a recipient from a workspace/device ID or replace it with a guessed email. Verify actual mobile targets separately from web-push acceptance.
- When copying an existing session between devices, reconcile its saved authenticated notification principal with the preserved destination metadata before replacing configuration. Missing source principal must not erase the authenticated destination owner. Restore ownership only from matching agent/workspace/device provenance; conflicting owners require investigation. Copy no auth tokens or credential stores. Mike's September migration lost this principal and fell back to the demo runtime account.
- Android encrypted notifications carry one top-level ciphertext envelope. Do not duplicate it inside the legacy Expo body: the native decryptor reconstructs that body after decryption. Check serialized wire size and provider acceptance; a web-push success does not establish Android delivery.
- Completion-proof lookup must page beyond the chat detail default of 40 tools. A valid audited screenshot must not lose provenance just because the agent performed more work. Keep exact agent/session, completed producer, freshness, and visual relevance checks; test a valid snapshot on an older page.
- A current runtime does not prove a current coding checkout. For a stalled employee, separately inspect the repository branch, HEAD, ahead/behind count and dirty paths. Preserve divergent commits and dirty/untracked work in an explicitly unverified local recovery branch before switching to a clean current-master branch. Never push or merge a recovery snapshot wholesale. Release any temporary checkout hold in the original task and verify the employee actually acts on the handoff.
- A follow-up visible in chat is not proof the model received it. If recovery repeats obsolete blocker replies without tool calls, inspect that exact session's durable pending-message mailbox. The registered provider launch owner must include queued messages in its next prompt without relying on a future tool result, retain authenticated sender attribution, and restore the batch after unsuccessful invocation. Validate receipt by subsequent relevant work, not a queued receipt or restarting notification.

- File transfers accept existing absolute local file paths for managers and individual contributors equally. Test a source under both agent-scoped and canonical session storage, plus an ordinary work artifact; compare destination bytes/SHA-256. Copy returned file paths verbatim. Session-relative asset provenance is optional and must not reject a readable source in another local directory. Keep signed team and exact destination ownership checks unchanged.

- For active-chat attachment canaries, send one uniquely identified image-bearing follow-up while a provider is running, then retry that same client message ID. Verify exactly one persisted user turn, one saved attachment, a visibly rendered image after reload, and one provider delivery. A successful Files preview does not prove the sent chat retained its attachment. Test both fresh and active sessions. New browser-tab creation without a windowId must select an existing connected window; it must not treat generated browser/session IDs as Chrome window IDs.

- Every completed todo requires evidence that resolves to an image for mobile. An inspected image/file or successful source toolExecutionId is sufficient input: preserve original image bytes, and render the actual audited result preview when no image exists. Reject completion before persistence if image generation fails. A final reply need not be blocked solely by the existence of todos; retain unfinished todo state honestly. Keep genuine rendered proof for visible acceptance criteria.

- Todo notification file evidence uses proof.filePath with the exact absolute path of the inspected artifact. Verify a saved copy with matching bytes and a generated notification preview. Absolute-path attachments must not crawl chat history or launch another reviewer agent; retain regular-file and stable-read checks, and reject source changes during the copy. Nonvisual tool results can supply proof.toolExecutionId and must produce a notification image; visible UI acceptance still needs actual rendered evidence. Confirm mobile provider delivery separately from inspecting the generated preview.

## Chrome deployment path (September 24)

Managed Mac deployments use the existing-profile unpacked extension at the stable prepared directory. Google Admin enrollment, private CRX packaging, and loopback force-install updates are retired for deployments. Preserve the managed key/ID, load the directory once if absent, then use authenticated reload. Fast deploys must still verify candidate HTTP health and the live expected extension ID/version. Verify real JavaScript and screenshots in owned tabs and close them last. Do not request Google Admin sign-in for this workflow.

## Detached terminal and browser identity checks

- An Electron `write EIO` dialog can come from a dev supervisor forwarding generation logs to a revoked launching terminal, even while the managed production API is healthy. Inspect the stack and `lsof -p <exact-pid> -a -d 1,2`. Both desktop entry points install the shared console-output guard before logging; it handles closed-output writes without hiding disk-full, permission, or read failures. Recover only the identified stale dev launcher/controller and use file-backed output when launching a persistent dev process. Preserve managed production generations and active providers.
- Managed browser discovery requires the prepared extension ID. A legacy Store worker may share the native-host secret and answer on a lower port while the correct unpacked worker is healthy on the next port. A version-only response is not a match. Keep the exact-ID deployment gate; verify the selected bridge and a real browser operation before accepting recovery.

## Screen permission continuity

Managed deployments must preserve the app, screen-capture helper, and renderer helper designated requirements and signing team. `managed-macos-tcc.py --verify-only` checks continuity without changing TCC grants, reloading tccd, dismissing permission dialogs, or rewriting launch identity. Normal deployment uses this read-only mode; permission setup is separate. Desktop capture readiness is enabled by default and a failure blocks promotion. HTTP health or a valid signature alone does not prove screen access. Record the exact failing runtime and operation, compare production versus development identities, and capture/inspect a fresh image through the canonical tool before claiming recovery. A separately signed development app may need its own OS-approved grant; never reset production grants to repair it.

- A legacy active generation may have no saved desktop-capture readiness after an earlier gate-skipped deploy. Preflight must probe that exact generation’s helper and validate its generation ID before proceeding; a stale false flag must not permanently block recovery. Keep the candidate capture gate enabled. Do not manually set readiness to bypass a failed probe.

- Employee coding uses isolated task branches/worktrees; master is the reviewed integration/release checkout. Preserve unique commits and dirty/staged work before an owner migrates. Integrate only reviewed changes; never reset or stash another employee's work.
- When sealing a runtime delta, overlay every supplied resource subtree before signing, including workspaces and chrome-extension, not just app.asar.unpacked. Verify the promoted workspace agent version and tool list as well as build-info commit; a fresh runtime commit alone does not prove fresh permissions or prompts.

- Managed extension bundles use `<manifest major.minor.patch>.<extension commit count>` from the committed source revision. Mac and Windows must use `managed-chrome-extension-version.cjs`; do not upload the raw source manifest in a managed rollout. The outer build resolves the count from complete Git history and passes it into archived builds. Identical extension commits produce identical versions; extension changes automatically advance the fourth component. Bump the canonical base version before the fourth component exhausts Chrome’s 65535 limit. Never reuse a version for different shipped bytes or bypass the identity/version gate.
- Native Codex guest setup reuses the canonical Chrome installer in `--native-codex-only` mode. Repair the required official Store extension's mandatory setup and retain installer errors; do not require a pre-existing global plist before bootstrap. Preserve other extension/policy entries, profiles and permissions. Installation/enablement is a prerequisite; actual browser control still needs product acceptance.
- Before `tart set --no-display-refit`, inspect the selected original VM's `config.json` under its actual `TART_HOME` (`~/.tart` by default). Skip the setter when `displayRefit` is already the JSON boolean `false`: Tart can rewrite serialization even when semantics do not change, invalidating the enrolled raw configuration hash. Preserve the identity pin instead of canonicalizing or reenrolling.
- A promotion failure reports a credential-safe extension reason (for example `extension-version-reused`). Compare the actual active generation’s extension bundle with the candidate, not `/Applications/Aglit AI.app`, which may already contain the new controller. Verify live ID/version plus a browser JavaScript action and screenshot before claiming upgrade success.

Managed delta uploads must copy chrome-extension from the sealed source app, never the raw checkout. Otherwise the upload silently discards the generated managed version and signed resource bytes.

Managed rollout freezes the requested source revision (default: checkout HEAD) and uses that revision's deploy tooling, adapters, and helpers together. Dirty checkout files are excluded. Launcher HEAD is recorded separately and must not override the release's tooling. Launch older installations from a current release checkout to obtain this corrected behavior. An adapter-only retry also needs the exact built SDK from the prepared source. Forced runtime packaging must carry unchanged signed capture helpers, bind their hashes after nested signing, and re-seal the outer bundle without changing those helper bytes. Public release guards verify archived commits through the launcher's source Git checkout, never an ancestor repository of the archive.

Archive finalizers must pin the final signed build-info fingerprint, which can differ from the prepared fingerprint after native helper signing. Before correcting a mismatch, verify the strict signature, recompute the aggregate identity and check every recorded artifact hash; preserve the exact notarization submission and acceptance gate. Do not change the sealed bundle to match a pre-signing receipt.

A completed public-only source cache does not prove its seeded API/Electron outputs match that commit. Runtime baseline selection requires an explicit completed runtime-build marker; legacy caches are conservatively excluded. For an existing ambiguous cache, set `AGLIT_DEPLOY_BASE_REVISION` to the verified full runtime source so the modular graph rebuilds the actual changes. Inspect a changed compiled module before trusting build-info's commit.

Before choosing a runtime delta, compare the entire sealed baseline-to-source
range, including lockfiles, patches and native inputs, with the existing runtime
source-compatibility gate. `Native or dependency changes require a new native shell`
can reject before compilation, as in build 8e942. Preserve the failed job and use
the normal cached native-shell build when that boundary changed; do not weaken
the guard, patch the frozen baseline or repeat the same delta.

If an unpacked runtime delta fails the signed-resource gate, compare the exact sealed source and host cache before retrying. Native helper hash success does not prove the outer resource closure is intact: bundled `Resources/python-standalone` files can be absent from the cache. A valid signature also does not prove ASAR-unpacked dependencies are present. Sealing must preserve baseline dependencies absent from the delta and replace supplied packages individually, including scoped siblings; the SDK requires `undici`. Use the supported full-bundle transfer only with a complete immutable artifact, retaining signing and healthy-generation promotion gates. If Electron waits in an early error dialog with empty generation logs, bootstrap tracing can reveal the failing module before application error handlers load. A chat follow-up cannot override an obsolete higher-priority runtime worktree prohibition; deploy the corrected runtime to the authorized owner before resuming its existing task.

After an extension protocol change, exercise the native-message entry point in tests and verify browser attach, page read, and screenshot against the deployed extension. A matching live version proves delivery, not command compatibility. Close the owned test tab last.

Candidate cloning, runtime patching and prewarming retain low CPU priority with normal I/O. Background I/O staging on a saturated guest exhausted a twenty-minute SSH operation; an exact owned extractor exited after restoring normal scheduling. Keep signing, promotion and active-work guards unchanged. For an adapter retry, use the matching compiled SDK/type outputs from the verified signed release artifact; a new production SDK build can differ due to obfuscation, and generated schema whitespace participates in the fingerprint. Record the serving revision and physical phone acceptance separately.

## Screen/audio consent after deployment or recovery

Managed capture consent can appear in `UserNotificationCenter`, separately from
`universalAccessAuthWarn`. After verified capture grants, the TCC helper resolves
only the exact Aglit screen/audio request using its named Allow button, including
pre-existing dialogs and unchanged grants. Never kill UserNotificationCenter or
click unrelated consent windows.

When an authorized recovery promotes a runtime without the normal permission
setup step, run `scripts/deploy/managed-macos-tcc.py
--resolve-capture-prompts-only` inside the original guest as its runtime user.
This verifies existing capture grants and signing identity before consent; it
does not write grants, alter supervisor configuration or restart active work.
Record its receipt and repeat to confirm zero matching dialogs remain. An
accessibility automation denial is a blocker, not permission to dismiss blindly.

Managed bootstrap installs a missing Codex app from the official macOS distributor and verifies its OpenAI signature before atomic activation. Aglit continues to execute its bundled Codex CLI; native desktop/browser helpers and the mandatory Store extension are separate required control resources. Keep installed app/profile state, exact browser-bootstrap version/hash guards and actual control acceptance.

## Ended deployment with retained work

A retained draining generation can still own native I/O, tasks and sessions after
its deployment command has ended. Keep its broad `operationState` active and all
retirement guards unchanged. A newer authenticated supervisor can separately
report `deploymentOperationState`: candidates, mutations, recovery, reaping,
closing or ambiguous runtime state remain active. Missing telemetry is not idle.

Normal reconciliation may release only an expired guest command when its runner
is closed, fresh native telemetry proves no deployment operation, and inventory
still positively identifies the serving and retained draining owners. It records
`retained-work-only`, without declaring those owners stopped or free. If the
loaded controller lacks this telemetry, first assemble the existing signed
service-only controller artifact against its exact immutable baseline, preserving
all non-service manifests and native I/O guards; use the canonical preserving
maintenance path, then normal read-only reconciliation. Do not terminate work to
clear quarantine or use a host installer as a guest-controller artifact.

The service assembler is asynchronous: await `assembleControllerRevision` through
its native child settlement. For normal v2 candidates, retain their original
parent receipt and canonical admitted archive binding; use the existing shared
release validator for a temporary native app, never a fabricated v1 receipt.
Service provenance records each original source, archive checksum and native
admission. Temporary validation payloads close after success or failure; the
original ZIPs and admissions remain unchanged.
