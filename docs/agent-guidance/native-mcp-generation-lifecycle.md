# Native MCP generation ownership

Native MCP bookkeeping is owned by the child process that emitted the invocation items. A native item ID is not a functions cell ID or an Aglit tool execution ID.

Each native child allocates a unique generation file under pending-native-mcp.json.generations. Item starts and completions update only that file. The stop guard reads all generation files plus the legacy pending-native-mcp.json array and blocks nonempty, missing, malformed or incomplete state.

```mermaid
sequenceDiagram
    participant Child as Native child
    participant Bridge as Native invocation bridge
    participant Owned as Unique generation file
    participant Guard as Stop guard
    Child->>Bridge: item/started (exact native ID)
    Bridge->>Owned: Persist pending IDs atomically
    Guard->>Owned: Read all generations and legacy state
    Guard-->>Child: Block while any pending/unknown state exists
    Child->>Bridge: item/completed (exact native ID)
    Bridge->>Owned: Remove only matching ID
    Note over Bridge,Owned: stop/error/kill intent does not retire ownership
    Child->>Bridge: Confirmed process close
    Bridge->>Owned: Retire only own generation and temporary write
    Bridge->>Bridge: Emit retirement evidence with generation/code/signal
```

Only the owning child process's close callback retires its generation. Duplicate/late close cannot remove a newer generation. A retirement I/O failure leaves state fail-closed while process cleanup continues. Other running generations remain protected.

Unknown legacy entries are preserved. No missing cell, missing tool result, absent log entry, timeout, kill request or completed email is terminal evidence. The source change provides no automatic legacy clearing or manual recovery action. Unclean bridge termination may leave unresolved generation files; those also stay fail-closed until independently verified recovery exists.

Aglit's actual tool executions and approval records are separate. Native-wrapper retirement does not change their state or grant approval. Provider/native child exit is not evidence that an underlying deferred action or approval has resolved.

Historical handoff validation passed 11 isolated lifecycle/protocol cases and reproduced the confirmed-close defect on the original base. That evidence predates the user-directed removal of automated test files and runners; the fixture is retained only with the private handoff, and is not recreated in source. Current source integration uses bounded syntax checks and the normal repository source guards. Historical manager-message/occurrence cases verified RPC dispatch and exact acknowledgement, not installed model inference.

Live adoption requires the existing release owner and installed-source binding. Existing unresolved native IDs require their own terminal/ownership proof; this preventative lifecycle patch does not certify or clear them.
