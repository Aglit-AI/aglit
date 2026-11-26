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
disk, boot a VM, or run bootstrap. Operations that need the engine return a
structured refusal; the stubs do not claim a state transition or change the
catalog. A Mac start checks the two-slot limit before calling the engine. A
Windows start uses available host memory, unreserved CPU and free space on the
profile volume. The Windows adapter will need to account for the additional
disk space actually needed once allocated disks can be reused.

The catalog lives at `computers/catalog.json` in the owning runtime profile. The
local dispatcher serializes catalog operations in the owning Desktop process.
The file is replaced atomically; a corrupt catalog is reported, not overwritten.
Only this profile owner should write it.

When adding Store packaging, set `__AGLIT_DESKTOP_VM_ONLY__` to the literal `true`
in the bundler `define` map for every shipped API and Electron entrypoint that
bundles the control service. This lets the bundler eliminate the this-machine
creation branch. Electron's MAS/Windows Store runtime markers also deny creation
and hide any existing this-machine record without deleting it. Do not replace the
build define with an environment flag. Full removal of the existing host-control
implementation and the packaged-binary audit belong to the Store packaging phase.
