# Aglit host app

`@aglit-ai/host-app` owns the native controller entry points and VM maintenance tooling. The controller sets up and displays the local mini computer; AI and browser execution run inside the VM. Its setup implementation currently shares the reviewed `customer-*` modules in `packages/desktop-app/electron`.

Build with `pnpm --filter @aglit-ai/host-app run build` (optionally append an absolute output directory). The entry point enters both canonical resource queues, selects production compilation and uses native priority 19; the frozen compiler still verifies the actual leases and source. Package Mac releases with `package:mac` through the required release queues and signing gates. The packaged application contains only the explicit compiled host closure.

[VM maintenance](VM-MAINTENANCE.md) documents operator backup, restore, download and clearing commands. Fleet-specific metadata stays in Pipeline and is never included in the customer host application. These commands require explicit device-operation authorization; installing the app never triggers a backup, restore or clearing operation.

The current rollout installs a pinned, publisher-verified desktop application archive into the VM. Public source repositories and Git-based guest updates are not prerequisites. The Mac archive descriptor `aglit-customer-native-guest-archive-v2` binds the app version, source revision, fingerprint, archive size and SHA-256, and Apple publisher identity without requiring a Git executable or release feed. Windows uses `aglit-customer-windows-native-archive-v2` with the same archive-only approach, retaining the exact Electron, native helper, Chrome extension and Codex executable file hashes. Legacy v1 descriptors remain readable for existing installations.

Team migration must adopt each existing VM on its registered physical host and preserve its device identity, accounts, profiles and active work. Fresh customer provisioning and adoption of an existing managed VM are separate operations; the fresh-guest installer must never overwrite a managed profile.
