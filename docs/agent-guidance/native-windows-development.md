# Native Windows source development

Use the existing root development entry on the trusted Windows developer machine.
The shared Windows terminal composes Vite, isolated local Public API workers and
the registered native development Host. Its source Console origin is
`http://localhost:8788`; this source mode does not require privileged TLS or DNS
setup. Optional `.env.development` and `.env.development.windows` supply approved
settings. Missing files do not block local isolated KV startup, but HTTP health
does not establish a seeded authorized account, provider credentials or inference.

The native Host owns the original VM, enrollment, account and transport. After
its normal admitted native Desktop base is staged, one physical Desktop watcher
compiles JavaScript, runtime scripts and schema changes. A signed loopback source
session sends immutable generations to the original owner-bound guest. The
existing supervisor selects them through its private named pipe and acknowledges
actual readiness. No physical standalone Runtime API substitutes for that guest.

The native entry selects the sole existing VM profile in its owned development
collection instead of opening an empty primary profile. Multiple existing VMs
require an explicit `AGLIT_WINDOWS_STORE_DEVELOPMENT_PROFILE_ID` in the shared
entry (or `--aglit-mini-computer=<UUID>` in the Host entry). These values route
to existing profiles; native ownership and enrollment checks still admit access.
`request-windows-original-source.cjs inspect` separately reports the installed
local-test Host and its actual OpenVMM child occurrences without activating them.

The generic guest development shell reuses the native Electron envelope from the
working registered Dev Host. Its fixed entry is compiled once; the original
installed Desktop provides dependencies and native resources. Ordinary source
edits do not rebuild a publisher package, copy native Electron again, recreate a
VM or enter the production runtime-release signing path. Native/ABI changes need
a new admitted cold shell and actual launch validation.

Source admission checks the native Host capability, original guest SID/hardware
and enrollment, private ACL custody, fixed shell hashes and complete source
manifest. Environment variables alone grant no source authority. Existing
packaged Desktop processes and unknown competing source controllers are preserved;
this path refuses activation until an authorized normal handoff closes them.

The implementation is not end-to-end acceptance evidence. On the original Windows
VM, verify the fixed shell actually launches, its native dependencies are ABI
compatible, the backend returns ready, and an edited action uses the new generation.
The source forward uses the original Host's admitted PowerShell Direct stream.
Only guest loopback ports `8787` (Public API) and `5174` (renderer/HMR) are
forwarded to those same physical-host loopback ports; no LAN listener is opened.
Readiness checks guest `/health` and `/@vite/client` over the relay before source
launch, and the fixed source entry repeats both checks before setting its origins.
The Host joins the relay before stopping or suspending the original VM. Physical
`55217`/`55218` proxy hints do not establish this guest transport.

Actual Windows acceptance must prove the existing native Host execution context
can open the original PowerShell Direct stream, the fixed Dev shell launches,
native dependencies match its ABI, renderer edits use HMR, backend edits receive
supervisor acknowledgement, and inference/computer/audio actions work. Compilation
and HTTP readiness alone do not establish those product actions. Preserve native
administrator/package-context guards and use the existing authorized execution
workflow; do not weaken them to make a development probe pass.
