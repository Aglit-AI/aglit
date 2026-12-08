# Desktop computers foundation

The authenticated local Desktop SDK accepts `POST /computer-use/control`. Use
`computers-list` without arguments; `computers-add` with `kind`, `name`, and
`employee_id`; and `computers-start`, `computers-stop`, and `computers-remove`
with `id`. For a VM, add `resources` as a JSON string with `cpuCount` and
`memoryMiB`, and optionally `diskGB`. The shared computer setup contract supplies
the default disk size. The employee ID records the caller's selected employee;
these commands do not create, authenticate, or register an employee or device.

List, add and removal of an unprovisioned record return the current catalog and
revision. Adding only records the desired configuration. It does not allocate
disk, boot a VM, or run bootstrap. A build without an engine returns a structured
refusal without changing the catalog. With an engine, first start records
`setting-up`, allocates the VM, starts it, and completes bootstrap before
recording `running`. An interrupted setup retains its slot until custody is
reconciled; even stopping its process does not mark setup complete. A Mac start
checks the two-slot limit. Windows checks available host memory and unreserved
CPU for every start and checks allocation space only for a new VM. The native
engine must still verify disk custody before starting an existing VM.

The catalog lives at `computers/catalog.json` in the owning runtime profile. The
local dispatcher serializes catalog operations in the owning Desktop process.
The file is replaced atomically; a corrupt catalog is reported, not overwritten.
Only this profile owner should write it.

The CLI's `vm-init` finishes guest setup in `initializeGuest`: guest runtime,
permissions and the managed Chrome extension. `vm-guest` with `id` and
`guest_action` (`status`, `login` with `email` and optional `code`,
`enable-access`, `browser-status`) then sets up the guest's account from the
host, over the VM's enrolled SSH transport. For `enable-access` the host signs
a two-minute grant (`aglit-mini-computer-access-grant-v1`, SSH signature
namespace `aglit-mini-computer-access-v1`) with the VM's enrolled host
identity. It binds the VM ID, the guest's installation ID and owner marker
hash, the signed-in email and device ID, and a single-use nonce. Only the
original mini computer runtime accepts it, as `host-access-grant`, after
checking it against the single enrolled key in the guest user's
`authorized_keys`; it then enables Anywhere Access without the local approval
dialog. Physical computers do not accept the action and keep their dialog.
Windows VMs do not offer `vm-guest` yet.

Signed Apple Silicon direct Desktop packages can include the native Virtualization
engine and the vendor guest bootstrap. The native release builder accepts the operator's
existing sealed AglitVendorBootstrap bundle manifest at
`AGLIT_DESKTOP_MAC_VM_GUEST_MANIFEST`. The helper authenticates its signed Desktop
parent, and the Desktop process authenticates the original guest before marking it
running. VM disks live under `~/Library/Application Support/Aglit Desktop Virtual Machines`.
The catalog UUID binds the disk, guest and Desktop profile. Interrupted enrolled
guests may resume setup after native custody confirms they are stopped.

Regular Windows Desktop on x64 uses OpenVMM and Windows Hypervisor Platform.
The runner's Desktop input descriptor selects the payload with
`inputs.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT`, an absolute path and SHA-256
for the runner's existing Windows native inputs. Both signing lanes build the
OpenVMM resources and guest bootstrap. Only the Artifact Signing build includes
the original ASAR manifest that admits the VM engine at runtime.

The first start asks for Windows license confirmation and permission to enable
automatic sign-in inside the guest. Desktop uses the official pinned Windows
ISO or a matching ISO chosen through the file picker. The catalog UUID binds
guest hardware and protected custody under the Desktop profile's
`desktop-openvmm-v1` directory. Desktop records running after the guest answers
its authenticated SDK. Account and provider setup takes place in the guest.
Existing Windows Store installations use their isolated OpenVMM controller until migration.

Store builds must define `__AGLIT_DESKTOP_VM_ONLY__` as the literal `true` for each
shipped API or Electron entry point that bundles this service. Electron's native
Store runtime markers also deny creation and hide existing this-machine records.
Use the Mac App Store package audits to verify its shipped controller and resources.
