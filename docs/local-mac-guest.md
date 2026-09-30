# Unmanaged Mac local guest

The physical Mac runs the existing Electron application as a local bridge. A separate, user-owned same-OS Tart guest runs Aglit. This path is **not** managed-fleet enrollment or Anywhere Access. It does not clone a fleet image or assign a managed device ID. Existing managed runtimes continue to use their existing settings and remote-access defaults.

**Activation is currently unavailable.** The host controller rejects guest start after input validation and before filesystem access, Tart invocation, SSH, or status transitions. No environment flag or renderer option bypasses this gate. The lifecycle sequence below describes the reserved implementation, not an enabled journey. Replace the gate only after protected host enrollment, private inference transport and owner-bound grants, preboot provisioning, and live publisher attestation have passing integration evidence. SSH shell environment and configuration-based health alone cannot authorize activation.

```mermaid
sequenceDiagram
    participant UI as Shared setup UI
    participant Host as Host Electron
    participant Tart as Existing Tart VM
    participant SSH as Pinned SSH connection
    participant Guest as Guest Aglit API/UI
    UI->>Host: vmExecution.switchMode(remote, guest)
    Host->>Tart: get, run if stopped, ip
    Host->>SSH: pin host key, refuse managed key, and require remote-disabled guest env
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

The schema-first `GET`/`PUT /user/settings/local-guest` route stores an authenticated owner's setup **intent** using the existing OAuth bearer middleware and an owner-bound record. Input fields are `executionTarget` (`vm` or explicitly non-isolated `host`), optional `vmId` (VM only), `employeeName`, optional `ownerEmail` (must equal the verified principal), optional `invitedEmails`, `provider`, `model`, `systemPrompt`, optional `skillIds`, and optional `requestedSharedFolders`. Both targets require the same setup fields. The normalized response includes `remotePublishingEnabled: false`. Other fields, especially credential grants, are rejected before writes. Invited emails do not grant access, skill IDs do not import skills, folder requests do not grant filesystem access, and the provider/prompt are not applied to a running guest by this persistence route. This route has no device ID parameter and does not authorize guest lifecycle actions; the verified principal owns the stored draft on this host. The shared web/mobile caller must use the generated typed client and authenticated bearer context; it must not treat local IPC as a remotely accessible API. The `None` device choice is intended for sign-in/connect-existing-devices only: it must not PUT this route, launch a guest, start a host employee, or register a local device. The host handoff is not implemented yet. Local host OAuth exists in `useAuth` and `SettingsLoginDialog`; existing remote-device selection is in the separate `RemoteScopedApp` bootstrap. Do not enable `None` until a typed host callback connects those surfaces without bypassing either authentication flow, and a real device-selection journey passes.

## Security and recovery

Guest bootstrap must set `AGLIT_LOCAL_GUEST=1`, remove any pre-seeded managed identity key and `remoteAccessDeviceId` setting, and leave `AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED` unset. The guest cannot inherit a fleet image's device identity. The remote configuration is disabled by default for this explicit guest mode even when old remote flags are set. A deliberate, separate remote-publishing action would require setting `AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED=1`; the local host controller refuses a remotely publishing guest. Before opening the SSH tunnel, the host runs a pinned SSH preflight that requires no `app-rsa-key.pem`, `AGLIT_LOCAL_GUEST=1`, publishing unset or false, empty `AGLIT_REMOTE_ACCESS_DEVICE_ID`, and unmanaged device/runtime flags. The guest `/health` must then return `localGuestSafe: true` before the host proxy or UI is exposed. A misprovisioned guest can still publish during boot before that SSH preflight; provisioning must enforce the guest flags before first boot.

The host never exposes the guest's raw vmnet address in a browser. SSH pins the guest host key, forwards guest loopback HTTP over a private Unix socket, and the host loopback proxy rejects requests without a random per-session token. Only the isolated guest window injects that token; the renderer never receives it. External navigation and popups are denied. A lost tunnel reports `recovering`; the user can stop and retry after restoring the guest. This implementation does not perform automatic restart after a lost tunnel.

The SSH preflight reads the SSH shell's environment, which can differ from the environment of the guest Aglit process started by launchd. It rejects publishing values other than unset or explicit false values, and rejects either remote-access or managed device IDs. It is not an attestation of active tunnel, registration, or desktop-publisher state. The outstanding security gate requires provisioning before the first boot and a check of the actual running guest before exposing its UI; the current preflight and `/health` checks do not satisfy that gate.

Lifecycle IPC is restricted to the exact host application window, its top frame, and the expected local API or development renderer origin. The frame URL must still match the window's current URL. A remote page loaded into that window cannot invoke guest lifecycle control. IPC does not authenticate an owner email or authorize a remote web/mobile principal; it must not be exposed through a public route without a schema-first, deny-by-default owner scope. The SSH identity authenticates the host to the guest, not an invited email as an access grant. No form fields or credential grants are persisted by this lifecycle contract.

On a fresh unmanaged physical host, remote feature and tunnel defaults are off. The managed runtime retains its prior default, and an explicit `AGLIT_REMOTE_ACCESS_ENABLED=1` remains an independent opt-in for an unmanaged host. The local guest's separate publishing switch still defaults off even when legacy remote flags are set. These configuration gates prevent a new local host/guest from silently starting a tunnel; they do not certify that an already-running guest has no previously registered tunnel.

Local model accounts belong to the separate backend account-vault contract. The authenticated owner is `matchingSession.user.id` from the validated active OAuth session, carried as `req.userId`; email, device IDs, and caller-provided owner fields cannot substitute for that principal. The current setup intent has provider/model strings but no account reference or enrollment flow. Account enrollment must use a protected host-local runtime API and isolated CLI login, with only opaque account references and registered models exposed to setup. Credential material must not pass through the public worker. Keep setup gated until the generated local account API, key provisioning, and reference validation are integrated.

## Host enrollment integration prerequisite

The backend checkpoint `b0ae954b41af2eafb28c938562baf792948c2c02` defines an unmounted `GET`/`POST /local-model-accounts` contract in `packages/types/schema/runtime-api.openapi.yaml`, with `createLocalModelAccountsRouter` in `api/src/routers/local-model-accounts-router.ts`. It requires a loopback socket, private local SDK authorization, and active OAuth with matching session user ID. POST accepts only `{ provider: 'codex' | 'grok', loginSessionId: UUID }`. Injected dependencies must supply a protected vault and an owner/provider-bound single-use login consumer; those implementations and protected key provisioning are not supplied by the router. Reserve a local-main-API mount only; do not mount it on the public API or remote-access proxy. Review the generated client/route metadata and production authorization denial coverage before mounting. The host has not integrated this checkpoint.

The existing `GET`/`PUT /user/settings/local-guest` route remains an OAuth-authenticated draft route only. It does not establish local transport ownership, enroll accounts, grant model access, or attest a guest. Enrollment does not itself authorize guest start or inference.

The host can derive the enrollment owner from an active, validated `oauthAuth` session's `user.id` (`req.userId`) and require that owner to match the stored `ownerUserId`. Email-only signed worker assertions do not carry this principal and must fail closed. The enrollment endpoint additionally needs a private host-local transport boundary: authenticated local SDK authorization or exact trusted host-window IPC, with no public-worker or remotely forwarded mounting. OAuth alone and caller-supplied loopback, device, owner, account-pool, or model headers are not proof of local device scope. Existing draft authentication must not be described as that second boundary.

The proposed custody policy keeps the sealed account vault, its separately provisioned key, isolated provider login homes, and gateway signing key on the unmanaged physical host. Setup and the guest receive only opaque account references and backend-registered model metadata, never provider credentials or the signing key. The guest-to-host private inference transport and owner-bound session grant are not yet implemented; the existing host-to-guest UI tunnel does not supply them. Guest launch remains gated on preboot provisioning and live publisher attestation.

The current Codex adapter consumes `AGLIT_LOCAL_MODEL_PROXY_BASE_URL` and `AGLIT_PROXY_DUMMY_TOKEN` through the Aglit model-provider configuration, but that token is not an OAuth owner grant. The backend currently supports signed dispatch v2 with `x-aglit-authenticated-user-id` and pool `local:<ownerId>` bound into the canonical RSA-SHA256 signature alongside method, path, timestamp, nonce, worker ID, and body hash. Host integration must establish a backend-authoritative, revocable session-to-owner/account/model binding before its local gateway signs requests. Do not let a renderer or guest supply authoritative owner/pool headers, reuse a fleet identity key, enable unsigned requests, or fall back to public/shared accounts. The local gateway issuer, protected key provisioning, exclusive local signer trust, expiry/replay enforcement, and actual harness grant issuance require backend integration and focused denial proof before this contract is callable.

## Validation boundary

Focused input, remote-default, and HTTP auth tests and Electron typecheck cover the bridge. A real start, browser rendering, input, reconnection, task/chat notification delivery, and managed-fleet isolation need a customer-provisioned Tart guest and SSH host-key pin on a Mac with Tart. No offline preboot attestation or live guest tunnel/registration inspection is implemented yet; a guest that was misprovisioned could publish before `/health` is checked. Do not treat the managed fleet VM as a disposable customer guest or remove its identity key for testing. Keep customer guest launch disabled in setup until provisioning and runtime attestation are implemented and the real journey is proven.
