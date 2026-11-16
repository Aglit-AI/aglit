# Agent execution and hourly task auditing

Replies end the current provider turn. A task completes when its nonempty todo checklist is completed; a reply has no separate completion intent. Open todos keep the work unfinished without blocking a reply or restarting a cleanly exited provider. Explicit task status, pause and cancellation actions remain available through the authorized task API.

Intermediate todo steps remain in the session timeline. Completing a step requires a summary; evidence is optional. Supplied evidence retains session provenance checks. A successful nonvisual tool execution can be recorded directly without rendering a preview image. Existing screenshots, clips, and tool results remain available for auditing. There is no hidden completion-proof reviewer or title-based requirement for video, screenshots, or crops.

```mermaid
flowchart LR
    Work[Employee uses tools] --> Steps[Intermediate steps and original evidence]
    Work --> Reply[Reply ends provider turn]
    Steps --> Audit[Hourly manager review]
    Audit --> Status[Reconcile task status with reason and evidence]
    Audit --> Action[Unblock owner or assign next ready outcome]
    Action --> Readback[Verify status readback or owner activity]
    Readback --> Next[Next hourly occurrence]
```

The default hourly standup reviews changes since its prior check, selects the next usable outcome, takes a concrete action, and verifies the result. It distinguishes implementation, validation, and deployment; missing evidence remains unverified. It avoids duplicate work and repetitive status-only messages. Its occurrence finishes after delivery to the canonical report chat while unfinished employee tasks retain their status.

Unexpected process failures retain bounded recovery. Native approvals, explicit user pauses/stops, authorization, sender identity, and scoped assets remain enforced. These changes do not deploy a release or alter managed-device traffic.

Recent timeline reads apply requested roles to each entry before limit and offset, in both synchronous and asynchronous paths. Chunk role counts only skip irrelevant chunks. Pending-todo continuation uses this user-only history so assistant/tool replies cannot become fresh input and reset reminder limits; unchanged blocked work waits for new input rather than repeatedly nudging itself.

`p1_task get_run` includes response-only `aideEvidence` for an existing AIDE
controller. Its `verified` state requires the original immutable task definition,
exact root task/run/chat, the atomic `run.aide_accepted` event, succeeded original
worker and separate reviewer occurrences, and a fresh pass through the native
artifact/inspection-receipt verifier. It exposes hashes and execution identities;
artifact paths, contents, authored goals and review prose remain in their original
authorized history. A successful run summary alone never establishes this proof.

For controlled chat requests, `requests` binds each original accepted
`client_message_id` to the SHA256 of its raw UTF-8 message and acceptance time.
The controller's goal hash includes normalized admission context and must not be
compared to the raw message hash. Task-only controllers return an empty request
list. Consumers bind the native acceptance event's scheduler owner
(`generationId:pid`) and timestamp to their original deployment attempt; a read
from another serving release cannot qualify that release. Ordinary greetings use
the direct chat path and have no AIDE controller receipt. These records do not
claim signed employee delegation, which retains its separate authenticated
employee task and immutable acceptance-evidence boundary.

```mermaid
sequenceDiagram
    participant Caller
    participant Tasks as Authorized get_run
    participant Store as Canonical task and runtime stores
    participant Review as Native artifact verifier
    Caller->>Tasks: Exact original task and run
    Tasks->>Store: Read immutable root, acceptance event and original occurrences
    Tasks->>Review: Recheck original history, receipts and artifact bytes
    Review-->>Tasks: Verified original goal and artifact hashes
    Tasks-->>Caller: Response-only bounded evidence with original request hashes
```

`p1_employee list` also returns the response-only `delegationCapability` from the
current authenticated code-owned source-device squad. It includes the native
process generation/PID, original calling agent/chat, registered source identity,
public-key fingerprints and a digest of the sorted canonical roster. Its response-only
`workspaceId` identifies the authenticated package context, not a subteam. The actual
squad is selected by the original registered source device and bound by
`rosterSha256` and the enrolled key set. No workspace input selector is added. Reporting
lines are presentation metadata; the existing same-team task policy permits
peer creation and control subject to enrolled keys, exact task scope and runtime
approvals. This receipt does not grant access or broaden that policy.

A valid enrolled source with no other squad member reports `no-peer`. Empty,
ambiguous or malformed rosters, any missing/invalid enrollment, and unavailable
native generation identity report `blocked`; they never become proof that no
peer exists. When an otherwise valid roster has missing keys, its other correctly enrolled peers remain visible in the blocked capability.
No private keys are read. Returned identities contain public-key fingerprints rather than raw public keys.

For a real normal `create` attempt targeting an employee outside a verified
singleton squad, the backend can return an audited error with a closed
`delegationDenial` before calling the existing employee dispatcher. Its admission
is `no-task-or-run-admitted`, bound to the exact execution, caller/chat, requested
employee, current capability and request digest. Unknown or invalid inputs reject
before this projection and cannot produce qualifying denial evidence. A list,
a role label, an unsupported flag or a skipped create is not denial proof.
Positive delegation continues through the existing signed encrypted employee
request and canonical task/run receipt; it must be proved independently.

Both digests use SHA256 of JSON after normal JSON serialization (including its
omission of undefined values), recursive lexical object-key sorting and another
JSON serialization. Arrays retain their order. `requestSha256` hashes
`{toolName:'p1_employee',arguments:<exact native validated arguments>}`, including
common execution metadata present in the native audit. `capabilitySha256` hashes
every capability field except `observedAt` and `capabilitySha256`; roster members
and eligible peers are sorted lexically by employee ID. No caller-supplied role,
expected digest or capability flag is accepted.

```mermaid
flowchart LR
    Create[Normal employee create] --> Schema[Generated input validation]
    Schema --> Roster[Read authenticated canonical squad and enrolled keys]
    Roster --> Peer[Existing signed peer dispatch and native approvals]
    Roster --> Singleton[Valid enrolled singleton and unassigned target]
    Singleton --> Denial[Audited denial before task or run admission]
```
