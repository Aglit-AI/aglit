# Mobile manager operations

The phone mini-computer can coordinate work through devices already authorized by the signed-in Aglit account. A device ID, agent ID, chat ID, task ID, or terminal window ID selects a target; none grants access.

```mermaid
flowchart LR
  Phone[Phone manager tool] --> Pin[Account scope, saved pairing and identity pin]
  Pin --> Viewer[Signed encrypted viewer request]
  Viewer --> Personal[Owned Personal Team computer]
  Viewer --> Source[Managed source computer and saved chat]
  Personal --> LocalTask[p1_task and original task chat]
  Source --> Task[p1_employee delegated task]
  Task --> Peer[Source computer signs peer delegation]
```

Owned personal registrations in the signed-in account's authenticated computer catalog form Personal Team by default. Mobile roster projection retains registration type, shared status and managed team ID; a displayed name or role never supplies membership. Unknown, shared and managed registrations are not silently promoted to owned personal computers. Personal Team operations independently pair with the selected target, resolve its configured default employee, and use its existing `p1_task` authority through the normal remote Tasks UI contract. Task discovery and creation omit an unrelated target caller chat, preventing accidental Project or audience inheritance. The original manager source chat remains verified, and a started run must resolve its real persisted target chat before the phone returns that binding. Task creation starts the target's normal durable run; reads and follow-ups verify the original task, run and persisted chat binding. Account changes, catalog removal, identity-pin changes and request timeouts stop the operation. An uncertain mutation is never retried automatically.

The phone never receives a managed computer's employee signing key. Managed-team task creation and continuation run `p1_employee` on a paired managed source computer, using its original persisted chat and authenticated team roster. The source computer signs the normal employee delegation and returns canonical task and employee-chat receipts. A task acceptance or queued follow-up is not completion; read the original task run and chat before reporting a result. After an uncertain create or continuation response, inspect that task and chat before retrying.

Remote chat listing and message search use the paired device's authenticated runtime API, with explicit device and agent selectors. Search reports the next chat offset and, where supplied, the next message cursor and offset for older history. Older runtimes may lack native history provenance or pagination metadata; those pages are marked incomplete or their total count unknown instead of being treated as exhaustive.

Native history admission runs before pagination, so filtered chats cannot consume visible offsets. `totalCountExact` distinguishes an exhausted inventory from an observed lower bound. Mobile preserves older pages with contradictory totals, exposes their total as unknown, and marks search incomplete rather than claiming exhaustive coverage.
