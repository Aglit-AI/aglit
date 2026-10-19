# Preserving controller service maintenance on an enrolled Tart guest

`pipeline-controller-maintenance.cjs` accepts the original operator registration
through `AGLIT_PIPELINE_RUNNER_CONFIG`; without it, the existing guest-local
default path remains. This must be a private regular file owned by the runtime
user. For a remote Tart guest, carry only the selected original non-secret
`devices[deviceId]` registration. Preserve `transport: tart`, `physicalHost` and
`vmName`; do not fabricate a local runner or transfer credentials. Use null for
the existing `guestDns` input when that original Tart record has no guest DNS.

The operator must resolve that exact VM on its registered physical host and
enter its existing authenticated vmnet SSH transport. The helper binds the
requested device to the actual managed public-key fingerprint, original
supervisor PID, active generation and loaded fingerprint inside that guest.
Both local and Tart registrations must match the requested VM name. The input
field set remains closed; the artifact receipt and strict native publisher
signature are checked before installation.

Sample actual free bytes on the original physical host before materialization or
staging; guest filesystem free space does not establish host headroom. Retain the
canonical physical staging floor and machine/device leases. Maintenance staging
uses the existing `clone-controller-app.py` native APFS `CLONE_FORCE` boundary,
with no data-copy fallback. Its private operation uses the ordinary `Aglit AI.app`
leaf required by that helper. Digest and deep strict signature checks still run
after cloning. Resume also protects the earlier `candidate.app` staging name;
an uncompleted copy at either name requires inspection.

An older shell may report `persistentPublisher: null` because its retained
runtime owns capture. The helper now accepts that explicit absence. Undefined,
malformed, dead or nonpositive publisher states remain refused. A present
publisher must retain the same live PID. An absent publisher must stay absent
through staging and service adoption. The positive live tunnel, Electron owner,
generation identities, work pins and native serving health remain protected.
The native SDK performs its own standby and fixed-artifact preflight before the
prototype adoption. This does not restart or replace the loaded Electron owner.

```mermaid
sequenceDiagram
  participant Operator as Original Pipeline operator
  participant Host as Registered physical Tart host
  participant Guest as Original enrolled guest
  participant SDK as Existing immutable supervisor
  Operator->>Host: Resolve registered VM and verified code artifact
  Host->>Guest: Existing vmnet SSH; selected non-secret binding
  Guest->>Guest: Signature, receipt, key and original owner preflight
  Guest->>SDK: Native inventory, status and serving health
  Guest->>Guest: Canonical machine lease; stage sealed service artifact
  Guest->>SDK: Existing restart-supervisor preserving adoption
  SDK->>SDK: Standby/fixed-artifact/layout checks; same-owner prototype switch
  Guest->>SDK: Verify owner, publisher presence/PID, tunnel, generations and pins
  Guest-->>Operator: Native maintenance receipt; original owners retained
```

Keep the original public source/build receipts and the physical returned archive
unchanged. Record native process births and held task identities before and
after activation. A successful service receipt does not complete host migration:
the normal host installer, Console bridge, screen/input, terminal and reconnect
acceptance still follow separately.

For an interrupted or refused handoff after candidate installation, inspect the
actual owner, process births, native inventory and original operation directory
before any new action. The `resume` mode adds exactly one required input,
`operationId`, naming that original directory. It requires the private unchanged
operation with its original signed `previous.app`, no staged candidate or final
receipt, an installed canonical bundle matching the original sealed service,
and the same eligible immutable owner. The retained original manifest and actual
runtime files must match the loaded baseline. It acquires the same canonical
machine/device leases, then submits one native preserving handoff without any
bundle copy, rename, rollback or process restart. Native standby, layout and
mutation guards remain authoritative. No automatic retry loop is added.

Every new SDK handoff attempt records its phase and bounded native error details
in a private operation file. A refused or timed-out request stays unconfirmed;
its installed candidate and original bundle remain quarantined. Only fresh
successful native return plus owner/runtime/publisher/tunnel/work-pin continuity
writes the final maintenance receipt. A resume receipt identifies the original
operation and does not rewrite the earlier failed outcome.
