# Enrolled Mac Host build capacity

Mac guest builds require both guest filesystem headroom and a fresh raw capacity
observation from the Host that owns their enrolled backing disk. A physical Mac
builder is distinguished through native hardware inventory; an unconfigured,
unrecognized or enrolled virtual Mac never falls back to physical-only admission.

The Host publishes capacity over its existing private guest VM-control exchange.
The optional poll field is negotiated before use, and carries no caller-selected
path or VM. Original native custody derives the actual backing directory and
binds the observation to its disk and configuration identities. The guest accepts
only its exact sealed owner, configured-agent receipt and current native lease.
Old peers without this capability keep guest builds waiting.

Standalone command supervisors read the fixed private guest SDK configuration in
memory. The detached observer independently enforces the unchanged ten GB floor,
five-second freshness bound, two-second future tolerance, owner/lease binding and
backing identity. It stops only the owned build on missing or changed inventory.
The API never makes a synchronous HTTP request to itself. SDK credentials never
enter command arguments, logs or observer messages.

The old original-host cold archive transport is retired before any I/O. Its
historical manifest parser remains available, and existing payloads and receipts
are preserved. This does not authorize moving, restoring or deleting device data.
