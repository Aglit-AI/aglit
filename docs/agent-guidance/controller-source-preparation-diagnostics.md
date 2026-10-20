# Controller source preparation diagnostics

Controller generations materialize the Package CD scripts, report parser and
types, package manifest, shared source/install/deploy helpers and six package
manifests. Browser and workspace sources are unnecessary for this controller
runtime. This reduces materialization; it does not establish why an earlier
checkout failed.

After the mandatory helper finishes, the existing Git worktree lock protects the
generation with reason `Persistent Package CD controller generation` before it
can become ready. Stable launchers also need this ownership protection at install.

Each failed canonical preparation can retain a private `failure.json` in its
existing generation directory. The mandatory worktree helper additionally accepts
`--diagnostics-file` for an exclusive mode-0600, fsynced failure record. Records
contain only fixed operation/cause/detail labels, bounded elapsed time, timeout
and exit status; raw Git output, arguments, environment and credentials are not
persisted. The controller validates these fields before emitting a bounded status
line. Capacity reason and native closure uncertainty remain distinct from a Git
timeout. Inner diagnostics cannot clear outer native uncertainty or claim outer
command closure.

The Git subprocess timeout remains 60 seconds, and all existing source custody,
mandatory sparse profile, original-host capacity and native closure guards remain
in force. Existing partial generations and index locks are retained for their
owner; these diagnostics do not authorize replay, cleanup or manual checkout.
