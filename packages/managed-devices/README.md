# Managed Devices

Repo-local operational package for managed demo devices.

The package owns local managed-device secret material under `packages/managed-devices/secrets/`. That directory is gitignored and should contain only locally restored copies from Google Secret Manager.

Local secret layout:

- `secrets/identities/<deviceId>/app-rsa-key.pem`
- `secrets/accounts/<deviceId>/accounts.json`

Secret Manager defaults:

- Project: `peak-tide-473203-f4`
- Device identity prefix: `aglit-managed-device-identity`
- Account credential prefix: `aglit-managed-device-accounts`

Common commands:

```sh
pnpm --filter @aglit-ai/managed-devices run identities:restore -- --tags canary
pnpm --filter @aglit-ai/managed-devices run accounts:download -- --tags canary
pnpm --filter @aglit-ai/managed-devices run accounts:check -- --tags canary
pnpm --filter @aglit-ai/managed-devices run deploy:demo
```

Use `AGLIT_MANAGED_DEVICES_SECRETS_ROOT` only for temporary test roots.

## Manager SSH diagnostics

Managed guests may have no direct tailnet route even when the operator can reach
their physical hosts. Do not disable SSH host verification or copy an operator's
private SSH key into a manager guest. The managed recovery setup provides a
dedicated, explicitly authorized diagnostic grant over the existing pinned
operator SSH transport. It runs on the target guest, not the physical host.

```sh
pnpm --filter @aglit-ai/managed-devices run recovery:ssh:setup -- \
  --target-device-id 6274c588cc041450 \
  --manager-device-id 17c125cde5b5f413 \
  --manager-ssh-host admin@192.168.64.2 \
  --manager-jump-host allen@aglit.ai \
  --manager-host-key-alias mike-managed-guest \
  --port 55369
```

This command is an operator provisioning action requiring explicit authorization;
registry IDs and reporting relationships are not authentication. Both running app
public keys must match the selected registry identities before keys are installed.
The existing operator SSH trust must already pin the manager guest and jump host.
The manager generates a new recovery key locally; its private key stays there.
The target adds only that public key with `restrict`, loopback source restriction,
and a forced diagnostic handler. A pinned target host key reaches the manager
through the authenticated operator connection. No new public HTTP API is added.

```mermaid
sequenceDiagram
  participant Operator
  participant Target as Target guest
  participant Manager as Manager guest
  Operator->>Target: Explicit scoped provisioning grant
  Target->>Manager: Existing pinned SSH; verify seeded app public identity
  Manager-->>Target: Dedicated recovery public key
  Target->>Target: Restrict key to fixed diagnostic actions
  Target->>Manager: launchd maintains reverse listener on 127.0.0.1
  Manager->>Target: SSH with dedicated key and pinned host identity
  Target->>Target: Forced command validates exact action before execution
  Target-->>Manager: Bounded JSON diagnostics; local bounded audit
```

Setup prints the manager command. For the example above, run from Mike using
`p1_terminal` action `type` in the existing task, with `submit_command: true`:

```sh
ssh -F ~/.ssh/aglit-managed-recovery/aglit-recovery-6274c588cc041450/config aglit-recovery-6274c588cc041450 health
```

The exact allowed commands are `health`, `identity`, `disk`, `memory`, and
`processes`. Shell commands, extra arguments, SCP/SFTP, PTYs, and port/agent/X11
forwarding are denied. Process output includes executable names, not command
arguments, and is bounded to the 40 highest RSS processes. Diagnostic subprocesses
have deadlines; the audit rolls at 256 KiB. Reuse the task's terminal stream as
proof rather than creating a new provider or task.

The target's `ai.aglit.managed-recovery.<managerDeviceId>` LaunchAgent reconnects
after connection loss with SSH keepalives and launchd backoff. It requires the
target user's GUI login session and existing operator SSH credential; it is not
an offline VM boot/host recovery channel. Grant state and bounded audit live at
`~/.aglit-ai/managed-recovery/<managerDeviceId>/`. Setup verifies actual SSH
identity diagnostics before reporting success. Repeating setup fails closed.
Revoke by rerunning the exact setup command with `--revoke`; target authorization
is removed first, the callback stops, and the manager's dedicated key is deleted.
Existing unrelated SSH authorization and tunnel processes are preserved.

These are OS-account diagnostic grants. A manager role alone never installs a
grant; changing reporting relationships does not automatically revoke an existing
operator grant. Revoke explicitly when removing that authorized device access.
Use existing signed cross-device `p1_task` pause/continue for task recovery.
Process termination, filesystem writes, app deployment, and arbitrary remote
shell access are outside this diagnostic capability and are not implied by a
successful health check.
