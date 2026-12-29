# Team device 2FA

Teams expose Require device 2FA inside each expanded team card. Missing native
policy state defaults to true. Legacy raw settings cannot opt out.

An accepted team administrator verifies one code on any currently trusted team
device using the existing PAKE enrollment flow. The transcript and native signed
certificate bind the team, exact key roster, request ID, desired setting and next
roster-scoped revision. Ordinary enrollment certificates cannot change policy.
The UI invokes the same `p1_employee` actions available to agents; it never writes
native security storage or sends a plaintext code through a tool.

```mermaid
sequenceDiagram
  actor Admin
  participant Device as Any team device
  participant Owner as Deterministic native coordinator
  participant Peers as Every trusted team device
  Admin->>Device: Verify one code, bound to policy intent
  Device->>Owner: Sealed, signed request
  Owner->>Peers: Prepare exact request
  Peers-->>Owner: Persisted, signed acknowledgements
  Note over Owner,Peers: No policy change before every acknowledgement
  Owner->>Peers: Commit full signed quorum
  Peers-->>Owner: Persisted readback acknowledgement
```

The lexically first native device ID serializes changes to a given roster. The
coordinator, original issuer, pending requests, acknowledgements and delivery
receipts remain on the original devices. The existing native retry lifecycle
retries the same request and exact recipients; there is no new cloud resource or
policy database. Offline devices leave the request pending. An expired incomplete
prepare requires a fresh code. A complete quorum may finish commit after an
offline peer returns, but only against its persisted matching acknowledgement.

A new computer can adopt the committed policy while all original approving
computers and keys remain trusted. Display name changes do not affect trust.
Removing or replacing an approver requires approval for the new roster. Revisions are
scoped to the exact trusted key roster. Unknown fields, wrong issuers, outsiders,
conflicting requests, mismatched revisions and incomplete quorums fail closed.
Only a complete native quorum can make ordinary account-authorized key enrollment
skip the device-code challenge. Account authentication, current membership,
signing, encryption, identity checks and explicit key revocation remain required.
Subsequent security changes still require a code.

## Diagnosing an unexpected prompt

Account discovery establishes access only. For a background enrollment check,
the Console requests devicePolicy=1 for one explicit computer. Only the native
response can confirm that a code is unnecessary. A disabled or missing control
after a failed Security read means the setting is unknown.

Check the target computer's TeamSecurity decision log. A missing policy, an
explicit requirement, a pending increase, a different team, and a removed or
re-keyed approver all require a code. If the roster is unavailable, the device
rechecks once through signed membership before requiring a code. Never infer
a removal from display names. After a transfer, verify Security on the current
roster and check a new browser before handing out demo access.

Source compilation and generation do not establish rollout. Every participating
native runtime must adopt this protocol before an all-device acknowledgement can
complete. Mixed older runtimes reject the new intent and leave the change pending.
