# Attached iPhone controls

Employees keep their existing computer, accounts and chat runtime. Attach an iPhone in
the existing **Agent settings → Equipment** section. The original physical host
owns pairing, native video capture and the private iOS bridge.

`p1_computer_use` accepts an optional `device_id` for an attached phone with
`execute`, `capture` and `close`. Initialize with
`globalThis.phone = await cua.getApp('iPhone');` and read the returned API
documentation. Use the same `device_id` on subsequent calls. Omitting it keeps
existing computer behavior.

Phone video uses the existing registered-device viewer and continuous native
H.264 transport; these controls do not start screenshot polling.

`MobileComputerService` runs on the authorized employee computer, including a
physical Mac. Node's `vm` context is not a security boundary; execution requires
the existing unrestricted control profiles. Every low-level phone operation
rechecks the current employee, original host, assignment and capabilities. The
phone bridge receives only fixed screenshot/input requests for the assigned UDID.
Caller-provided bridge addresses, filesystem paths and shell commands are not
part of the phone protocol. Model authentication stays in the existing agent
runtime; this adapter adds no model proxy or account copy.

Generate the two JSON contracts with `node scripts/sync/sync-mobile-employee.cjs`.

Local acceptance still requires the actual settings attachment, registered-device
video viewer, direct input and a phone task in an authenticated development chat.
Compilation or an isolated controller check does not establish that result.
