# Factory Mac Host warm handoff

The signed `customer-tart-lifetime` guardian remains the original native parent
of one Tart child. A public Host update does not adopt a PID, create a second VM,
restart the guest, replace its enrollment, or make a discovery file authoritative.
The existing legacy stop-first continuation is separate from this warm protocol.

```mermaid
sequenceDiagram
    participant Old as Original Host
    participant Native as Original Tart guardian
    participant New as Signed Host candidate
    Old->>Native: warm-prepare (source, receipt, original guest bindings)
    Native-->>Old: prepared session
    New->>Native: signed native standby claim
    Native-->>New: admission + original context; no VNC secret
    Old->>New: verify actual original guest SDK and Host UI
    Old->>Native: warm-commit (request/session + candidate PID/birth + proof hash)
    Native-->>Old: committed
    Native-->>New: active admission + private VNC
    New->>New: commit original enrollment and Host authority
    New->>Native: warm-complete
    Native-->>New: completion acknowledgement
    New->>Native: following normal lease
    Native-->>Old: observed active status
    Old->>Old: detach guardian transport and retire
```

All private input frames are closed flat-string objects defined in the two
`customer-tart-lifetime.schema.json` source copies. Only the old Host's existing
private channel can commit. A standby cannot promote itself. The candidate must
execute from the original private profile's
`host-generations/<sourceCommit>/Aglit AI.app`; its sealed source/version,
same-user native process occurrence, loaded executable/helper mappings,
Developer ID publisher, notarization, and exact retained public receipt are
rechecked. The original unreaped Tart child, whole-file config lock, clone media,
and held native resources retain their existing checks.

Each generation retains append-only `guardian-warm-armed.json`,
`guardian-warm-committed.json`, `guardian-warm-complete.json`, and
`guardian-warm-active.json` receipts, or an explicit pre-commit aborted receipt.
No stage overwrites an unknown file. The first attempted durable arm starts a
preservation hold. Parent death, missing readiness, lost acknowledgement, or an
uncertain write does not implicitly stop the guest or replay a transition.
Normal lease expiry resumes only after the replacement acknowledges completion
and sends the following lease. PID, UID and birth remain the owner identity when
retiring the old Host legitimately reparents the replacement.

After a later ordinary quit, `--launch-retained-private` can reopen only that
same original clone using the retained factory material. It requires matching
closed armed/active receipts in the executing signed source generation, the
same VM/configuration/UID, and the exact sealed original catalog hash. Material
selection is limited to the original home/system application or a fixed source
generation. Paths remain discovery; the existing private factory record,
signature/resource checks, unlocked configuration and fresh native child
admission remain required. It never creates a new enrollment or substitutes a
different factory catalog.

These source contracts do not upgrade an already running older native guardian.
The client must require `warmHostHandoffVersion: 1` from the actual original
guardian's native admission before sending any warm frame. Missing capability
blocks the factory update without probing the old strict lease parser; an
unknown frame can terminate an older lifetime owner. Bundle/helper metadata
alone does not establish a live guardian's capability.
Compiler checks establish source validity; actual native warm/cold lifecycle
verification is a separate release acceptance step.
