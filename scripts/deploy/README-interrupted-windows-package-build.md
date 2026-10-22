# Interrupted Windows Desktop build handoff

`inspect-interrupted-windows-package-build.cjs` admits one original Windows
`desktop-app-win` target for a **new full source cycle**. It does not retry,
publish, settle, or delete the interrupted build. Its old checkout, operation,
selected receipt, and outputs remain untouched; the old state and configuration
are retained byte for byte in a private archive.

The closed request binds the original private configuration, state, run,
attempt, operation, receipt, original host/SID, disabled original scheduled task
and action, existing queue, and a distinct clean helper-created worktree. The
original `aglit-interrupted-windows-package-build-new-source-request-v1` requires
a genuinely blocked attempt with its recorded nonzero exit and completion time,
and a different descendant source. The separate
`aglit-interrupted-windows-package-build-running-attempt-request-v1` requires the
actual last attempt to remain running, with `exitCode` and `completedAt` both
explicitly null in the request and retained attempt. Only this variant permits
the same source commit in the distinct fresh root. Neither variant invents
terminal metadata or changes the original run, attempt, operation or outputs;
the old outcome and historical descendant closure remain unknown.
The running-attempt request also pins `taskLauncherSha256` and `taskDataSha256`
to the reviewed original `no-console-launcher.py` and `no-console-launch.json`
in the configuration parent. Only the measured Python wrapper is accepted;
the native task must use fixed `C:\Python314\pythonw.exe` and that exact quoted
launcher path. Both private files stay held and rechecked. Closed launch data
must retain the exact hidden native PowerShell flags and original encoded
Package CD runner/configuration/Node binding. This admits inspection of the
existing no-console schedule; it does not run or replace the launcher. The
terminal-attempt request retains its original direct PowerShell task contract.
The existing native input must first pass normal `admit` at
the new source. A separately authorized protected standing publication policy
must already bind the new root and exact input; no old receipt or build seal is
copied. All later normal build, inspection, signing-policy, source, permission,
verification, and publication gates remain authoritative. Public Git administration files may use
Windows cloud placeholders: they retain bounded same-fd/hash/stamp checks and
exact Git HEAD, branch, ancestry, common-repository, origin and clean-source
checks before and after inspection. Native reparse denial continues to protect
private inputs and the fresh source root; it is not applied to public Git-admin
ancestors.

Run `--inspect <private-request> --request-sha256 <sha256>` first. After reviewing
that exact plan, `--apply` uses the same arguments under the original exclusive
queue. Its isolated `state/interrupted-build-handoffs/<request-sha256>` archive
uses the already-protected state parent and leaves legacy recovery directories
untouched. It writes a private intent, retains each original metadata file by a
held-handle no-overwrite rename, and creates the new files with an explicit
owner/SYSTEM protected DACL before writing. The new state is only
`waiting/build/capacityBeforeFetch` with no completed stages or old execution.
The unchanged original controller performs its normal fetch and creates a new
execution; this adapter never marks a command closed or a stage successful.

The two metadata replacements are deliberately not represented as transactional.
Any failure preserves its partial archive and stops. There is no rollback,
automatic replay, source checkout mutation, task enable, build launch, or
publication action. The task must remain disabled until the operator has a
complete handoff receipt and exact current config/state/archive readbacks.
Historical descendant closure, global process completeness, and data-mapping
closure are not claimed or required to modify the fresh, separately owned lane.
