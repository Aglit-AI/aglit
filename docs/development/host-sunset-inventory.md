# Host sunset inventory (phase 1)

File-by-file inventory for [Sunset the Host app](host-sunset-plan.md). Read-only pass:
no source file was changed or deleted. Measured on master at `ed8ba37124aa` (2026-11-25).

Scope: all of `packages/host-app` and `packages/host-setup-shared`, plus the guest-side
files in `packages/desktop-app/electron` and `packages/desktop-app/api/src` whose path
contains customer, guest or mini-computer. 649 files, 6.03 MB of source.

## Headline

| Decision | Files | Source size | Meaning |
| --- | --- | --- | --- |
| KEEP | 268 | 2.36 MB | Needed by a VM computer inside the Desktop app |
| PORT | 69 | 0.70 MB | Behaviour needed, re-expressed in the Desktop shell, UI or store packaging |
| DELETE-NOW | 45 | 0.15 MB | Already unreachable on master |
| DELETE-LATER 1b | 145 | 1.80 MB | Only serves non-Store Host flavors (managed existing-VM, direct Mac, self-update); needs one decision, see "Contradictions" |
| DELETE-LATER 2 | 26 | 0.19 MB | Goes when sign-in happens inside the VM (phase 2) |
| DELETE-LATER 3 | 86 | 0.72 MB | Goes when the VM module and dev flow live in the Desktop app (phase 3) |
| DELETE-LATER 5 | 10 | 0.10 MB | Goes when the Host package is deleted (phase 5) |
| **Total** | **649** | **6.03 MB** | |

Three things to know before reading the tables:

1. **Almost nothing is dead yet.** 222 of the 228 files in `host-app/electron` are reachable from
   the Host build entries in `scripts/compile.cjs`. The strictly dead set is 45 files and
   0.15 MB, and none of it is engine code.
2. **The suspected-dead Mac paths are alive behind build flavors.** `mac-factory`, `tart`,
   `vendor`, `managed-mac-adoption` and `host-generation` are imported by
   `customer-controller-main.ts`, `customer-setup-main.ts` and `customer-mac-guest-custody.ts`.
   They never run in a Store build, but two other flavors still have package scripts. Retiring
   those flavors (step "1b" below) is what frees 1.8 MB.
3. **What survives is about 2.4 MB of KEEP plus 0.7 MB to PORT.** Roughly half of the 6 MB.

How reachability was established: an import graph over the whole repo (static `import`,
`require`, dynamic `import()`, workspace package exports), walked from the build entries, plus a
name and path search over every non-prose file for scripts, schemas and resources that are
loaded by path. Build entries used: `packages/host-app/scripts/compile.cjs` (`src/main.ts`,
`src/preload.ts`, `src/factory-admission.ts`, `src/baseline-admission.ts`,
`src/setup-renderer.tsx`), `scripts/dev.cjs`, `scripts/watch-mac-host.cjs`, the `package.json`
scripts, `.aglit/pipelines.yaml`, and for the Desktop app the entry list in
`packages/desktop-app/scripts/build-electron-main.js`.

## 1. Summary by area and platform

Size in KB. "Shared" means the file serves both platforms.

### host-app/electron (228 files, 2.92 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 33 | 444.5 | 46 | 532.2 | 11 | 89.5 |
| PORT | 1 | 4.1 | 5 | 106.1 | 19 | 282.0 |
| DELETE-LATER 1b | 32 | 569.5 | 22 | 274.7 | 11 | 128.5 |
| DELETE-LATER 2 | 4 | 25.8 | 7 | 70.6 | 11 | 94.0 |
| DELETE-LATER 3 | 6 | 102.6 | 20 | 197.4 | 0 | 0.0 |

### host-app scripts, dev, native, schema (128 files, 1.03 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 3 | 69.2 | 17 | 70.9 | 0 | 0.0 |
| PORT | 15 | 90.6 | 6 | 31.3 | 5 | 54.0 |
| DELETE-NOW | 5 | 68.4 | 6 | 20.5 | 1 | 11.6 |
| DELETE-LATER 1b | 0 | 0.0 | 23 | 246.4 | 2 | 38.0 |
| DELETE-LATER 3 | 8 | 53.3 | 29 | 219.9 | 7 | 50.7 |
| DELETE-LATER 5 | 0 | 0.0 | 1 | 2.0 | 0 | 0.0 |

### host-app other (src, resources, configs, docs) (34 files, 0.30 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 4 | 2.4 | 3 | 2.5 | 2 | 45.2 |
| PORT | 1 | 18.5 | 2 | 24.9 | 7 | 71.9 |
| DELETE-LATER 1b | 3 | 20.1 | 1 | 0.5 | 0 | 0.0 |
| DELETE-LATER 3 | 1 | 9.3 | 0 | 0.0 | 1 | 0.3 |
| DELETE-LATER 5 | 0 | 0.0 | 0 | 0.0 | 9 | 101.5 |

### host-setup-shared (148 files, 0.96 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 14 | 61.7 | 10 | 32.9 | 76 | 599.6 |
| PORT | 0 | 0.0 | 0 | 0.0 | 8 | 20.1 |
| DELETE-NOW | 0 | 0.0 | 2 | 3.4 | 5 | 24.4 |
| DELETE-LATER 1b | 0 | 0.0 | 13 | 121.8 | 9 | 75.6 |
| DELETE-LATER 2 | 0 | 0.0 | 0 | 0.0 | 4 | 4.5 |
| DELETE-LATER 3 | 0 | 0.0 | 0 | 0.0 | 7 | 13.9 |

### desktop-app/electron guest side (78 files, 0.57 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 4 | 28.9 | 4 | 37.6 | 14 | 126.8 |
| DELETE-NOW | 5 | 2.0 | 12 | 7.8 | 9 | 8.6 |
| DELETE-LATER 1b | 12 | 286.1 | 0 | 0.0 | 14 | 28.0 |
| DELETE-LATER 3 | 0 | 0.0 | 3 | 38.2 | 1 | 10.6 |

### desktop-app/api guest side (33 files, 0.26 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 0 | 0.0 | 6 | 73.7 | 21 | 145.7 |
| DELETE-LATER 1b | 0 | 0.0 | 0 | 0.0 | 3 | 15.6 |
| DELETE-LATER 3 | 0 | 0.0 | 0 | 0.0 | 3 | 20.5 |

### What KEEP is made of in `host-app/electron`

| Future VM-module responsibility | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| VM engine | 9 | 196.0 | 17 | 323.6 | 2 | 14.0 |
| Disk | 3 | 40.0 | 3 | 14.0 | 0 | 0.0 |
| First-boot bootstrap | 17 | 193.1 | 15 | 121.5 | 0 | 0.0 |
| Local transport and viewer proxy | 3 | 10.5 | 10 | 65.3 | 8 | 75.4 |
| Store billing and entitlements | 1 | 4.9 | 1 | 7.8 | 0 | 0.0 |
| Types | 0 | 0.0 | 0 | 0.0 | 1 | 0.1 |

Windows, as asked: the fresh-guest engine is OpenVMM only (`customer-windows-custody.ts` refuses
a retired Hyper-V profile and always returns `openvmm`). Engine plus first-logon bootstrap is
32 files and 0.45 MB, with 3 more disk files. Setup UI and IPC is 5 files and 0.11 MB (PORT).
VirtualBox and Hyper-V survive only in the managed existing-VM flavor (inside the 22 Windows
files and 0.27 MB marked DELETE-LATER 1b) and as
branches inside two KEEP files: `customer-windows-guest-custody.ts` (55 KB) and
`customer-windows-guest-runtime.ts` (136 KB).

Mac: the Store build constructs `CustomerMacStoreCustody` and the Virtualization helper
`native/mac-store-vm-engine.swift`. `customer-tart-bootstrap-client.ts` is KEEP despite its
name: it is the guest-agent channel the Store runtime uses for first boot.

## 2. Per-file table

Size in bytes. "Proof" is the importer or build entry that keeps the file alive, or for
DELETE-NOW the statement that none exists. `(+n)` means n more importers.

### host-app/electron

| Path | Size | Platform | Decision | Reason | Proof |
| --- | --- | --- | --- | --- | --- |
| `host-app/electron/customer-account-discovery.ts` | 4095 | Mac | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | desktop-app/electron/customer-account-discovery.ts; host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-cli-bootstrap.ts` | 6288 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-custody.ts; host-app/electron/customer-mac-store-custody.ts (+1) |
| `host-app/electron/customer-cli-guest-build-info.ts` | 4981 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-download-guest-observation.ts; host-app/electron/customer-guest-model-selection.ts |
| `host-app/electron/customer-codex-command.ts` | 2518 | Mac | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | host-app/electron/customer-controller-accounts.ts |
| `host-app/electron/customer-codex-copy-state.ts` | 3407 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | host-app/electron/customer-provider-copy-state.ts |
| `host-app/electron/customer-codex-login.ts` | 20517 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | desktop-app/electron/customer-codex-login.ts; host-app/electron/customer-codex-command.ts (+3) |
| `host-app/electron/customer-codex-oauth-projection.ts` | 1532 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | host-app/electron/customer-controller-accounts.ts; host-app/electron/customer-oauth-account.ts |
| `host-app/electron/customer-computer-resources.ts` | 1814 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-mac-vendor-consumer.ts; host-app/electron/customer-setup-main.ts (+1) |
| `host-app/electron/customer-computer-setup-terms.ts` | 2507 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-console-navigation.ts` | 831 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | host-app/dev/windows-main.ts; host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-controller-accounts.ts` | 12146 | Mac | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | desktop-app/electron/customer-local-accounts.ts; host-app/electron/customer-controller-main.ts (+2) |
| `host-app/electron/customer-controller-main.ts` | 87192 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-controller-main.ts; host-app/src/main.ts |
| `host-app/electron/customer-controller-preload.ts` | 7939 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-controller-preload.ts; host-app/src/preload.ts |
| `host-app/electron/customer-controller-storage-preparation.ts` | 11275 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-controller-main.ts; host-app/electron/customer-controller-storage.ts |
| `host-app/electron/customer-controller-storage.ts` | 5023 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-computers.ts (+3) |
| `host-app/electron/customer-desktop-development-runtime.ts` | 61269 | Mac | DELETE-LATER 3 | Source-development bridge into the guest; replaced by the Desktop dev flow | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-desktop-source-handoff.ts` | 19346 | Mac | DELETE-LATER 3 | Source-development bridge into the guest; replaced by the Desktop dev flow | host-app/electron/customer-desktop-source-receiver.ts |
| `host-app/electron/customer-desktop-source-receiver.ts` | 10360 | Mac | DELETE-LATER 3 | Source-development bridge into the guest; replaced by the Desktop dev flow | host-app/electron/customer-controller-main.ts; host-app/electron/customer-desktop-development-runtime.ts (+2) |
| `host-app/electron/customer-development-guest-baseline.ts` | 5794 | Mac | DELETE-LATER 3 | Source-development bridge into the guest; replaced by the Desktop dev flow | host-app/electron/customer-controller-main.ts; host-app/electron/customer-guest-baseline.ts (+4) |
| `host-app/electron/customer-development-shell-overlay.py` | 3733 | Mac | DELETE-LATER 3 | Source-development bridge into the guest; replaced by the Desktop dev flow | host-app/electron/customer-desktop-development-runtime.ts |
| `host-app/electron/customer-download-guest-observation.ts` | 29699 | Shared | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-setup-main.ts; host-app/electron/customer-windows-guest-runtime.ts (+1) |
| `host-app/electron/customer-download-observer.ts` | 16418 | Shared | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-controller-main.ts; host-app/electron/customer-public-qualification-driver.ts (+3) |
| `host-app/electron/customer-guest-account-copy.ts` | 11930 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-agent-wire.ts` | 2516 | Mac | KEEP | First-boot bootstrap: guest-agent exec channel used by customer-mac-store-runtime.ts | host-app/electron/customer-tart-bootstrap-client.ts |
| `host-app/electron/customer-guest-archive-identity.ts` | 3751 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-provisioning.ts; host-app/electron/customer-mac-store-custody.ts |
| `host-app/electron/customer-guest-baseline.ts` | 15595 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | desktop-app/electron/customer-guest-baseline.ts; host-app/electron/customer-mac-store-custody.ts (+1) |
| `host-app/electron/customer-guest-browser-bootstrap.ts` | 6526 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-guest-native-bootstrap.ts |
| `host-app/electron/customer-guest-completed-configuration.ts` | 8488 | Shared | DELETE-LATER 2 | Host pushes owner, provider and model into the guest; replaced by setup and sign-in inside the VM | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-configuration.ts` | 8936 | Shared | DELETE-LATER 2 | Host pushes owner, provider and model into the guest; replaced by setup and sign-in inside the VM | desktop-app/electron/customer-guest-configuration.ts; host-app/electron/customer-desktop-development-runtime.ts (+10) |
| `host-app/electron/customer-guest-local-owner.ts` | 4915 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-custody.ts; host-app/electron/customer-mac-store-custody.ts (+1) |
| `host-app/electron/customer-guest-model-selection.ts` | 18049 | Shared | DELETE-LATER 2 | Host pushes owner, provider and model into the guest; replaced by setup and sign-in inside the VM | desktop-app/electron/customer-guest-model-selection.ts; host-app/electron/customer-controller-main.ts (+2) |
| `host-app/electron/customer-guest-native-bootstrap.ts` | 34941 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | desktop-app/electron/customer-guest-native-bootstrap.ts; host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-native-validation.ts` | 3235 | Mac | KEEP | Local transport: pinned SSH channel and phone bridge to the guest | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-phone-bridge.ts` | 5850 | Mac | KEEP | Local transport: pinned SSH channel and phone bridge to the guest | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-release.ts` | 5495 | Shared | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-guest-baseline.ts; host-app/electron/customer-windows-guest-baseline-install.ts |
| `host-app/electron/customer-guest-restore-journal.ts` | 6072 | Mac | DELETE-LATER 1b | Restore journal of the non-Store Mac custody | host-app/electron/customer-mac-guest-custody.ts; host-app/electron/customer-mac-guest-provisioning.ts |
| `host-app/electron/customer-guest-ssh-options.ts` | 1389 | Mac | KEEP | Local transport: pinned SSH channel and phone bridge to the guest | host-app/electron/customer-mac-cli-bootstrap.ts; host-app/electron/customer-mac-guest-disk-growth.ts (+1) |
| `host-app/electron/customer-guest-streamed-repair.py` | 12857 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-guest-streamed-repair.ts |
| `host-app/electron/customer-guest-streamed-repair.ts` | 10185 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-provisioning.ts |
| `host-app/electron/customer-host-before-request.ts` | 1788 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-host-bridge-audit.ts` | 7709 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-sdk.ts |
| `host-app/electron/customer-host-chat-read-observer.ts` | 8589 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-host-chat-read.ts; host-app/electron/customer-host-sdk.ts |
| `host-app/electron/customer-host-chat-read.ts` | 5758 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-host-sdk.ts |
| `host-app/electron/customer-host-computers.ts` | 7708 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-controller-main.ts; host-app/electron/customer-mac-computer-context.ts (+1) |
| `host-app/electron/customer-host-generation-closure.ts` | 5025 | Shared | DELETE-LATER 1b | Warm-generation self-update for non-Store Hosts; skipped for App Store and Microsoft Store (customer-controller-main.ts:222) | host-app/electron/customer-host-generation-native.ts |
| `host-app/electron/customer-host-generation-contract.ts` | 6032 | Shared | DELETE-LATER 1b | Warm-generation self-update for non-Store Hosts; skipped for App Store and Microsoft Store (customer-controller-main.ts:222) | host-app/electron/customer-host-generation-closure.ts; host-app/electron/customer-host-generation-handoff.ts (+5) |
| `host-app/electron/customer-host-generation-handoff.ts` | 21707 | Shared | DELETE-LATER 1b | Warm-generation self-update for non-Store Hosts; skipped for App Store and Microsoft Store (customer-controller-main.ts:222) | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-host-generation-native.ts` | 12782 | Shared | DELETE-LATER 1b | Warm-generation self-update for non-Store Hosts; skipped for App Store and Microsoft Store (customer-controller-main.ts:222) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-generation-handoff.ts (+3) |
| `host-app/electron/customer-host-generation-session.ts` | 5625 | Shared | DELETE-LATER 2 | Copies the Console cookie session into the Host window; gone once sign-in is inside the VM | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-generation-handoff.ts |
| `host-app/electron/customer-host-generation-zip.ts` | 5895 | Shared | DELETE-LATER 1b | Warm-generation self-update for non-Store Hosts; skipped for App Store and Microsoft Store (customer-controller-main.ts:222) | host-app/electron/customer-guest-archive-identity.ts; host-app/electron/customer-guest-streamed-repair.ts (+1) |
| `host-app/electron/customer-host-package.ts` | 27744 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-host-package.ts; host-app/dev/windows-console-ui.ts (+30) |
| `host-app/electron/customer-host-platform.ts` | 3018 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-host-platform.ts; host-app/electron/customer-setup-main.ts (+2) |
| `host-app/electron/customer-host-product-connection.ts` | 729 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-host-chat-read.ts; host-app/electron/customer-host-sdk.ts (+6) |
| `host-app/electron/customer-host-runtime.ts` | 1732 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-host-runtime.ts; host-app/electron/customer-cli-bootstrap.ts (+16) |
| `host-app/electron/customer-host-sdk.ts` | 36857 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/dev/windows-main.ts; host-app/electron/customer-controller-main.ts (+2) |
| `host-app/electron/customer-host-stream-diagnostics.ts` | 14157 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-host-update-custody.ts` | 14859 | Shared | DELETE-LATER 1b | Warm-generation self-update for non-Store Hosts; skipped for App Store and Microsoft Store (customer-controller-main.ts:222) | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-host-vm-control-journal.ts` | 5822 | Shared | KEEP | VM engine: start/stop/restart requests from the guest runtime to the outer app | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-host-vm-control.ts` | 8167 | Shared | KEEP | VM engine: start/stop/restart requests from the guest runtime to the outer app | host-app/electron/customer-controller-main.ts; host-app/electron/customer-profile-platform-adapter.ts (+2) |
| `host-app/electron/customer-host-vm-resources-page.ts` | 4061 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-host-voice-socket.ts` | 7079 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-host-sdk.ts |
| `host-app/electron/customer-host-window.ts` | 10633 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/dev/windows-main.ts; host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-local-os-owner.ts` | 5023 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-local-os-owner.ts; host-app/electron/customer-account-discovery.ts (+16) |
| `host-app/electron/customer-local-setup-storage.ts` | 7260 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-setup-main.ts; host-app/electron/customer-windows-setup-main.ts (+2) |
| `host-app/electron/customer-mac-asif-disk.ts` | 9441 | Mac | KEEP | Disk: ASIF image and guest filesystem growth | host-app/electron/customer-mac-disk-growth.ts |
| `host-app/electron/customer-mac-cli-bootstrap.ts` | 13227 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-custody.ts; host-app/electron/customer-mac-guest-provisioning.ts (+1) |
| `host-app/electron/customer-mac-computer-context.ts` | 4067 | Mac | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-mac-credential-policy.ts` | 1091 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-desktop-credential-store.ts; host-app/electron/customer-mac-factory-consumer.ts (+3) |
| `host-app/electron/customer-mac-desktop-continuation-v3.schema.json` | 14631 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-desktop-credential-store.ts; scripts/deploy/customer-mac-factory-checkpoint.cjs |
| `host-app/electron/customer-mac-desktop-continuation.schema.json` | 14036 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-desktop-credential-store.ts |
| `host-app/electron/customer-mac-desktop-credential-store.ts` | 18193 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-factory-desktop-ssh.ts (+3) |
| `host-app/electron/customer-mac-development-capability.ts` | 2068 | Mac | DELETE-LATER 3 | Source-development bridge into the guest; replaced by the Desktop dev flow | host-app/electron/customer-cli-bootstrap.ts; host-app/electron/customer-controller-main.ts (+5) |
| `host-app/electron/customer-mac-disk-growth.ts` | 23310 | Mac | KEEP | Disk: ASIF image and guest filesystem growth | host-app/electron/customer-mac-guest-disk-growth.ts; host-app/electron/customer-mac-store-consumer.ts |
| `host-app/electron/customer-mac-factory-consumer-v3.schema.json` | 21375 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-contract.ts; scripts/deploy/publish-customer-mac-factory.cjs (+1) |
| `host-app/electron/customer-mac-factory-consumer.schema.json` | 20376 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-contract.ts |
| `host-app/electron/customer-mac-factory-consumer.ts` | 96435 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | desktop-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-mac-factory-contract.ts` | 9095 | Mac | KEEP | VM engine: closed JSON and source parsing reused by the Store custody, consumer and runtime (rename when moved) | host-app/electron/customer-codex-oauth-projection.ts; host-app/electron/customer-guest-phone-bridge.ts (+15) |
| `host-app/electron/customer-mac-factory-desktop-ssh.ts` | 8891 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts |
| `host-app/electron/customer-mac-factory-local-archive.ts` | 6432 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts |
| `host-app/electron/customer-mac-factory-package-admission.ts` | 252 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | desktop-app/electron/customer-mac-factory-package-admission.ts; host-app/src/factory-admission.ts |
| `host-app/electron/customer-mac-factory-recovery.schema.json` | 2101 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts |
| `host-app/electron/customer-mac-factory-runtime-handoff.schema.json` | 2025 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-runtime-handoff.ts |
| `host-app/electron/customer-mac-factory-runtime-handoff.ts` | 1986 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | desktop-app/electron/customer-mac-factory-runtime-handoff.ts; host-app/electron/customer-mac-factory-consumer.ts (+2) |
| `host-app/electron/customer-mac-first-desktop.ts` | 28152 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | desktop-app/electron/customer-mac-first-desktop.ts; host-app/electron/customer-mac-factory-consumer.ts (+1) |
| `host-app/electron/customer-mac-guest-authority.ts` | 13022 | Mac | KEEP | VM engine: start/stop lifecycle and enrollment types (drop the Tart branches when moved) | host-app/electron/customer-desktop-source-handoff.ts; host-app/electron/customer-desktop-source-receiver.ts (+12) |
| `host-app/electron/customer-mac-guest-awake.ts` | 847 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-provisioning.ts; host-app/electron/customer-mac-store-custody.ts |
| `host-app/electron/customer-mac-guest-custody.ts` | 87840 | Mac | DELETE-LATER 1b | Non-Store Mac custody (factory + vendor + Tart); Store runs CustomerMacStoreCustody instead (customer-setup-main.ts:383) | host-app/electron/customer-mac-store-custody.ts; host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-mac-guest-disk-growth.ts` | 7292 | Mac | KEEP | Disk: ASIF image and guest filesystem growth | host-app/electron/customer-mac-store-consumer.ts |
| `host-app/electron/customer-mac-guest-provisioning.ts` | 47980 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | desktop-app/electron/customer-mac-guest-provisioning.ts; host-app/electron/customer-controller-main.ts (+14) |
| `host-app/electron/customer-mac-host-update-guest.ts` | 12699 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-mac-publisher-custody.ts` | 2928 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-mac-store-billing.ts` | 4943 | Mac | KEEP | Store billing and entitlements | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-mac-store-consumer.ts` | 35385 | Mac | KEEP | VM engine: Virtualization-framework VM custody, image pull and enrollment | host-app/electron/customer-mac-store-custody.ts; host-app/electron/customer-mac-store-enrollment.ts |
| `host-app/electron/customer-mac-store-custody.ts` | 35295 | Mac | KEEP | VM engine: Virtualization-framework VM custody, image pull and enrollment | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-mac-store-enrollment.ts` | 8628 | Mac | KEEP | VM engine: Virtualization-framework VM custody, image pull and enrollment | host-app/electron/customer-mac-store-consumer.ts; host-app/electron/customer-mac-store-custody.ts |
| `host-app/electron/customer-mac-store-image.ts` | 19684 | Mac | KEEP | VM engine: Virtualization-framework VM custody, image pull and enrollment | host-app/electron/customer-mac-store-consumer.ts |
| `host-app/electron/customer-mac-store-runtime.ts` | 33213 | Mac | KEEP | VM engine: Virtualization-framework VM custody, image pull and enrollment | host-app/electron/customer-account-discovery.ts; host-app/electron/customer-controller-accounts.ts (+8) |
| `host-app/electron/customer-mac-vendor-console-contract.ts` | 1745 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-mac-vendor-console-rfb.ts; host-app/electron/customer-mac-vendor-console.ts (+1) |
| `host-app/electron/customer-mac-vendor-console-rfb.ts` | 12066 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-mac-vendor-console.ts |
| `host-app/electron/customer-mac-vendor-console.schema.json` | 1224 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-mac-vendor-console-contract.ts |
| `host-app/electron/customer-mac-vendor-console.ts` | 16329 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-mac-vendor-consumer.ts |
| `host-app/electron/customer-mac-vendor-consumer.ts` | 96145 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-mac-vendor-contract.ts` | 4095 | Mac | KEEP | VM engine: pinned vendor image reference used by Store custody | host-app/electron/customer-controller-main.ts; host-app/electron/customer-mac-guest-authority.ts (+6) |
| `host-app/electron/customer-mac-vendor-zip.ts` | 3019 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-guest-native-bootstrap.ts |
| `host-app/electron/customer-managed-mac-adoption.ts` | 24200 | Mac | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled Mac VM); never runs in the Store build | host-app/electron/customer-controller-main.ts; host-app/electron/customer-managed-viewer-authorization.ts (+1) |
| `host-app/electron/customer-managed-mac-pipeline-custody.ts` | 9591 | Mac | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled Mac VM); never runs in the Store build | host-app/electron/customer-controller-main.ts; host-app/electron/customer-managed-mac-adoption.ts |
| `host-app/electron/customer-managed-viewer-authorization.ts` | 6902 | Shared | KEEP | Local transport/viewer proxy: authenticated loopback into the guest runtime | host-app/electron/customer-managed-mac-adoption.ts; host-app/electron/local-mac-guest.ts |
| `host-app/electron/customer-managed-viewer-recovery.ts` | 3246 | Shared | DELETE-LATER 1b | Viewer retry for administratively enrolled (managed) guests | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-mini-computer-menu.ts` | 4678 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/dev/windows-main.ts; host-app/electron/customer-controller-main.ts (+1) |
| `host-app/electron/customer-mini-computers.ts` | 7782 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/dev/windows-runtime.ts; host-app/electron/customer-controller-main.ts (+6) |
| `host-app/electron/customer-oauth-account.ts` | 8123 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | desktop-app/electron/computer-use-oauth-accounts.ts; host-app/electron/customer-controller-accounts.ts (+1) |
| `host-app/electron/customer-profile-platform-adapter.ts` | 7208 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-provider-copy-state.ts` | 6564 | Shared | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-public-qualification-driver.ts` | 7301 | Shared | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-python-source.d.ts` | 223 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | by name: host-app/electron/customer-guest-browser-bootstrap.ts; host-app/electron/customer-guest-native-bootstrap.ts (+2) |
| `host-app/electron/customer-setup-main.ts` | 65236 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | desktop-app/electron/customer-setup-main.ts; host-app/electron/customer-controller-main.ts (+1) |
| `host-app/electron/customer-tart-bootstrap-client.ts` | 25120 | Mac | KEEP | First-boot bootstrap: guest-agent exec channel used by customer-mac-store-runtime.ts | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-store-runtime.ts |
| `host-app/electron/customer-tart-bootstrap-diagnostic.schema.json` | 1189 | Mac | KEEP | First-boot bootstrap: guest-agent exec channel used by customer-mac-store-runtime.ts | host-app/electron/customer-tart-bootstrap-client.ts |
| `host-app/electron/customer-tart-bootstrap-transport.schema.json` | 1942 | Mac | KEEP | First-boot bootstrap: guest-agent exec channel used by customer-mac-store-runtime.ts | host-app/electron/customer-guest-agent-wire.ts; host-app/electron/customer-tart-bootstrap-client.ts |
| `host-app/electron/customer-tart-lifetime-diagnostic.schema.json` | 1484 | Mac | DELETE-LATER 1b | Tart child-process engine; Store uses the Virtualization engine helper (native/mac-store-vm-engine.swift) | host-app/electron/customer-tart-lifetime.ts |
| `host-app/electron/customer-tart-lifetime.schema.json` | 23628 | Mac | DELETE-LATER 1b | Tart child-process engine; Store uses the Virtualization engine helper (native/mac-store-vm-engine.swift) | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-tart-lifetime.ts |
| `host-app/electron/customer-tart-lifetime.ts` | 22049 | Mac | DELETE-LATER 1b | Tart child-process engine; Store uses the Virtualization engine helper (native/mac-store-vm-engine.swift) | desktop-app/electron/customer-tart-lifetime.ts; host-app/electron/customer-mac-factory-consumer.ts (+3) |
| `host-app/electron/customer-tart-runtime.ts` | 5525 | Mac | DELETE-LATER 1b | Tart child-process engine; Store uses the Virtualization engine helper (native/mac-store-vm-engine.swift) | host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-vendor-guest-reopen.ts` | 2939 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-vendor-host-warm.ts` | 4052 | Mac | DELETE-LATER 1b | Direct (Developer ID) vendor-image Host only; Store has its own consumer | host-app/electron/customer-controller-main.ts; host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-windows-accounts.ts` | 26615 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-setup-main.ts (+1) |
| `host-app/electron/customer-windows-acquisition.ts` | 380 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-managed-factory.ts; host-app/electron/customer-windows-qualification-media.ts (+1) |
| `host-app/electron/customer-windows-cli-bootstrap.ts` | 20817 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-codex-command.ts` | 592 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-accounts.ts |
| `host-app/electron/customer-windows-codex-dependency-program.ts` | 5778 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-codex-login.ts |
| `host-app/electron/customer-windows-codex-login.ts` | 8015 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-accounts.ts; host-app/electron/customer-windows-codex-command.ts |
| `host-app/electron/customer-windows-codex-resource.ts` | 2431 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-codex-login.ts |
| `host-app/electron/customer-windows-computer-context.ts` | 2241 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-consomme-media.ts` | 7096 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-custody.ts` | 1845 | Windows | KEEP | VM engine and guest runtime control; contains VirtualBox/Hyper-V branches to drop in phase 1b | host-app/dev/windows-main.ts; host-app/electron/customer-windows-setup.ts |
| `host-app/electron/customer-windows-development-archive-retirement.ts` | 6536 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-development-capability.ts` | 920 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/dev/windows-main.ts; host-app/electron/customer-cli-bootstrap.ts (+3) |
| `host-app/electron/customer-windows-development-contract.ts` | 941 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/dev/windows-main.ts; host-app/electron/customer-windows-development-receiver.ts (+3) |
| `host-app/electron/customer-windows-development-forward.ts` | 19687 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-openvmm-development-forward.ts |
| `host-app/electron/customer-windows-development-generation.ts` | 16803 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-development-observer.ts` | 8052 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-development-receiver.ts` | 7035 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/electron/customer-windows-development-runtime.ts` | 6218 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-development-shell.ts` | 12885 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-development-software-retirement.ts` | 15279 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-development-software.ts` | 18319 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-development-generation.ts; host-app/electron/customer-windows-development-shell.ts (+2) |
| `host-app/electron/customer-windows-direct-stream.ts` | 6853 | Windows | DELETE-LATER 1b | Managed existing-VM flavor support (employee restore, managed SSH, Hyper-V stream) | host-app/electron/customer-windows-managed-direct-program.ts |
| `host-app/electron/customer-windows-disk-growth.ts` | 5629 | Windows | KEEP | Disk: VHDX and guest volume growth | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-setup.ts |
| `host-app/electron/customer-windows-disk-headroom.ts` | 3593 | Windows | KEEP | Disk: VHDX and guest volume growth | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-employee-restore.ts` | 9147 | Windows | DELETE-LATER 1b | Managed existing-VM flavor support (employee restore, managed SSH, Hyper-V stream) | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-guest-baseline-install.ts` | 16644 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | desktop-app/electron/customer-windows-guest-baseline-install.ts; host-app/electron/customer-windows-guest-runtime.ts (+2) |
| `host-app/electron/customer-windows-guest-bootstrap.ts` | 37749 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | desktop-app/electron/customer-windows-guest-bootstrap.ts; host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-chat-identity.ts` | 2787 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-credential-policy.ts` | 1279 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-custody.ts; host-app/electron/customer-windows-guest-runtime.ts (+3) |
| `host-app/electron/customer-windows-guest-custody.ts` | 55078 | Windows | KEEP | VM engine and guest runtime control; contains VirtualBox/Hyper-V branches to drop in phase 1b | desktop-app/electron/customer-windows-guest-custody.ts; host-app/dev/openvmm-custody.ts (+22) |
| `host-app/electron/customer-windows-guest-program.ts` | 3023 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | desktop-app/electron/customer-windows-guest-program.ts; host-app/electron/customer-windows-guest-runtime.ts (+1) |
| `host-app/electron/customer-windows-guest-runtime.ts` | 136024 | Windows | KEEP | VM engine and guest runtime control; contains VirtualBox/Hyper-V branches to drop in phase 1b | host-app/dev/windows-local-application.ts; host-app/electron/customer-controller-main.ts (+5) |
| `host-app/electron/customer-windows-guest-sign-in.ts` | 4534 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-stdin.ts` | 741 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-development-forward.ts; host-app/electron/customer-windows-guest-ui-program.ts (+1) |
| `host-app/electron/customer-windows-guest-ui-native.ts` | 8872 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-ui-program.ts` | 8516 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-guest-ui-native.ts; host-app/electron/customer-windows-openvmm-ui-program.ts |
| `host-app/electron/customer-windows-guest-ui-relay.ts` | 4687 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-guest-ui-program.ts; host-app/electron/customer-windows-managed-guest-program.ts (+1) |
| `host-app/electron/customer-windows-guest-ui-renewal.ts` | 2653 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-ui.ts` | 18632 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-guest-ui-native.ts (+2) |
| `host-app/electron/customer-windows-hidden-guest-task.ts` | 1441 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-cli-bootstrap.ts; host-app/electron/customer-windows-development-observer.ts (+1) |
| `host-app/electron/customer-windows-host-transport.ts` | 4673 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-cli-bootstrap.ts; host-app/electron/customer-windows-guest-runtime.ts (+2) |
| `host-app/electron/customer-windows-iso-cache.cjs` | 7322 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-iso.ts |
| `host-app/electron/customer-windows-iso-cache.d.cts` | 695 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | by name: host-app/electron/customer-windows-iso.ts |
| `host-app/electron/customer-windows-iso-download.ts` | 9907 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-windows-iso-owner.ts` | 1726 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-iso.ts |
| `host-app/electron/customer-windows-iso.ts` | 10452 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-iso-download.ts; host-app/electron/customer-windows-setup.ts |
| `host-app/electron/customer-windows-managed-assets.ts` | 3852 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-employee-restore.ts; host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-managed-direct-program.ts` | 4803 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-managed-guest-ui.ts |
| `host-app/electron/customer-windows-managed-factory-plan.ts` | 12155 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-managed-factory.ts |
| `host-app/electron/customer-windows-managed-factory.ts` | 8327 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-managed-guest-program.ts` | 8403 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-managed-direct-program.ts; host-app/electron/customer-windows-managed-guest-ui.ts (+1) |
| `host-app/electron/customer-windows-managed-guest-ui.ts` | 12376 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-employee-restore.ts (+1) |
| `host-app/electron/customer-windows-managed-hyperv.ts` | 17309 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | desktop-app/electron/customer-windows-managed-hyperv.ts; host-app/electron/customer-controller-main.ts (+3) |
| `host-app/electron/customer-windows-managed-release-guest.ts` | 18376 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-managed-release.ts` | 8282 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-release-check.ts |
| `host-app/electron/customer-windows-managed-vbox-bridge.ts` | 6013 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-employee-restore.ts (+1) |
| `host-app/electron/customer-windows-managed-vbox-programs.ts` | 36860 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-managed-vbox-ui.ts` | 19316 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-managed-guest-ui.ts |
| `host-app/electron/customer-windows-managed-vbox.ts` | 31247 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-employee-restore.ts (+3) |
| `host-app/electron/customer-windows-managed-vm-broker.ts` | 8158 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-windows-managed-hyperv.ts; host-app/electron/customer-windows-managed-vbox.ts |
| `host-app/electron/customer-windows-model-diagnostics.ts` | 22613 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-native-app-connection.ts` | 4564 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts |
| `host-app/electron/customer-windows-native-controls-diagnostic.ts` | 4717 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-native-tab-diagnostic.ts` | 10705 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-native.ts` | 8596 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | desktop-app/electron/customer-windows-native.ts; host-app/dev/windows-codex-resource.ts (+26) |
| `host-app/electron/customer-windows-oauth-accounts.ts` | 4530 | Windows | DELETE-LATER 2 | Host-side provider sign-in and Codex dependency for the Windows guest; moves inside the VM | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-windows-openvmm-answer-cleanup.ps1` | 2163 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-openvmm-answer-media.cjs` | 2142 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-openvmm-assets.ts` | 5868 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/dev/windows-openvmm-assets.ts; host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-openvmm-custody.ts` | 51449 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/dev/openvmm-custody.ts; host-app/electron/customer-windows-custody.ts |
| `host-app/electron/customer-windows-openvmm-development-forward.ts` | 4999 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-openvmm-first-boot-worker.cjs` | 14358 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/electron/customer-windows-openvmm-first-boot.ts |
| `host-app/electron/customer-windows-openvmm-first-boot.ts` | 5651 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-openvmm-guest-ssh.ps1` | 5334 | Windows | KEEP | VM engine: OpenVMM custody, assets and first boot | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-openvmm-ui-program.ts` | 6392 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/customer-windows-original-source-lease.ts` | 4622 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-original-source-node.ts; host-app/electron/customer-windows-original-source-producer.ts (+2) |
| `host-app/electron/customer-windows-original-source-node.ts` | 6442 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-original-source-receiver.ts |
| `host-app/electron/customer-windows-original-source-producer.ts` | 19404 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-original-source-receiver.ts |
| `host-app/electron/customer-windows-original-source-receiver.ts` | 21054 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-original-source-renderer.ts` | 8183 | Windows | DELETE-LATER 3 | Windows source-development and diagnostics bridge; replaced by the Desktop dev flow | host-app/electron/customer-windows-original-source-producer.ts; host-app/electron/customer-windows-original-source-receiver.ts |
| `host-app/electron/customer-windows-postinstall.cmd` | 1372 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | run by hand or documentation only |
| `host-app/electron/customer-windows-private-custody.ts` | 4784 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/dev/windows-main.ts; host-app/dev/windows-profile-acl.ts (+10) |
| `host-app/electron/customer-windows-private-file.ts` | 14905 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/electron/customer-windows-cli-bootstrap.ts; host-app/electron/customer-windows-development-archive-retirement.ts (+19) |
| `host-app/electron/customer-windows-profile-acl.ts` | 4712 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/dev/windows-profile-acl.ts; host-app/electron/customer-host-package.ts (+1) |
| `host-app/electron/customer-windows-qualification-media.ts` | 4740 | Windows | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-windows-read-verifier.ts` | 4942 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/electron/customer-windows-native.ts; host-app/electron/customer-windows-original-source-receiver.ts |
| `host-app/electron/customer-windows-readiness.ts` | 2154 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-reconnect-diagnostics.ts` | 3620 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-record-storage.ts` | 3590 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/dev/windows-main.ts; host-app/electron/customer-windows-accounts.ts (+5) |
| `host-app/electron/customer-windows-release-artifact.ts` | 10702 | Windows | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-windows-managed-release.ts; host-app/electron/customer-windows-release-check.ts |
| `host-app/electron/customer-windows-release-check.ts` | 12342 | Windows | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-release-guest.ts` | 25617 | Windows | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-release-native.ts` | 9328 | Windows | DELETE-LATER 1b | Public GitHub release check and download qualification for the retired direct Host channel | host-app/electron/customer-windows-release-artifact.ts; host-app/electron/customer-windows-release-check.ts |
| `host-app/electron/customer-windows-setup-main.ts` | 58245 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | desktop-app/electron/customer-windows-setup-main.ts; host-app/dev/windows-main.ts (+3) |
| `host-app/electron/customer-windows-setup-storage.ts` | 7564 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-windows-setup.ts` | 34417 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | desktop-app/electron/customer-windows-setup.ts; host-app/dev/windows-main.ts (+2) |
| `host-app/electron/customer-windows-ssh-options.ts` | 522 | Windows | DELETE-LATER 1b | Managed existing-VM flavor support (employee restore, managed SSH, Hyper-V stream) | host-app/electron/customer-windows-managed-guest-ui.ts |
| `host-app/electron/customer-windows-store-billing.ts` | 7827 | Windows | KEEP | Store billing and entitlements | host-app/electron/customer-controller-main.ts |
| `host-app/electron/customer-windows-unattended.xml` | 4358 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | by name: host-app/electron-builder.windows-controller.config.cjs; host-app/electron/customer-windows-guest-custody.ts (+2) |
| `host-app/electron/customer-windows-vhdx-growth.ts` | 4759 | Windows | KEEP | Disk: VHDX and guest volume growth | host-app/electron/customer-windows-openvmm-custody.ts |
| `host-app/electron/local-account-key-store.ts` | 7041 | Mac | DELETE-LATER 2 | Host-side provider account sign-in and copy into the guest; moves inside the VM | desktop-app/electron/local-account-key-store.ts; host-app/electron/customer-controller-accounts.ts (+2) |
| `host-app/electron/local-mac-guest.ts` | 37553 | Mac | KEEP | VM engine: start/stop lifecycle and enrollment types (drop the Tart branches when moved) | desktop-app/electron/local-mac-guest.ts; host-app/electron/customer-controller-main.ts (+12) |
| `host-app/electron/native-assets.d.ts` | 143 | Shared | KEEP | Ambient types for .ps1/.cs text imports used by the engine modules | run by hand or documentation only |

### host-app scripts, dev, native, schema

| Path | Size | Platform | Decision | Reason | Proof |
| --- | --- | --- | --- | --- | --- |
| `host-app/dev/README-packaged-mac-store-guest.md` | 4292 | Mac | DELETE-LATER 3 | Local packaged-baseline guest builder for Mac development; predates CLI install, still described in agent guidance | run by hand or documentation only |
| `host-app/dev/background.ts` | 5193 | Shared | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts; host-app/dev/windows-operation.ts |
| `host-app/dev/local-packaged-customer-guest-builder.config.cjs` | 2738 | Mac | DELETE-LATER 3 | Local packaged-baseline guest builder for Mac development; predates CLI install, still described in agent guidance | by name: host-app/dev/local-packaged-customer-guest.cjs |
| `host-app/dev/local-packaged-customer-guest-input.schema.json` | 735 | Mac | DELETE-LATER 3 | Local packaged-baseline guest builder for Mac development; predates CLI install, still described in agent guidance | host-app/dev/local-packaged-customer-guest.cjs |
| `host-app/dev/local-packaged-customer-guest.cjs` | 16436 | Mac | DELETE-LATER 3 | Local packaged-baseline guest builder for Mac development; predates CLI install, still described in agent guidance | host-app/dev/local-packaged-customer-guest-builder.config.cjs; host-app/dev/prepare-local-mac-store-guest.cjs |
| `host-app/dev/openvmm-custody.ts` | 1023 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/scripts/dev.cjs |
| `host-app/dev/openvmm-vsock-proxy.py` | 3922 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | run by hand or documentation only |
| `host-app/dev/prepare-local-mac-store-guest.cjs` | 4153 | Mac | DELETE-LATER 3 | Local packaged-baseline guest builder for Mac development; predates CLI install, still described in agent guidance | run by hand or documentation only |
| `host-app/dev/profile.ts` | 536 | Shared | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-console-ui.ts; host-app/dev/windows-local-application.ts (+4) |
| `host-app/dev/windows-canary-probe.ts` | 7663 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | scripts/build-windows-canary-probe.cjs entry |
| `host-app/dev/windows-codex-resource.ts` | 4100 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/scripts/dev.cjs |
| `host-app/dev/windows-console-ui.ts` | 2937 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-installer-console.ts` | 12732 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-local-application.schema.json` | 2086 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/dev/windows-local-application.ts` | 4155 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-main.ts` | 30267 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | scripts/dev.cjs entry |
| `host-app/dev/windows-observer-inspector.ts` | 8897 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-canary-probe.ts |
| `host-app/dev/windows-openvmm-assets.ts` | 608 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/electron-builder.windows-controller.config.cjs; host-app/electron/customer-windows-openvmm-assets.ts (+4) |
| `host-app/dev/windows-operation.ts` | 5009 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-packaging-retirement.ts` | 6163 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-product-check.ts` | 32085 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-profile-acl.cs` | 902 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/dev/windows-profile-acl.ps1` | 2270 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-profile-acl.ts |
| `host-app/dev/windows-profile-acl.ts` | 3730 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-runtime.ts |
| `host-app/dev/windows-request-host-close.ts` | 6700 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-runtime.ts` | 3684 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-codex-resource.ts; host-app/dev/windows-main.ts |
| `host-app/dev/windows-store-activate.ps1` | 1086 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/scripts/windows-store-development.cjs |
| `host-app/dev/windows-store-context.ps1` | 2905 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/dev/windows-store-entry.cjs; host-app/scripts/windows-store-development.cjs |
| `host-app/dev/windows-store-entry.cjs` | 6523 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/dev/windows-request-host-close.ts; host-app/scripts/windows-store-development.cjs |
| `host-app/dev/windows-worktree-cleanup.ts` | 8905 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/native/mac-store-billing.cc` | 2369 | Mac | KEEP | Store billing native module | by name: host-app/scripts/build-mac-store-billing.cjs |
| `host-app/native/mac-store-billing.swift` | 7180 | Mac | KEEP | Store billing native module | by name: host-app/scripts/build-mac-store-billing.cjs |
| `host-app/native/mac-store-vm-engine.swift` | 59608 | Mac | KEEP | VM engine: Virtualization-framework helper | by name: scripts/deploy/build-mac-store-runtime.cjs |
| `host-app/native/openvmm-vsock-proxy.cs` | 9292 | Windows | KEEP | Local transport: OpenVMM vsock proxy/relay | by name: host-app/electron-builder.windows-controller.config.cjs; host-app/scripts/build-windows-openvmm-assets.cjs |
| `host-app/native/openvmm-vsock-relay.cs` | 4806 | Windows | KEEP | Local transport: OpenVMM vsock proxy/relay | by name: host-app/electron-builder.windows-controller.config.cjs; host-app/scripts/build-windows-openvmm-assets.cjs |
| `host-app/native/windows-profile-acl.cpp` | 9981 | Windows | KEEP | VM engine: private profile ACL helper | by name: host-app/scripts/build-windows-profile-acl.cjs; host-app/scripts/compile.cjs (+1) |
| `host-app/native/windows-store-billing.cpp` | 10681 | Windows | KEEP | Store billing native module | by name: host-app/scripts/build-windows-store-billing.cjs; host-app/scripts/windows-store-development.cjs |
| `host-app/native/windows-store-billing.manifest` | 443 | Windows | KEEP | Store billing native module | run by hand or documentation only |
| `host-app/schema/customer-windows-guest-credential-policy.schema.json` | 1588 | Windows | KEEP | First-logon bootstrap: guest credential policy | host-app/electron/customer-windows-guest-credential-policy.ts |
| `host-app/schema/host-generation.schema.json` | 27768 | Shared | DELETE-LATER 1b | Warm-generation self-update contract (non-Store) | host-app/electron/customer-host-generation-contract.ts |
| `host-app/schema/host-update-handoff.schema.json` | 11579 | Shared | DELETE-NOW | Unreferenced in code; only a prose mention | none in code; prose mention only in packages/host-app/HOST-UPDATES.md |
| `host-app/schema/mac-app-store-release.schema.json` | 1451 | Mac | PORT | Mac App Store release contract; phase 4 | host-app/scripts/mac-store-release-inputs.cjs |
| `host-app/schema/managed-existing-windows-ssh-bootstrap.schema.json` | 2837 | Windows | DELETE-NOW | Unreferenced in code; only a prose mention | none in code; prose mention only in packages/host-app/scripts/managed/README-existing-windows-ssh-bootstrap.md |
| `host-app/schema/managed-mac-config-pin-recovery.schema.json` | 2822 | Mac | DELETE-NOW | Unreferenced in code; only a prose mention | none in code; prose mention only in docs/agent-guidance/managed-mac-config-pin-recovery.md |
| `host-app/schema/managed-mac-enrollment.schema.json` | 2085 | Mac | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/schema/managed-windows-assets.schema.json` | 828 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron-builder.windows-controller.config.cjs |
| `host-app/schema/managed-windows-credential-handoff.schema.json` | 925 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-app/scripts/managed/handoff-windows-guest-credential.ps1 |
| `host-app/schema/managed-windows-direct-credential.schema.json` | 833 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | run by hand or documentation only |
| `host-app/schema/managed-windows-enrollment.schema.json` | 2888 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-app/schema/managed-windows-guest-ui.schema.json |
| `host-app/schema/managed-windows-guest-ui.schema.json` | 2414 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | run by hand or documentation only |
| `host-app/schema/managed-windows-vbox-enrollment.schema.json` | 2823 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-setup-shared/src/contracts/customer-managed-windows-employee-restore.schema.json; host-setup-shared/src/contracts/customer-managed-windows-payload-seal.schema.json (+4) |
| `host-app/schema/windows-guest-ui-relay.schema.json` | 2004 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/schema/windows-native-compiler.schema.json` | 2364 | Windows | KEEP | VM engine: OpenVMM assets and native compiler contracts | by name: host-app/scripts/run-windows-native-compiler.cjs |
| `host-app/schema/windows-openvmm-assets.schema.json` | 4939 | Windows | KEEP | VM engine: OpenVMM assets and native compiler contracts | host-app/electron-builder.windows-controller.config.cjs; host-app/scripts/build-windows-openvmm-assets.cjs |
| `host-app/schema/windows-openvmm-settings.schema.json` | 1016 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/schema/windows-store-identity.schema.json` | 932 | Windows | KEEP | Store identity and selection | host-app/scripts/windows-store-options.cjs |
| `host-app/schema/windows-store-selection.schema.json` | 885 | Windows | KEEP | Store identity and selection | host-app/scripts/windows-store-selection.cjs |
| `host-app/scripts/build-mac-store-billing.cjs` | 1865 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | run by hand or documentation only |
| `host-app/scripts/build-windows-canary-probe.cjs` | 3481 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/dev.cjs |
| `host-app/scripts/build-windows-openvmm-assets.cjs` | 7179 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | host-app/electron-builder.windows-controller.config.cjs |
| `host-app/scripts/build-windows-profile-acl.cjs` | 4552 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | host-app/scripts/compile.cjs |
| `host-app/scripts/build-windows-store-billing.cjs` | 3651 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | host-app/scripts/windows-store-development.cjs |
| `host-app/scripts/build.cjs` | 6019 | Shared | PORT | Store build driver and the frozen-source compile guard; the excluded-code check in phase 4 extends this | package.json `build:controller`; managed-package.cjs |
| `host-app/scripts/bundled-windows-guest.cjs` | 5593 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | scripts/deploy/package-customer-windows-native-guest-archive.cjs |
| `host-app/scripts/cd-native-inputs-mac-store.schema.json` | 1623 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/cd-native-inputs.cjs; host-app/scripts/package-mac-store.cjs |
| `host-app/scripts/cd-native-inputs-v2.schema.json` | 1874 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/cd-native-inputs.cjs |
| `host-app/scripts/cd-native-inputs.cjs` | 11562 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/mac-store-review.cjs; host-app/scripts/package-commands.cjs (+3) |
| `host-app/scripts/cd-native-inputs.schema.json` | 1584 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/cd-native-inputs.cjs |
| `host-app/scripts/cd-native-source.cjs` | 5011 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/package-commands.cjs |
| `host-app/scripts/cd-native-yaml.cjs` | 9352 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/cd-native-inputs.cjs; host-app/scripts/prepare-mac-host.cjs |
| `host-app/scripts/check-managed-viewer-policy.cjs` | 1250 | Shared | PORT | Store build driver and the frozen-source compile guard; the excluded-code check in phase 4 extends this | package.json; scripts/dev/merge-guards.cjs |
| `host-app/scripts/compile.cjs` | 30119 | Shared | PORT | Store build driver and the frozen-source compile guard; the excluded-code check in phase 4 extends this | host-app/scripts/package-commands.cjs |
| `host-app/scripts/create-windows-store-upload.py` | 1892 | Windows | PORT | Microsoft Store packaging and submission; re-pointed at the Desktop store variant in phase 4 | by name: host-app/scripts/package-windows-store.cjs |
| `host-app/scripts/dev.cjs` | 18834 | Shared | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | package.json `dev`; root `dev:host` |
| `host-app/scripts/diagnose-windows-encryption.ps1` | 1978 | Windows | DELETE-LATER 5 | Support script referenced only from the Host README | run by hand or documentation only |
| `host-app/scripts/generate-managed-viewer-policy.mjs` | 7423 | Shared | PORT | Store build driver and the frozen-source compile guard; the excluded-code check in phase 4 extends this | by name: host-app/scripts/check-managed-viewer-policy.cjs; host-app/scripts/compile.cjs (+1) |
| `host-app/scripts/host-source-transport.cjs` | 14695 | Shared | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/start-mac-host.cjs; scripts/dev/dev-windows-terminal.js |
| `host-app/scripts/host-yaml-package.json` | 164 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | by name: host-app/scripts/cd-native-yaml.cjs |
| `host-app/scripts/host-yaml-pnpm-lock.yaml` | 415 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | by name: host-app/scripts/cd-native-yaml.cjs |
| `host-app/scripts/inspect-windows-store-package.py` | 8301 | Windows | PORT | Microsoft Store packaging and submission; re-pointed at the Desktop store variant in phase 4 | by name: host-app/scripts/package-windows-store.cjs |
| `host-app/scripts/install-dev-mini-computer-runtime.cjs` | 8213 | Shared | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | run by hand: local release check in host-sunset-plan.md and native-mac-development.md |
| `host-app/scripts/mac-store-public-payload.cjs` | 3250 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.mac-store.config.cjs |
| `host-app/scripts/mac-store-release-allocation.cjs` | 6795 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/mac-store-release-inputs.cjs; host-app/scripts/package-mac-store.cjs |
| `host-app/scripts/mac-store-release-inputs.cjs` | 3936 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/mac-store-release-allocation.cjs; host-app/scripts/mac-store-review.cjs (+2) |
| `host-app/scripts/mac-store-review.cjs` | 18403 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/package-commands.cjs; host-app/scripts/package-mac-store.cjs |
| `host-app/scripts/mac-stream-export.py` | 12994 | Mac | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/scripts/mac-stream-import.py` | 17444 | Mac | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/scripts/managed-mac-enrollment-native.py` | 33051 | Mac | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/scripts/managed-package.cjs` | 10254 | Shared | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | package.json `build:managed`, `deploy:managed` |
| `host-app/scripts/managed/README-existing-windows-ssh-bootstrap.md` | 6461 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/README-windows-credential-handoff.md` | 6280 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/README-windows-vm-inspection-broker.md` | 8842 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/bootstrap-existing-windows-guest-ssh-guest.ps1` | 20919 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/bootstrap-existing-windows-guest-ssh.ps1 |
| `host-app/scripts/managed/bootstrap-existing-windows-guest-ssh.ps1` | 16018 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/enroll-windows-hyperv.ps1` | 14310 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/enroll-windows-vbox.ps1` | 29151 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/handoff-windows-guest-credential.ps1` | 32408 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/probe-windows-enrollment-interactive.ps1 |
| `host-app/scripts/managed/private-windows-enrollment-file.ps1` | 4015 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/bootstrap-existing-windows-guest-ssh.ps1; host-app/scripts/managed/handoff-windows-guest-credential.ps1 (+1) |
| `host-app/scripts/managed/probe-windows-enrollment-interactive.ps1` | 11697 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-app/scripts/managed/probe-windows-enrollment-scope.ps1` | 2781 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/handoff-windows-guest-credential.ps1; host-app/scripts/managed/probe-windows-enrollment-interactive.ps1 |
| `host-app/scripts/managed/protect-windows-guest-credential.ps1` | 5319 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/handoff-windows-guest-credential.ps1 |
| `host-app/scripts/managed/retire-windows-hyperv-enrollment.ps1` | 19271 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/enroll-windows-hyperv.ps1 |
| `host-app/scripts/managed/verify-existing-windows-guest-ssh.ps1` | 13547 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/windows-vm-inspection-broker.ps1` | 37388 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/windows-vm-inspection-broker.schema.json` | 6143 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/windows-vm-inspection-launcher.c` | 7283 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/package-commands.cjs` | 9218 | Shared | PORT | Store build driver and the frozen-source compile guard; the excluded-code check in phase 4 extends this | package.json `build`, `deploy`; .aglit/pipelines.yaml |
| `host-app/scripts/package-mac-store.cjs` | 23300 | Mac | PORT | Mac App Store packaging, native inputs and review; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/package-commands.cjs |
| `host-app/scripts/package-windows-store.cjs` | 12245 | Windows | PORT | Microsoft Store packaging and submission; re-pointed at the Desktop store variant in phase 4 | package.json `build:windows:store` |
| `host-app/scripts/prepare-development-console.cjs` | 1250 | Shared | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/dev.cjs |
| `host-app/scripts/prepare-development-contract.cjs` | 1954 | Shared | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/dev.cjs |
| `host-app/scripts/prepare-mac-host.cjs` | 5805 | Mac | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | run by hand or documentation only |
| `host-app/scripts/prepare-windows-desktop-development-envelope.cjs` | 5586 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/windows-store-development.cjs |
| `host-app/scripts/prepare-windows-development-application.cjs` | 6482 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | package.json `prepare:windows-application` |
| `host-app/scripts/prepare-windows-store-source-native.cjs` | 8729 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/dev.cjs |
| `host-app/scripts/prepare-windows-store-submission.cjs` | 5320 | Windows | PORT | Microsoft Store packaging and submission; re-pointed at the Desktop store variant in phase 4 | package.json; .aglit/pipelines.yaml windows upload/certify/publish |
| `host-app/scripts/request-windows-original-source.cjs` | 15355 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | by name: host-app/scripts/windows-desktop-dev.cjs |
| `host-app/scripts/run-windows-native-compiler.cjs` | 5077 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | host-app/scripts/build-windows-profile-acl.cjs; host-app/scripts/build-windows-store-billing.cjs (+1) |
| `host-app/scripts/run-windows-native-compiler.ps1` | 3217 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | by name: host-app/scripts/run-windows-native-compiler.cjs |
| `host-app/scripts/start-mac-host.cjs` | 12547 | Mac | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | desktop-app/scripts/run-dev-entry.js; host-app/scripts/dev.cjs (+2) |
| `host-app/scripts/watch-mac-host.cjs` | 6586 | Mac | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/start-mac-host.cjs |
| `host-app/scripts/windows-desktop-dev.cjs` | 3820 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | run by hand or documentation only |
| `host-app/scripts/windows-host-execution.cjs` | 165 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | host-app/electron-builder.windows-controller.config.cjs; host-app/scripts/windows-store-development.cjs |
| `host-app/scripts/windows-openvmm-pins.cjs` | 1107 | Windows | KEEP | VM engine / billing: native helper builds (OpenVMM assets, profile ACL, Store billing) | host-app/electron-builder.windows-controller.config.cjs; host-app/scripts/build-windows-openvmm-assets.cjs (+1) |
| `host-app/scripts/windows-source-identity.cjs` | 2437 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/windows-store-development.cjs |
| `host-app/scripts/windows-store-development.cjs` | 18628 | Windows | DELETE-LATER 3 | Host development launcher or source bridge; replaced by the Desktop dev flow (keep install-dev-mini-computer-runtime until then) | host-app/scripts/dev.cjs |
| `host-app/scripts/windows-store-options.cjs` | 1400 | Windows | PORT | Microsoft Store packaging and submission; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-store.config.cjs; host-app/scripts/package-windows-store.cjs (+3) |
| `host-app/scripts/windows-store-selection.cjs` | 2173 | Windows | PORT | Microsoft Store packaging and submission; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/package-windows-store.cjs; host-app/scripts/prepare-windows-store-submission.cjs |

### host-app other (src, resources, configs, docs)

| Path | Size | Platform | Decision | Reason | Proof |
| --- | --- | --- | --- | --- | --- |
| `host-app/.aglit/mac-publication-source-policy.json` | 50 | Shared | PORT | Host Pipeline definition; store steps move to the Desktop pipeline in phase 4 | run by hand or documentation only |
| `host-app/.aglit/pipelines.yaml` | 68520 | Shared | PORT | Host Pipeline definition; store steps move to the Desktop pipeline in phase 4 | run by hand or documentation only |
| `host-app/.aglit/windows-publication-source-policy.json` | 50 | Shared | PORT | Host Pipeline definition; store steps move to the Desktop pipeline in phase 4 | run by hand or documentation only |
| `host-app/.gitignore` | 89 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | run by hand or documentation only |
| `host-app/HOST-UPDATES.md` | 17026 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | run by hand or documentation only |
| `host-app/README-WINDOWS-STORE.md` | 10008 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | by name: host-app/.aglit/pipelines.yaml |
| `host-app/README-mac-app-store.md` | 8615 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | run by hand or documentation only |
| `host-app/README.md` | 36163 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | by name: chrome-extension/managed-unpacked.cjs; cli/package.json (+28) |
| `host-app/RELEASE-PRIVACY.md` | 2390 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | run by hand or documentation only |
| `host-app/docs/public-update-handoff.md` | 5279 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | run by hand or documentation only |
| `host-app/docs/source-development-lifecycle.md` | 19890 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | run by hand or documentation only |
| `host-app/electron-builder.customer.config.cjs` | 19739 | Mac | DELETE-LATER 1b | Direct and managed Mac packaging | package.json `package:mac`; managed-package.cjs; scripts/deploy/build-github-package.cjs |
| `host-app/electron-builder.mac-store.config.cjs` | 18547 | Mac | PORT | Mac App Store builder config; phase 4 | by name: host-app/scripts/package-mac-store.cjs; scripts/deploy/build-mac-store-runtime.cjs |
| `host-app/electron-builder.windows-controller.config.cjs` | 23110 | Windows | PORT | Windows controller and Store builder config (drop the managed and NSIS branches); phase 4 | desktop-app/electron-builder.windows-controller.config.cjs; host-app/electron-builder.windows-store.config.cjs |
| `host-app/electron-builder.windows-store.config.cjs` | 1790 | Windows | PORT | Windows controller and Store builder config (drop the managed and NSIS branches); phase 4 | by name: host-app/scripts/package-windows-store.cjs |
| `host-app/package.json` | 2015 | Shared | DELETE-LATER 5 | Host package metadata or README; goes when the package is deleted | host-app/electron-builder.customer.config.cjs; host-app/electron-builder.windows-controller.config.cjs (+2) |
| `host-app/resources/PrivacyInfo.xcprivacy` | 942 | Mac | KEEP | Store entitlements and privacy manifest | run by hand or documentation only |
| `host-app/resources/entitlements.customer-controller.plist` | 313 | Mac | DELETE-LATER 1b | Direct (non-Store) installer resource | by name: host-app/electron-builder.customer.config.cjs |
| `host-app/resources/entitlements.mac-store-engine.plist` | 343 | Mac | KEEP | Store entitlements and privacy manifest | by name: host-app/electron-builder.mac-store.config.cjs |
| `host-app/resources/entitlements.mac-store-inherit.plist` | 288 | Mac | KEEP | Store entitlements and privacy manifest | by name: host-app/electron-builder.mac-store.config.cjs |
| `host-app/resources/entitlements.mac-store.plist` | 850 | Mac | KEEP | Store entitlements and privacy manifest | by name: host-app/electron-builder.mac-store.config.cjs |
| `host-app/resources/installer.nsh` | 524 | Windows | DELETE-LATER 1b | Direct (non-Store) installer resource | by name: desktop-app/package.json; host-app/electron-builder.windows-controller.config.cjs |
| `host-app/resources/windows-store-development-priconfig.xml` | 571 | Windows | KEEP | Microsoft Store manifest | by name: host-app/scripts/windows-store-development.cjs |
| `host-app/resources/windows-store-manifest.xml` | 1688 | Windows | KEEP | Microsoft Store manifest | by name: host-app/scripts/package-windows-store.cjs; host-app/scripts/windows-store-development.cjs |
| `host-app/src/baseline-admission.ts` | 304 | Shared | DELETE-LATER 3 | Build-time admission of guest baseline descriptors | compile.cjs entry `baseline-admission` |
| `host-app/src/customer-ws-native-disabled.ts` | 237 | Shared | KEEP | Local transport: disables native ws add-ons in the bundle | by name: host-app/scripts/compile.cjs; host-app/scripts/watch-mac-host.cjs |
| `host-app/src/factory-admission.ts` | 68 | Mac | DELETE-LATER 1b | Build-time admission of the Mac factory package | compile.cjs entry `factory-admission` |
| `host-app/src/mac-development-bootstrap.ts` | 9271 | Mac | DELETE-LATER 3 | Mac development controller bootstrap | src/main.ts |
| `host-app/src/main.ts` | 239 | Shared | PORT | Host entry, preload and setup renderer mount; replaced by the Desktop shell | compile.cjs entry `main` |
| `host-app/src/managed-viewer-route-policy.ts` | 44967 | Shared | KEEP | Local transport: generated allow-list of guest routes the window may reach | host-app/electron/customer-host-sdk.ts; host-app/electron/customer-host-vm-control.ts (+3) |
| `host-app/src/preload.ts` | 2179 | Shared | PORT | Host entry, preload and setup renderer mount; replaced by the Desktop shell | compile.cjs entry `setup-preload` |
| `host-app/src/setup-renderer.tsx` | 449 | Shared | PORT | Host entry, preload and setup renderer mount; replaced by the Desktop shell | compile.cjs browser entry `setup` |
| `host-app/src/setup.css` | 429 | Shared | PORT | Host entry, preload and setup renderer mount; replaced by the Desktop shell | by name: host-app/dev/windows-main.ts; host-app/electron/customer-controller-main.ts (+6) |
| `host-app/windows-store-identity.json` | 274 | Windows | KEEP | Store identity | host-app/electron/customer-host-package.ts; host-app/scripts/request-windows-original-source.cjs |

### host-setup-shared

| Path | Size | Platform | Decision | Reason | Proof |
| --- | --- | --- | --- | --- | --- |
| `host-setup-shared/README.md` | 452 | Shared | KEEP | Package metadata; trim exports in phase 5 | by name: chrome-extension/managed-unpacked.cjs; cli/package.json (+28) |
| `host-setup-shared/package.json` | 1938 | Shared | KEEP | Package metadata; trim exports in phase 5 | by name: .claude/settings.local.json; .husky/pre-commit (+255) |
| `host-setup-shared/src/account-server/controller.ts` | 9537 | Shared | KEEP | Not Host-specific: used by desktop-app, mobile-app, runtime-ui | desktop-app/api/src/services/user/account-server-service.ts; desktop-app/api/src/services/user/account-server-state.ts (+9) |
| `host-setup-shared/src/account-server/discovery.ts` | 2199 | Shared | KEEP | Not Host-specific: used by shared packages | host-setup-shared/src/account-server/controller.ts; host-setup-shared/src/account-server/useLoginProviders.ts |
| `host-setup-shared/src/account-server/useLoginProviders.ts` | 1288 | Shared | KEEP | Not Host-specific: used by mobile-app, runtime-ui, web-app | mobile-app/components/home/MobileUnauthenticatedHero.tsx; runtime-ui/src/components/settings/SettingsLoginDialog.tsx (+1) |
| `host-setup-shared/src/billing/release-policy.json` | 92 | Shared | KEEP | Store billing and entitlements contract | host-app/electron/customer-controller-main.ts; host-app/electron/customer-controller-preload.ts (+13) |
| `host-setup-shared/src/contracts/account-model-default.ts` | 938 | Shared | KEEP | Shared with desktop-app, mobile-app, model-proxy-service | desktop-app/electron/customer-local-inference.ts; desktop-app/electron/native-copilot-account.ts (+4) |
| `host-setup-shared/src/contracts/customer-cli-bootstrap-tree.cjs` | 2036 | Shared | KEEP | First-boot bootstrap contract | host-app/electron/customer-mac-cli-bootstrap.ts; host-app/electron/customer-windows-cli-bootstrap.ts (+1) |
| `host-setup-shared/src/contracts/customer-cli-bootstrap-tree.d.cts` | 129 | Shared | KEEP | First-boot bootstrap contract | by name: host-app/electron/customer-mac-cli-bootstrap.ts; host-app/electron/customer-windows-cli-bootstrap.ts (+1) |
| `host-setup-shared/src/contracts/customer-cli-bootstrap.cjs` | 970 | Shared | KEEP | First-boot bootstrap contract | host-app/electron/customer-cli-bootstrap.ts; host-app/electron/customer-guest-native-bootstrap.ts (+5) |
| `host-setup-shared/src/contracts/customer-cli-bootstrap.d.cts` | 414 | Shared | KEEP | First-boot bootstrap contract | by name: host-app/electron-builder.customer.config.cjs; host-app/electron-builder.mac-store.config.cjs (+11) |
| `host-setup-shared/src/contracts/customer-cli-bootstrap.schema.json` | 788 | Shared | KEEP | First-boot bootstrap contract | host-setup-shared/src/contracts/customer-cli-bootstrap.cjs |
| `host-setup-shared/src/contracts/customer-codex-oauth-credential.schema.json` | 1644 | Shared | DELETE-LATER 2 | Host-side account hand-off contract | host-app/electron/customer-codex-oauth-projection.ts |
| `host-setup-shared/src/contracts/customer-computer-resources.ts` | 1408 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-computer-resources.ts; host-app/electron/customer-mac-guest-custody.ts (+10) |
| `host-setup-shared/src/contracts/customer-computer-setup-image-terms.ts` | 1653 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-setup-main.ts |
| `host-setup-shared/src/contracts/customer-computer-setup.ts` | 3320 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/dev/windows-operation.ts; host-app/electron/customer-computer-setup-terms.ts (+9) |
| `host-setup-shared/src/contracts/customer-desktop-development-runtime.cjs` | 1059 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/electron/customer-desktop-development-runtime.ts; scripts/deploy/customer-mac-store-development-desktop.cjs |
| `host-setup-shared/src/contracts/customer-desktop-development-runtime.schema.json` | 746 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-setup-shared/src/contracts/customer-desktop-development-runtime.cjs |
| `host-setup-shared/src/contracts/customer-desktop-development.cjs` | 3818 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | desktop-app/scripts/customer-development-guest-adapter.cjs; host-app/electron/customer-desktop-source-handoff.ts (+4) |
| `host-setup-shared/src/contracts/customer-desktop-development.schema.json` | 9208 | Shared | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/customer-development-guest-baseline.schema.json` | 1426 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/dev/prepare-local-mac-store-guest.cjs; host-setup-shared/src/contracts/customer-development-guest-baseline.ts (+1) |
| `host-setup-shared/src/contracts/customer-development-guest-baseline.ts` | 1498 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/electron/customer-development-guest-baseline.ts; host-setup-shared/src/contracts/customer-guest-baseline-contract.ts |
| `host-setup-shared/src/contracts/customer-download-native-acceptance.cjs` | 7825 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-app/electron/customer-download-observer.ts; host-app/electron/customer-setup-main.ts (+4) |
| `host-setup-shared/src/contracts/customer-download-native-acceptance.schema.json` | 36855 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-setup-shared/src/contracts/customer-download-native-acceptance.cjs |
| `host-setup-shared/src/contracts/customer-employee-name.ts` | 616 | Shared | KEEP | Shared with mobile-app | host-app/electron/customer-local-setup-storage.ts; host-setup-shared/src/ui/CustomerLocalSetupPage.tsx (+1) |
| `host-setup-shared/src/contracts/customer-guest-account-rotation-intent.cjs` | 2191 | Shared | KEEP | Shared with desktop-app | desktop-app/electron/customer-guest-account-rotation.ts; host-app/electron/customer-guest-model-selection.ts |
| `host-setup-shared/src/contracts/customer-guest-account-rotation-intent.d.cts` | 715 | Shared | DELETE-LATER 2 | Host-side account hand-off contract | by name: desktop-app/electron/customer-guest-account-rotation.ts; host-app/electron/customer-guest-model-selection.ts |
| `host-setup-shared/src/contracts/customer-guest-app-install-failure.ts` | 1537 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-mac-guest-provisioning.ts; host-setup-shared/src/ui/customerSetupFailureMessage.ts |
| `host-setup-shared/src/contracts/customer-guest-baseline-contract.ts` | 3336 | Shared | KEEP | First-boot bootstrap contract | desktop-app/electron/customer-guest-baseline-contract.ts; host-app/electron/customer-development-guest-baseline.ts (+6) |
| `host-setup-shared/src/contracts/customer-guest-release-contract.ts` | 4337 | Shared | KEEP | First-boot bootstrap contract | host-app/electron/customer-guest-release.ts; host-app/src/baseline-admission.ts (+1) |
| `host-setup-shared/src/contracts/customer-host-bridge-audit.schema.json` | 3552 | Shared | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/customer-host-bridge-audit.ts` | 934 | Shared | KEEP | Local transport and VM control contract | host-app/electron/customer-host-bridge-audit.ts; host-app/electron/customer-host-chat-read.ts (+3) |
| `host-setup-shared/src/contracts/customer-host-computers.ts` | 2979 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-computers.ts (+3) |
| `host-setup-shared/src/contracts/customer-host-console.schema.json` | 538 | Shared | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/customer-host-console.ts` | 3321 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/dev/windows-console-ui.ts; host-app/dev/windows-main.ts (+17) |
| `host-setup-shared/src/contracts/customer-host-diagnostic-binding.schema.json` | 659 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-setup-shared/src/contracts/customer-host-diagnostic-binding.ts |
| `host-setup-shared/src/contracts/customer-host-diagnostic-binding.ts` | 852 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-controller-preload.ts; host-app/electron/customer-host-bridge-audit.ts (+2) |
| `host-setup-shared/src/contracts/customer-host-environment.ts` | 2476 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-host-package.ts; host-app/electron/customer-profile-platform-adapter.ts (+1) |
| `host-setup-shared/src/contracts/customer-host-pipeline-command.cjs` | 996 | Shared | KEEP | Local transport and VM control contract | host-setup-shared/src/contracts/customer-host-pipeline-exchange.ts; pipeline-app/src/device-pipeline-host-queue.cjs |
| `host-setup-shared/src/contracts/customer-host-pipeline-command.d.cts` | 230 | Shared | KEEP | Local transport and VM control contract | by name: host-setup-shared/package.json; host-setup-shared/src/contracts/customer-host-pipeline-exchange.ts |
| `host-setup-shared/src/contracts/customer-host-pipeline-exchange.ts` | 8698 | Shared | KEEP | Local transport and VM control contract | desktop-app/api/src/routers/customer-host-pipeline-router.ts; desktop-app/electron/main.ts (+3) |
| `host-setup-shared/src/contracts/customer-host-platform-adapter.ts` | 9004 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/dev/background.ts; host-app/electron/customer-profile-platform-adapter.ts (+4) |
| `host-setup-shared/src/contracts/customer-host-record-storage.ts` | 254 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-codex-copy-state.ts; host-app/electron/customer-controller-storage.ts (+8) |
| `host-setup-shared/src/contracts/customer-host-sdk.schema.json` | 8695 | Shared | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/customer-host-sdk.ts` | 1941 | Shared | KEEP | Local transport and VM control contract | host-app/dev/windows-product-check.ts; host-app/electron/customer-controller-preload.ts (+7) |
| `host-setup-shared/src/contracts/customer-host-store.cjs` | 470 | Shared | KEEP | Not Host-specific: used by public-api, web-app | public-api/src/worker/customer-download-worker.ts; web-app/src/hooks/useCustomerDownload.ts |
| `host-setup-shared/src/contracts/customer-host-store.d.cts` | 114 | Shared | KEEP | Not Host-specific: used by shared packages | by name: desktop-app/vite.config.ts; host-app/electron/customer-host-package.ts (+8) |
| `host-setup-shared/src/contracts/customer-host-stores.json` | 189 | Shared | KEEP | Not Host-specific: used by shared packages | host-setup-shared/src/contracts/customer-host-store.cjs |
| `host-setup-shared/src/contracts/customer-host-vm-control.ts` | 9462 | Shared | KEEP | Local transport and VM control contract | desktop-app/api/src/routers/customer-host-vm-control-router.ts; desktop-app/api/src/services/user/customer-host-vm-control.ts (+13) |
| `host-setup-shared/src/contracts/customer-host-vm-lifecycle.ts` | 3619 | Shared | KEEP | Local transport and VM control contract | host-app/electron/customer-controller-main.ts; host-app/electron/customer-mac-guest-provisioning.ts (+7) |
| `host-setup-shared/src/contracts/customer-host-window-actions.ts` | 575 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-controller-main.ts |
| `host-setup-shared/src/contracts/customer-local-setup-contract.ts` | 15432 | Shared | KEEP | Shared with desktop-app, mobile-app | desktop-app/shared/setup/customer-local-setup-contract.ts; host-app/electron/customer-account-discovery.ts (+20) |
| `host-setup-shared/src/contracts/customer-mac-host-transport.json` | 424 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-guest-configuration.ts; host-app/electron/customer-guest-native-bootstrap.ts (+1) |
| `host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs` | 1645 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron-builder.mac-store.config.cjs; host-app/electron/customer-mac-store-custody.ts (+1) |
| `host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.d.cts` | 564 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | by name: host-app/electron-builder.mac-store.config.cjs; host-app/electron/customer-mac-store-custody.ts (+3) |
| `host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.json` | 1986 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron-builder.mac-store.config.cjs; host-app/electron/customer-mac-store-custody.ts (+1) |
| `host-setup-shared/src/contracts/customer-mac-store-engine.schema.json` | 18423 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-mac-store-runtime.ts |
| `host-setup-shared/src/contracts/customer-mac-store-engine.ts` | 6178 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-mac-store-runtime.ts; model-proxy-service/src/oauth-proxy-library.ts |
| `host-setup-shared/src/contracts/customer-mac-store-enrollment.schema.json` | 1917 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-mac-store-enrollment.ts |
| `host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs` | 5332 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-mac-store-runtime.ts; host-app/electron/customer-tart-bootstrap-client.ts (+2) |
| `host-setup-shared/src/contracts/customer-mac-store-guest-archive.d.cts` | 536 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | by name: host-app/electron/customer-mac-store-runtime.ts; host-app/electron/customer-tart-bootstrap-client.ts (+2) |
| `host-setup-shared/src/contracts/customer-mac-store-guest.schema.json` | 18017 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-mac-store-consumer.ts; host-app/electron/customer-mac-store-custody.ts |
| `host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs` | 3010 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-app/electron/customer-mac-vendor-contract.ts; host-setup-shared/src/contracts/customer-computer-setup-image-terms.ts (+2) |
| `host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.d.cts` | 1196 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | by name: host-app/electron/customer-mac-vendor-contract.ts; host-app/scripts/cd-native-source.cjs (+6) |
| `host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.json` | 1016 | Mac | KEEP | VM engine contract (Store engine events, image catalog, transport) | host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs |
| `host-setup-shared/src/contracts/customer-managed-windows-employee-restore.cjs` | 27999 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron/customer-windows-employee-restore.ts; host-app/electron/customer-windows-guest-runtime.ts |
| `host-setup-shared/src/contracts/customer-managed-windows-employee-restore.d.cts` | 2796 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-app/electron/customer-windows-employee-restore.ts; host-app/electron/customer-windows-guest-runtime.ts (+2) |
| `host-setup-shared/src/contracts/customer-managed-windows-employee-restore.schema.json` | 7253 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-setup-shared/src/contracts/customer-managed-windows-employee-restore.cjs |
| `host-setup-shared/src/contracts/customer-managed-windows-factory.schema.json` | 3204 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: scripts/deploy/stage-managed-windows-employee-prepare.ps1 |
| `host-setup-shared/src/contracts/customer-managed-windows-factory.ts` | 4169 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron/customer-windows-managed-factory-plan.ts; host-app/electron/customer-windows-managed-factory.ts (+1) |
| `host-setup-shared/src/contracts/customer-managed-windows-payload-seal.schema.json` | 855 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/customer-managed-windows-payload-seal.ts` | 1276 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron/customer-windows-guest-runtime.ts |
| `host-setup-shared/src/contracts/customer-managed-windows-public-release-proof.schema.json` | 3285 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron/customer-windows-managed-release.ts |
| `host-setup-shared/src/contracts/customer-managed-windows-vbox.ts` | 3842 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron/customer-windows-employee-restore.ts; host-app/electron/customer-windows-guest-runtime.ts (+5) |
| `host-setup-shared/src/contracts/customer-mini-computers.ts` | 1764 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/dev/windows-runtime.ts; host-app/electron/customer-controller-main.ts (+4) |
| `host-setup-shared/src/contracts/customer-native-bootstrap-progress.ts` | 444 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-setup-main.ts |
| `host-setup-shared/src/contracts/customer-native-public-assets.ts` | 42852 | Shared | KEEP | First-boot bootstrap contract | desktop-app/api/src/services/core/browser/customer-windows-initial-codex.ts; desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts (+7) |
| `host-setup-shared/src/contracts/customer-oauth-account.ts` | 2666 | Shared | KEEP | Shared with desktop-app, model-proxy-service, runtime-ui | desktop-app/electron/customer-local-inference.ts; host-app/electron/customer-controller-accounts.ts (+11) |
| `host-setup-shared/src/contracts/customer-public-release-check.schema.json` | 839 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | by name: host-setup-shared/src/contracts/customer-managed-windows-public-release-proof.schema.json |
| `host-setup-shared/src/contracts/customer-public-release-check.ts` | 4948 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-generation-handoff.ts (+5) |
| `host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json` | 11222 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-setup-shared/src/native/customer-download-maintenance.cjs |
| `host-setup-shared/src/contracts/customer-vm-resources.ts` | 3168 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-store-consumer.ts (+7) |
| `host-setup-shared/src/contracts/customer-windows-codex-import.ts` | 1433 | Windows | KEEP | First-boot bootstrap contract | desktop-app/electron/customer-windows-guest-models.ts; host-app/dev/windows-canary-probe.ts |
| `host-setup-shared/src/contracts/customer-windows-codex-release.json` | 698 | Shared | DELETE-LATER 2 | Host-side account hand-off contract | host-setup-shared/src/contracts/customer-native-public-assets.ts |
| `host-setup-shared/src/contracts/customer-windows-codex-release.schema.json` | 1466 | Shared | DELETE-LATER 2 | Host-side account hand-off contract | by name: host-app/electron-builder.windows-controller.config.cjs; scripts/deploy/customer-windows-codex-resource.cjs |
| `host-setup-shared/src/contracts/customer-windows-configured-agent.ts` | 1372 | Windows | KEEP | First-boot bootstrap contract | desktop-app/api/src/services/user/customer-guest-local-owner.ts; host-app/electron/customer-windows-setup-main.ts (+2) |
| `host-setup-shared/src/contracts/customer-windows-development-session.schema.json` | 1746 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts |
| `host-setup-shared/src/contracts/customer-windows-guest-baseline-contract.ts` | 15558 | Windows | KEEP | First-boot bootstrap contract | desktop-app/electron/customer-windows-guest-baseline-contract.ts; host-app/dev/windows-local-application.ts (+6) |
| `host-setup-shared/src/contracts/customer-windows-guest-local-owner.ts` | 314 | Windows | KEEP | First-boot bootstrap contract | desktop-app/api/src/services/user/customer-windows-guest-local-owner.ts; host-app/electron/customer-windows-development-contract.ts (+5) |
| `host-setup-shared/src/contracts/customer-windows-host-transport.json` | 169 | Shared | KEEP | Local transport and VM control contract | host-app/electron/customer-windows-host-transport.ts; host-app/scripts/dev.cjs (+2) |
| `host-setup-shared/src/contracts/customer-windows-iso-selection.schema.json` | 1148 | Windows | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-windows-iso-cache.cjs |
| `host-setup-shared/src/contracts/customer-windows-original-source-request.schema.json` | 2529 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/customer-windows-original-source-request.ts` | 3596 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-original-source-receiver.ts (+2) |
| `host-setup-shared/src/contracts/customer-windows-setup-save-failure.ts` | 2984 | Windows | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-windows-setup-main.ts; host-setup-shared/src/ui/customerSetupFailureMessage.ts |
| `host-setup-shared/src/contracts/customer-windows-storage-record.ts` | 1214 | Windows | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-windows-record-storage.ts |
| `host-setup-shared/src/contracts/desktop-oauth-callback.cjs` | 1899 | Shared | KEEP | Not Host-specific: used by desktop-app, public-api, runtime-ui, web-app | desktop-app/api/src/routers/user-oauth-router.ts; public-api/src/worker/public-api-worker.ts (+2) |
| `host-setup-shared/src/contracts/desktop-oauth-callback.d.cts` | 200 | Shared | KEEP | Not Host-specific: used by shared packages | by name: desktop-app/api/src/routers/user-oauth-router.ts; desktop-app/vite.config.ts (+8) |
| `host-setup-shared/src/contracts/guest-blackhole-installer.cjs` | 5485 | Shared | KEEP | First-boot bootstrap contract | desktop-app/electron/guest-microphone-cable-setup.ts; host-app/electron/customer-guest-native-bootstrap.ts |
| `host-setup-shared/src/contracts/guest-blackhole-installer.d.cts` | 352 | Shared | KEEP | First-boot bootstrap contract | by name: desktop-app/electron/guest-microphone-cable-setup.ts; host-app/electron/customer-guest-native-bootstrap.ts |
| `host-setup-shared/src/contracts/mac-store-billing.ts` | 1489 | Mac | KEEP | Store billing and entitlements contract | host-app/electron/customer-controller-preload.ts; host-app/electron/customer-mac-store-billing.ts (+1) |
| `host-setup-shared/src/contracts/managed-extension-native-observation.schema.json` | 2373 | Shared | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `host-setup-shared/src/contracts/managed-public-release-tools-windows.cjs` | 12135 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-setup-shared/src/contracts/managed-public-release-tools.cjs |
| `host-setup-shared/src/contracts/managed-public-release-tools-windows.d.cts` | 124 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-setup-shared/src/contracts/managed-public-release-tools.cjs |
| `host-setup-shared/src/contracts/managed-public-release-tools.cjs` | 48363 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-managed-release.ts |
| `host-setup-shared/src/contracts/managed-public-release-tools.d.cts` | 2932 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-managed-release.ts (+2) |
| `host-setup-shared/src/contracts/managed-public-release-tools.schema.json` | 4393 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-setup-shared/src/contracts/managed-public-release-tools.cjs |
| `host-setup-shared/src/contracts/mobile-agent-setup.ts` | 8691 | Shared | KEEP | Not Host-specific: used by mobile-app, runtime-ui | host-setup-shared/src/contracts/private-native-runtime.ts; host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx (+7) |
| `host-setup-shared/src/contracts/mobile-computer-terms.ts` | 386 | Shared | KEEP | Not Host-specific: used by mobile-app | mobile-app/components/MobileLegalDocuments.tsx; mobile-app/config/mobileRuntimeConfig.ts (+2) |
| `host-setup-shared/src/contracts/mobile-computers.ts` | 3301 | Shared | KEEP | Not Host-specific: used by mobile-app, runtime-ui | mobile-app/on-device-computer/NativeComputerHostPage.tsx; mobile-app/on-device-computer/NativeRuntimeWebView.tsx (+5) |
| `host-setup-shared/src/contracts/native-capture-consent-source.ts` | 13172 | Shared | KEEP | Not Host-specific: used by desktop-app | desktop-app/api/src/services/core/codex-computer-service.ts; desktop-app/api/src/services/core/desktop/codex-sky-diagnostics.ts (+2) |
| `host-setup-shared/src/contracts/oauth-proxy-release.cjs` | 3287 | Shared | KEEP | Shared with desktop-app, model-proxy-service | desktop-app/scripts/run-dev-electron.js; desktop-app/scripts/utils/customer-oauth-proxy-resources.cjs (+5) |
| `host-setup-shared/src/contracts/oauth-proxy-release.d.cts` | 458 | Shared | KEEP | Setup contract used by the VM setup flow | by name: desktop-app/scripts/run-dev-electron.js; desktop-app/scripts/utils/customer-oauth-proxy-resources.cjs (+13) |
| `host-setup-shared/src/contracts/original-mac-host-custody.cjs` | 1506 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-app/electron/customer-managed-mac-adoption.ts; host-app/electron/customer-managed-mac-pipeline-custody.ts |
| `host-setup-shared/src/contracts/original-mac-host-custody.schema.json` | 1920 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-setup-shared/src/contracts/original-mac-host-custody.cjs |
| `host-setup-shared/src/contracts/private-native-runtime.ts` | 2862 | Shared | KEEP | Not Host-specific: used by mobile-app, runtime-ui | mobile-app/on-device-computer/NativeRuntimeWebView.tsx; mobile-app/on-device-computer/deferredRuntimeBridge.ts (+7) |
| `host-setup-shared/src/contracts/provider-selection.ts` | 908 | Shared | KEEP | Setup contract used by the VM setup flow | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx (+1) |
| `host-setup-shared/src/contracts/windows-store-billing.ts` | 2292 | Windows | KEEP | Store billing and entitlements contract | host-app/electron/customer-controller-preload.ts; host-app/electron/customer-windows-store-billing.ts (+1) |
| `host-setup-shared/src/contracts/windows-system-prompt-install.ts` | 2995 | Windows | KEEP | First-boot bootstrap contract | desktop-app/api/src/services/core/system-prompt/windows-system-prompt-runtime.ts; host-app/electron/customer-windows-guest-bootstrap.ts |
| `host-setup-shared/src/native/anywhere-access-approval.ts` | 2982 | Shared | KEEP | Local transport and VM control contract | host-app/electron/customer-windows-guest-ui.ts; host-app/electron/local-mac-guest.ts |
| `host-setup-shared/src/native/customer-download-maintenance.cjs` | 6185 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-app/electron/customer-download-observer.ts; host-app/electron/customer-host-package.ts (+2) |
| `host-setup-shared/src/native/customer-download-process.cjs` | 4292 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-app/electron/customer-download-guest-observation.ts; host-app/electron/customer-download-observer.ts (+3) |
| `host-setup-shared/src/native/local-account-vault.ts` | 10651 | Shared | KEEP | Shared with desktop-app, model-proxy-service | desktop-app/api/src/routers/local-model-accounts-router.ts; desktop-app/electron/computer-use-oauth-accounts.ts (+5) |
| `host-setup-shared/src/native/local-host-hardware.ts` | 2523 | Shared | KEEP | Shared with desktop-app | desktop-app/api/src/services/user/local-host-hardware.ts; host-app/electron/customer-local-os-owner.ts (+1) |
| `host-setup-shared/src/native/oauth-proxy-filesystem.cjs` | 5871 | Shared | KEEP | Shared with desktop-app, model-proxy-service | desktop-app/electron/computer-use-oauth-accounts.ts; host-app/electron/customer-windows-oauth-accounts.ts (+2) |
| `host-setup-shared/src/native/oauth-proxy-filesystem.d.cts` | 504 | Shared | KEEP | Setup contract used by the VM setup flow | by name: desktop-app/electron/computer-use-oauth-accounts.ts; host-app/electron/customer-windows-oauth-accounts.ts (+2) |
| `host-setup-shared/src/remote-relay/channel.cjs` | 3376 | Shared | KEEP | Not Host-specific: used by shared packages | host-setup-shared/src/remote-relay/connector.cjs |
| `host-setup-shared/src/remote-relay/connector.cjs` | 3102 | Shared | KEEP | Not Host-specific: used by desktop-app, server | desktop-app/api/src/services/remote/remote-access-service.ts; server/src/relay-connector.cjs |
| `host-setup-shared/src/ui/ComputerSetupAdvancedSettings.tsx` | 2987 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx |
| `host-setup-shared/src/ui/CustomerHostConnectionRecovery.tsx` | 1293 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | runtime-ui/src/components/setup/CustomerHostConsolePage.tsx |
| `host-setup-shared/src/ui/CustomerLocalSetupPage.tsx` | 51754 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerSetupEntry.tsx; runtime-ui/src/components/chat/dialog/EmployeeSettingsDialog.tsx (+1) |
| `host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx` | 12506 | Shared | KEEP | Not Host-specific: used by runtime-ui | runtime-ui/src/components/setup/CustomerHostConsolePage.tsx |
| `host-setup-shared/src/ui/CustomerProgressRing.tsx` | 714 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx (+1) |
| `host-setup-shared/src/ui/CustomerProviderModelSelection.tsx` | 3193 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx (+2) |
| `host-setup-shared/src/ui/CustomerSetupEntry.tsx` | 2190 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-app/src/setup-renderer.tsx; runtime-ui/src/components/setup/CustomerHostConsolePage.tsx (+2) |
| `host-setup-shared/src/ui/CustomerSetupFields.tsx` | 6465 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx (+11) |
| `host-setup-shared/src/ui/CustomerSetupStateHeader.tsx` | 801 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerHostConnectionRecovery.tsx; host-setup-shared/src/ui/CustomerLocalSetupPage.tsx (+1) |
| `host-setup-shared/src/ui/CustomerVmControls.tsx` | 6157 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; runtime-ui/src/components/chat/dialog/EmployeeSettingsDialog.tsx |
| `host-setup-shared/src/ui/CustomerVmResourceSettings.tsx` | 5183 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx |
| `host-setup-shared/src/ui/CustomerWindowsSetupProgress.tsx` | 3565 | Windows | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx |
| `host-setup-shared/src/ui/ProductIntroduction.tsx` | 2720 | Shared | KEEP | Not Host-specific: used by web-app | web-app/src/pages/AppWelcomePage.tsx |
| `host-setup-shared/src/ui/customerProviderImages.ts` | 77887 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerSetupFields.tsx; runtime-ui/src/components/settings/DeviceProviderAccounts.tsx (+1) |
| `host-setup-shared/src/ui/customerSetupBridge.ts` | 4830 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; host-setup-shared/src/ui/CustomerVmControls.tsx (+7) |
| `host-setup-shared/src/ui/customerSetupFailureMessage.ts` | 18992 | Shared | KEEP | Setup UI the Desktop app will mount for "Add a computer -> VM" | host-setup-shared/src/ui/CustomerLocalSetupPage.tsx; host-setup-shared/src/ui/CustomerMobileAgentSetup.tsx |
| `host-setup-shared/src/ui/product-intro-assets.ts` | 192762 | Shared | KEEP | Not Host-specific: used by shared packages | host-setup-shared/src/ui/ProductIntroduction.tsx |
| `host-setup-shared/src/ui/product-intro-copy.json` | 1037 | Shared | KEEP | Not Host-specific: used by mobile-app, runtime-ui, web-app | host-setup-shared/src/ui/ProductIntroduction.tsx; mobile-app/components/MobileSubscriptionPage.tsx (+4) |
| `host-setup-shared/src/ui/product-introduction.css` | 4217 | Shared | KEEP | Not Host-specific: used by runtime-ui, web-app | runtime-ui/src/components/setup/CustomerHostConsolePage.tsx; web-app/src/pages/AppWelcomePage.tsx |
| `host-setup-shared/src/ui/subscription-copy.json` | 939 | Shared | KEEP | Not Host-specific: used by mobile-app, runtime-ui | mobile-app/components/MobileSubscriptionPage.tsx; mobile-app/components/pages/MobileLoginPage.tsx (+2) |
| `host-setup-shared/tsconfig.native.json` | 615 | Shared | KEEP | Package metadata; trim exports in phase 5 | by name: host-setup-shared/package.json; scripts/dev/shared-stack-prerequisites.cjs (+1) |

### desktop-app/electron guest side

| Path | Size | Platform | Decision | Reason | Proof |
| --- | --- | --- | --- | --- | --- |
| `desktop-app/electron/customer-account-discovery.ts` | 152 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-local-accounts.ts |
| `desktop-app/electron/customer-codex-login.ts` | 146 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-local-accounts.ts |
| `desktop-app/electron/customer-codex-session-lifetime.ts` | 1563 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/computer-use-model-connection.ts |
| `desktop-app/electron/customer-codex-session.ts` | 12236 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/computer-use-model-connection.ts; desktop-app/electron/customer-codex-session-lifetime.ts (+2) |
| `desktop-app/electron/customer-controller-main.ts` | 150 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-controller-preload.ts` | 153 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-development-control.ts` | 10636 | Shared | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | desktop-app/api/src/services/core/desktop/customer-native-automation-preparation.ts; desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts (+4) |
| `desktop-app/electron/customer-grok-session.ts` | 8454 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-local-inference.ts; desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-guest-account-rotation.ts` | 10806 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-guest-baseline-contract.ts` | 88 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-guest-baseline.ts` | 65 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-guest-capture-permissions.ts` | 7391 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-guest-configuration.ts` | 154 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-guest-model-config.ts` | 5545 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-guest-model-selection.ts` | 156 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-guest-native-bootstrap.ts` | 157 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-guest-native-readiness.ts` | 3575 | Shared | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `desktop-app/electron/customer-guest-service-contract.ts` | 4994 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/api/src/services/core/browser/customer-native-browser-client.ts; desktop-app/api/src/services/provider/customer-development-codex-account.ts (+7) |
| `desktop-app/electron/customer-guest-service-custody.ts` | 11998 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-guest-service.ts; host-app/dev/windows-canary-probe.ts |
| `desktop-app/electron/customer-guest-service.schema.json` | 4087 | Shared | DELETE-NOW | Unreferenced in code; only a prose mention | none in code; prose mention only in docs/architecture/customer-thin-controller.md |
| `desktop-app/electron/customer-guest-service.ts` | 31006 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-service.native.ts; desktop-app/electron/customer-windows-guest-service.native.ts |
| `desktop-app/electron/customer-host-package.ts` | 147 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-host-session.ts; desktop-app/electron/main.ts |
| `desktop-app/electron/customer-host-platform.ts` | 148 | Shared | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-host-runtime.ts` | 147 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-host-session.ts |
| `desktop-app/electron/customer-host-session-preload.ts` | 440 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | build-electron-main.js entry |
| `desktop-app/electron/customer-host-session.ts` | 12147 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-local-accounts.ts` | 9967 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-local-inference.ts` | 14294 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-local-os-owner.ts` | 149 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-local-accounts.ts |
| `desktop-app/electron/customer-mac-desktop-continuation.schema.json` | 13843 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: host-app/electron/customer-mac-desktop-credential-store.ts; scripts/deploy/customer-mac-factory-bundle.cjs (+3) |
| `desktop-app/electron/customer-mac-factory-consumer.schema.json` | 20376 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `desktop-app/electron/customer-mac-factory-consumer.ts` | 155 | Mac | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-mac-factory-package-admission.ts` | 164 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | build-electron-main.js entry |
| `desktop-app/electron/customer-mac-factory-runtime-handoff.schema.json` | 2025 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: host-app/electron/customer-mac-factory-runtime-handoff.ts; scripts/deploy/customer-mac-factory-bundle.cjs |
| `desktop-app/electron/customer-mac-factory-runtime-handoff.ts` | 162 | Mac | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-mac-first-desktop.ts` | 152 | Mac | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-mac-guest-desktop-observer-v3.swift` | 24160 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-shared-admin-native.schema.json; scripts/vm/mac/customer_shared_admin_native.py |
| `desktop-app/electron/customer-mac-guest-desktop-observer.swift` | 23531 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-bootstrap-signing.schema.json; scripts/vm/mac/sign-customer-bootstrap.py |
| `desktop-app/electron/customer-mac-guest-models.ts` | 20905 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-worker.ts |
| `desktop-app/electron/customer-mac-guest-provisioning.ts` | 157 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-mac-guest-service.native.ts` | 520 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/runtime-supervisor.ts |
| `desktop-app/electron/customer-mac-guest-worker.ts` | 5135 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | build-electron-main.js entry |
| `desktop-app/electron/customer-mac-model-selection-contract.ts` | 2326 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/api/src/services/provider/customer-development-codex-account.ts; desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-mac-model-selection.schema.json` | 1403 | Mac | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `desktop-app/electron/customer-mac-vnc-client-v3.swift` | 34620 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-shared-admin-native.schema.json; scripts/vm/mac/customer_shared_admin_native.py |
| `desktop-app/electron/customer-mac-vnc-client.swift` | 34659 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-bootstrap-signing.schema.json; scripts/vm/mac/customer-desktop-signing.schema.json (+1) |
| `desktop-app/electron/customer-native-browser-authority.ts` | 6111 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts; desktop-app/electron/customer-windows-guest-models.ts |
| `desktop-app/electron/customer-restore-image.swift` | 1965 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-bootstrap-signing.schema.json; scripts/vm/mac/sign-customer-bootstrap.py |
| `desktop-app/electron/customer-setup-main.ts` | 145 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-setup-preload.ts` | 3926 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | build-electron-main.js entry |
| `desktop-app/electron/customer-tart-bootstrap-transport.schema.json` | 1942 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: host-app/electron/customer-guest-agent-wire.ts; host-app/electron/customer-tart-bootstrap-client.ts (+2) |
| `desktop-app/electron/customer-tart-channel.swift` | 17490 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-bootstrap-signing.schema.json; scripts/vm/mac/customer-desktop-signing.schema.json (+2) |
| `desktop-app/electron/customer-tart-lifetime.schema.json` | 23628 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-tart-lifetime.ts (+2) |
| `desktop-app/electron/customer-tart-lifetime.swift` | 87837 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-desktop-signing.schema.json; scripts/vm/mac/customer-factory-qualification/identify-recovery/build-input.schema.json |
| `desktop-app/electron/customer-tart-lifetime.ts` | 148 | Mac | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-development-control.ts` | 7729 | Windows | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | desktop-app/electron/runtime-supervisor.ts |
| `desktop-app/electron/customer-windows-development-entry.ts` | 15008 | Windows | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | host-app/scripts/dev.cjs entry |
| `desktop-app/electron/customer-windows-development-source.ts` | 15509 | Windows | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | desktop-app/api/src/services/deploy/customer-development-worker.cjs; desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts (+4) |
| `desktop-app/electron/customer-windows-guest-baseline-contract.ts` | 96 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-guest-baseline-install.ts` | 81 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-guest-bootstrap.ts` | 158 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-guest-custody.ts` | 156 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-guest-models.ts` | 23331 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-windows-guest-worker.ts |
| `desktop-app/electron/customer-windows-guest-program.ts` | 156 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-guest-service.native.ts` | 435 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/runtime-supervisor.ts |
| `desktop-app/electron/customer-windows-guest-worker.ts` | 1389 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | build-electron-main.js entry |
| `desktop-app/electron/customer-windows-inference-custody.ts` | 12474 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/api/src/services/core/browser/customer-native-browser-client.ts; desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts (+4) |
| `desktop-app/electron/customer-windows-managed-hyperv.schema.json` | 1085 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `desktop-app/electron/customer-windows-managed-hyperv.ts` | 157 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-native.ts` | 149 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-postinstall.cmd` | 1372 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `desktop-app/electron/customer-windows-setup-main.ts` | 153 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-setup.ts` | 148 | Windows | DELETE-NOW | Importer-less compatibility re-export | none: no importer in any package; same-named Host file is imported directly |
| `desktop-app/electron/customer-windows-unattended.xml` | 4095 | Windows | DELETE-NOW | Unreferenced on master | none: no import, no build entry, no schema or path reference anywhere in the repo |
| `desktop-app/electron/guest-microphone-cable-setup.ts` | 4698 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/main.ts |
| `desktop-app/electron/local-mac-guest.ts` | 141 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/mini-computer-cli.ts` | 5836 | Shared | KEEP | CLI mini computer: native entry and environment (sets AGLIT_LOCAL_GUEST=1) | desktop-app/electron/main.ts |
| `desktop-app/electron/mini-computer-environment.ts` | 1912 | Shared | KEEP | CLI mini computer: native entry and environment (sets AGLIT_LOCAL_GUEST=1) | desktop-app/electron/computer-use.ts; desktop-app/electron/customer-guest-capture-permissions.ts (+2) |

### desktop-app/api guest side

| Path | Size | Platform | Decision | Reason | Proof |
| --- | --- | --- | --- | --- | --- |
| `desktop-app/api/src/middleware/customer-host-pipeline-admission.ts` | 3517 | Windows | KEEP | CLI mini computer: guest side of VM control and Host pipeline exchange | desktop-app/api/src/middleware/local-sdk-http-authorization.ts; desktop-app/api/src/routers/customer-host-pipeline-router.ts |
| `desktop-app/api/src/middleware/customer-vm-host-boundary.ts` | 1916 | Shared | KEEP | Store variant: VM-only host boundary; basis for excluding "this machine" code | desktop-app/api/src/services/native-execution-admission.ts; desktop-app/api/src/services/provider/provider-request-handler.ts (+3) |
| `desktop-app/api/src/routers/customer-guest-configuration-router.ts` | 2547 | Shared | KEEP | CLI mini computer: owner configuration and session pushed by the outer app; revisit in phase 2 | desktop-app/electron/main.ts |
| `desktop-app/api/src/routers/customer-guest-console-router.ts` | 11188 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/remote-access-server.ts; desktop-app/api/src/server.ts (+1) |
| `desktop-app/api/src/routers/customer-guest-session-router.ts` | 3460 | Shared | KEEP | CLI mini computer: owner configuration and session pushed by the outer app; revisit in phase 2 | desktop-app/electron/main.ts |
| `desktop-app/api/src/routers/customer-host-pipeline-router.ts` | 2253 | Windows | KEEP | CLI mini computer: guest side of VM control and Host pipeline exchange | desktop-app/electron/main.ts |
| `desktop-app/api/src/routers/customer-host-session-router.ts` | 2258 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host; needs untangling from its importers | desktop-app/electron/customer-host-session.ts |
| `desktop-app/api/src/routers/customer-host-vm-control-router.ts` | 2282 | Shared | KEEP | CLI mini computer: guest side of VM control and Host pipeline exchange | desktop-app/electron/main.ts |
| `desktop-app/api/src/services/core/browser/customer-native-browser-client.ts` | 18638 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/runtime/desktop-codex-platform.ts; desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts (+1) |
| `desktop-app/api/src/services/core/browser/customer-native-plugin-assets.ts` | 6165 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/runtime/desktop-codex-platform.ts; desktop-app/api/src/services/core/codex-computer-service.ts |
| `desktop-app/api/src/services/core/browser/customer-windows-initial-codex.ts` | 13495 | Windows | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts |
| `desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts` | 40744 | Windows | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/core/codex-computer-service.ts |
| `desktop-app/api/src/services/core/desktop/customer-native-automation-preparation.ts` | 5232 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/tool/first-party-providers/desktop/platforms/macos/MacOSDesktopAutomation.ts; desktop-app/api/src/services/user/customer-guest-configuration-service.ts (+1) |
| `desktop-app/api/src/services/deploy/customer-development-worker.cjs` | 7039 | Shared | DELETE-LATER 3 | Guest source-development support | desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts |
| `desktop-app/api/src/services/deploy/customer-guest-runtime-job.ts` | 1955 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts; host-app/dev/windows-canary-probe.ts |
| `desktop-app/api/src/services/deploy/customer-guest-supervisor-lifecycle.ts` | 6587 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/deploy/customer-guest-runtime-job.ts; desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts |
| `desktop-app/api/src/services/deploy/customer-guest-worker-loader.cjs` | 3122 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts |
| `desktop-app/api/src/services/devices/customer-phone-scope.ts` | 3776 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/middleware/local-sdk-request-scope.ts; desktop-app/api/src/middleware/remote-api-access-security-middleware.ts (+9) |
| `desktop-app/api/src/services/provider/customer-development-codex-account.ts` | 10523 | Shared | DELETE-LATER 3 | Guest source-development support | desktop-app/api/src/runtime/desktop-codex-platform.ts; desktop-app/api/src/services/chat/chat-orchestrator-service.ts (+7) |
| `desktop-app/api/src/services/provider/customer-model-catalog.ts` | 11183 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/source-development-model-catalog.ts; desktop-app/api/src/services/agent/employee-management-service.ts (+9) |
| `desktop-app/api/src/services/sdk/customer-guest-console-principal.ts` | 670 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/middleware/local-sdk-http-authorization.ts; desktop-app/api/src/middleware/local-sdk-request-scope.ts (+15) |
| `desktop-app/api/src/services/tool/first-party-providers/common/tart-guest-gateway.ts` | 1144 | Shared | KEEP | Not Host-related: phone gateway helper for the mobile computer service | desktop-app/api/src/services/core/mobile-computer-service.ts; desktop-app/api/src/services/devices/agent-phone-discovery.ts (+2) |
| `desktop-app/api/src/services/user/customer-guest-configuration-service.ts` | 13634 | Shared | KEEP | CLI mini computer: owner configuration and session pushed by the outer app; revisit in phase 2 | desktop-app/api/src/routers/customer-guest-configuration-router.ts; desktop-app/electron/main.ts |
| `desktop-app/api/src/services/user/customer-guest-local-owner.ts` | 5316 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/bootstrap.ts; desktop-app/api/src/middleware/local-sdk-request-scope.ts (+28) |
| `desktop-app/api/src/services/user/customer-guest-native-readiness-authority.ts` | 20319 | Shared | KEEP | CLI mini computer: owner configuration and session pushed by the outer app; revisit in phase 2 | desktop-app/api/src/routers/customer-guest-session-router.ts; desktop-app/api/src/services/provider/codex-native-control-service.ts |
| `desktop-app/api/src/services/user/customer-guest-session-authority.ts` | 6419 | Shared | KEEP | CLI mini computer: owner configuration and session pushed by the outer app; revisit in phase 2 | desktop-app/api/src/routers/customer-guest-session-router.ts; desktop-app/api/src/services/user/customer-guest-native-readiness-authority.ts (+1) |
| `desktop-app/api/src/services/user/customer-host-owner.ts` | 2263 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host; needs untangling from its importers | desktop-app/api/src/routers/customer-host-session-router.ts; desktop-app/api/src/routers/local-model-accounts-router.ts (+6) |
| `desktop-app/api/src/services/user/customer-host-session-service.ts` | 11042 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host; needs untangling from its importers | desktop-app/api/src/routers/customer-host-session-router.ts; desktop-app/api/src/services/user/customer-guest-configuration-service.ts (+3) |
| `desktop-app/api/src/services/user/customer-host-vm-control.ts` | 13552 | Shared | KEEP | CLI mini computer: guest side of VM control and Host pipeline exchange | desktop-app/api/src/routers/customer-host-vm-control-router.ts; desktop-app/api/src/services/tool/first-party-providers/system/system-tools.ts |
| `desktop-app/api/src/services/user/customer-windows-guest-local-owner.ts` | 3860 | Windows | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/sdk/local-sdk-json.ts; desktop-app/api/src/services/user/customer-guest-local-owner.ts (+6) |
| `desktop-app/api/src/services/user/customer-windows-owner-verifier.ts` | 9842 | Windows | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts; desktop-app/api/src/services/sdk/local-sdk-json.ts (+2) |
| `desktop-app/api/src/services/user/local-guest-setup-service.ts` | 6567 | Shared | KEEP | CLI mini computer still uses it (guest owner, console, model catalog, native browser) | desktop-app/api/src/routers/user-settings-router.ts |
| `desktop-app/api/src/utils/customer-development-renderer.ts` | 2952 | Shared | DELETE-LATER 3 | Guest source-development support | desktop-app/electron/main.ts |

## 3. DELETE-NOW removals, in order

Each line is one small commit. All 45 files have no importer, no build entry, no schema `$id`
reference and no path reference in code, scripts or pipelines. There are no automated tests in
this repo, so each commit is confirmed by a compile check and one real product check.

| # | Remove | Files | Size | Compile check | Product check |
| --- | --- | --- | --- | --- | --- |
| 1 | The 20 importer-less compatibility re-exports in `packages/desktop-app/electron` (rows marked "Importer-less compatibility re-export"). Each is a one-line `export * from '../../host-app/electron/...'` that nothing imports. | 20 | 2.7 KB | `pnpm --dir packages/desktop-app run type-check:electron` and `run build:electron` | Start the Desktop app in Dev and open a chat |
| 2 | `desktop-app/electron/customer-guest-native-readiness.ts`. Nothing imports it; the API has its own `api/src/services/user/customer-guest-native-readiness-authority.ts`. Regenerate `docs/INDEX.md` in the same commit. | 1 | 3.6 KB | `type-check:electron`, `type-check:api` | Dev mini computer reaches ready (`packages/host-app/scripts/install-dev-mini-computer-runtime.cjs`) |
| 3 | Stale duplicates in `desktop-app/electron`: `customer-windows-unattended.xml` and `customer-windows-postinstall.cmd`. The Host reads its own copies (`host-app/scripts/dev.cjs:124`, `electron-builder.windows-controller.config.cjs:53`); the Desktop copies already differ in size. | 2 | 5.5 KB | `build:electron` | `pnpm dev:host` on a Windows runner starts a setup |
| 4 | Unreferenced schemas in `desktop-app/electron`: `customer-mac-model-selection.schema.json`, `customer-windows-managed-hyperv.schema.json`, `customer-guest-service.schema.json` (update the mention in `docs/architecture/customer-thin-controller.md`). | 3 | 6.6 KB | `build:electron` | Same as 1 |
| 5 | `host-app/scripts/mac-stream-export.py`, `mac-stream-import.py`, `managed-mac-enrollment-native.py`. | 3 | 63.5 KB | `node packages/host-app/scripts/package-commands.cjs --help` | Staging Host Pipeline: Mac App Store build step passes |
| 6 | `host-app/scripts/managed/probe-windows-enrollment-interactive.ps1`. | 1 | 11.7 KB | none (PowerShell, not bundled) | Staging Host Pipeline: Windows build step passes |
| 7 | `host-app/dev/windows-local-application.schema.json`, `dev/windows-profile-acl.cs`. | 2 | 3.0 KB | `pnpm dev:host` on Windows compiles `dev/windows-main.ts` | The Windows dev Host window opens |
| 8 | `host-app/schema`: `managed-mac-enrollment`, `windows-guest-ui-relay`, `windows-openvmm-settings`, and three mentioned only in prose: `host-update-handoff` (`HOST-UPDATES.md`), `managed-mac-config-pin-recovery` (`docs/agent-guidance/managed-mac-config-pin-recovery.md`), `managed-existing-windows-ssh-bootstrap` (`scripts/managed/README-existing-windows-ssh-bootstrap.md`). Edit the prose in the same commit. | 6 | 22.3 KB | `pnpm --filter @aglit-ai/host-app run check:managed-viewer-policy` | Staging Host Pipeline: both build steps pass (`compile.cjs` freezes its inputs, so a missing input fails there) |
| 9 | `host-setup-shared/src/contracts`: `customer-desktop-development`, `customer-host-bridge-audit`, `customer-host-console`, `customer-host-sdk`, `customer-managed-windows-payload-seal`, `customer-windows-original-source-request`, `managed-extension-native-observation` (all `.schema.json`; the `.ts` contracts of the same name stay). | 7 | 27.8 KB | `pnpm --filter @aglit-ai/host-setup-shared run build:native` | Staging Host Pipeline: both build steps pass |

Total: 45 files, 146.7 KB. Commits 1 to 4 touch only the Desktop app; 5 to 9 touch Host source,
so they wait until the phase 2 session is no longer editing the Host.

Not on this list on purpose: manual operator tools that only documentation points at
(`scripts/prepare-mac-host.cjs`, `scripts/build-mac-store-billing.cjs`,
`dev/prepare-local-mac-store-guest.cjs`, `dev/openvmm-vsock-proxy.py`, the rest of
`scripts/managed/`). They have no importer, but people or agents may still run them by hand, so
they are filed under the phase that retires their flavor.

## 4. Size of phases 2 to 5

Engineering days for one engineer who knows the code, working with agents, excluding store
review waiting time. Each phase ends with the local release check in the plan, Mac then Windows.

| Phase | Work | Days | Removes |
| --- | --- | --- | --- |
| 1a | The nine DELETE-NOW commits above | 1 | 0.15 MB |
| 1b | Retire the non-Store flavors: cut the managed, vendor, factory, Tart-lifetime and warm-generation branches out of `customer-controller-main.ts`, `customer-setup-main.ts`, `customer-mac-store-custody.ts`, `local-mac-guest.ts`, `customer-windows-guest-custody.ts` and `customer-windows-guest-runtime.ts`, then delete the 145 files and the matching `scripts/deploy` tooling | 5 to 8 | 1.80 MB |
| 2 | Sign-in inside the VM: runtime sign-in shown through the local layer, registration from the guest, random device identity; then delete the Host-side account copies | 6 to 9 | 0.19 MB |
| 3 | VM module in the Desktop app: Mac engine, disk, bootstrap and transport behind one interface (6 to 9); the same for Windows OpenVMM, including a Windows dev runtime install script (9 to 13); computers list, "Add a computer", multi-VM limits and the setup UI mounted from `host-setup-shared` (6 to 9) | 21 to 31 | 0.72 MB of dev helpers, and 0.70 MB of shell is rewritten smaller |
| 4 | Store variant: build-time exclusion of "this machine" modules with a packaged-binary check, entitlements, billing, both store packagers re-pointed, TestFlight and Microsoft Store test submissions | 9 to 13 | nothing; adds the excluded-code guard |
| 5 | Retire the Host: adopt existing VMs in place, delete `packages/host-app`, trim `host-setup-shared`, remove Host tooling under `scripts/` | 6 to 9 | the rest of `host-app` and about 3.5 MB under `scripts/` |
| | **Total for 2 to 5** | **42 to 62** | |
| | **Total including 1a and 1b** | **48 to 71** | |

That is 10 to 14 working weeks for one engineer, or about 6 to 8 calendar weeks with Mac and
Windows run in parallel in phase 3 and phase 1b run beside phase 2.

Assumptions:

- Allen confirms the managed existing-VM Host and the direct Mac Host are retired (phase 1b).
  If the managed flavor must live on, 1b shrinks to the Mac side (3 to 4 days) and 0.6 MB of
  Windows code stays until phase 5.
- The KEEP code moves mostly as it is. Its file-system, ACL and signature checks are kept, not
  redesigned. A redesign of custody would double phase 3.
- Windows has never finished setup end to end (the plan's own risk). The Windows half of
  phase 3 carries that; its upper bound is the least certain number here.
- Apple and Microsoft accept one codebase built with exclusions. If not, phase 4 becomes the
  thin store shell fallback: add 5 to 8 days.
- No Production promotion is included; those need Allen's approval and store review time.

## 5. What contradicts the plan

1. **"Older Mac paths ... believed superseded by CLI install; confirm, then delete" is not
   confirmed.** None of them can be deleted today. `customer-mac-guest-custody.ts` constructs
   `CustomerMacFactoryConsumer` and `CustomerMacVendorConsumer` and is itself constructed by
   `customer-setup-main.ts:383` whenever the build is not a Mac App Store build.
   `customer-managed-mac-adoption.ts` and the `customer-host-generation-*` files are imported
   by `customer-controller-main.ts`. They are dead only in the sense that the flavors that
   reach them are no longer released.
2. **The plan does not mention the third Host flavor.** Besides the two Store builds,
   `packages/host-app/package.json` still has `build:managed`, `deploy:managed` and
   `deploy:managed-local` (`scripts/managed-package.cjs`): a signed "managed existing-VM" Host
   that adopts an administrator-enrolled VirtualBox, Hyper-V or Tart VM. It owns about 20
   files in `electron/`, 17 files in `scripts/managed/`, and 13 `host-setup-shared` contracts.
   `scripts/deploy/pipeline-host-producer.cjs` tells callers to use `build:managed`. The
   device table lists Iris and Milly as managed. **Decision needed from Allen:** is a managed
   Host still installed anywhere, and may that flavor be retired with the direct Mac flavor?
3. **The direct (non-Store) Host is retired in the release path but not in the code.**
   `scripts/package-commands.cjs` says "GitHub Host publication is retired" and the Pipeline
   builds only the two Store packages. Still present: `package:mac`, `package:windows`,
   `electron-builder.customer.config.cjs`, the root script `package:desktop:customer`, and the
   warm-generation self-update. The root script `restore:managed-mac` calls
   `host-app run vm:restore:mac`, which does not exist.
4. **"The Host imports almost nothing from the Desktop app" is true (about 10 imports),
   but the reverse is not.** The Desktop app imports the Host 35 times.
   `packages/desktop-app/electron` holds 30 one-line re-exports of Host files, and
   `electron/main.ts` still carries a "Desktop app acting as the Host" mode
   (`isCustomerHostPackage`, `customer-host-session.ts`, `customer-local-accounts.ts`,
   `customer-setup-preload.ts`). That mode predates `packages/host-app`. It is marked
   DELETE-LATER 1b and must be removed before the Desktop app gains the real VM module, or
   the two will be confused.
5. **Packaged-baseline code cannot be separated by file.** The baseline descriptor now carries
   the CLI bootstrap (`customer-mac-guest-provisioning.ts:471` runs
   `customerMacCliBootstrapCommand` when `appArchive.cliBootstrap` is set), and
   `customer-mac-store-custody.ts` acquires it through `customer-guest-baseline.ts`. The old
   archive-transfer branch lives inside those same files. Only
   `dev/local-packaged-customer-guest*` and `scripts/bundled-windows-guest.cjs` are
   baseline-only.
6. **Guest side: no file exists only for the old packaged-baseline guest.** The CLI mini
   computer starts with `--aglit-mini-computer-cli`, and `mini-computer-environment.ts` then
   sets `AGLIT_LOCAL_GUEST=1`, so it runs the same guest service, workers, routers and owner
   checks the packaged guest ran. What is old on the Desktop side is the Desktop-as-Host mode
   (item 4) and the signed Tart and factory helper sources (7 Swift files and 5 schemas,
   0.29 MB), which only `scripts/vm/mac` signing manifests pin.
7. **Numbers that differ from the plan** (the plan is updated to match):
   `host-app/electron` is 2.92 MB, not 2.85. The rest of `host-app` is 161 files and 1.32 MB.
   `host-setup-shared` is 0.96 MB. The guest side is 78 files and 0.57 MB in
   `desktop-app/electron` and 33 files and 0.26 MB in `desktop-app/api`, not 80 and 51.
   Accounts and sign-in copies are 22
   files and 0.19 MB, not 9 and 0.07. Development helpers are 26 files and 0.30 MB in
   `electron/` alone, not 9 and 0.11.
8. **About 3.5 MB of Host tooling sits outside the plan's 6 MB.** 287 files under `scripts/`
   (mostly `scripts/deploy` and `scripts/vm`) have customer, host, managed, guest, mac-store,
   windows-store or openvmm in their path, and `host-app/electron` imports from `scripts/` 127
   times. This inventory did not classify them. Phases 1b and 5 must.
9. **`host-setup-shared` is not Host-only.** 50 of its 148 files are imported by the mobile app,
   web app, runtime UI, public API, model proxy or Pipeline app (`account-server`,
   `remote-relay`, product introduction, mobile computer contracts). Phase 5 can trim it, not
   delete it; the package name will be misleading afterwards.
