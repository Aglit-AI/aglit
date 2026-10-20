# Stable Package CD entry lifetime

The Mac installer registers its actual source root and `package-cd.cjs` path.
That checkout must outlive every finite LaunchAgent invocation. A missing working
directory prevents launchd from starting Node and therefore produces no new
runner log or status report.

Prepare the reviewed source with the mandatory task-worktree helper from the
original durable repository. Prefer a dedicated location such as
`<stateDirectory>/controller-entry/<reviewedSHA>/source`; keep its configured
operator, target, environment and durable journal bindings. Before replacing the
stopped registration, the installer verifies the clean source, committed entry
files and unchanged Git repository binding, then locks a linked worktree with
reason `Persistent Package CD LaunchAgent entry`. An existing lock is retained;
primary checkouts remain supported. The installer never unlocks or retires it.

Source ownership remains protected when no runner process is active. Controller
generation retention and package output cleanup must preserve the stable entry
separately; successful registration does not make its checkout disposable.
