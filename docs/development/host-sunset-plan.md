# Sunset the Host app: one Desktop app, two kinds of computer

Status: approved by Allen on 2026-11-25 ("Do the refactor ... Remove the host app
and have the logic in the desktop app"). Work is in progress by phase; nothing in
this document is built until its phase says so.

## Requirements from Allen

- Remove the Host app; its logic lives in the Desktop app.
- The CLI and the Desktop app both offer two ways to set up a computer:
  **this machine**, which needs the browser extension, Accessibility and the other
  control permissions, or **a VM**.
- A user can add several computers: their own machines and VMs, as many as needed,
  with at most one "this machine" per machine.
- As little code to maintain as possible, with confidence in the Desktop app, and
  problems caught in local development before a release.
- The store builds cannot carry the Desktop app's logic verbatim; see the store
  variant below.
- Both a UI-based setup and a CLI-based setup are supported, with the same steps
  and the same outcome. The UI must be good, not merely functional: clear
  progress, plain words for what each permission is for, readable in dark and
  light, and a way forward from every error.
- The Production demo team setup resumes after this refactor.

## Goal

One app to maintain. The Desktop app creates and shows computers of two kinds:

| | This machine | VM computer |
| --- | --- | --- |
| CLI or direct install | yes, at most one | yes, several |
| Mac App Store and Microsoft Store | no | yes |

The separate Host app (`packages/host-app`) is retired. Store builds are the same
codebase built without the "this machine" code. Teams, sign-in and keys stay inside
each computer's own runtime, so the zero-trust model does not change.

## Why now

On 2026-11-25 the Production Host on Miki finished setup and streamed its mini
computer, then failed at sign-in: the Host loads the hosted `aglit.ai` sign-in page
in its own window, the Google button hung, and the window ended on the marketing
home page. Dark mode was inconsistent across the Host's own screens, the web pages
it loads and the cookie banner. None of this was caught locally because the local
check covered setup, stream and runtime updates but never sign-in, team creation
or invite.

## What exists today (measured on master at 3c922bbb14 or later)

| Area | Files | Source size |
| --- | --- | --- |
| `host-app/electron` (controller, setup, VM custody) | 228 | 2.92 MB |
| `host-app/scripts`, `dev`, `native`, `schema`, other | 153 | 1.24 MB |
| `host-setup-shared` (contracts and setup UI shared with the runtime) | 141 | 0.93 MB |
| Guest side in `desktop-app/electron` (customer, guest, mini computer files) | 53 | 0.56 MB |
| Guest side in `desktop-app/api` | 33 | 0.26 MB |

About 6 MB of source exists only to run a computer inside a VM. `host-app/electron`
by theme, as classified file by file in the
[inventory](host-sunset-inventory.md):

| Theme | Files | Size | Reading after phase 1 |
| --- | --- | --- | --- |
| Windows: OpenVMM engine, disk, first-logon bootstrap, transport, billing | 46 | 0.53 MB | keep |
| Windows: setup flow and IPC | 5 | 0.11 MB | port |
| Mac: Virtualization engine, ASIF disk, CLI bootstrap, transport, billing | 33 | 0.44 MB | keep |
| Shared local access layer and VM control | 11 | 0.09 MB | keep |
| Controller and setup shell (window, menus, profiles, storage) | 20 | 0.29 MB | port |
| Non-Store flavors: older Mac paths (`mac-factory`, `tart`, `vendor`), managed existing-VM, self-update | 65 | 0.97 MB | not dead: still imported for flavors that are no longer released; delete once those flavors are retired |
| Accounts and provider sign-in copies | 22 | 0.19 MB | delete once sign-in happens inside the VM |
| Development helpers | 26 | 0.30 MB | replace with the Desktop app's dev flow |

Facts that make the merge practical:

- The mini computer already installs the ordinary runtime through the CLI; the Host
  no longer bundles it (Host is about 159 MB).
- Both apps are on the same Electron version (43.4).
- The Host already gives its window a private local proxy into the guest runtime
  without exposing guest tokens (`customer-managed-viewer-authorization.ts`).
- The Host imports almost nothing from the Desktop app today (10 imports); nearly
  everything shared goes through `host-setup-shared` (259 imports).

Phase 1 result ([inventory](host-sunset-inventory.md)): of the 649 files and 6.03 MB
first in scope, 41 unreferenced files (0.13 MB) were removed on 2026-11-26. Of the
608 files and 5.91 MB that remain, 1.82 MB serves only non-Store flavors, 2.37 MB is
kept and 0.70 MB is ported. On Windows, engine and first-logon bootstrap
are 0.45 MB and setup is 0.11 MB.

## Target design

1. **Computer kinds.** The Desktop app's "computers" list holds one optional "this
   machine" entry and any number of VM entries. A VM entry owns its VM files, its
   first-boot bootstrap and its local transport. "Add a computer" is the same
   choice in the app and in the CLI (`aglit` setup): this machine or a VM. Other
   machines the user owns are added by installing on them and signing in; they
   appear in the same list.
   - **This machine** setup walks through what control needs: the browser
     extension, Accessibility, Screen Recording and the other control permissions,
     each shown as required, granted or missing.
   - **Identity.** Every computer, VM or not, gets its own random persistent
     identity. Today a VM's fallback device id is a hash of hostname, platform and
     chip, which is identical for every VM made from the same image; that is
     removed.
   - **Registration.** A computer registers itself to the owner's account from its
     own runtime after sign-in, and shows up in Teams as itself, labelled by its
     own name. The 2026-11-25 Production attempt showed the Host never registered
     the mini computer after sign-in.
2. **Local access layer.** For a VM computer the app shows the UI and API served by
   the runtime inside the VM, through an authenticated loopback transport bound to
   this app install and this VM. No hosted web console inside the window, no
   browser round trip to see your own VM, no cookie banner.
3. **Sign-in, teams, keys.** Performed by the runtime inside the VM, as on any
   device. The outer app never holds the VM's account tokens.
4. **Store variant.** Built from the same source with the "this machine" modules
   excluded at build time and verified absent in the packaged binary on every
   build (extend the existing viewer-policy check and merge guard). Sandbox
   detection at run time stays as a second guard. Store-only pieces: billing and
   the sandbox entitlements.
5. **How many VMs.** A user can create as many VM computers as they like; disk
   space is the practical limit. How many run at once depends on the platform:
   - **Mac:** at most two macOS VMs can run at the same time (Apple's limit for
     macOS guests on one Mac). The app allows two running, says so plainly when a
     third is started, and offers to stop one; it never fails silently.
   - **Windows:** no platform limit; bounded by the host's memory, CPU and disk,
     which the app checks before starting another.
   Creating more than can run concurrently is allowed on both; stopped VM
   computers stay listed and can be started when a slot or resources free up.
6. **VM module.** One interface per platform: create, start, stop, resize, delete,
   first-boot bootstrap, transport. Mac uses the Virtualization engine; Windows
   uses OpenVMM. Everything above that interface is shared with the rest of the
   Desktop app.

Store constraint (Allen, 2026-11-25): because the store binaries are reviewed, they
cannot carry the Desktop app's host-control logic verbatim. That is why exclusion
is done at build time and checked, rather than hidden behind a flag.

## Phases

Each phase ends with the local release check below, on Mac first and then Windows.

1. **Inventory, file by file.** Mark every Host file keep, port or delete, with the
   reason and the caller that proves it. Remove code that is already dead (older
   Mac paths) in small commits. Output: this table with real numbers and a size
   for phases 2 to 5.
   - **1a, done 2026-11-26:** 41 unreferenced files removed.
   - **1b, approved by Allen on 2026-11-26:** retire every Host flavor that is not a
     Store build. Allen: "Yes, retire both" (the managed existing-VM Host and the
     direct, non-Store Host), and then: there is no managed existing-VM Host any
     more; the only target is that the Desktop app can run a computer in a VM.
     Nothing is installed that needs preserving or migrating for those flavors.
     So code that exists only for adopting an existing VM, administrator
     enrolment, vendor or factory images, or Host self-update is removed. Cut list:
     [inventory, section 6](host-sunset-inventory.md).
2. **Sign-in inside the VM.** Replace the hosted sign-in page with the runtime's
   own sign-in shown through the local layer. Fixes the 2026-11-25 failure in its
   final form. Can ship in the current Host before the merge.
3. **VM module inside the Desktop app.** Move the kept engine, disk, bootstrap and
   transport code behind the VM interface; add "Add a computer → VM" to the
   Desktop app; setup screens come from `host-setup-shared`.
4. **Store variant.** Build, sign and package the Desktop app for both stores
   without "this machine" code; billing; automatic excluded-code check; TestFlight
   and Microsoft Store test submissions.
5. **Retire the Host.** Migration for existing Host installs (adopt the existing VM
   in place, never recreate it), then delete `packages/host-app` and the unused
   parts of `host-setup-shared`.

## Phase 3 engine handoff

- **Mac:** Start from the signed helper admission in
  [`customer-vm-controller-main.ts`](../../packages/desktop-app/electron/customer-vm-controller-main.ts)
  and the per-VM lifecycle in
  [`customer-mac-store-runtime.ts`](../../packages/desktop-app/electron/customer-mac-store-runtime.ts).
  Keep helper signature, entitlement, source revision, and guest archive checks.
  The [native executable](../../packages/desktop-app/native/mac-store-vm-engine.swift)
  also derives the Host-owned VM directory itself. Bind the Desktop helper to its
  own signed application/container identity, rather than accepting an arbitrary
  directory from Desktop or assuming a catalog record grants custody of an old VM.
- **Windows:** Use the OpenVMM engine and custody wiring in
  [`customer-windows-custody.ts`](../../packages/desktop-app/electron/customer-windows-custody.ts),
  following its caller in
  [`customer-windows-setup.ts`](../../packages/desktop-app/electron/customer-windows-setup.ts).
  The [OpenVMM implementation](../../packages/desktop-app/electron/customer-windows-openvmm-custody.ts)
  has one `current.json` per custody root. For Desktop, isolate that root per
  catalog VM and bind the engine receipt to the catalog ID. A missing current
  record alone is not a never-created proof; check for partial allocation too.
  Carry over runtime admission and separate the storage needed to create a VM
  from the storage needed to restart an existing allocation.
- **Desktop:** The [catalog control](../../packages/desktop-app/api/src/services/computers/control.ts)
  records desired configuration on add. On first start it reserves capacity,
  then calls create, start, and first-boot bootstrap in order before recording
  `running`. The [engine registry](../../packages/desktop-app/api/src/services/computers/vm.ts)
  still has no native modules registered, so the current build refuses start
  before mutating the record. This is orchestration, not a working VM engine.
  The catalog uses read-only engine inspection to reconcile before mutation.
  Native adapters must prove ownership and completed bootstrap before reporting
  `running` or `stopped`, and rule out partial allocation before reporting
  `unallocated`. Unknown observations preserve the record and any capacity
  reservation. Keep the existing setup UI and guest account sign-in.

## CLI and migration qualification

The CLI VM commands use the authenticated SDK socket of the local Desktop
profile. New and existing Desktop-catalog VMs use their original native
engine, per-VM custody and stored SSH trust. Guest setup runs through the
enrollment-bound CLI bootstrap. On Windows the bootstrap installs under the
enrolled guest's local application data in its own `Aglit Customer Guest`
directory. A Windows guest with a Staging identity in the legacy shared
native-device directory must retain that identity at its original path.
Keep the standalone installer and its production root out of this bootstrap.
An unrelated active Desktop runtime in the guest requires a separate handoff.

For the demo workflow, run `node scripts/vm/setup-demo.cjs --help` from the
synced project on the VM's physical host. Use `--new NAME` to create or resume
a VM by name, or `--vm VM_ID` to initialize an existing VM. Run the first VM
with `--team-name` to create or reuse the team and subsequent VMs with the
returned `--team-id`.
The script checks the guest account, connects Anywhere Access, and verifies
team membership. Use `--invite` on one run to send the reviewer invitation.
Enter the email code and approve local prompts when requested. Verify reviewer
sign-in and an actual remote-control action from the reviewer's client.

Keep the Store owner available until migration is qualified on both platforms.
The Store and direct Desktop deliberately use different custody roots. The Mac
helper derives its root from the signed parent and never takes an arbitrary
Store-container path. Windows Desktop admits only its own signed OpenVMM
resources and binds the hardware ID to the Desktop catalog and the original
Windows owner. An in-place migration needs verified release of the old native
owner and verified admission by the new one. A catalog record or a guessed
path does not transfer custody.

Qualify a non-demo Store-created VM on each platform using its original OS user
and a build admitted by the normal release process. Before the handoff, record
its VM ID, guest installation and enrollment IDs, SSH host-key fingerprint,
and native disk identity. Verify the original Mac machine identity or Windows
VHDX and VMGS identity as well. Close the Store owner after gracefully stopping
or saving this exact guest and confirm that its engine has exited. After the
handoff, use the same VM ID to initialize, open the console, run an SSH command,
and stop and restart using the CLI. Check the original guest data and profile,
the pinned SSH host key, and the saved Staging enrollment when present.
Verify actual guest capture and input after the native prerequisites finish.
Check that the Store owner can safely recover the guest if the handoff fails
before activation. Live demos stay outside the qualification run.

## Local release check (required before any promotion)

Run on a clean test profile with no other Aglit environment installed, in dark and
in light appearance, and record the run:

1. Fresh setup of a VM computer to the ready screen.
2. Sign in to Aglit inside it.
3. Create a team, invite a second account, accept the invite.
4. A model turn works; the desktop stream works; the CLI works.
5. One runtime update after setup, then repeat step 4.
6. No macOS or Windows prompt is left on the computer's desktop.
7. Create a second VM computer and run both; on Mac, confirm a third is refused
   with a clear message while two are running and starts once one is stopped.

For runtime changes this uses `packages/host-app/scripts/install-dev-mini-computer-runtime.cjs`
(see `docs/agent-guidance/native-mac-development.md`). Windows has no equivalent
yet; building one is part of phase 3.

## Setup experience

One setup flow, two front ends over the same steps:

- **UI:** "Add a computer" in the Desktop app: choose this machine or a VM, then a
  guided sequence (name, resources for a VM, permissions and browser extension for
  this machine, AI account, sign-in) with visible progress, a clear state for each
  requirement (required, granted, missing), and a retry or next step on every
  failure. It follows the product's dark and light appearance throughout,
  including any web page it shows.
- **CLI:** `aglit` runs the same steps in a terminal, with the same names, the same
  checks and the same end state, and can be scripted.

- **Adding more after the first setup.** The employee dropdown ends with the entry
  points, so adding a computer is where people already look for employees:
  - **"Add employee on a virtual computer"**: always shown. Creates a new VM
    computer with its own employee. On Mac, when two VMs are already running, the
    flow says so and offers to stop one or to create the new one stopped.
  - **"Add employee on this Mac"** (or "this PC"): shown only while no employee
    controls this machine yet, and never in a store build. Starts the "this
    machine" setup with the browser extension and control permissions.
  Wording is a proposal; Allen's originals were "Add employee with virtual machine"
  and "Add employee that controls this device". The flow should feel like adding a
  mini computer in the mobile app: same steps, same names, same states.

Both are checked in the local release check, in dark and light, on a clean profile.

## Risks and open decisions

- **Store review.** Whether Apple and Microsoft accept one codebase built this way
  is the largest unknown. Fallback: a thin store shell around the same VM module,
  still far smaller than today's Host.
- **Windows.** No Windows mini computer has finished setup end to end yet; no
  Windows runtime is published to Production.
- **Migration.** Existing Host installs and their VMs must carry over without data
  loss.
- **Sizing.** 42 to 62 engineering days for phases 2 to 5, 47 to 70 including
  retiring the non-Store flavors; assumptions are in the [inventory](host-sunset-inventory.md).
- **Test devices.** Miki carries Staging, Dev and Production apps side by side,
  which confused the 2026-11-25 sign-in test. Release checks need a clean profile.
