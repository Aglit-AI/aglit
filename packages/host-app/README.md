# Aglit host app

`@aglit-ai/host-app` owns the native controller entry points and VM maintenance tooling. The controller sets up and displays the local mini computer; AI and browser execution run inside the VM. Its setup implementation currently shares the reviewed `customer-*` modules in `packages/desktop-app/electron`.

Build with `pnpm --filter @aglit-ai/host-app run build` (optionally append an absolute output directory). The entry point enters both canonical resource queues, selects production compilation and uses native priority 19; the frozen compiler still verifies the actual leases and source. Package Mac releases with `package:mac` through the required release queues and signing gates. The packaged application contains only the explicit compiled host closure.

[VM maintenance](VM-MAINTENANCE.md) documents operator backup, restore, download and clearing commands. Fleet-specific metadata stays in Pipeline and is never included in the customer host application. These commands require explicit device-operation authorization; installing the app never triggers a backup, restore or clearing operation.

The current rollout installs a pinned, publisher-verified desktop application archive into the VM. Public source repositories and Git-based guest updates are not prerequisites. The Mac archive descriptor `aglit-customer-native-guest-archive-v2` binds the app version, source revision, fingerprint, archive size and SHA-256, and Apple publisher identity without requiring a Git executable or release feed. Windows uses `aglit-customer-windows-native-archive-v2` with the same archive-only approach, retaining the exact Electron, native helper, Chrome extension and Codex executable file hashes. Legacy v1 descriptors remain readable for existing installations.

Team migration must adopt each existing VM on its registered physical host and preserve its device identity, accounts, profiles and active work. Fresh customer provisioning and adoption of an existing managed VM are separate operations; the fresh-guest installer must never overwrite a managed profile.

Windows builds can include `resources/customer-windows-guest-baseline.zip` alongside
`customer-windows-guest-baseline.json` for private rollout. The controller admits
its exact descriptor size and SHA-256 before copying it through the enrolled
VirtualBox guest connection; the guest checks those bytes again before extraction.
No GitHub token or repository account is handed to the guest. A changed existing
archive is preserved and stops setup. Without a bundled archive, the pinned
public HTTPS archive transport remains available; a private GitHub release cannot
be downloaded anonymously.

Opening a Windows mini computer uses VirtualBox's detachable frontend for the
exact VM in the controller's private custody directory. Reopening a running VM
attaches its viewer rather than rebooting it or opening the global VM manager.
Detaching that viewer leaves the VM running. This native viewer remains separate
from the host application's window; embedding the Windows desktop is a further
controller integration step.
