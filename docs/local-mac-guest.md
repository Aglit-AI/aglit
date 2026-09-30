# Unmanaged Mac local guest

The physical Mac runs the existing Electron application as a local bridge. A separate, user-owned same-OS Tart guest runs Aglit. This path is **not** managed-fleet enrollment or Anywhere Access. It does not clone a fleet image or assign a managed device ID. Existing managed runtimes continue to use their existing settings and remote-access defaults.

```mermaid
sequenceDiagram
    participant UI as Shared setup UI
    participant Host as Host Electron
    participant Tart as Existing Tart VM
    participant SSH as Pinned SSH connection
    participant Guest as Guest Aglit API/UI
    UI->>Host: vmExecution.switchMode(remote, guest)
    Host->>Tart: get/list, run if stopped, ip
    Host->>SSH: verify pinned host key and no managed key
    Host->>SSH: forward guest loopback API to private Unix socket
    Host->>Guest: /health through SSH socket
    Guest-->>Host: localGuestSafe=true
    Host->>UI: starting → ready; isolated guest window
    UI->>Host: vmExecution.switchMode(local)
    Host->>Tart: stop only if started by this host session
    Host->>UI: stopped
```

## UI integration contract

The renderer uses the typed `window.electronAPI.vmExecution` bridge in `src/electron.d.ts`:

- `getStatus(): Promise<{ mode, state, vmId?, error? }>` reads current state. `state` is `stopped | starting | ready | recovering | error`.
- `switchMode({ mode: 'remote', guest: { vmId, sshUser, sshIdentityFile, sshKnownHostsFile, guestApiPort? } })` starts an **existing** VM by exact name and presents its UI in a separate Electron window. Default guest API port is 49117. The identity and pinned known-hosts files must be absolute paths on the physical Mac. An existing known-hosts entry must use alias `aglit-guest-<vmId>`; no first-use trust prompt or password fallback is supported.
- `switchMode({ mode: 'local', vmId? })` closes the bridge and stops the guest only if this host session launched it. `vmId`, when present, must equal the active guest. The guest window closing also stops the owned session.
- `onStatusChanged(callback)` returns an unsubscribe function. `onModeChanged` is the legacy notification and is not a substitute for state/error handling.

Miki owns the shared setup form and should consume this contract rather than invent another VM runner or mutate `runInVirtualMachine` (that setting means managed runtime). Host window, VM status/control, navigation, and notification entry points should use existing monochrome design tokens, not legacy blue overrides. A host task/chat notification subscription and exact guest-scoped deep-link routing are **not yet wired**; do not present them as working.

The schema-first `GET`/`PUT /user/settings/local-guest` route stores an authenticated owner's setup **intent** using the existing OAuth bearer middleware and an owner-bound record. Input fields are `executionTarget` (`vm` or explicit non-isolated `host-test`), optional `vmId`, `employeeName`, optional `ownerEmail` (must equal the verified principal), optional `invitedEmails`, `provider`, `model`, `systemPrompt`, optional `skillIds`, and optional `requestedSharedFolders`. The normalized response includes `remotePublishingEnabled: false`. Other fields, especially credential grants, are rejected before writes. Invited emails do not grant access, skill IDs do not import skills, folder requests do not grant filesystem access, and the provider/prompt are not applied to a running guest by this persistence route. This route has no device ID parameter and does not authorize guest lifecycle actions; the verified principal owns the stored draft on this host. The shared web/mobile caller must use the generated typed client and authenticated bearer context; it must not treat local IPC as a remotely accessible API.

## Security and recovery

Guest bootstrap must set `AGLIT_LOCAL_GUEST=1`, remove any pre-seeded managed identity key and `remoteAccessDeviceId` setting, and leave `AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED` unset. The guest cannot inherit a fleet image's device identity. The remote configuration is disabled by default for this explicit guest mode even when old remote flags are set. A deliberate, separate remote-publishing action would require setting `AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED=1`; the local host controller refuses a remotely publishing guest. The guest `/health` must return `localGuestSafe: true` before the host proxy or UI is exposed. The local host rejects a pre-seeded `app-rsa-key.pem` by pinned SSH check. An already-booting guest could publish before the host's health check if it is misprovisioned; provisioning must enforce the guest flags before first boot.

The host never exposes the guest's raw vmnet address in a browser. SSH pins the guest host key, forwards guest loopback HTTP over a private Unix socket, and the host loopback proxy rejects requests without a random per-session token. Only the isolated guest window injects that token; the renderer never receives it. External navigation and popups are denied. A lost tunnel reports `recovering`; the user can stop and retry after restoring the guest. This implementation does not perform automatic restart after a lost tunnel.

Lifecycle IPC is restricted to the exact host application window. It does not authenticate an owner email or authorize a remote web/mobile principal; it must not be exposed through a public route without a schema-first, deny-by-default owner scope. The SSH identity authenticates the host to the guest, not an invited email as an access grant. No form fields or credential grants are persisted by this lifecycle contract.

## Validation boundary

Focused input and remote-default tests and Electron typecheck cover the bridge. A real start, browser rendering, input, reconnection, task/chat notification delivery, and managed-fleet isolation need a customer-provisioned Tart guest and SSH host-key pin on a Mac with Tart. Do not treat the managed fleet VM as a disposable customer guest or remove its identity key for testing.