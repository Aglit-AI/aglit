# Chat terminal activity
> Readable guide: [Chat](../../.aglit/wiki/product/chat.md). This file remains the working note.


A live provider PID and durable task execution status can outlast a chat turn. Neither should keep the composer Stop control active after the client has observed `session_stop`, `session_finalized`, or `session_end`.

The shared UI activity state carries `turnEnded` from the session event manager into the streaming store. A terminal turn suppresses execution controls and stale loading/tool flags while keeping durable unfinished task progress visible. Provider liveness remains authoritative when no terminal turn has been observed. A complete active-provider snapshot also ends a removed turn, recovering a missed terminal event without retaining stale liveness in the store.

An explicit local send, authenticated `follow_up_received`, or an accepted active snapshot clears the terminal turn marker. Existing same-stream stop protection and the pending-send override continue to fence stale snapshots.

```mermaid
flowchart LR
    A[Active turn] -->|Terminal event or removal from snapshot| B[Turn ended; task progress retained]
    B -->|Cached running history or provider PID| B
    B -->|Explicit follow-up or accepted new turn| A
```

Focused regression coverage is in `sessionStreamingStore.unit.test.ts` and `sseSubscriptionManager.test.ts`. Include resident providers, both event transports, missed terminal events, stale composer flags, and follow-up activation when changing this boundary.
