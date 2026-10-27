# Automatic Package CD controller adoption

The canonical Mac LaunchAgent keeps its existing finite invocation of
`package-cd.cjs --config <original-private-config>`. The external entry delegates
to `runController`; manual plan, status, watch, target and Retry invocations keep
their explicit source. Windows retains its existing native controller path.

Before a Mac Host release, check that the effective launcher config supplies
that target's `nativeBuildInput`. A successful private-config run does not
configure the default controller. Missing bindings defer only that Host target
before worker admission or writable target observation; sibling lanes continue.
Descriptor presence still requires ordinary native input validation.

The launcher selects the exact integrated `origin/master` SHA in the original
durable Public API repository. It creates a source-only sparse worktree with
`scripts/dev/create-task-worktree.py` under the existing global heavy reservation
and native guest/original-host capacity guards. It copies no dependencies,
credentials, retained target state, artifact receipts or operator configuration.
The selected source is persisted before the controller starts, and a later
generation must descend from it. Available local objects let an identical
controller closure reuse the selection across unrelated merges. A fetch or
preparation failure retains the selection and refreshes read-only status under
the existing runner singleton; logs identify a fixed preparation step without
printing configuration, credentials or native paths.

One private launcher SQLite lease admits one direct controller child. Its
`--controller-generation` argument and private environment secret bind that
child to the launcher's PID and process birth, configuration bytes, source and
lease. `validateInvocation` removes the environment secret before package work
starts and returns stripped ordinary arguments plus a cooperative `shouldStop`
callback. Reserved coordinators and package workers keep their selected source;
they do not enter the launcher again.

During a pass, an observed merge requests a cooperative SIGTERM drain only when
the controller scripts/parser, deployment/preparation policy or required
manifests change. Browser-only changes keep the active controller running.
Comparison uses existing Git objects with lazy fetching disabled. Missing
objects defer comparison until the finite pass drains naturally; the launcher
never borrows a package child's global lease to fetch. Source preparation then
fetches under its own actual reservation with automatic maintenance and
submodule recursion disabled.

Normal drain never signals a package process group or forces a command to stop.
The launcher waits for its exact child to close, acquires the real runner
singleton and requires no durable unclosed package owner before clearing its
active record. An unresolved active record after a crash, changed source or
unknown native custody holds replacement for inspection. It never infers native
closure from an absent PID, rewrites retained failures, rolls back a selection or
starts an older controller after a newer generation may have written journals.

The initial canonical bootstrap remains an explicitly authorized operation.
Subsequent merged source and ordinary package publication use the same original
operator configuration, release gates, provider approval requirements and
per-command storage guards.
