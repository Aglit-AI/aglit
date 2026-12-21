# SSH deployment and generation cleanup

## Resolve transport before credentials

Read the requested device's current registry entry: `runtimeTarget`, `rolloutHostDns`,
`dns`, `vmName`, and enrolled device identity. Physical host SSH and guest login are
separate boundaries. A PowerShell Direct credential rejection does not mean host SSH
failed or that every recovery path is unavailable. Preserve a working registered host
SSH key; do not replace its account with a generic provisioning username.

For Eglit, the registered transport at the October 2026 incident was
`shiki@allens-windows.<tailnet>.ts.net`, targeting Hyper-V `Aglit-Windows-VM`.
Re-resolve the registry before use. Discover its current guest address with
`Get-VMNetworkAdapter -VMName <registered-vm>`; never persist a dynamic guest IP.
The app belongs inside that guest, not on the physical host.

Use `ssh -o BatchMode=yes -o ConnectTimeout=8 <registered-user@host>` for the
existing key-based host transport. On Mac hosts, if Tart exec/vsock fails, resolve
`<installed-tart> ip <registered-vm>` and use host SSH followed by guest SSH with
its existing enrolled key. Tart's installed path varies by host; do not assume
`/opt/homebrew/bin/tart` exists everywhere.

A managed device's DNS name can identify its physical host rather than the
registered Tart guest. Resolve that original VM's current `tart ip` on its
authenticated host before choosing the guest destination; preserve the DNS
fallback when address discovery is unavailable. Use an existing enrolled guest
pin (`aglit-managed-<vm>.known_hosts` or `aglit-host-<vm>-known_hosts`, alias
`aglit-guest-<vm>`) with strict host-key checking when present. Reject an unsafe
pin or key mismatch; never rewrite the registry, pin or global SSH alias to make
an update pass. The app's RSA device identity is distinct from its host-to-guest
SSH key. Miki's original host key authenticated its `tahoe-base` guest at the
discovered vmnet address even though an app-identity SSH probe was denied.

For Windows, use host SSH to execute the committed PowerShell installer/probe.
When PowerShell Direct fails, check the existing enrolled guest SSH or scoped recovery
configuration before requesting user intervention. A reachable port is insufficient:
verify the authenticated account and device. A recovery SSH service may require a
specific enrolled key, runtime user and forced command; it is not a general shell.
Read its existing grant/configuration and preserve its action restrictions. The verified
Eglit recovery route is on Mike’s guest in
`~/.ssh/aglit-managed-recovery/aglit-recovery-ecc0ab8810cb1ebf/config`; invoke
`ssh -F <that-config> aglit-recovery-ecc0ab8810cb1ebf health` from that guest.
It authenticates the Windows runtime account `User`, not provisioning user `aglit`.
Do not infer missing enrollment from a lookup that omits the `aglit-recovery-` prefix.
For its existing `allowRepair` grant, the handler accepts
`exec ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", "<base64 UTF-16LE script>"]`.
Each call is bounded to 30 seconds and the handler kills its owned command tree on
timeout; do not run a long installer synchronously through that handler. Its sanitized
environment omits `APPDATA`: resolve `USERPROFILE\AppData\Roaming` explicitly.
Never copy another employee's private key or broaden SSH authorization to bypass rejection.

Private read-only bridge scripts can require a fixed stdout result prefix. The existing
October Mac observer consumes `AGLIT_OBSERVE:` from its guest program; the original
physical JSON helper consumes `AGLIT_TASK_JSON:`, and its enrolled second hop consumes
`GUEST_JSON:`. Preserve the exact helper's framing and strip its prefix once before
JSON decoding. A missing prefix or a local probe assertion is not evidence that the
device is offline or SSH credentials failed. First prove a tiny framed, read-only
result through the same original enrollment, then add the bounded product projection.

Try only the assigned credential and explicitly confirmed configured credential through
the supported probe. Do not enumerate passwords, reset accounts, or repeatedly ask for
the same credential. Continue authorized independent deployment/cleanup while one
boundary is unavailable. Report the exact failing boundary and verified alternatives;
never describe a default password as a saved account credential.

Large managed policy bundles belong in the existing stdin envelope, not the SSH command or process environment. A 316 KB command caused Miki's SSH server to reset the connection before Python started; the same four policy digests arrived intact with a 260-byte command and a 422 KB stdin envelope. After a disconnect, inspect original-host process closure, locks, guest generations and active supervisor before retrying; a completed host upload does not prove guest installation.

## Frozen release inputs

Run the normal managed deploy orchestrator from the reviewed committed revision, under
its shared heavy-build lease. Resolve a specific device or authorized cohort. Use the
registered host adapter rather than installing the app on the transport host.

When archiving committed source, keep secret selection outside the archive. Explicitly
point `AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT` and
`AGLIT_MANAGED_DEVICE_IDENTITY_ROOT` at the existing canonical scoped stores. Setting
only the identity root does not configure the account root; missing archived account
files can silently select bootstrap defaults. Never print account envelopes or keys.

Before `--reuse-managed-fast-payload`, verify both `prepared-runtime-payload.json`
`sourceCommit` and the sealed app's `build-info.json` `gitCommit` against the intended
revision. Another owner can replace shared artifacts. A mismatch requires preparing
that release under the lease, not relabeling or deploying the stale payload.

## Retire obsolete processes

Read authenticated controller `/__aglit/deploy/status` immediately before cleanup.
Resolve the active generation, exact obsolete generation root PID, executable path,
creation time, health, and live task/provider/session pins. Request supported cleanup
with `POST /__aglit/deploy/reap` before intervening manually. A success HTTP response
does not prove the old process exited: re-read status and verify the exact PIDs.

Normal cleanup preserves the serving generation and genuine live work in a draining
predecessor. A generation with an old timestamp alone is not disposable. Keep rollback
and durable session/provider pins; use the supported retention collector for files.
Do not delete generation directories, SQLite/WAL files, or runtime/session data manually.

When the user explicitly authorizes stopping a verified obsolete stuck generation,
inventory only that root's descendant tree. Recheck each PID's executable and creation
time immediately before signaling, to reject PID reuse. Stop the exact owned descendants
and root with TERM, wait a bounded interval, and escalate only surviving unchanged
process identities if necessary. Never broad `pkill`, kill by app name, or kill the
serving controller/provider as collateral cleanup. Record affected PIDs and confirm
that original process identities exited, the obsolete supervisor record was reaped,
and active-generation health stayed good. Keep the genuine feature task in a different
older generation running until its work drains unless the user explicitly requests
stopping that task too.

## Prove rollout separately from cleanup

For a macOS candidate that stays `starting` with closed main/remote listeners, inspect
its exact `~/Library/Logs/Aglit AI/deploy-generations/<generation>.out.log` and
`.err.log`, then the controller's configured `AGLIT_BOOTSTRAP_LOG_PATH` (normally
`~/Library/Logs/Aglit AI/managed-controller-bootstrap.log`). A final `require failed`
identifies a fatal entrypoint error; individual `require_error` entries can be caught
optional dependency probes. After console logging is redirected, initialization
errors are written to `~/Library/Logs/@aglit-ai/desktop-app/main.log` instead. Match
timestamps and generation paths before attributing shared-log errors. Inspect these
logs before asking the user to open a viewer or dismiss a native error dialog.

A persisted approval banner can outlive its native request. If Review opens no
request, inspect only the original authenticated conversation's authoritative
`pausedAction` and `pendingApprovals` before retrying. An empty live approval list
does not complete cleanup. Continue the exact existing workflow through Pipeline
without changing its session approval policy; never force `all` to recover it.

Require verified installer success, then independently read the active generation's
immutable app `build-info.json`, controller selection, main/remote health and capture
readiness. A healthy old alias or host PowerShell exit zero is not release success.

Current public updaters journal actual receipt lookups in the original application
profile's `public-update-poll.jsonl` (bounded to about 64 KiB). Read only that fixed
file through the original device's supported bridge. Match start/completion by
cycle ID, running PID, installed source/version and selected repository. Two
completed automatic interval cycles with due times 300,000 ms apart and actual
lookup timestamps establish observed polling; a timer's age, `not-serving`/`busy`
deferral or `unavailable` outcome does not prove a successful GitHub receipt lookup.
The journal's receipt version/source/digest is diagnostic evidence, never release
admission. Prove download/apply separately with the genuine public receipt, native
handoff and actual new serving build. Old installed versions without this journal
remain unverified until equivalent native event evidence or normal Pipeline adoption.
Record target, expected/observed revision, generation, and unresolved gates separately.
Verify a real response/tool and original in-flight history when claiming employee
recovery; service readiness alone does not prove feature completion or low stream latency.
Do not resume explicitly paused tasks as a probe.
