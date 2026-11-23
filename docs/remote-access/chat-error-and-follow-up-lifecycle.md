# Chat errors and follow-up delivery
> Readable guide: [Chat](../../.aglit/wiki/product/chat.md). This file remains the working note.


Provider error dialogs follow the current conversation. The newest user or assistant
message determines whether an error remains actionable. A newer message clears the
old dialog, including after history hydration. A later provider error can open it
again. Live provider events preserve their original timestamps; replaying an old
event must not append a newly dated error to a newer conversation turn.

`useProviderErrorEvents` records provider messages. `useProviderQuotaDialogSync`
owns dialog visibility. The event handler does not independently reopen dialogs.

Follow-up delivery persists the existing history entry and durable mailbox message
before attempting to acquire continuation ownership. A competing owner does not
discard accepted input or authorize a second provider. Unexpected startup failures
remain errors and report that the input was queued.

```mermaid
sequenceDiagram
    participant Caller
    participant Chat
    participant Mailbox
    participant Scheduler
    Caller->>Chat: Follow-up to existing session
    Chat->>Mailbox: Persist input using existing idempotency key
    Chat->>Scheduler: Acquire continuation if no live owner is visible
    alt Ownership conflict
        Chat-->>Caller: Queued; continuation deferred
    else Ownership acquired
        Scheduler->>Mailbox: Existing continuation consumes input
    end
```

These changes do not alter authentication, session scope validation, or the
scheduler's exclusive provider lease. Product acceptance requires real chat
validation; static checks alone do not establish delivery or dialog behavior.
