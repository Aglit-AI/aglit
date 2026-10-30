# Development configuration

Squad members use `allen@aglit.ai`. Preserve existing
`allen@aglit.ai` sessions; use the managed-device setup skill for account
recovery. Authentication alone does not grant access to development secrets.

Development credentials are provisioned from Agle to engineering VMs during
setup/deployment. Employees use that local dev-only copy; they do not need
deployer Keychain access. If the copy is missing or incomplete, ask Agle to copy
the required development settings to the registered employee machine through
the authorized provisioning path. Production credentials remain on Agle.

Fresh worktrees do not inherit ignored configuration. On Agle or a provisioned
employee machine, transfer only the settings required by the current feature
from the existing local development checkout:

```sh
node scripts/dev/env-manager.js export-selected dev --keys KEY[,KEY] --output /private/path/team-development.env
node scripts/dev/env-manager.js install-selected dev --keys KEY[,KEY] --input /private/path/team-development.env
```

Run export in the configured source checkout and install in the owned target
checkout, using the same explicit key list. Do not copy whole environment or
credential files. Delete the private transfer file
after installation; never print values or commit it. The installer preserves
unrelated settings and rejects missing/empty inputs, symlinks and concurrent changes.

Team development settings are backed by `aglit-env-development`; restoring that
source is Agle's provisioning responsibility using its configured authorized
access, not a reason to grant employees deployer credential access.

Use local KV
development when production-backed configuration is unavailable. Production
settings, device identities and signing secrets require separate authorization.

For the loopback shared stack, keep sign-in redirects and Vite HMR on its actual
public origin, normally `http://localhost:8788/`. A blank sign-in page can be a
browser module error: inspect the console before changing authentication.
Shared CommonJS contracts need a declared workspace export and Vite dependency
optimization when a web surface imports them.

Keep SFU application/token pairs together and verify the actual hosted journey;
presence checks alone do not establish credential validity.

Use the configured canonical product origin and registered employee route for
validation, not a renderer/proxy origin. Reuse a compatible healthy stack and
preserve other owners' services. Record observed failures in the task.
