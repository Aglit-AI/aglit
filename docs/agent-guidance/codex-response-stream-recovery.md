# Codex response stream recovery

The authenticated Aglit provider configuration bounds a response stream with no
incoming data to 180 seconds and allows two stream retries. This is an idle
timeout on model responses, not a deadline on a whole turn, tool execution,
approval, or user-input wait. A healthy stream resets its idle deadline as data
arrives. Inference remains on the configured Aglit proxy.

Native app-server error notifications with `willRetry=true` produce a sanitized
assistant chat update through the ordinary persisted `message_added` path.
Raw transport error details are not included. Retry updates have unique item
identities and no final-answer phase; they cannot finalize a session or task.
When retries are exhausted, the existing terminal-failure recovery path applies.

```mermaid
sequenceDiagram
    participant Native as Codex native provider
    participant Chat as Aglit chat
    Native->>Native: Stream idle deadline expires
    Native->>Chat: Retrying notice (persist and stream)
    Native->>Native: Retry through authenticated Aglit proxy
    alt Response succeeds
        Native->>Chat: Continue ordinary assistant and tool events
    else Retries exhausted
        Native->>Chat: Existing terminal failure handling
    end
```

Focused regression coverage includes the bundled Codex subprocess against a
local incomplete-SSE fixture, sanitized retry updates, resumed responses,
terminal failure, and adapter persistence without session finalization.
Fixture success does not establish recovery on an already deployed employee.