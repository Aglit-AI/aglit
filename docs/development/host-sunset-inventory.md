# Host sunset inventory (phase 1)

File-by-file inventory for [Sunset the Host app](host-sunset-plan.md). The first pass
(2026-11-25, master `ed8ba37124aa`) was read-only. Phase 1a then removed the files nothing
references, in nine commits. The numbers and tables below are re-measured after those
commits, on master at `b49695cc9a1f` (2026-11-26).

Scope: all of `packages/host-app` and `packages/host-setup-shared`, plus the guest-side
files in `packages/desktop-app/electron` and `packages/desktop-app/api/src` whose path
contains customer, guest or mini-computer. 608 files, 5.91 MB of source (649 files and 6.03 MB
before phase 1a).

## Headline

| Decision | Files | Source size | Meaning |
| --- | --- | --- | --- |
| KEEP | 269 | 2.37 MB | Needed by a VM computer inside the Desktop app |
| PORT | 69 | 0.70 MB | Behaviour needed, re-expressed in the Desktop shell, UI or store packaging |
| DELETE-LATER 1b | 148 | 1.82 MB | Only serves non-Store Host flavors (managed existing-VM, direct Mac, self-update); retirement approved 2026-11-26, see section 6 |
| DELETE-LATER 2 | 26 | 0.19 MB | Goes when sign-in happens inside the VM (phase 2) |
| DELETE-LATER 3 | 86 | 0.72 MB | Goes when the VM module and dev flow live in the Desktop app (phase 3) |
| DELETE-LATER 5 | 10 | 0.10 MB | Goes when the Host package is deleted (phase 5) |
| **Total** | **608** | **5.91 MB** | |
| Removed in phase 1a | 41 | 0.13 MB | Unreferenced files, see section 3 |

Three things to know before reading the tables:

1. **Nothing provably dead is left.** After phase 1a every remaining file has an importer, a
   build entry or a document that cites it. 222 of the 228 files in `host-app/electron` are
   reachable from the Host build entries in `scripts/compile.cjs`; the other six are type
   declarations, templates read by path and one module the Desktop API imports.
2. **The suspected-dead Mac paths are alive behind build flavors.** `mac-factory`, `tart`,
   `vendor`, `managed-mac-adoption` and `host-generation` are imported by
   `customer-controller-main.ts`, `customer-setup-main.ts` and `customer-mac-guest-custody.ts`.
   They never run in a Store build, but two other flavors still have package scripts. Retiring
   those flavors (step "1b") is what frees 1.8 MB.
3. **What survives is about 2.4 MB of KEEP plus 0.7 MB to PORT.** Roughly half of the scope.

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

### host-app scripts, dev, native, schema (119 files, 0.94 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 3 | 69.2 | 17 | 70.9 | 0 | 0.0 |
| PORT | 15 | 90.6 | 6 | 31.3 | 5 | 54.0 |
| DELETE-LATER 1b | 1 | 2.8 | 24 | 249.3 | 3 | 49.6 |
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

### host-setup-shared (141 files, 0.93 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 14 | 61.7 | 10 | 32.9 | 76 | 599.6 |
| PORT | 0 | 0.0 | 0 | 0.0 | 8 | 20.1 |
| DELETE-LATER 1b | 0 | 0.0 | 13 | 121.8 | 9 | 75.6 |
| DELETE-LATER 2 | 0 | 0.0 | 0 | 0.0 | 4 | 4.5 |
| DELETE-LATER 3 | 0 | 0.0 | 0 | 0.0 | 7 | 13.9 |

### desktop-app/electron guest side (53 files, 0.56 MB)

| Decision | Mac files | Mac KB | Windows files | Windows KB | Shared files | Shared KB |
| --- | --- | --- | --- | --- | --- | --- |
| KEEP | 4 | 28.9 | 4 | 37.6 | 15 | 131.4 |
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
32 files and 0.46 MB. Setup UI and IPC is 5 files and 0.11 MB (PORT). VirtualBox and Hyper-V
survive only in the managed existing-VM flavor (22 files, 0.27 MB, DELETE-LATER 1b) and as
branches inside two KEEP files: `customer-windows-guest-custody.ts` (55 KB) and
`customer-windows-guest-runtime.ts` (136 KB).

Mac: the Store build constructs `CustomerMacStoreCustody` and the Virtualization helper
`native/mac-store-vm-engine.swift`. `customer-tart-bootstrap-client.ts` is KEEP despite its
name: it is the guest-agent channel the Store runtime uses for first boot.

## 2. Per-file table

Size in bytes. "Proof" is the importer or build entry that keeps the file alive, or
a documentation citation. `(+n)` means n more importers.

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
| `host-app/electron/customer-controller-main.ts` | 87192 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/src/main.ts |
| `host-app/electron/customer-controller-preload.ts` | 7939 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/src/preload.ts |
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
| `host-app/electron/customer-guest-baseline.ts` | 15595 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-store-custody.ts; host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-browser-bootstrap.ts` | 6526 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-guest-native-bootstrap.ts |
| `host-app/electron/customer-guest-completed-configuration.ts` | 8488 | Shared | DELETE-LATER 2 | Host pushes owner, provider and model into the guest; replaced by setup and sign-in inside the VM | host-app/electron/customer-setup-main.ts |
| `host-app/electron/customer-guest-configuration.ts` | 8936 | Shared | DELETE-LATER 2 | Host pushes owner, provider and model into the guest; replaced by setup and sign-in inside the VM | host-app/electron/customer-desktop-development-runtime.ts; host-app/electron/customer-desktop-source-handoff.ts (+9) |
| `host-app/electron/customer-guest-local-owner.ts` | 4915 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-mac-guest-custody.ts; host-app/electron/customer-mac-store-custody.ts (+1) |
| `host-app/electron/customer-guest-model-selection.ts` | 18049 | Shared | DELETE-LATER 2 | Host pushes owner, provider and model into the guest; replaced by setup and sign-in inside the VM | desktop-app/electron/customer-guest-model-selection.ts; host-app/electron/customer-controller-main.ts (+2) |
| `host-app/electron/customer-guest-native-bootstrap.ts` | 34941 | Mac | KEEP | First-boot bootstrap: CLI install, owner receipt, browser and guest preparation (archive-transfer branch can go in phase 3) | host-app/electron/customer-setup-main.ts |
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
| `host-app/electron/customer-host-platform.ts` | 3018 | Shared | PORT | Host shell (window, menus, profiles, setup IPC, storage); re-expressed in the Desktop app shell and its computers list | host-app/electron/customer-setup-main.ts; host-app/electron/customer-windows-managed-factory.ts (+1) |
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
| `host-app/electron/customer-mac-factory-consumer.ts` | 96435 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-guest-custody.ts |
| `host-app/electron/customer-mac-factory-contract.ts` | 9095 | Mac | KEEP | VM engine: closed JSON and source parsing reused by the Store custody, consumer and runtime (rename when moved) | host-app/electron/customer-codex-oauth-projection.ts; host-app/electron/customer-guest-phone-bridge.ts (+15) |
| `host-app/electron/customer-mac-factory-desktop-ssh.ts` | 8891 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts |
| `host-app/electron/customer-mac-factory-local-archive.ts` | 6432 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts |
| `host-app/electron/customer-mac-factory-package-admission.ts` | 252 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | desktop-app/electron/customer-mac-factory-package-admission.ts; host-app/src/factory-admission.ts |
| `host-app/electron/customer-mac-factory-recovery.schema.json` | 2101 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts |
| `host-app/electron/customer-mac-factory-runtime-handoff.schema.json` | 2025 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-runtime-handoff.ts |
| `host-app/electron/customer-mac-factory-runtime-handoff.ts` | 1986 | Mac | DELETE-LATER 1b | Mac factory image path (pre-vendor, direct-download Host only) | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-guest-authority.ts (+1) |
| `host-app/electron/customer-mac-first-desktop.ts` | 28152 | Mac | DELETE-LATER 1b | Factory/Tart desktop bring-up and warm Host update; not constructed in Store mode | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-factory-desktop-ssh.ts |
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
| `host-app/electron/customer-tart-lifetime.ts` | 22049 | Mac | DELETE-LATER 1b | Tart child-process engine; Store uses the Virtualization engine helper (native/mac-store-vm-engine.swift) | host-app/electron/customer-mac-factory-consumer.ts; host-app/electron/customer-mac-factory-runtime-handoff.ts (+2) |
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
| `host-app/electron/customer-windows-guest-baseline-install.ts` | 16644 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-original-source-node.ts (+1) |
| `host-app/electron/customer-windows-guest-bootstrap.ts` | 37749 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-chat-identity.ts` | 2787 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-runtime.ts |
| `host-app/electron/customer-windows-guest-credential-policy.ts` | 1279 | Windows | KEEP | First-logon bootstrap: Windows media, unattended answer, CLI install and guest account | host-app/electron/customer-windows-guest-custody.ts; host-app/electron/customer-windows-guest-runtime.ts (+3) |
| `host-app/electron/customer-windows-guest-custody.ts` | 55078 | Windows | KEEP | VM engine and guest runtime control; contains VirtualBox/Hyper-V branches to drop in phase 1b | host-app/dev/openvmm-custody.ts; host-app/dev/windows-installer-console.ts (+21) |
| `host-app/electron/customer-windows-guest-program.ts` | 3023 | Windows | KEEP | Local transport/viewer proxy for the Windows guest (vsock relay, UI lease, media) | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-openvmm-custody.ts |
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
| `host-app/electron/customer-windows-managed-hyperv.ts` | 17309 | Windows | DELETE-LATER 1b | Managed existing-VM flavor only (administrator-enrolled VirtualBox/Hyper-V guest) | host-app/electron/customer-controller-main.ts; host-app/electron/customer-windows-managed-factory-plan.ts (+2) |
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
| `host-app/electron/customer-windows-native.ts` | 8596 | Windows | KEEP | VM engine: native probes, private ACL custody and encrypted records | host-app/dev/windows-codex-resource.ts; host-app/dev/windows-profile-acl.ts (+25) |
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
| `host-app/electron/customer-windows-setup-main.ts` | 58245 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | host-app/dev/windows-main.ts; host-app/electron/customer-controller-main.ts (+2) |
| `host-app/electron/customer-windows-setup-storage.ts` | 7564 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | host-app/electron/customer-windows-setup-main.ts |
| `host-app/electron/customer-windows-setup.ts` | 34417 | Windows | PORT | Windows setup flow and IPC; re-expressed as "Add a computer -> VM" in the Desktop app | host-app/dev/windows-main.ts; host-app/electron/customer-windows-managed-factory.ts (+1) |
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
| `host-app/dev/windows-local-application.ts` | 4155 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-main.ts` | 30267 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | scripts/dev.cjs entry |
| `host-app/dev/windows-observer-inspector.ts` | 8897 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-canary-probe.ts |
| `host-app/dev/windows-openvmm-assets.ts` | 608 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | by name: host-app/electron-builder.windows-controller.config.cjs; host-app/electron/customer-windows-openvmm-assets.ts (+4) |
| `host-app/dev/windows-operation.ts` | 5009 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-packaging-retirement.ts` | 6163 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
| `host-app/dev/windows-product-check.ts` | 32085 | Windows | DELETE-LATER 3 | Windows Host development shell and probes; replaced by the Desktop dev flow | host-app/dev/windows-main.ts |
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
| `host-app/schema/host-update-handoff.schema.json` | 11579 | Shared | DELETE-LATER 1b | Warm-generation self-update contract (non-Store) | cited as the written contract in packages/host-app/HOST-UPDATES.md |
| `host-app/schema/mac-app-store-release.schema.json` | 1451 | Mac | PORT | Mac App Store release contract; phase 4 | host-app/scripts/mac-store-release-inputs.cjs |
| `host-app/schema/managed-existing-windows-ssh-bootstrap.schema.json` | 2837 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | cited in scripts/managed/README-existing-windows-ssh-bootstrap.md |
| `host-app/schema/managed-mac-config-pin-recovery.schema.json` | 2822 | Mac | DELETE-LATER 1b | Managed existing-VM flavor contract | cited in docs/agent-guidance/managed-mac-config-pin-recovery.md |
| `host-app/schema/managed-windows-assets.schema.json` | 828 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | host-app/electron-builder.windows-controller.config.cjs |
| `host-app/schema/managed-windows-credential-handoff.schema.json` | 925 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-app/scripts/managed/handoff-windows-guest-credential.ps1 |
| `host-app/schema/managed-windows-direct-credential.schema.json` | 833 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | run by hand or documentation only |
| `host-app/schema/managed-windows-enrollment.schema.json` | 2888 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-app/schema/managed-windows-guest-ui.schema.json |
| `host-app/schema/managed-windows-guest-ui.schema.json` | 2414 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | run by hand or documentation only |
| `host-app/schema/managed-windows-vbox-enrollment.schema.json` | 2823 | Windows | DELETE-LATER 1b | Managed existing-VM flavor contract | by name: host-setup-shared/src/contracts/customer-managed-windows-employee-restore.schema.json; host-setup-shared/src/contracts/customer-managed-windows-public-release-proof.schema.json (+3) |
| `host-app/schema/windows-native-compiler.schema.json` | 2364 | Windows | KEEP | VM engine: OpenVMM assets and native compiler contracts | by name: host-app/scripts/run-windows-native-compiler.cjs |
| `host-app/schema/windows-openvmm-assets.schema.json` | 4939 | Windows | KEEP | VM engine: OpenVMM assets and native compiler contracts | host-app/electron-builder.windows-controller.config.cjs; host-app/scripts/build-windows-openvmm-assets.cjs |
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
| `host-app/scripts/managed-package.cjs` | 10254 | Shared | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | package.json `build:managed`, `deploy:managed` |
| `host-app/scripts/managed/README-existing-windows-ssh-bootstrap.md` | 6461 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/README-windows-credential-handoff.md` | 6280 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/README-windows-vm-inspection-broker.md` | 8842 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/bootstrap-existing-windows-guest-ssh-guest.ps1` | 20919 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/bootstrap-existing-windows-guest-ssh.ps1 |
| `host-app/scripts/managed/bootstrap-existing-windows-guest-ssh.ps1` | 16018 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/enroll-windows-hyperv.ps1` | 14310 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/enroll-windows-vbox.ps1` | 29151 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/handoff-windows-guest-credential.ps1` | 32408 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | run by hand or documentation only |
| `host-app/scripts/managed/private-windows-enrollment-file.ps1` | 4015 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/bootstrap-existing-windows-guest-ssh.ps1; host-app/scripts/managed/handoff-windows-guest-credential.ps1 (+1) |
| `host-app/scripts/managed/probe-windows-enrollment-scope.ps1` | 2781 | Windows | DELETE-LATER 1b | Managed existing-VM flavor: operator enrollment scripts and packaging | by name: host-app/scripts/managed/handoff-windows-guest-credential.ps1 |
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
| `host-setup-shared/package.json` | 1938 | Shared | KEEP | Package metadata; trim exports in phase 5 | by name: .claude/settings.local.json; .husky/pre-commit (+256) |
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
| `host-setup-shared/src/contracts/customer-development-guest-baseline.schema.json` | 1426 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/dev/prepare-local-mac-store-guest.cjs; host-setup-shared/src/contracts/customer-development-guest-baseline.ts (+1) |
| `host-setup-shared/src/contracts/customer-development-guest-baseline.ts` | 1498 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/electron/customer-development-guest-baseline.ts; host-setup-shared/src/contracts/customer-guest-baseline-contract.ts |
| `host-setup-shared/src/contracts/customer-download-native-acceptance.cjs` | 7825 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-app/electron/customer-download-observer.ts; host-app/electron/customer-setup-main.ts (+4) |
| `host-setup-shared/src/contracts/customer-download-native-acceptance.schema.json` | 36855 | Shared | DELETE-LATER 1b | Direct-download qualification and public release check (retired Host channel) | host-setup-shared/src/contracts/customer-download-native-acceptance.cjs |
| `host-setup-shared/src/contracts/customer-employee-name.ts` | 616 | Shared | KEEP | Shared with mobile-app | host-app/electron/customer-local-setup-storage.ts; host-setup-shared/src/ui/CustomerLocalSetupPage.tsx (+1) |
| `host-setup-shared/src/contracts/customer-guest-account-rotation-intent.cjs` | 2191 | Shared | KEEP | Shared with desktop-app | desktop-app/electron/customer-guest-account-rotation.ts; host-app/electron/customer-guest-model-selection.ts |
| `host-setup-shared/src/contracts/customer-guest-account-rotation-intent.d.cts` | 715 | Shared | DELETE-LATER 2 | Host-side account hand-off contract | by name: desktop-app/electron/customer-guest-account-rotation.ts; host-app/electron/customer-guest-model-selection.ts |
| `host-setup-shared/src/contracts/customer-guest-app-install-failure.ts` | 1537 | Shared | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-mac-guest-provisioning.ts; host-setup-shared/src/ui/customerSetupFailureMessage.ts |
| `host-setup-shared/src/contracts/customer-guest-baseline-contract.ts` | 3336 | Shared | KEEP | First-boot bootstrap contract | host-app/electron/customer-development-guest-baseline.ts; host-app/electron/customer-guest-baseline.ts (+5) |
| `host-setup-shared/src/contracts/customer-guest-release-contract.ts` | 4337 | Shared | KEEP | First-boot bootstrap contract | host-app/electron/customer-guest-release.ts; host-app/src/baseline-admission.ts (+1) |
| `host-setup-shared/src/contracts/customer-host-bridge-audit.ts` | 934 | Shared | KEEP | Local transport and VM control contract | host-app/electron/customer-host-bridge-audit.ts; host-app/electron/customer-host-chat-read.ts (+3) |
| `host-setup-shared/src/contracts/customer-host-computers.ts` | 2979 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-controller-main.ts; host-app/electron/customer-host-computers.ts (+3) |
| `host-setup-shared/src/contracts/customer-host-console.ts` | 3321 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/dev/windows-console-ui.ts; host-app/dev/windows-main.ts (+17) |
| `host-setup-shared/src/contracts/customer-host-diagnostic-binding.schema.json` | 659 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-setup-shared/src/contracts/customer-host-diagnostic-binding.ts |
| `host-setup-shared/src/contracts/customer-host-diagnostic-binding.ts` | 852 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-controller-preload.ts; host-app/electron/customer-host-bridge-audit.ts (+2) |
| `host-setup-shared/src/contracts/customer-host-environment.ts` | 2476 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-host-package.ts; host-app/electron/customer-profile-platform-adapter.ts (+1) |
| `host-setup-shared/src/contracts/customer-host-pipeline-command.cjs` | 996 | Shared | KEEP | Local transport and VM control contract | host-setup-shared/src/contracts/customer-host-pipeline-exchange.ts; pipeline-app/src/device-pipeline-host-queue.cjs |
| `host-setup-shared/src/contracts/customer-host-pipeline-command.d.cts` | 230 | Shared | KEEP | Local transport and VM control contract | by name: host-setup-shared/package.json; host-setup-shared/src/contracts/customer-host-pipeline-exchange.ts |
| `host-setup-shared/src/contracts/customer-host-pipeline-exchange.ts` | 8698 | Shared | KEEP | Local transport and VM control contract | desktop-app/api/src/routers/customer-host-pipeline-router.ts; desktop-app/electron/main.ts (+3) |
| `host-setup-shared/src/contracts/customer-host-platform-adapter.ts` | 9004 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/dev/background.ts; host-app/electron/customer-profile-platform-adapter.ts (+4) |
| `host-setup-shared/src/contracts/customer-host-record-storage.ts` | 254 | Shared | PORT | Host shell contract (console origin, window actions, namespaces); folded into the Desktop shell | host-app/electron/customer-codex-copy-state.ts; host-app/electron/customer-controller-storage.ts (+8) |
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
| `host-setup-shared/src/contracts/customer-windows-guest-baseline-contract.ts` | 15558 | Windows | KEEP | First-boot bootstrap contract | host-app/dev/windows-local-application.ts; host-app/dev/windows-packaging-retirement.ts (+5) |
| `host-setup-shared/src/contracts/customer-windows-guest-local-owner.ts` | 314 | Windows | KEEP | First-boot bootstrap contract | desktop-app/api/src/services/user/customer-windows-guest-local-owner.ts; host-app/electron/customer-windows-development-contract.ts (+5) |
| `host-setup-shared/src/contracts/customer-windows-host-transport.json` | 169 | Shared | KEEP | Local transport and VM control contract | host-app/electron/customer-windows-host-transport.ts; host-app/scripts/dev.cjs (+2) |
| `host-setup-shared/src/contracts/customer-windows-iso-selection.schema.json` | 1148 | Windows | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-windows-iso-cache.cjs |
| `host-setup-shared/src/contracts/customer-windows-original-source-request.ts` | 3596 | Shared | DELETE-LATER 3 | Source-development contract; replaced by the Desktop dev flow | host-app/electron/customer-windows-guest-runtime.ts; host-app/electron/customer-windows-original-source-receiver.ts (+2) |
| `host-setup-shared/src/contracts/customer-windows-setup-save-failure.ts` | 2984 | Windows | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-windows-setup-main.ts; host-setup-shared/src/ui/customerSetupFailureMessage.ts |
| `host-setup-shared/src/contracts/customer-windows-storage-record.ts` | 1214 | Windows | KEEP | Setup contract used by the VM setup flow | host-app/electron/customer-windows-record-storage.ts |
| `host-setup-shared/src/contracts/desktop-oauth-callback.cjs` | 1899 | Shared | KEEP | Not Host-specific: used by desktop-app, public-api, runtime-ui, web-app | desktop-app/api/src/routers/user-oauth-router.ts; public-api/src/worker/public-api-worker.ts (+2) |
| `host-setup-shared/src/contracts/desktop-oauth-callback.d.cts` | 200 | Shared | KEEP | Not Host-specific: used by shared packages | by name: desktop-app/api/src/routers/user-oauth-router.ts; desktop-app/vite.config.ts (+8) |
| `host-setup-shared/src/contracts/guest-blackhole-installer.cjs` | 5485 | Shared | KEEP | First-boot bootstrap contract | desktop-app/electron/guest-microphone-cable-setup.ts; host-app/electron/customer-guest-native-bootstrap.ts |
| `host-setup-shared/src/contracts/guest-blackhole-installer.d.cts` | 352 | Shared | KEEP | First-boot bootstrap contract | by name: desktop-app/electron/guest-microphone-cable-setup.ts; host-app/electron/customer-guest-native-bootstrap.ts |
| `host-setup-shared/src/contracts/mac-store-billing.ts` | 1489 | Mac | KEEP | Store billing and entitlements contract | host-app/electron/customer-controller-preload.ts; host-app/electron/customer-mac-store-billing.ts (+1) |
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
| `desktop-app/electron/customer-development-control.ts` | 10636 | Shared | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | desktop-app/api/src/services/core/desktop/customer-native-automation-preparation.ts; desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts (+4) |
| `desktop-app/electron/customer-grok-session.ts` | 8454 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-local-inference.ts; desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-guest-account-rotation.ts` | 10806 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-guest-capture-permissions.ts` | 7391 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-guest-model-config.ts` | 5545 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-guest-model-selection.ts` | 156 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-guest-service-contract.ts` | 4994 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/api/src/services/core/browser/customer-native-browser-client.ts; desktop-app/api/src/services/provider/customer-development-codex-account.ts (+7) |
| `desktop-app/electron/customer-guest-service-custody.ts` | 11998 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-guest-service.ts; host-app/dev/windows-canary-probe.ts |
| `desktop-app/electron/customer-guest-service.schema.json` | 4087 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | cited as the written contract in docs/architecture/customer-thin-controller.md |
| `desktop-app/electron/customer-guest-service.ts` | 31006 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-service.native.ts; desktop-app/electron/customer-windows-guest-service.native.ts |
| `desktop-app/electron/customer-host-package.ts` | 147 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-host-session.ts; desktop-app/electron/main.ts |
| `desktop-app/electron/customer-host-runtime.ts` | 147 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-host-session.ts |
| `desktop-app/electron/customer-host-session-preload.ts` | 440 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | build-electron-main.js entry |
| `desktop-app/electron/customer-host-session.ts` | 12147 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-local-accounts.ts` | 9967 | Shared | DELETE-LATER 1b | Old path: Desktop app acting as the Host (isCustomerHostPackage in main.ts); superseded by packages/host-app | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-local-inference.ts` | 14294 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-models.ts |
| `desktop-app/electron/customer-local-os-owner.ts` | 149 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/customer-local-accounts.ts |
| `desktop-app/electron/customer-mac-desktop-continuation.schema.json` | 13843 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: host-app/electron/customer-mac-desktop-credential-store.ts; scripts/deploy/customer-mac-factory-bundle.cjs (+3) |
| `desktop-app/electron/customer-mac-factory-consumer.schema.json` | 20376 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `desktop-app/electron/customer-mac-factory-package-admission.ts` | 164 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | build-electron-main.js entry |
| `desktop-app/electron/customer-mac-factory-runtime-handoff.schema.json` | 2025 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: host-app/electron/customer-mac-factory-runtime-handoff.ts; scripts/deploy/customer-mac-factory-bundle.cjs |
| `desktop-app/electron/customer-mac-guest-desktop-observer-v3.swift` | 24160 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-shared-admin-native.schema.json; scripts/vm/mac/customer_shared_admin_native.py |
| `desktop-app/electron/customer-mac-guest-desktop-observer.swift` | 23531 | Mac | DELETE-LATER 1b | Old guest: signed Tart/factory helper source or contract, pinned only by scripts/vm/mac | by name: scripts/vm/mac/customer-bootstrap-signing.schema.json; scripts/vm/mac/sign-customer-bootstrap.py |
| `desktop-app/electron/customer-mac-guest-models.ts` | 20905 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-mac-guest-worker.ts |
| `desktop-app/electron/customer-mac-guest-provisioning.ts` | 157 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/customer-mac-guest-service.native.ts` | 520 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/runtime-supervisor.ts |
| `desktop-app/electron/customer-mac-guest-worker.ts` | 5135 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | build-electron-main.js entry |
| `desktop-app/electron/customer-mac-model-selection-contract.ts` | 2326 | Mac | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/api/src/services/provider/customer-development-codex-account.ts; desktop-app/electron/customer-mac-guest-models.ts |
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
| `desktop-app/electron/customer-windows-development-control.ts` | 7729 | Windows | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | desktop-app/electron/runtime-supervisor.ts |
| `desktop-app/electron/customer-windows-development-entry.ts` | 15008 | Windows | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | host-app/scripts/dev.cjs entry |
| `desktop-app/electron/customer-windows-development-source.ts` | 15509 | Windows | DELETE-LATER 3 | Guest source-development entry; replaced by the Desktop dev flow | desktop-app/api/src/services/deploy/customer-development-worker.cjs; desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts (+4) |
| `desktop-app/electron/customer-windows-guest-models.ts` | 23331 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/customer-windows-guest-worker.ts |
| `desktop-app/electron/customer-windows-guest-service.native.ts` | 435 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/runtime-supervisor.ts |
| `desktop-app/electron/customer-windows-guest-worker.ts` | 1389 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | build-electron-main.js entry |
| `desktop-app/electron/customer-windows-inference-custody.ts` | 12474 | Windows | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/api/src/services/core/browser/customer-native-browser-client.ts; desktop-app/api/src/services/core/browser/customer-windows-native-public-assets.ts (+4) |
| `desktop-app/electron/guest-microphone-cable-setup.ts` | 4698 | Shared | KEEP | CLI mini computer still uses it: guest service, provider worker or capture setup behind AGLIT_LOCAL_GUEST | desktop-app/electron/main.ts |
| `desktop-app/electron/local-mac-guest.ts` | 141 | Shared | DELETE-LATER 1b | Compatibility re-export of a Host file, imported only by the Desktop-as-Host path in main.ts | desktop-app/electron/main.ts |
| `desktop-app/electron/mini-computer-cli.ts` | 6343 | Shared | KEEP | CLI mini computer: native entry and environment (sets AGLIT_LOCAL_GUEST=1) | desktop-app/electron/main.ts |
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

## 3. Phase 1a: what was removed

Done on 2026-11-26. 41 files and 125 KB, in nine commits on master, each re-verified as
unreferenced on the then-current master immediately before removal.

| # | Commit | Removed | Files |
| --- | --- | --- | --- |
| 1 | `10cda5b5aa` | The 20 importer-less re-exports of Host files in `desktop-app/electron` | 20 |
| 2 | `0386f3b0f9` | `desktop-app/electron/customer-guest-native-readiness.ts` | 1 |
| 3 | `e3611fded0` | Stale copies of `customer-windows-unattended.xml` and `customer-windows-postinstall.cmd` in `desktop-app/electron` | 2 |
| 4 | `0486f74675` | `customer-mac-model-selection.schema.json`, `customer-windows-managed-hyperv.schema.json` in `desktop-app/electron` | 2 |
| 5 | `3b077c2133` | `host-app/scripts/mac-stream-export.py`, `mac-stream-import.py`, `managed-mac-enrollment-native.py` | 3 |
| 6 | `4ff9993b13` | `host-app/scripts/managed/probe-windows-enrollment-interactive.ps1` | 1 |
| 7 | `01f7a6fd56` | `host-app/dev/windows-local-application.schema.json`, `dev/windows-profile-acl.cs` | 2 |
| 8 | `18d3ee6ed2` | `host-app/schema`: `managed-mac-enrollment`, `windows-guest-ui-relay`, `windows-openvmm-settings` | 3 |
| 9 | `b49695cc9a` | Seven unreferenced `.schema.json` files in `host-setup-shared/src/contracts` | 7 |

Four files from the first list were kept, because a document cites each as the written
contract of something that still exists: `desktop-app/electron/customer-guest-service.schema.json`
(now KEEP), and `host-app/schema/host-update-handoff`, `managed-mac-config-pin-recovery` and
`managed-existing-windows-ssh-bootstrap` (now DELETE-LATER 1b, removed with their flavor and
its documents).

How each commit was checked (details are in the commit messages):

- **Commits 1 to 4 (Desktop).** In Agle's checkout, with and without the files: `tsc --noEmit`
  for the electron and api typecheck projects gave the same existing errors both ways, and
  `scripts/build-electron-main.js` produced byte-identical bundles apart from one timestamped
  manifest. `scripts/dev/premerge-compile-check.cjs` on each candidate: 0 new type errors.
- **Commits 5 to 9 (Host and shared).** Every Host entry was bundled with esbuild before and
  after: same 387 source inputs, none of them a removed file. `tsc` for
  `host-setup-shared/tsconfig.native.json`: 0 errors both ways. The pre-merge check: 0 new
  errors.
- **Real builds.** The Staging "Desktop Staging app (Mac)" Pipeline built and applied
  `3b077c2133`, which contains commits 1 to 5. The Host Pipeline's Mac App Store build
  passed at commits 1, 2, 3 and 4, and again at `be75a1f895`, which contains all nine.
- **Not confirmed by a real build yet.** The Host Windows build for any of the nine: its lane
  has been waiting behind an earlier run. Two Host Mac runs in between (`18d3ee6ed2` and
  `b49695cc9a`) failed in their controller stage because the Mac runner had under 12 GB free;
  the next run passed once space was back.
- **Not run at all.** Starting the Dev app by hand, `pnpm dev:host` on a Windows runner, and a
  Dev mini computer reaching ready. The bundle comparisons above stand in for them.

## 4. Size of phases 2 to 5

Engineering days for one engineer who knows the code, working with agents, excluding store
review waiting time. Each phase ends with the local release check in the plan, Mac then Windows.

| Phase | Work | Days | Removes |
| --- | --- | --- | --- |
| 1a | Remove unreferenced files (section 3) | done | 0.13 MB |
| 1b (approved 2026-11-26) | Retire the non-Store flavors: cut the managed, vendor, factory, Tart-lifetime and warm-generation branches out of `customer-controller-main.ts`, `customer-setup-main.ts`, `customer-mac-store-custody.ts`, `local-mac-guest.ts`, `customer-windows-guest-custody.ts` and `customer-windows-guest-runtime.ts`, then delete the 148 files and the matching `scripts/deploy` tooling (cut list in section 6) | 5 to 8 | 1.82 MB |
| 2 | Sign-in inside the VM: runtime sign-in shown through the local layer, registration from the guest, random device identity; then delete the Host-side account copies | 6 to 9 | 0.19 MB |
| 3 | VM module in the Desktop app: Mac engine, disk, bootstrap and transport behind one interface (6 to 9); the same for Windows OpenVMM, including a Windows dev runtime install script (9 to 13); computers list, "Add a computer", multi-VM limits and the setup UI mounted from `host-setup-shared` (6 to 9) | 21 to 31 | 0.72 MB of dev helpers, and 0.70 MB of shell is rewritten smaller |
| 4 | Store variant: build-time exclusion of "this machine" modules with a packaged-binary check, entitlements, billing, both store packagers re-pointed, TestFlight and Microsoft Store test submissions | 9 to 13 | nothing; adds the excluded-code guard |
| 5 | Retire the Host: adopt existing VMs in place, delete `packages/host-app`, trim `host-setup-shared`, remove Host tooling under `scripts/` | 6 to 9 | the rest of `host-app` and about 3.5 MB under `scripts/` |
| | **Total for 2 to 5** | **42 to 62** | |
| | **Total including 1b** | **47 to 70** | |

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
   files in `electron/`, 16 files in `scripts/managed/`, and 13 `host-setup-shared` contracts.
   `scripts/deploy/pipeline-host-producer.cjs` tells callers to use `build:managed`. The
   device table lists Iris and Milly as managed. **Decided 2026-11-26:** both the managed and
   the direct flavor are retired; no managed existing-VM Host exists any more (section 6).
3. **The direct (non-Store) Host is retired in the release path but not in the code.**
   `scripts/package-commands.cjs` says "GitHub Host publication is retired" and the Pipeline
   builds only the two Store packages. Still present: `package:mac`, `package:windows`,
   `electron-builder.customer.config.cjs`, the root script `package:desktop:customer`, and the
   warm-generation self-update. The root script `restore:managed-mac` calls
   `host-app run vm:restore:mac`, which does not exist.
4. **"The Host imports almost nothing from the Desktop app" is true (about 10 imports),
   but the reverse is not.** The Desktop app imports the Host 35 times.
   `packages/desktop-app/electron` held 30 one-line re-exports of Host files (10 remain after
   phase 1a, all imported by that old mode), and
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
   `host-app/electron` is 2.92 MB, not 2.85. Before phase 1a the rest of `host-app` was 161
   files and 1.32 MB, `host-setup-shared` 0.96 MB, and the guest side 78 files and 0.57 MB in
   `desktop-app/electron` and 33 files and 0.26 MB in `desktop-app/api`, not 80 and 51. After
   phase 1a they are 153 files and 1.24 MB, 141 files and 0.93 MB, and 53 and 33 files.
   Accounts and sign-in copies are 22
   files and 0.19 MB, not 9 and 0.07. Development helpers are 26 files and 0.30 MB in
   `electron/` alone, not 9 and 0.11.
8. **About 3.5 MB of Host tooling sits outside the plan's 6 MB.** 286 files under `scripts/`
   (mostly `scripts/deploy` and `scripts/vm`) have customer, host, managed, guest, mac-store,
   windows-store, openvmm or mini-computer in their path, and `host-app/electron` imports from
   `scripts/` 127 times. Appendix A classifies them: 91 files (1.12 MB) are part of the Store
   build chain and are ported in phase 4, 169 files (2.20 MB) are stand-alone tooling of the
   non-Store flavors and go with phase 1b, 11 are used elsewhere and 15 need a look by hand.
9. **`host-setup-shared` is not Host-only.** 50 of its 141 files are imported by the mobile app,
   web app, runtime UI, public API, model proxy or Pipeline app (`account-server`,
   `remote-relay`, product introduction, mobile computer contracts). Phase 5 can trim it, not
   delete it; the package name will be misleading afterwards.

## 6. Phase 1b cut list (approved 2026-11-26, in progress)

**Decision.** Allen, 2026-11-26, asked whether the managed existing-VM Host and the direct
(non-Store) Host can be retired now: "Yes, retire both". He then added that there is no
managed existing-VM Host any more and that the only target is the Desktop app running a
computer in a VM. Nothing installed needs preserving or migrating for those flavors. Every
KEEP and PORT file is judged against that target: a file that exists only for adopting an
existing VM, administrator enrolment, vendor or factory images, or Host self-update goes.

This section retires every Host flavor that is not a Store build, plus the old "Desktop app
acting as the Host" mode. `packages/desktop-app` is cut last, after the phase 2 session has
finished in those files. Progress is recorded at the end of this section.

The 148 files marked DELETE-LATER 1b fall into six clusters, with one exception noted below. Line numbers are for master at
`b49695cc9a`. "Cut sites" are the places in files that stay where the cluster is imported or
called; once they are gone the cluster's files have no importer left.

| Step | Cluster | Files | Size |
| --- | --- | --- | --- |
| 1 | Public release check and download qualification | 22 | 0.28 MB |
| 2 | Managed existing-VM, Windows (VirtualBox, Hyper-V) | 48 | 0.50 MB |
| 3 | Managed existing-VM, Mac (adoption) | 4 | 0.04 MB |
| 4 | Non-Store Mac custody (factory, vendor image, Tart lifetime) | 45 | 0.84 MB |
| 5 | Warm-generation self-update | 11 | 0.11 MB |
| 6 | Desktop app acting as the Host | 17 | 0.04 MB |

One file leaves the list: `host-app/electron/customer-host-generation-zip.ts` is imported by
the kept `customer-guest-archive-identity.ts` and `customer-guest-streamed-repair.ts`. It is a
ZIP inventory helper and should be renamed and kept.

**Order, and why every step builds.** The clusters import each other in one direction after
the cut sites are removed: the release check uses managed Windows release code (so they go
first, together where they touch), the non-Store Mac custody uses the warm-generation contract
(so custody goes before self-update), and the Desktop-as-Host mode re-exports Host files (so it
goes last or the re-exports break). Each step is one or two commits: first the cut sites, then
the file deletions, so a failed build points at one cluster. After each step run the same
checks as phase 1a (esbuild of every Host entry, the pre-merge type check, and the Staging Host
Pipeline's two build steps) and the plan's local release check for a VM computer on Mac.

### Step 1. Public release check and download qualification (22 files, 0.28 MB)

Entry points: the `--aglit-public-release-check` process argument, and the download observer created at `customer-controller-main.ts:405`. Nothing in `package.json` or the Pipeline starts them.

Branches to cut: `--aglit-public-release-check` argument handling and `mountWindowsReleaseCheck` in `customer-controller-main.ts`; the "public qualification" journey (`runCustomerPublicQualification`); the download observer passed into both setup mains.

| File that stays | Imports from this cluster |
| --- | --- |
| `host-app/electron/customer-controller-main.ts` | `customer-download-observer.ts` (import at line 37, used at 405); `customer-public-qualification-driver.ts` (import at line 18, used at 850); `customer-public-release-check.ts` (import at line 25, used at 188); `customer-windows-managed-release.ts` (import at line 74, used at 858); `customer-windows-release-check.ts` (import at line 26, used at 226, 281, 857, 861) |
| `host-app/electron/customer-host-package.ts` | `customer-download-maintenance.cjs` (import at line 338); `customer-download-process.cjs` (import at line 339) |
| `host-app/electron/customer-setup-main.ts` | `customer-download-guest-observation.ts` (import at line 42, used at 350); `customer-download-native-acceptance.cjs` (import at line 44); `customer-download-observer.ts` (import at line 8, used at 64, 86, 446) |
| `host-app/electron/customer-windows-guest-runtime.ts` | `customer-download-guest-observation.ts` (import at line 45, used at 1010); `customer-public-release-check.ts` (import at line 29, used at 1001, 1005); `customer-windows-managed-release-guest.ts` (import at line 31, used at 294, 304); `customer-windows-release-guest.ts` (import at line 30, used at 1003, 1004); `managed-public-release-tools.cjs` (import at line 32, used at 282, 283, 291, 298) |
| `host-app/electron/customer-windows-setup-main.ts` | `customer-download-guest-observation.ts` (import at line 8, used at 625); `customer-download-maintenance.cjs` (import at line 577); `customer-download-native-acceptance.cjs` (import at line 41); `customer-download-observer.ts` (import at line 9, used at 50, 69); `customer-public-release-check.ts` (import at line 19, used at 656); `customer-windows-qualification-media.ts` (import at line 7, used at 75) |
| `scripts/deploy/customer-download-factory-dependency.cjs` | `customer-download-native-acceptance.cjs` (import at line 8) |
| `scripts/deploy/customer-download-windows-process-trace.cjs` | `customer-download-native-acceptance.cjs` (import at line 6); `customer-download-process.cjs` (import at line 7) |

Files that then become deletable: `customer-download-guest-observation.ts`, `customer-download-observer.ts`, `customer-public-qualification-driver.ts`, `customer-windows-managed-release-guest.ts`, `customer-windows-managed-release.ts`, `customer-windows-qualification-media.ts`, `customer-windows-release-artifact.ts`, `customer-windows-release-check.ts`, `customer-windows-release-guest.ts`, `customer-windows-release-native.ts`, `customer-download-native-acceptance.cjs`, `customer-download-native-acceptance.schema.json`, `customer-public-release-check.schema.json`, `customer-public-release-check.ts`, `customer-qualification-maintenance.schema.json`, `managed-public-release-tools-windows.cjs`, `managed-public-release-tools-windows.d.cts`, `managed-public-release-tools.cjs`, `managed-public-release-tools.d.cts`, `managed-public-release-tools.schema.json`, `customer-download-maintenance.cjs`, `customer-download-process.cjs`.

Also remove: `host-setup-shared` contracts `customer-public-release-check*`, `managed-public-release-tools*`, `customer-download-native-acceptance*`, `customer-qualification-maintenance.schema.json`, `native/customer-download-*.cjs`. Documents: `docs/architecture/customer-download-cd.md`, `scripts/deploy/README-pipeline-customer-downloads.md`, `scripts/deploy/README-customer-qualification-maintenance.md`.

### Step 2. Managed existing-VM, Windows (VirtualBox, Hyper-V) (48 files, 0.50 MB)

Entry points: `build:managed`, `deploy:managed`, `deploy:managed-local` in `packages/host-app/package.json` (`scripts/managed-package.cjs`), which write a `customer-host-entry.json` with `buildFlavor: managed-existing-vm`; the operator scripts in `scripts/managed/`.

Branches to cut: `isManagedExistingVmPackage(process.resourcesPath)` in `customer-controller-main.ts` (lines 191, 192, 233, 302, 818), the managed Windows enrollment and viewer code there (lines 297 to 338, 389 and 716), the employee restore and prepare arguments (`managedWindowsEmployeeRestoreArgument`, `managedWindowsEmployeePrepareArgument`, lines 189 to 219), and the VirtualBox branches in `customer-windows-guest-runtime.ts` (lines 254 to 304 and 891 to 962).

| File that stays | Imports from this cluster |
| --- | --- |
| `host-app/electron-builder.windows-controller.config.cjs` | `managed-windows-assets.schema.json` (import at line 74) |
| `host-app/electron/customer-controller-main.ts` | `customer-windows-employee-restore.ts` (import at line 70, used at 189, 219); `customer-windows-managed-factory-plan.ts` (import at line 72, used at 212); `customer-windows-managed-factory.ts` (import at line 71, used at 190, 211); `customer-windows-managed-guest-ui.ts` (import at line 42,76, used at 338, 716); `customer-windows-managed-hyperv.ts` (import at line 68, used at 389); `customer-windows-managed-vbox-bridge.ts` (import at line 75, used at 716); `customer-windows-managed-vbox.ts` (import at line 69, used at 297, 299, 716) |
| `host-app/electron/customer-windows-guest-runtime.ts` | `customer-managed-windows-employee-restore.cjs` (import at line 57); `customer-managed-windows-payload-seal.ts` (import at line 55, used at 916); `customer-managed-windows-vbox.ts` (import at line 54, used at 895); `customer-windows-managed-assets.ts` (import at line 52, used at 899, 938); `customer-windows-managed-guest-ui.ts` (import at line 50, used at 954, 959); `customer-windows-managed-vbox-bridge.ts` (import at line 49, used at 258, 265, 274, 909); `customer-windows-managed-vbox-programs.ts` (import at line 53, used at 288, 912, 921, 940, 942, 946); `customer-windows-managed-vbox-ui.ts` (import at line 51, used at 960); `customer-windows-managed-vbox.ts` (import at line 48, used at 254, 255, 258, 266, 274, 276, 279, 282 and 5 more) |
| `scripts/deploy/package-customer-windows-native-guest-archive.cjs` | `bundled-windows-guest.cjs` (import at line 260,281) |

Files that then become deletable: `customer-windows-direct-stream.ts`, `customer-windows-employee-restore.ts`, `customer-windows-managed-assets.ts`, `customer-windows-managed-direct-program.ts`, `customer-windows-managed-factory-plan.ts`, `customer-windows-managed-factory.ts`, `customer-windows-managed-guest-program.ts`, `customer-windows-managed-guest-ui.ts`, `customer-windows-managed-hyperv.ts`, `customer-windows-managed-vbox-bridge.ts`, `customer-windows-managed-vbox-programs.ts`, `customer-windows-managed-vbox-ui.ts`, `customer-windows-managed-vbox.ts`, `customer-windows-managed-vm-broker.ts`, `customer-windows-ssh-options.ts`, `managed-existing-windows-ssh-bootstrap.schema.json`, `managed-windows-assets.schema.json`, `managed-windows-credential-handoff.schema.json`, `managed-windows-direct-credential.schema.json`, `managed-windows-enrollment.schema.json`, `managed-windows-guest-ui.schema.json`, `managed-windows-vbox-enrollment.schema.json`, `bundled-windows-guest.cjs`, `managed-package.cjs`, `README-existing-windows-ssh-bootstrap.md`, `README-windows-credential-handoff.md`, `README-windows-vm-inspection-broker.md`, `bootstrap-existing-windows-guest-ssh-guest.ps1`, `bootstrap-existing-windows-guest-ssh.ps1`, `enroll-windows-hyperv.ps1`, `enroll-windows-vbox.ps1`, `handoff-windows-guest-credential.ps1`, `private-windows-enrollment-file.ps1`, `probe-windows-enrollment-scope.ps1`, `protect-windows-guest-credential.ps1`, `retire-windows-hyperv-enrollment.ps1`, `verify-existing-windows-guest-ssh.ps1`, `windows-vm-inspection-broker.ps1`, `windows-vm-inspection-broker.schema.json`, `windows-vm-inspection-launcher.c`, `customer-managed-windows-employee-restore.cjs`, `customer-managed-windows-employee-restore.d.cts`, `customer-managed-windows-employee-restore.schema.json`, `customer-managed-windows-factory.schema.json`, `customer-managed-windows-factory.ts`, `customer-managed-windows-payload-seal.ts`, `customer-managed-windows-public-release-proof.schema.json`, `customer-managed-windows-vbox.ts`.

Also remove: the three package scripts; `scripts/managed-package.cjs`; all of `scripts/managed/`; `schema/managed-windows-*.schema.json` and `managed-existing-windows-ssh-bootstrap.schema.json`; the `managed` branches in `electron-builder.windows-controller.config.cjs` (line 53 template list, line 74 managed assets) and `isManagedExistingVmPackage` in `customer-host-package.ts:382`; `scripts/bundled-windows-guest.cjs`. Documents: `docs/architecture/managed-windows-vbox-adoption.md`, `docs/architecture/windows-guest-product-ui-bridge.md`, `scripts/deploy/managed-windows-employee-restore.md`, the managed sections of `packages/host-app/README.md` (lines 258 to 285) and of `docs/agent-guidance/managed-deploy-and-device-identity.md`.

### Step 3. Managed existing-VM, Mac (adoption) (4 files, 0.04 MB)

Entry point: `customerHostNamespace().managedAdoption` (`host-setup-shared/src/contracts/customer-host-environment.ts:33`, true for every non-canary namespace) on a Mac build that is not a Mac App Store build; the adoption then looks for an administrator enrollment on the machine.

Branches to cut: `ManagedMacGuestAuthority.open` at `customer-controller-main.ts:290`, the pipeline custody mount at 291 to 293, the viewer recovery at 306 to 307 and 509 to 526, every `adopted` branch (lines 300 to 302, 398, 876), and `isManagedMacGuestActivation` in `local-mac-guest.ts` and `customer-managed-viewer-authorization.ts`.

| File that stays | Imports from this cluster |
| --- | --- |
| `host-app/electron/customer-controller-main.ts` | `customer-managed-mac-adoption.ts` (import at line 65, used at 290); `customer-managed-mac-pipeline-custody.ts` (import at line 66, used at 291, 293); `customer-managed-viewer-recovery.ts` (import at line 67, used at 306, 307, 509, 526) |
| `host-app/electron/customer-managed-viewer-authorization.ts` | `customer-managed-mac-adoption.ts` (import at line 2, used at 35) |
| `host-app/electron/local-mac-guest.ts` | `customer-managed-mac-adoption.ts` (import at line 15, used at 228, 377, 689) |

Files that then become deletable: `customer-managed-mac-adoption.ts`, `customer-managed-mac-pipeline-custody.ts`, `customer-managed-viewer-recovery.ts`, `managed-mac-config-pin-recovery.schema.json`.

Also remove: `schema/managed-mac-config-pin-recovery.schema.json`; `host-setup-shared/src/contracts/original-mac-host-custody.*`; the root script `bootstrap:managed-mac-host` only if `scripts/deploy/bootstrap-managed-mac-host.sh` is confirmed unused (it is also a root `package.json` script), and the root script `restore:managed-mac`, which already points at a script that does not exist. Documents: `docs/agent-guidance/managed-mac-config-pin-recovery.md`.

### Step 4. Non-Store Mac custody (factory, vendor image, Tart lifetime) (45 files, 0.84 MB)

Entry points: a `customer-host-entry.json` of kind `aglit-customer-controller-entry-v2` (vendor image) or `-v1` on Mac (factory), written by `electron-builder.customer.config.cjs` through `package:mac`, `scripts/deploy/build-github-package.cjs` and `scripts/deploy/pipeline-host-producer.cjs`; the build entry `src/factory-admission.ts` in `scripts/compile.cjs`.

Branches to cut: `new CustomerMacGuestCustody(...)` at `customer-setup-main.ts:385` (the non-Store arm of the custody choice at 383), its type use in `customer-mac-store-custody.ts:42` and `:185`, the dynamic import of `customer-tart-lifetime` at `customer-setup-main.ts:808`, every `isCustomerVendorPackage(process.resourcesPath)` in `customer-controller-main.ts` (lines 264, 301, 398, 810, 876), the vendor console bridge in `src/preload.ts` (lines 6 to 29), and the Tart process branches in `local-mac-guest.ts` (`runTart`, `resolveTart`, `isTartVmRunning`: lines 80 to 366 and 727).

| File that stays | Imports from this cluster |
| --- | --- |
| `desktop-app/electron-builder.customer.config.cjs` | `electron-builder.customer.config.cjs` (import at line 3) |
| `host-app/electron/customer-controller-main.ts` | `customer-vendor-host-warm.ts` (import at line 24, used at 398) |
| `host-app/electron/customer-guest-native-bootstrap.ts` | `customer-mac-vendor-zip.ts` (import at line 17, used at 91) |
| `host-app/electron/customer-mac-factory-contract.ts` | `customer-mac-credential-policy.ts` (import at line 3, used at 90, 120, 132); `customer-mac-factory-consumer-v3.schema.json` (import at line 2, used at 106, 111, 132); `customer-mac-factory-consumer.schema.json` (import at line 1, used at 2, 49, 82, 106, 111, 132) |
| `host-app/electron/customer-mac-guest-authority.ts` | `customer-mac-factory-runtime-handoff.ts` (import at line 5, used at 24, 82) |
| `host-app/electron/customer-mac-guest-provisioning.ts` | `customer-guest-restore-journal.ts` (import at line 14, used at 144) |
| `host-app/electron/customer-mac-store-custody.ts` | `customer-mac-guest-custody.ts` (import at line 6, used at 42, 185) |
| `host-app/electron/customer-setup-main.ts` | `customer-mac-guest-custody.ts` (import at line 24, used at 214, 385, 386); `customer-tart-lifetime.ts` (import at line 808) |
| `host-app/src/preload.ts` | `customer-mac-vendor-console-contract.ts` (import at line 6, used at 8, 11, 16, 20, 21, 28, 29) |
| `scripts/deploy/customer-mac-factory-checkpoint.cjs` | `customer-mac-desktop-continuation-v3.schema.json` (import at line 5) |
| `scripts/deploy/publish-customer-mac-factory.cjs` | `customer-mac-factory-consumer-v3.schema.json` (import at line 9) |
| `scripts/vm/mac/customer-factory-qualification/build-contract.cjs` | `customer-mac-factory-consumer-v3.schema.json` (import at line 9); `customer-mac-factory-consumer.schema.json` (import at line 6) |

Files that then become deletable: `customer-mac-desktop-continuation.schema.json`, `customer-mac-factory-consumer.schema.json`, `customer-mac-factory-runtime-handoff.schema.json`, `customer-mac-guest-desktop-observer-v3.swift`, `customer-mac-guest-desktop-observer.swift`, `customer-mac-vnc-client-v3.swift`, `customer-mac-vnc-client.swift`, `customer-restore-image.swift`, `customer-tart-bootstrap-transport.schema.json`, `customer-tart-channel.swift`, `customer-tart-lifetime.schema.json`, `customer-tart-lifetime.swift`, `electron-builder.customer.config.cjs`, `customer-guest-restore-journal.ts`, `customer-mac-credential-policy.ts`, `customer-mac-desktop-continuation-v3.schema.json`, `customer-mac-desktop-continuation.schema.json`, `customer-mac-desktop-credential-store.ts`, `customer-mac-factory-consumer-v3.schema.json`, `customer-mac-factory-consumer.schema.json`, `customer-mac-factory-consumer.ts`, `customer-mac-factory-desktop-ssh.ts`, `customer-mac-factory-local-archive.ts`, `customer-mac-factory-package-admission.ts`, `customer-mac-factory-recovery.schema.json`, `customer-mac-factory-runtime-handoff.schema.json`, `customer-mac-factory-runtime-handoff.ts`, `customer-mac-first-desktop.ts`, `customer-mac-guest-custody.ts`, `customer-mac-host-update-guest.ts`, `customer-mac-publisher-custody.ts`, `customer-mac-vendor-console-contract.ts`, `customer-mac-vendor-console-rfb.ts`, `customer-mac-vendor-console.schema.json`, `customer-mac-vendor-console.ts`, `customer-mac-vendor-consumer.ts`, `customer-mac-vendor-zip.ts`, `customer-tart-lifetime-diagnostic.schema.json`, `customer-tart-lifetime.schema.json`, `customer-tart-lifetime.ts`, `customer-tart-runtime.ts`, `customer-vendor-guest-reopen.ts`, `customer-vendor-host-warm.ts`, `entitlements.customer-controller.plist`, `factory-admission.ts`.

Kept files that must stop importing the cluster first: `customer-mac-factory-contract.ts` (imports the two factory consumer schemas and `customer-mac-credential-policy.ts`; give it a Store-only schema), `customer-mac-guest-authority.ts:5` (factory runtime provenance), `customer-mac-guest-provisioning.ts:14` (restore journal), `customer-guest-native-bootstrap.ts:17` (vendor ZIP inspection). Also remove: `package:mac`; `electron-builder.customer.config.cjs` and `packages/desktop-app/electron-builder.customer.config.cjs`; `resources/entitlements.customer-controller.plist`; the `factory-admission` entry in `compile.cjs`; the vendor and factory kinds in `customer-host-package.ts:178` to `:232`; in `packages/desktop-app/electron` the 7 Swift helper sources and 5 schemas, together with the `scripts/vm/mac` signing manifests that pin them (appendix A). Documents: `docs/architecture/customer-tart-warm-host-handoff.md`, `docs/agent-guidance/tart-controller-service-maintenance.md`, `docs/agent-guidance/customer-vendor-reopen.md`, `docs/local-mac-guest.md`, `scripts/deploy/README-customer-mac-factory-*.md`, `scripts/deploy/README-customer-vendor-image-package.md`, and the Tart sections of `packages/host-app/README.md`.

### Step 5. Warm-generation self-update (11 files, 0.11 MB)

Entry points: the `--aglit-host-generation-standby` process argument and the ticket files a non-Store Host writes in its profile. A Store build never reaches either.

Branches to cut: `prepareHostGenerationStandby` and `launchCurrentHostGeneration` at `customer-controller-main.ts:222` to `:223` (already skipped for both Store builds), `generationHash` at 398 to 401, `mountCustomerHostUpdateCustody` at 310, 880 and 899, the standby checks at 185, 191, 233 and 301, and the "continue Host update" menu paths at 840 and 876.

| File that stays | Imports from this cluster |
| --- | --- |
| `host-app/electron/customer-controller-main.ts` | `customer-host-generation-handoff.ts` (import at line 30, used at 222, 223); `customer-host-generation-native.ts` (import at line 32, used at 398, 399, 401); `customer-host-update-custody.ts` (import at line 78, used at 310, 880, 899) |
| `host-app/electron/customer-guest-baseline.ts` | `customer-guest-release.ts` (import at line 5, used at 77, 130, 147) |
| `host-app/electron/customer-host-generation-session.ts` | `customer-host-generation-contract.ts` (import at line 4, used at 11, 12, 15, 18, 21, 22, 23, 27 and 6 more) |
| `host-app/electron/customer-windows-guest-baseline-install.ts` | `customer-guest-release.ts` (import at line 4, used at 10, 23, 25) |

Files that then become deletable: `customer-guest-release.ts`, `customer-host-generation-closure.ts`, `customer-host-generation-contract.ts`, `customer-host-generation-handoff.ts`, `customer-host-generation-native.ts`, `customer-host-update-custody.ts`, `installer.nsh`, `host-generation.schema.json`, `host-update-handoff.schema.json`, `original-mac-host-custody.cjs`, `original-mac-host-custody.schema.json`.

Blocked by phase 2 for one file: `customer-host-generation-session.ts` (DELETE-LATER 2) imports five types from `customer-host-generation-contract.ts`. Either do this step after phase 2, or move those types into the session file first. Also remove: `schema/host-generation.schema.json`, `schema/host-update-handoff.schema.json`, `resources/installer.nsh` and the NSIS branch of `electron-builder.windows-controller.config.cjs`, `package:windows` if no direct Windows installer is wanted. Documents: `packages/host-app/HOST-UPDATES.md`, `packages/host-app/docs/public-update-handoff.md`, `docs/architecture/pipeline-host-controller-updates.md`.

### Step 6. Desktop app acting as the Host (17 files, 0.04 MB)

Entry points: `isCustomerHostPackage` returning true for a packaged Desktop app that carries a `customer-host-entry.json` of kind `aglit-customer-host-entry`, which only `scripts/deploy/package-customer-mac.cjs` (root script `package:desktop:customer`) can write; the build entries `customer-setup-preload` and `customer-host-session-preload` in `packages/desktop-app/scripts/build-electron-main.js`.

Branches to cut: In `packages/desktop-app/electron/main.ts`: the imports at lines 41 to 52, the profile selection at 299 to 333 and 448 to 458, `configureCustomerHostProfile` at 1610, the local Mac guest controller block at 6055 to 6174, the customer Host session, accounts and setup mounts at 8404 to 8502 and 8667, and three later `isCustomerHostPackage` checks at 11258, 11949 and 12929. In the API: `customerHostPrincipal` in `routers/local-model-accounts-router.ts` and `routers/user-settings-router.ts`, `readCustomerHostOwner` in three `services/user/customer-guest-*` files.

| File that stays | Imports from this cluster |
| --- | --- |
| `desktop-app/api/src/routers/local-model-accounts-router.ts` | `customer-host-owner.ts` (import at line 6, used at 67, 78, 79, 113) |
| `desktop-app/api/src/routers/user-settings-router.ts` | `customer-host-owner.ts` (import at line 20, used at 64, 85, 94) |
| `desktop-app/api/src/services/user/customer-guest-configuration-service.ts` | `customer-host-owner.ts` (import at line 8, used at 39); `customer-host-session-service.ts` (import at line 9, used at 16) |
| `desktop-app/api/src/services/user/customer-guest-native-readiness-authority.ts` | `customer-host-owner.ts` (import at line 57) |
| `desktop-app/api/src/services/user/customer-guest-session-authority.ts` | `customer-host-owner.ts` (import at line 6, used at 79, 90) |
| `desktop-app/electron/main.ts` | `customer-guest-model-selection.ts` (import at line 8481); `customer-host-package.ts` (import at line 47); `customer-host-session.ts` (import at line 8410); `customer-local-accounts.ts` (import at line 8413); `customer-mac-guest-provisioning.ts` (import at line 6055); `customer-setup-main.ts` (import at line 8478); `local-mac-guest.ts` (import at line 52) |

Files that then become deletable: `customer-host-session-router.ts`, `customer-host-owner.ts`, `customer-host-session-service.ts`, `customer-account-discovery.ts`, `customer-codex-login.ts`, `customer-guest-model-selection.ts`, `customer-host-package.ts`, `customer-host-runtime.ts`, `customer-host-session-preload.ts`, `customer-host-session.ts`, `customer-local-accounts.ts`, `customer-local-os-owner.ts`, `customer-mac-factory-package-admission.ts`, `customer-mac-guest-provisioning.ts`, `customer-setup-main.ts`, `customer-setup-preload.ts`, `local-mac-guest.ts`.

Also remove: the two preload build entries and the `customer-mac-factory-package-admission` entry; the 10 remaining one-line re-exports of Host files; `api/src/routers/customer-host-session-router.ts`, `services/user/customer-host-session-service.ts` and `customer-host-owner.ts` once their five importers are cut; the root script `package:desktop:customer`; `packages/desktop-app/electron-builder.windows-controller.config.cjs` (a re-export of the Host config). Document: the Desktop packaging section of `docs/agent-guidance/customer-installer-release.md` (line 1189 onwards). This step touches the largest file in the Desktop app, so do it as its own reviewed change, and before phase 3 adds the real VM module to the same file.

### Pipeline and package scripts, in one place

- `packages/host-app/.aglit/pipelines.yaml` has no step for any of these flavors; nothing to
  remove there.
- `packages/host-app/package.json`: remove `package:mac`, `build:managed`, `deploy:managed`,
  `deploy:managed-local`; keep `build`, `build:mac-app-store`, `deploy*`, `review:mac-app-store`,
  `build:windows:store`, `prepare:windows-store-submission`, `check:managed-viewer-policy`
  (the name is historical; it guards the viewer route policy that is kept).
- Root `package.json`: remove `package:desktop:customer`, `restore:managed-mac` (already
  broken) and, after confirmation, `bootstrap:managed-mac-host`.
- `scripts/deploy/pipeline-host-producer*.cjs`, `pipeline-host-controller-update.cjs` and
  `build-github-package.cjs` build or install the non-Store Host; they go with steps 2 to 5
  (appendix A lists them).

Expected result of phase 1b: about 148 files and 1.8 MB out of the scoped packages, about 150
more files and 1.9 MB of stand-alone tooling under `scripts/`, and a
`customer-controller-main.ts` with one flavor (Store) on each platform.

### Progress

| Date | Commit | What |
| --- | --- | --- |
| 2026-11-26 | `20152c5beb` | Prerequisite: `packages/host-app/tsconfig.json`, a type-check-only project, so every cut below is compared against its base by the pre-merge compile check. Before it, `customer-controller-main.ts` was type-checked only through a Desktop re-export that phase 1a removed. |
| 2026-11-26 | `dd3a433f8f` | Managed flavor, entry points: `build:managed`, `deploy:managed`, `deploy:managed-local`, `package:mac`, `package:windows`, `scripts/managed-package.cjs`, all of `scripts/managed/` and two schemas. 22 files, 2,187 lines removed. |
| 2026-11-26 | `e6cd072978` | Managed flavor, controller: Mac adoption, Windows VirtualBox and Hyper-V viewers and recovery, employee restore and prepare modes and every `adopted` branch out of `customer-controller-main.ts` (924 to 746 lines); managed methods out of `customer-windows-guest-runtime.ts`; 12 unreachable files deleted. 15 files, 1,246 lines removed. |
| 2026-11-26 | `2b0f7f02ac` | Managed flavor, Mac adoption: managed branches folded out of `local-mac-guest.ts`; `customer-managed-mac-adoption.ts`, its Pipeline custody adapter and contract deleted. 6 files, 587 lines removed. |
| 2026-11-26 | `ab7bd78802` | Removed the broken root script `restore:managed-mac` and the paragraph describing it. |
| 2026-11-26 | `fef61a9f86` | Release check and qualification, controller: the `--aglit-public-release-check` mode and mount, the download observer and the public qualification run; the last managed VirtualBox methods and `verifyPublicRelease` in the Windows runtime and setup; 12 unreachable files deleted (the remaining `customer-windows-managed-*` and `customer-windows-release-*`). 15 files, 1,638 lines removed. |
| 2026-11-26 | `3160029eb1` | Qualification hooks out of `customer-setup-main.ts` (consent, `invokeQualification`, `readDownloadObservation`). |
| 2026-11-26 | `efc2ec8bde` | Qualification hooks out of `customer-windows-setup-main.ts` and the qualification profile out of `customer-host-package.ts`; `customer-download-observer.ts` and `customer-windows-qualification-media.ts` deleted. |

Checks for each code commit: the pre-merge compile check over five projects (0 new type errors)
and an esbuild bundle of every Host entry (387 source inputs before phase 1b, 347 now). From
`e6cd072978` on they ran on Miki in a private copy of the checkout, after both checks were
reproduced there for `dd3a433f8f`. From the managed cuts on, the Host production compile
(`node packages/host-app/scripts/build.cjs`, the compile stage of the Store build) was also
run on the exact tree: it passed at `b810394972` (3,083,770 bytes), and for `fef61a9f86`,
`3160029eb1` and `efc2ec8bde` (2,829,444 bytes after the last). Across phase 1b so far the two
Host packages lost about 6,000 lines in 60 files.

Real builds: the Staging Host Pipeline's Mac App Store and Windows builds both passed at
`2131af1f67`, which contains `dd3a433f8f` and all of phase 1a, and at `a5851f1ba6`. No Host
run has built `e6cd072978` or later: the Pipeline controller stopped fetching at
`a5851f1ba6`. The next flavor is held until a full Host run, Mac App Store and Windows, passes
on these commits. Not run: a development Host on Mac, and any Windows setup in a Store build.

Left of these two flavors, to go with the warm-update cut because the direct Windows update
still calls them: `readDownloadObservation` and the maintenance-receipt guard in
`customer-windows-setup-main.ts`, `customer-download-guest-observation.ts`, and the
`customer-download-*` and `customer-public-release-check` contracts in `host-setup-shared`.
The bridge-audit module that only adopted hosts mounted is now unimported except for a type
in `customer-host-sdk.ts`.

## Appendix A. Host tooling under `scripts/`

The 286 files under `scripts/` whose path contains customer, host, managed, guest, mac-store,
windows-store, openvmm or mini-computer (3.50 MB), classified by what reaches them. Method:
the import graph, plus path and file-name references between scripts (most scripts start each
other by path). Lists that only pin file hashes (`package-release-inputs.cjs`,
`package-output-reader-policy.cjs` and similar) are not counted as use. This is a static
reading: a file marked PORT can still contain non-Store branches, and "no build or package
reaches it" does not rule out a person running it by hand.

| Decision | Files | Size | Meaning |
| --- | --- | --- | --- |
| KEEP | 11 | 0.05 MB | Used by another package or not Host-related at all |
| PORT | 91 | 1.12 MB | Reached from the Store build chain or from kept engine code; phase 4 re-points it at the Desktop store variant |
| DELETE-LATER 1b | 169 | 2.20 MB | Stand-alone tooling of a non-Store flavor; goes with the matching step of section 6 |
| REVIEW | 15 | 0.13 MB | Nothing reaches it and its name does not place it; check by hand before phase 5 |
| **Total** | **286** | **3.50 MB** | |

| Path | Size | Decision | Reason | Reached from |
| --- | --- | --- | --- | --- |
| `scripts/deploy/README-customer-mac-factory-bundle.md` | 3855 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-mac-factory-publication.md` | 955 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-mac-native-archive.md` | 4442 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-mac-native-guest.md` | 16169 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-mac-portable-git.md` | 5750 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-mac-resume.md` | 6570 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-native-output-admission.md` | 4123 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/README-customer-qualification-maintenance.md` | 11649 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-vendor-image-package.md` | 2859 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-windows-native-guest.md` | 23371 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | none |
| `scripts/deploy/README-customer-windows-unsigned-public.md` | 5026 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | none |
| `scripts/deploy/README-host-bridge-runtime.md` | 2339 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/README-idle-managed-bootstrap-recovery.md` | 2246 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/README-pipeline-customer-downloads.md` | 7846 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/README-pipeline-host-artifact-import.md` | 3407 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/README-pipeline-host-cache.md` | 3491 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/README-pipeline-host-capacity.md` | 1517 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/README-shared-host-controller.md` | 11408 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/README-windows-host-password-verification.md` | 2765 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | none |
| `scripts/deploy/add-managed-remote-access-email.mjs` | 145 | KEEP | Used outside the Host: desktop-app | desktop-app/package.json |
| `scripts/deploy/archive-cold-managed-image.py` | 5317 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/bootstrap-host-mac-pnpm.cjs` | 9387 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/prepare-mac-host.cjs; host-app/scripts/cd-native-inputs.cjs |
| `scripts/deploy/bootstrap-managed-mac-host.sh` | 7439 | KEEP | Used outside the Host: package.json | package.json |
| `scripts/deploy/bootstrap-managed-windows-host.ps1` | 4845 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/build-customer-mac-portable-git.cjs` | 17756 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/vm/mac/customer-factory-qualification/build-supervision.cjs |
| `scripts/deploy/build-mac-store-runtime.cjs` | 16110 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.mac-store.config.cjs; host-app/scripts/start-mac-host.cjs |
| `scripts/deploy/check-managed-windows-vm.ps1` | 4935 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/cleanup-managed-oauth-state.mjs` | 24411 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/configure-managed-model-provider.py` | 5549 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/current-customer-host-preservation.ps1` | 41135 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/install-shared-host-controller.ps1 |
| `scripts/deploy/customer-cli-bootstrap-vendors.json` | 1614 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/prepare-mini-computer-cli.cjs |
| `scripts/deploy/customer-controller-entry-v2.schema.json` | 1429 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/customer-controller-entry.schema.json` | 1328 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs; host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/customer-controller-mac-store-entry.schema.json` | 1419 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.mac-store.config.cjs |
| `scripts/deploy/customer-controller-package.cjs` | 6497 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs; host-app/electron-builder.mac-store.config.cjs |
| `scripts/deploy/customer-controller-package.schema.json` | 2290 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs |
| `scripts/deploy/customer-controller-restore.schema.json` | 1133 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/customer-controller-windows-custody.cjs` | 83079 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | pipeline-app/scripts/package-cd-build-current.cjs; pipeline-app/src/pipeline-controller-selection.cjs |
| `scripts/deploy/customer-controller-windows-custody.schema.json` | 9468 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-controller-windows-custody.cjs |
| `scripts/deploy/customer-controller-windows-package.cjs` | 5313 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs |
| `scripts/deploy/customer-download-factory-dependency.cjs` | 4767 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/customer-download-windows-process-trace.cjs` | 5764 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/customer-guest-archive.schema.json` | 1462 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/cd-native-inputs.cjs |
| `scripts/deploy/customer-guest-baseline.schema.json` | 2279 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/package-customer-mac-native-guest.cjs |
| `scripts/deploy/customer-guest-release-trust.schema.json` | 681 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/customer-guest-release.schema.json` | 1441 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/customer-host-entry.schema.json` | 1207 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/resume-customer-mac.cjs; scripts/deploy/package-customer-mac.cjs |
| `scripts/deploy/customer-installer-manifest.schema.json` | 1039 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/preview-customer-download.cjs; scripts/deploy/desktop-release-storage.cjs |
| `scripts/deploy/customer-installer-windows-manifest.schema.json` | 1318 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-windows-signature.cjs; scripts/deploy/github-package-contract.cjs |
| `scripts/deploy/customer-mac-bundled-guest.cjs` | 5989 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/customer-mac-factory-bundle.cjs` | 10232 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/customer-mac-factory-bundle.schema.json` | 1713 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/publish-customer-mac-factory.cjs; scripts/deploy/customer-mac-factory-bundle.cjs |
| `scripts/deploy/customer-mac-factory-checkpoint.cjs` | 3387 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/deploy/publish-customer-mac-factory.cjs; scripts/deploy/customer-download-factory-dependency.cjs |
| `scripts/deploy/customer-mac-factory-publication-contract.cjs` | 2110 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/deploy/publish-customer-mac-factory.cjs |
| `scripts/deploy/customer-mac-factory-publication-contract.d.cts` | 574 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/customer-mac-factory-publication-input.schema.json` | 6361 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/deploy/publish-customer-mac-factory.cjs; scripts/deploy/customer-download-factory-dependency.cjs |
| `scripts/deploy/customer-mac-factory-publication.schema.json` | 1341 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/deploy/customer-mac-factory-publication-contract.cjs |
| `scripts/deploy/customer-mac-native-guest-archive-input.schema.json` | 1179 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/deploy/package-customer-mac-native-guest-archive.cjs |
| `scripts/deploy/customer-mac-native-guest.cjs` | 13837 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/dev/prepare-local-mac-store-guest.cjs; host-app/dev/local-packaged-customer-guest.cjs |
| `scripts/deploy/customer-mac-native-guest.schema.json` | 1144 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-mac-native-guest.cjs |
| `scripts/deploy/customer-mac-package-guest-archive-input.schema.json` | 822 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/deploy/package-customer-mac-native-guest-archive.cjs |
| `scripts/deploy/customer-mac-portable-git-build.schema.json` | 851 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/build-customer-mac-portable-git.cjs |
| `scripts/deploy/customer-mac-resume.schema.json` | 2710 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/deploy/resume-customer-mac.cjs |
| `scripts/deploy/customer-mac-store-development-desktop.cjs` | 6126 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.mac-store.config.cjs |
| `scripts/deploy/customer-mac-store-development-guest.cjs` | 2835 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.mac-store.config.cjs |
| `scripts/deploy/customer-mac-store-guest-archive.cjs` | 3356 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/build-mac-store-runtime.cjs |
| `scripts/deploy/customer-mac-vendor-bootstrap.cjs` | 9877 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/customer-macos-app-icon.cjs` | 3983 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.customer.config.cjs; host-app/electron-builder.mac-store.config.cjs |
| `scripts/deploy/customer-native-output-admission.cjs` | 10873 | KEEP | Used outside the Host: desktop-app | desktop-app/electron-builder.customer-archive.config.cjs |
| `scripts/deploy/customer-qualification-maintenance-mac.py` | 46423 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | scripts/dev/check-managed-mac-native-custody.py |
| `scripts/deploy/customer-qualification-maintenance-mac.schema.json` | 11653 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/customer-qualification-maintenance-windows.md` | 5392 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/customer-qualification-maintenance-windows.ps1` | 77461 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | scripts/deploy/managed-windows-employee-restore-source.ps1; scripts/deploy/stage-managed-windows-employee-restore-request.ps1 |
| `scripts/deploy/customer-release-publication.cjs` | 3429 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/desktop-release-storage.cjs |
| `scripts/deploy/customer-release-publication.d.cts` | 699 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/customer-release-publication.schema.json` | 3186 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-release-publication.cjs |
| `scripts/deploy/customer-windows-codex-resource.cjs` | 4046 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs |
| `scripts/deploy/customer-windows-desktop-resources.cjs` | 1094 | KEEP | Used outside the Host: desktop-app | desktop-app/electron-builder.config.cjs |
| `scripts/deploy/customer-windows-guest-archive.schema.json` | 7446 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/package-cd-windows-native-input.cjs |
| `scripts/deploy/customer-windows-guest-baseline.schema.json` | 8174 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-controller-windows-custody.cjs |
| `scripts/deploy/customer-windows-guest-program.schema.json` | 1135 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | none |
| `scripts/deploy/customer-windows-native-guest-archive-input.schema.json` | 1543 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | scripts/deploy/package-customer-windows-native-guest-archive.cjs |
| `scripts/deploy/customer-windows-package-guest-archive-input.schema.json` | 836 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | scripts/deploy/package-customer-windows-native-guest-archive.cjs |
| `scripts/deploy/customer-windows-portable-git.cjs` | 30334 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | scripts/deploy/package-customer-windows-native-guest-archive.cjs |
| `scripts/deploy/customer-windows-portable-git.schema.json` | 1824 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | scripts/deploy/customer-windows-portable-git.cjs |
| `scripts/deploy/customer-windows-release.cjs` | 5217 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/desktop-release-storage.cjs |
| `scripts/deploy/customer-windows-signature.cjs` | 3036 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs |
| `scripts/deploy/enable-managed-windows-remote-access.ps1` | 2361 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/ensure-managed-mac-host-python.sh` | 3683 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/ensure-managed-windows-host-ssh.ps1` | 9700 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/get-managed-windows-system-settings.ps1` | 1435 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/host-installer-history.schema.json` | 3931 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/host-release-privacy.cjs` | 3676 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | server/scripts/audit-publication.cjs; host-app/electron-builder.windows-controller.config.cjs |
| `scripts/deploy/inspect-customer-windows-package-guest.py` | 10132 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | scripts/deploy/package-customer-windows-native-guest-archive.cjs |
| `scripts/deploy/inspect-managed-windows-deployment.ps1` | 8476 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/remove-managed-windows-deployments.ps1; scripts/deploy/pipeline-maintenance-bundle.cjs |
| `scripts/deploy/install-managed-chrome-file-url-policy.ps1` | 4373 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/install-managed-chrome-file-url-policy.sh` | 37903 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs; host-app/electron/customer-guest-browser-bootstrap.ts |
| `scripts/deploy/install-managed-github-cli.ps1` | 2273 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/install-managed-vm-recovery.cjs` | 7897 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/run-managed-windows-install-host.ps1; scripts/deploy/vm-recovery-install-payload.cjs |
| `scripts/deploy/install-managed-windows-app.ps1` | 250806 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/install-shared-host-controller.ps1` | 31421 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/managed-package.cjs |
| `scripts/deploy/install-shared-host-controller.sh` | 54572 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/managed-package.cjs |
| `scripts/deploy/mac-store-signing-keychain.cjs` | 3546 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/package-mac-store.cjs |
| `scripts/deploy/mac-store-signing-keychain.swift` | 5551 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/mac-store-signing-keychain.cjs |
| `scripts/deploy/mac-store-unlock-existing.cjs` | 2031 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.mac-store.config.cjs |
| `scripts/deploy/managed-chrome-extension-version.cjs` | 21202 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | chrome-extension/scripts/update-staging-agent.cjs; host-app/dev/local-packaged-customer-guest.cjs |
| `scripts/deploy/managed-controller-entry.schema.json` | 1425 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs; host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/managed-demo-model-provider.py` | 1256 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-deployer-disk-budget.mjs` | 5325 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/managed-device-gcp-auth.md` | 342 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-extension-native-evidence.md` | 3484 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-host-disk-budget.sh` | 2456 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-host-installer-manifest.schema.json` | 1058 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/package-customer-mac.cjs; scripts/deploy/pipeline-host-controller-update.cjs |
| `scripts/deploy/managed-host-windows-installer-manifest.schema.json` | 2085 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-windows-signature.cjs |
| `scripts/deploy/managed-mac-component-fingerprint.py` | 3278 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-macos-customer-cli-permissions.py` | 7813 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs; host-app/electron/customer-guest-native-bootstrap.ts |
| `scripts/deploy/managed-macos-customer-vendor-policy.py` | 51651 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs; host-app/electron/customer-guest-native-bootstrap.ts |
| `scripts/deploy/managed-macos-deploy-retention.md` | 10970 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-macos-deploy-retention.py` | 80565 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | doc: scripts/deploy/managed-macos-deploy-retention.md |
| `scripts/deploy/managed-macos-login-keychain.py` | 4004 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-macos-replayd-watchdog.py` | 4703 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-macos-signing-keychain.py` | 2517 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-macos-tcc.py` | 141468 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs; host-app/electron/customer-guest-native-bootstrap.ts |
| `scripts/deploy/managed-macos-unlock-keychains.py` | 3624 | KEEP | Used outside the Host: mobile-app | mobile-app/scripts/deploy-ios.js |
| `scripts/deploy/managed-model-provider.json` | 352 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-model-provider.ps1` | 4929 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-recovery-ssh-command.py` | 6616 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-vm-recovery.cjs` | 9827 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/vm-recovery-install-payload.cjs; scripts/deploy/install-managed-vm-recovery.cjs |
| `scripts/deploy/managed-windows-employee-restore-image.ps1` | 17164 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/deploy/managed-windows-employee-restore-source.ps1 |
| `scripts/deploy/managed-windows-employee-restore-source.ps1` | 36003 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/managed-windows-employee-restore.md` | 12156 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/managed-windows-full-bundle.cjs` | 9590 | KEEP | Used outside the Host: desktop-app | desktop-app/project.json; desktop-app/api/src/services/core/public-desktop-activation-native.ts |
| `scripts/deploy/managed-windows-full-bundle.d.cts` | 222 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/managed-windows-native-controls.ps1` | 11595 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/install-managed-windows-app.ps1 |
| `scripts/deploy/managed_recovery_operator.py` | 7993 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/package-customer-mac-native-guest-archive.cjs` | 14131 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/dev/check-native-queue-wrapper-pin.cjs |
| `scripts/deploy/package-customer-mac-native-guest.cjs` | 10046 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/dev/local-packaged-customer-guest.cjs |
| `scripts/deploy/package-customer-mac.cjs` | 16790 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | package.json; host-app/electron-builder.windows-controller.config.cjs |
| `scripts/deploy/package-customer-windows-native-guest-archive.cjs` | 40452 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | none |
| `scripts/deploy/package-windows-local-host-verification.schema.json` | 516 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/package-windows-password-host-verification.schema.json` | 506 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-customer-download-contract.cjs` | 1807 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-customer-download-release.cjs |
| `scripts/deploy/pipeline-customer-download-physical-runtime-pins.json` | 23127 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-customer-download-physical-runtime.schema.json` | 4321 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-customer-download-physical-source.cjs` | 11225 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-customer-download-physical.md` | 8417 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/pipeline-customer-download-producer.cjs` | 5173 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-customer-download-release.cjs |
| `scripts/deploy/pipeline-customer-download-producer.schema.json` | 830 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-customer-download-producer.cjs |
| `scripts/deploy/pipeline-customer-download-receipt.schema.json` | 7412 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-customer-download-contract.cjs |
| `scripts/deploy/pipeline-customer-download-release.cjs` | 35159 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/install-worktree-retention.py; scripts/deploy/pipeline-resource-recovery.cjs |
| `scripts/deploy/pipeline-feature-managed-extension.cjs` | 2315 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/pipeline-feature-acceptance.cjs |
| `scripts/deploy/pipeline-guest-authority.cjs` | 15307 | REVIEW | No code reaches it and the name does not place it; check by hand; pinned in a release-input list | scripts/deploy/pipeline-feature-acceptance.cjs; scripts/deploy/pipeline-host-guest-evidence.cjs |
| `scripts/deploy/pipeline-guest-control.cjs` | 47774 | REVIEW | No code reaches it and the name does not place it; check by hand; pinned in a release-input list | none |
| `scripts/deploy/pipeline-host-artifact-import.cjs` | 21527 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-controller-update.cjs |
| `scripts/deploy/pipeline-host-artifact-source.schema.json` | 2770 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-artifact-stream.cjs; scripts/deploy/pipeline-host-artifact-import.cjs |
| `scripts/deploy/pipeline-host-artifact-stream.cjs` | 3031 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-host-bridge-evidence.cjs` | 22707 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-host-bridge-runtime-mac.sh` | 3630 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | scripts/deploy/pipeline-host-bridge-runtime.cjs |
| `scripts/deploy/pipeline-host-bridge-runtime-win.ps1` | 2790 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | scripts/deploy/pipeline-host-bridge-runtime.cjs |
| `scripts/deploy/pipeline-host-bridge-runtime.cjs` | 2222 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-host-build-recovery.cjs` | 9274 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-host-cache.cjs` | 20279 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-producer.cjs |
| `scripts/deploy/pipeline-host-cache.schema.json` | 3131 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-cache.cjs |
| `scripts/deploy/pipeline-host-capacity-sdk.cjs` | 6786 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | desktop-app/scripts/build-electron-main.js |
| `scripts/deploy/pipeline-host-controller-transport.cjs` | 12730 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-artifact-import.cjs |
| `scripts/deploy/pipeline-host-controller-update.cjs` | 18958 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-cache.cjs; scripts/deploy/pipeline-host-controller-transport.cjs |
| `scripts/deploy/pipeline-host-controller-update.schema.json` | 4980 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-controller-update.cjs |
| `scripts/deploy/pipeline-host-dependencies.cjs` | 23518 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | pipeline-app/scripts/package-cd-host-prepackage-failure.cjs; host-app/scripts/prepare-mac-host.cjs |
| `scripts/deploy/pipeline-host-guest-evidence.cjs` | 10099 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-host-producer-admission.cjs` | 21665 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-customer-download-producer.cjs; scripts/deploy/pipeline-host-producer.cjs |
| `scripts/deploy/pipeline-host-producer-admission.schema.json` | 2236 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-producer-admission.cjs |
| `scripts/deploy/pipeline-host-producer-recipe.schema.json` | 6712 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-producer-admission.cjs |
| `scripts/deploy/pipeline-host-producer.cjs` | 16943 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/cd-native-inputs.cjs |
| `scripts/deploy/pipeline-host-producer.schema.json` | 6477 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-producer.cjs |
| `scripts/deploy/pipeline-host-projection-lifecycle.cjs` | 21537 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/native-pnpm-store.cjs; scripts/deploy/pipeline-host-dependencies.cjs |
| `scripts/deploy/pipeline-host-projection-lifecycle.schema.json` | 4996 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-projection-lifecycle.cjs |
| `scripts/deploy/pipeline-host-projection-native.cjs` | 6256 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/native-pnpm-store.cjs; scripts/deploy/pipeline-host-projection-lifecycle.cjs |
| `scripts/deploy/pipeline-host-projection-native.ps1` | 13138 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/native-pnpm-store.cjs; scripts/deploy/pipeline-host-projection-native.cjs |
| `scripts/deploy/pipeline-host-recipe-policy-index.schema.json` | 911 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-producer-admission.cjs |
| `scripts/deploy/pipeline-host-retention.cjs` | 23226 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-host-controller-update.cjs |
| `scripts/deploy/pipeline-local-windows-guest.cjs` | 22683 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-managed-runtime.cjs` | 8024 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it; pinned in a release-input list | none |
| `scripts/deploy/pipeline-original-host-archive.cjs` | 1613 | REVIEW | No code reaches it and the name does not place it; check by hand | doc: scripts/deploy/pipeline-storage-coverage.md |
| `scripts/deploy/pipeline-original-host-capacity.cjs` | 4695 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/pipeline-disk-budget.cjs; scripts/dev/validate-public-api-artifact-handoff.cjs |
| `scripts/deploy/pipeline-windows-host-build-native.ps1` | 3793 | DELETE-LATER 1b | Stand-alone tool or document of the Windows guest archive or VM tooling flavor; no build or package reaches it | none |
| `scripts/deploy/prepare-mini-computer-cli.cjs` | 23876 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs; host-app/electron-builder.customer.config.cjs |
| `scripts/deploy/preview-customer-download.cjs` | 11782 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/probe-managed-windows-guest.ps1` | 20327 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/provision-managed-vm-recovery.py` | 2344 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/public-native-guest-privacy.schema.json` | 682 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/package-customer-mac-native-guest.cjs; scripts/deploy/package-customer-windows-native-guest-archive.cjs |
| `scripts/deploy/publish-customer-mac-factory.cjs` | 13459 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | doc: scripts/deploy/README-customer-mac-factory-publication.md |
| `scripts/deploy/publish-customer-mac.cjs` | 2308 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/publish-customer-windows.cjs` | 3046 | DELETE-LATER 1b | Stand-alone tool or document of the customer download and release producer flavor; no build or package reaches it | none |
| `scripts/deploy/read-original-mac-host-release.py` | 22336 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/read-public-release-host-info.py` | 3372 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/deploy/recover-managed-windows-guest-credential.ps1` | 9892 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/remove-managed-windows-deployments.ps1` | 32948 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/pipeline-maintenance-bundle.cjs; scripts/deploy/install-managed-windows-app.ps1 |
| `scripts/deploy/remove-managed-windows-staging.ps1` | 7442 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/deploy/pipeline-maintenance-bundle.cjs; scripts/deploy/install-managed-windows-app.ps1 |
| `scripts/deploy/restart-managed-windows-guest-app.ps1` | 10204 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/resume-customer-mac.cjs` | 24388 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/run-managed-windows-install-host.ps1` | 17406 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/scan-public-native-guest.py` | 3757 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/dev/local-packaged-customer-guest.cjs |
| `scripts/deploy/seal-customer-guest-release.ts` | 2061 | REVIEW | No code reaches it and the name does not place it; check by hand | doc: docs/architecture/independent-customer-guest-releases.md |
| `scripts/deploy/search-managed-windows-logs.ps1` | 2235 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/deploy/stage-managed-windows-employee-prepare.ps1` | 22512 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | doc: scripts/deploy/managed-windows-employee-restore.md |
| `scripts/deploy/stage-managed-windows-employee-restore-request.ps1` | 27107 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/deploy/windows-guest-power-settings.ps1` | 806 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs |
| `scripts/deploy/write-customer-windows-manifest.cjs` | 3065 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron-builder.windows-controller.config.cjs |
| `scripts/dev/README-frozen-host-development-source.md` | 2383 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/dev/check-managed-mac-native-custody.py` | 4026 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/dev/frozen-host-development-source.cjs` | 10048 | REVIEW | No code reaches it and the name does not place it; check by hand | doc: scripts/dev/README-frozen-host-development-source.md |
| `scripts/dev/sample-host-guest-memory.js` | 4385 | REVIEW | No code reaches it and the name does not place it; check by hand | none |
| `scripts/self-host/check-config.ts` | 1313 | KEEP | Not Host-related: self-hosting tooling that only matches by name | none |
| `scripts/self-host/run.cjs` | 8097 | KEEP | Not Host-related: self-hosting tooling that only matches by name | none |
| `scripts/self-host/sample-oidc-provider.mjs` | 5950 | KEEP | Not Host-related: self-hosting tooling that only matches by name | none |
| `scripts/sync/sync-host-ios-bridge.js` | 3667 | KEEP | Used outside the Host: desktop-app, types | types/package.json; desktop-app/scripts/iphone/host-ios-bridge-contract.js |
| `scripts/sync/sync-local-host-controller.cjs` | 1839 | KEEP | Used outside the Host: desktop-app | desktop-app/api/src/standalone/local-host-controller-contract.ts |
| `scripts/vm/linux/bootstrap-managed-guest.sh` | 8492 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/vm/linux/install-managed-app.sh` | 47441 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | scripts/vm/linux/managed-watchdog.sh |
| `scripts/vm/linux/managed-watchdog.sh` | 12735 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-bootstrap-signing.md` | 9222 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-desktop-signing.md` | 9404 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-factory-bootstrap.md` | 8549 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-factory-consumer.md` | 18208 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-factory-export.md` | 4715 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-factory-failure.md` | 2836 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-factory.md` | 14254 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/README-customer-guest-enrollment.md` | 10884 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/README-customer-pristine-first-boot.md` | 11119 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/README-customer-shared-admin-v3.md` | 8435 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/README-customer-vendor-bootstrap.md` | 17069 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/customer-bootstrap-signing.schema.json` | 22700 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/customer-desktop-signing.schema.json` | 41592 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `scripts/vm/mac/customer-factory-bootstrap.schema.json` | 3147 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/prepare-customer-factory-bootstrap.cjs |
| `scripts/vm/mac/customer-factory-export-native.cjs` | 4062 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/export-customer-factory.py |
| `scripts/vm/mac/customer-factory-export.schema.json` | 18222 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/customer-factory-export-native.cjs |
| `scripts/vm/mac/customer-factory-input-v3.schema.json` | 2609 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/customer-factory-export-native.cjs |
| `scripts/vm/mac/customer-factory-input-v4.schema.json` | 2609 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/prepare-customer-factory.cjs; scripts/vm/mac/customer-factory-export-native.cjs |
| `scripts/vm/mac/customer-factory-input.schema.json` | 2606 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/customer-factory-export-native.cjs |
| `scripts/vm/mac/customer-factory-offline-bootstrap.schema.json` | 9829 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/customer-factory-preparation.schema.json` | 24964 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/prepare-customer-factory.cjs |
| `scripts/vm/mac/customer-factory-qualification/archive-clone-channel-compile.schema.json` | 1146 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `scripts/vm/mac/customer-factory-qualification/build-contract.cjs` | 15072 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/deploy/publish-customer-mac-factory.cjs; scripts/deploy/customer-mac-factory-checkpoint.cjs |
| `scripts/vm/mac/customer-factory-qualification/build-diagnostic.schema.json` | 2140 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/vm/mac/customer-factory-qualification/build-supervision.cjs |
| `scripts/vm/mac/customer-factory-qualification/build-input.schema.json` | 16798 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `scripts/vm/mac/customer-factory-qualification/build-supervision.cjs` | 31408 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs |
| `scripts/vm/mac/customer-factory-qualification/capacity.cjs` | 4794 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/vm/mac/install-customer-factory-offline.py; scripts/vm/mac/prepare-customer-factory.cjs |
| `scripts/vm/mac/customer-factory-qualification/identify-recovery/build-input.schema.json` | 8951 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `scripts/vm/mac/customer-factory-qualification/input-shared-admin-v1.schema.json` | 3502 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/vm/mac/customer-factory-export-native.cjs; scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `scripts/vm/mac/customer-factory-qualification/input.schema.json` | 3206 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it; pinned in a release-input list | scripts/vm/mac/customer-factory-qualification/build-contract.cjs |
| `scripts/vm/mac/customer-factory-shared-admin-offline.schema.json` | 9053 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/customer-guest-enrollment-native.swift` | 17847 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/prepare-customer-factory-bootstrap.cjs |
| `scripts/vm/mac/customer-guest-enrollment.schema.json` | 6184 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/customer-guest-enrollment.swift` | 20995 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/prepare-customer-factory-bootstrap.cjs |
| `scripts/vm/mac/customer-guest-pristine-enrollment-native.swift` | 21394 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/sign-customer-bootstrap.py; scripts/vm/mac/customer-bootstrap-signing.schema.json |
| `scripts/vm/mac/customer-guest-pristine-enrollment-v3-native.swift` | 21482 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/customer_shared_admin_native.py; scripts/vm/mac/customer-shared-admin-native.schema.json |
| `scripts/vm/mac/customer-guest-pristine-enrollment-v3.schema.json` | 16428 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/customer-guest-pristine-enrollment-v3.swift` | 25988 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/customer_shared_admin_native.py; scripts/vm/mac/customer-shared-admin-native.schema.json |
| `scripts/vm/mac/customer-guest-pristine-enrollment.schema.json` | 15911 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/customer-guest-pristine-enrollment.swift` | 25482 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/sign-customer-bootstrap.py; scripts/vm/mac/customer-bootstrap-signing.schema.json |
| `scripts/vm/mac/customer-native-template-export.swift` | 17712 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/customer-native-template-first-boot.swift` | 16438 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | doc: scripts/vm/mac/README-customer-vendor-bootstrap.md |
| `scripts/vm/mac/customer-native-template-producer.swift` | 23285 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | doc: scripts/vm/mac/README-customer-vendor-bootstrap.md |
| `scripts/vm/mac/customer-native-template.entitlements.plist` | 236 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/customer-native-template.schema.json` | 3979 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/prepare-customer-native-template.cjs |
| `scripts/vm/mac/customer-shared-admin-native.schema.json` | 13834 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/customer-vendor-bootstrap-native.swift` | 16973 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/start-mac-host.cjs |
| `scripts/vm/mac/customer-vendor-bootstrap.schema.json` | 11923 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | scripts/deploy/customer-mac-vendor-bootstrap.cjs |
| `scripts/vm/mac/customer-vendor-bootstrap.swift` | 22328 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/start-mac-host.cjs |
| `scripts/vm/mac/customer-vendor-consumer.schema.json` | 7264 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/electron/customer-mac-store-runtime.ts; host-app/electron/customer-tart-bootstrap-client.ts |
| `scripts/vm/mac/customer_shared_admin_native.py` | 14945 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/export-customer-factory.py |
| `scripts/vm/mac/export-customer-factory.py` | 31745 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | doc: scripts/vm/mac/README-customer-factory-export.md |
| `scripts/vm/mac/inspect-customer-restore-image.py` | 9964 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | none |
| `scripts/vm/mac/install-customer-desktop-signing.py` | 3400 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | doc: scripts/vm/mac/README-customer-desktop-signing.md |
| `scripts/vm/mac/install-customer-factory-offline.py` | 51975 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/export-customer-factory.py; scripts/vm/mac/sign-customer-bootstrap.py |
| `scripts/vm/mac/install-customer-factory-shared-admin-offline.py` | 16535 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/export-customer-factory.py |
| `scripts/vm/mac/prepare-customer-factory-bootstrap.cjs` | 25854 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | doc: scripts/vm/mac/README-customer-factory-bootstrap.md |
| `scripts/vm/mac/prepare-customer-factory.cjs` | 30816 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/install-customer-factory-offline.py |
| `scripts/vm/mac/prepare-customer-native-template.cjs` | 6770 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | none |
| `scripts/vm/mac/produce-customer-shared-admin-native.py` | 15422 | DELETE-LATER 1b | Mac factory bootstrap or template tooling; only other factory scripts reach it | scripts/vm/mac/produce-customer-vendor-bootstrap.py |
| `scripts/vm/mac/produce-customer-vendor-bootstrap.py` | 12784 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | doc: scripts/vm/mac/README-customer-vendor-bootstrap.md |
| `scripts/vm/mac/sign-customer-bootstrap.py` | 32032 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/sign-customer-desktop.py |
| `scripts/vm/mac/sign-customer-desktop.py` | 26800 | DELETE-LATER 1b | Stand-alone tool or document of the Mac factory, Tart or vendor image flavor; no build or package reaches it | scripts/vm/mac/install-customer-desktop-signing.py |
| `scripts/vm/windows/complete-new-windows-guest-boot.ps1` | 6929 | PORT | Store build chain or kept engine code uses it; re-pointed at the Desktop store variant in phase 4 | host-app/scripts/compile.cjs |
| `scripts/windows/create-managed-windows-runtime-repair-archive.ps1` | 3681 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
| `scripts/windows/managed-guest-fast-runtime-check.ps1` | 4261 | DELETE-LATER 1b | Stand-alone tool or document of the managed existing-VM flavor; no build or package reaches it | none |
