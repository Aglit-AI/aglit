# Windows managed bundles and staging

Measure the complete serialized Windows maintenance bundle when changing its tools.
The installed six-file bundle produced a 109,720-character compressed/base64 control
payload and was rejected by the old 64,000-character ingress limit before device
cleanup. The private-file transport supports a bounded 512,000-character ingress;
the sender and decompressor also cap expanded control at 1 MiB. Preserve private
temporary-file closure and every native cleanup guard. A successful metrics call
does not prove the larger maintenance request fits or reaches its original task.

Managed Windows bundles use `scripts/deploy/remove-managed-windows-deployments.ps1`.
It includes the installer's exact `idle-probe-recovery-<32 hex>` generations, which
previously fell outside the `deploy-...` candidate pattern. Preserve active/rollback,
provider data and native owners even for those recovery copies. Read-only `-DryRun`
now runs exclusive file/directory and Restart Manager mapping checks too. Use
`-CandidatePaths` only for exact entries from its current census, with a small
`-MaxRemovals` batch; other entries remain explicit deferred rows. The existing
installer mutex and a final authenticated selection check after native inspection
remain required. Embedded provider data requires owner-aware migration, never a
forced recursive purge.
The adjacent `inspect-managed-windows-deployment.ps1` runs in an exact owned native
subprocess with a watchdog; a timed-out or incomplete probe preserves the bundle.
Normal Windows deployment must preflight and upload every helper read from the
installer's `PSScriptRoot`; a standalone maintenance bundle does not prove that
transport closure. Parse only valid absolute path literals from the managed startup
script, since Eglit's log strings contain characters illegal in a Windows path.
Full-bundle inspection has a bounded three-minute default after a real cold native
probe exceeded one minute; validate actual admission on the owning device.
Retain its process handle and query the kernel exit status: Iris returned an empty
PowerShell `Process.ExitCode` after a successful probe. Removal persists a private
outside-Git intent before mutation and a completion receipt only after native absence,
with before/after actual free bytes. Preserve incomplete intents for recovery.

Windows installer archives use `scripts/deploy/remove-managed-windows-staging.ps1`.
Generation promotion must invoke it before returning, as well as after legacy readiness;
the old early return left multi-GB tar inputs behind. It takes the existing installer
mutex, requires healthy authenticated runtime state, accepts only exact producer-named
archives with terminal install results, and rechecks native process references while
holding the archive's exclusive delete handle. Keep unknown/unfinished archives and
their diagnostic payloads/results/logs. Use its read-only `-DryRun` before a bounded
manual recovery pass and retain actual free-byte changes outside Git.

For explicitly requested Windows capacity recovery, the bundle collector's manual
`-ProgramCompressionOnly -CandidatePaths <exact-bundle>` mode preserves the bundle
and its embedded provider homes while compressing only `resources/app.asar`.
Preview with `-DryRun` first. It retains the existing installer mutex and fresh
serving/rollback/session/process guards, inspects native references to the program
resources, and requires an unchanged single-link native file ID, hash, length and
modification time. Keep its intent/completion and actual free-byte delta. It uses
classic NTFS compression; do not substitute `/EXE` WOF compression, which can add
reparse points and alter later retention admission. An incomplete compression
intent is protected and must be reconciled before retrying. This mode does not
delete a bundle, move provider history, or change normal deployment retention.
The manual compression mode also accepts up to eight exact selected legacy names
directly below `generations`; normal removal keeps its producer-name admission.
Iris's three `iris-load-profile`, `iris-maintenance` and `iris-startup-fix` copies
predate that naming policy and contain provider homes. Preserve those homes and
qualify each exact program through the same native and live-owner guards.

Joe's original physical host retained 448 identical Pipeline PowerShell control
wrappers using 24.6 GB private memory. Their decoded program exactly matched the
Hyper-V bootstrap; the original wrapper waited for stdin EOF before parsing its
single JSON input line. Native qualification showed that the newline-framed
wrapper completed while stdin remained open, while the original required EOF;
both owned qualification children then closed normally. Preserve the 128,000
character ingress bound and fixed public error classification. A merged source
fix does not update existing listeners or close old shells. Recover only a frozen
original host/SID/birth/command/logon/child cohort through held native process
handles; a live or unknown SSH ancestor protects the entire group.
