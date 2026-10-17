# Agent execution and hourly task auditing

Ordinary replies end the current provider turn and preserve the task's status. Open intermediate steps do not restart a cleanly exited provider or block a reply. An explicit `response_intent: complete_task` records a completion claim. Managers may reconcile task status through the authorized task API independently of replying.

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
