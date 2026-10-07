# Managed VM restart recovery

An enrolled employee may queue recovery for another employee in the same explicit team using `p1_employee action="restart_vm"`. Agent Settings → Equipment → Restart VM calls the same tool through a serving teammate, so the target guest may be offline.

The physical host runs a scheduled, short-lived Node process every 60 seconds. It initiates HTTPS requests to the public backend; it does not expose a public tunnel, listen for inbound commands, maintain a socket, or run an Aglit agent. Host and guest intentionally share the existing device ID and RSA key. This is the same cryptographic device identity, not a new restricted credential. The recovery API and host program expose only enrolled VM restart operations.

```mermaid
sequenceDiagram
    participant E as Serving team employee
    participant A as Public Aglit backend
    participant H as Physical host
    participant V as Enrolled VM
    E->>A: Signed restart request and stable request ID
    A->>A: Verify device signature and explicit same-team roster
    A-->>E: Queued with five-minute expiry
    H->>A: Signed HTTPS poll every 60 seconds
    A-->>H: Pending request for this device only
    H->>H: Acquire host lock and persist attempt
    H->>V: Stop and start enrolled VM
    H->>A: Signed restart_started or failed outcome
```

## Authorization and state

The consolidated deny-by-default worker authenticates exact recovery routes before guest proxying. Requests with query scope, unknown fields, missing or invalid signatures, ambiguous team assignments, cross-team targets, disabled access or non-VM targets are denied. Enqueue derives the target from the authoritative employee roster. Poll and result derive their target solely from the signed device ID; callers cannot select another guest. No request supplies a host address, VM command, image or arbitrary executable.

A Durable Object per target serializes admission, outcomes and replay protection. Only one restart may be pending; requests expire after five minutes, with five minutes between admitted requests. The bounded idempotency history retains requests for 24 hours. Retries use the same request ID and preserve its original outcome. Signature nonces are bounded and expire; polling does not create an object per nonce.

The host persists an attempting marker before a hypervisor side effect. A lost acknowledgement retries the outcome without repeating the restart. A crash with an uncertain attempt reports failed rather than risking a second restart. This deliberately prefers at most one attempt to an automatic reboot loop. Outcome restart_started means the hypervisor reported the enrolled VM running; verify guest and agent health separately.

## Provisioning and maintenance

The managed Mac deployment adapter provisions a LaunchAgent after verified guest promotion using its existing local/SSH host transport and identity payload. The Windows host install runner provisions a Scheduled Task after verified guest installation. Both copy the VM's existing key into a private host recovery directory and preserve other VM mappings when deploying a subset. Deployment config and key material travel through the existing authenticated provisioning path, never logs.

Hosts require Node and the enrolled hypervisor: Tart on macOS, or PowerShell with Hyper-V permissions on Windows. The scheduled process and deployment adapter must run under the same physical-host account. Host config and keys live under `~/.aglit-vm-recovery` (the Windows user profile equivalent), with protected permissions. The scheduler runs every minute, including while the guest is unavailable. A sleeping, disconnected or powered-off host cannot poll.

The poller and managed deployments share the atomic `operation.lock` directory in that recovery root. Contention skips a poll or rejects a concurrent deployment. A stale lock is never stolen by age: verify the former operation stopped before removing that exact directory through authorized maintenance. Preserve other guests, guest disk/images, browser profiles, and task pauses.

The shared root workspace device health skill contains the on-demand restart procedure. It is inherited by all workspace roles, including Squad and Demo, without requiring agent-specific prompt copies. Sharing guidance does not broaden same-team authorization.

## Validation and release boundary

Run the serial focused tests:

```sh
NODE_ENV=test node --test --test-concurrency=1 packages/public-api/src/worker/vm-restart.test.cjs scripts/deploy/managed-vm-recovery.test.cjs scripts/deploy/managed-vm-recovery-native.test.cjs packages/desktop-app/src/components/chat/dialog/EquipmentRestartButton.test.cjs
```

The tests use real RSA signatures and mocked hypervisor execution. They must never restart a real VM. Native scheduler/permissions checks, actual Tart/Hyper-V recovery, other-guest continuity and rendered Equipment acceptance belong to an explicitly authorized rollout. Deploy the worker migration, serving employee tool/UI, host scheduler and shared workspace guidance together; a source change does not prove installed availability.

Implementation verification on 2026-10-07: all 23 focused tests passed; the scoped backend TypeScript check, Node/Python/Bash syntax checks and `git diff --check` passed. Full application typechecks, native PowerShell parsing, real hypervisor execution and rendered product acceptance were not performed. No scheduler was installed and no VM was restarted. Canonical task tracking was unavailable with HTTP 500 (`Workspace device assignments could not be loaded`); no ticket was invented.
