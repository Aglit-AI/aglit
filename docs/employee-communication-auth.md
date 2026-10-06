# Employee communication authentication

Employee discovery, capacity reads, task reads, run inspection, creation, and follow-ups authenticate the registered device key and explicit squad membership in the code-owned `employeeTeams` list. Sharing a workspace does not authorize communication between squads. Task IDs, claimed manager IDs, historical delegation receipts, and reporting-manager relationships do not authorize communication.

Both consolidated request boundaries select the sender's one explicit squad before enrolling trusted signing keys or verifying source/destination assignments. Missing, duplicate, overlapping, or incomplete squad assignments fail closed. Outbound roster, capacity, task discovery, and follow-up operations use the same selection before contacting another device. Within that selected squad, collaboration remains independent of reporting lines.

Both boundaries verify the signed request and current registered source/destination assignments. The destination verifies its device identity. Existing task and run identifiers select resources belonging to that recipient and workspace; unknown inputs, wrong squads, invalid signatures, and wrong destinations fail before dispatch. Signed nonce protection prevents duplicate request execution.

New employee tasks use ordinary UUIDs. Existing `et-` records remain readable as historical data. Outbound references support creation recovery and manager board bookkeeping; an existing task read or follow-up does not require one or create a manager replica. Communication audit sessions are scoped to the caller, including an assigned manager contacting an independently created standup task.

Lifecycle actions such as cancel, update, resume, and approval decisions retain their separate assigned-manager permission checks against the current roster. A create request cannot restart or modify an existing task by choosing its ID; use the explicit continuation action for an existing task.

```mermaid
sequenceDiagram
    participant S as Sending employee
    participant P as Public request boundary
    participant D as Destination request boundary
    participant T as Recipient task/chat
    S->>P: Device-signed request with recipient and workspace
    P->>P: Select explicit squad; verify device key and nonce
    P->>D: Forward through current device registration
    D->>D: Select explicit squad; verify forwarded device proof
    D->>T: Resolve ordinary task/run owned by recipient
    T-->>S: Read result or attributed follow-up and reply
```

Local development forwards explicitly registered development origins directly. The alias proxy is used when no registered origin exists; loopback development origins must not be passed through its public-domain validation.
