# Windows mini computer without a Pro upgrade

The customer path uses the free VirtualBox 7.2 **base package** with its Windows
native API execution engine, rather than the Hyper-V management feature. The
native eligibility probe checks Windows 11 x64, Windows Hypervisor Platform
availability and hardware/hypervisor state, with a fixed System32-only
`WHvGetCapability` query before admitting an active native VM engine. It does not require a Professional
SKU. The Mac result remains Apple Silicon plus Tart. Windows ARM and older Windows
releases are not enabled by this implementation.

[Microsoft distinguishes WHP from VM management](https://learn.microsoft.com/en-us/virtualization/api/).
[Oracle documents the native API execution engine and TPM 2.0](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/vboxmanage.html).
The [base package uses GPLv3](https://github.com/VirtualBox/virtualbox/blob/main/doc/License-gpl-3.0.html).
Do not install the optional, separately licensed Extension Pack. The customer
backend disables VRDP, USB passthrough, shared clipboard, drag and drop, host
folders and network forwarding. Its native VM window does not need VRDP.

QEMU with WHPX was considered, but [current upstream QEMU explicitly excludes TPM
emulation on Windows](https://github.com/qemu/qemu/blob/master/meson.build).
It is therefore not a suitable drop-in Windows 11 guest backend. Do not bypass
Windows guest TPM/Secure Boot checks, pass the physical TPM to the guest, or
promise that a WHP checkbox alone replaces an entire VM monitor.

## Native integration

`inspectCustomerHostPlatform()` returns Windows eligibility with
`vmEngine: 'virtualbox-whp'` and a preparation state. `supported: true` means
hardware/OS eligibility; it does not mean VirtualBox or the guest is installed.
Preparation distinguishes firmware virtualization, Windows feature enablement,
restart and ready. `openCustomerWindowsFeatures()` opens the OS-owned feature UI
after native consent. It does not enable features, elevate silently or reboot.

`CustomerWindowsGuestCustody` is main-process only. Construct it with the native
customer profile, runtime assertion, exact-VM native consent and a native Windows
media selection/download callback. The callback supplies an expected SHA-256 from
trusted release metadata; neither paths nor hashes come from arbitrary renderer
IPC. Windows installation media must be legitimate and the user must have the
appropriate guest OS entitlement; avoiding a host Pro upgrade does not provide a
guest Windows license.

The backend exposes `create()`, `inspect()`, `open()` and `stop()`. It verifies a
system-installed Oracle-signed VBoxManage 7.2 executable. Each subprocess uses a
separate private `VBOX_USER_HOME`, a restricted environment and bounded output/
time. Native Windows SID plus a physical machine fingerprint bind the durable
record. These fields grant no Aglit backend account or remote access.

Creation preserves all pre-existing VM records and disks. It verifies and
privately copies the selected ISO, reserves copy space plus 64 GiB for the guest,
creates a new dynamic 128-GiB VDI, enables emulated TPM 2.0, UEFI with Microsoft
signature enrollment and Secure Boot, and forces the native API execution
engine. NAT has no host forwarding. Start/stop recheck the enrolled VM UUID,
canonical files, isolated configuration, exact media and forbidden host-sharing
boundaries. Stop requests guest ACPI shutdown; it does not forcibly power off.

```mermaid
flowchart LR
  User[Local Windows user] --> Probe[Native capability check]
  Probe --> Consent[Native setup consent]
  Consent --> Custody[Private SID and host-bound VM]
  Custody --> Setup[Windows installer and first-run setup]
  Setup --> Guest[Same shared Aglit guest installer]
  Guest --> Accounts[Selected provider account import]
  Accounts --> Optional[Optional Aglit sign-in and Anywhere Access]
```

## Acceptance and remaining integration

On the trusted `allens-windows` builder, the implemented fixed read-only probe
returned Windows 11 build 26200, client OS, Windows Hypervisor Platform **disabled**,
a running Windows hypervisor, WHP not yet usable, and **no VirtualBox
installation**. No feature,
installer, driver, reboot, VM or host policy was changed. Node syntax checks and
Windows PowerShell parser checks cover the new source only; they do not establish
VM boot or native control readiness.

This backend is not yet connected to the desktop customer IPC. Its `setup` state
means a VM is created and can open the normal Windows installer/OOBE, never that
Windows is installed, authenticated or an employee can control apps. Root must
finish the consent UI and verified engine/media acquisition, then the guest
installation and same Aglit payload/bootstrap/account-import handoff. The native
VirtualBox window must subsequently be integrated into the desktop viewing
experience. Fresh Windows Home acceptance, engine installation/UAC, requested
feature restart, guest Secure Boot/TPM, model OAuth, Chrome extension permissions
and optional Anywhere Access remain actual product gates. Installer success
must not be inferred from command exit or documentation.

Creation failures leave a `creating` record and private files for explicit
recovery; they never overwrite or silently adopt another VM. Existing Joe's
Hyper-V VM stays on its original physical host and original registry. No managed
app payload fork, Hyper-V migration, account cloning or physical-host substitution
is part of this change.
