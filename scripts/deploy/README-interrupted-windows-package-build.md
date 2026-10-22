# Interrupted Windows Desktop build handoff

`inspect-interrupted-windows-package-build.cjs` admits one original Windows
`desktop-app-win` target for a **new full source cycle**. It does not retry,
publish, settle, or delete the interrupted build. Its old checkout, operation,
selected receipt, and outputs remain untouched; the old state and configuration
are retained byte for byte in a private archive.

The closed request binds the original private configuration, state, run, terminal
attempt, operation, receipt, original host/SID, disabled original scheduled task
and action, existing queue, and a distinct clean helper-created worktree at a
descendant source. The existing native input must first pass normal `admit` at
the new source. A separately authorized protected standing publication policy
must already bind the new root and exact input; no old receipt or build seal is
copied. All later normal build, inspection, signing-policy, source, permission,
verification, and publication gates remain authoritative.

Run `--inspect <private-request> --request-sha256 <sha256>` first. After reviewing
that exact plan, `--apply` uses the same arguments under the original exclusive
queue. It writes a private intent, retains each original metadata file by a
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
