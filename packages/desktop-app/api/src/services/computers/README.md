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

Signed Apple Silicon direct Desktop packages can include the native Virtualization
engine and the vendor guest bootstrap. The native release builder accepts the operator's
existing sealed AglitVendorBootstrap bundle manifest at
`AGLIT_DESKTOP_MAC_VM_GUEST_MANIFEST`. The helper authenticates its signed Desktop
parent, and the Desktop process authenticates the original guest before marking it
running. VM disks live under `~/Library/Application Support/Aglit Desktop Virtual Machines`.
The catalog UUID binds the disk, guest and Desktop profile. Interrupted enrolled
guests may resume setup after native custody confirms they are stopped.

Regular Windows Desktop still requires a catalog adapter and signed OpenVMM resource
admission. The Windows Store build has its own isolated OpenVMM controller.

Store builds must define `__AGLIT_DESKTOP_VM_ONLY__` as the literal `true` for each
shipped API or Electron entry point that bundles this service. Electron's native
Store runtime markers also deny creation and hide existing this-machine records.
Use the Store package audits to verify the shipped controller and resources.
