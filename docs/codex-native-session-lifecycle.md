# Codex native session lifecycle

An Aglit chat session and a Codex native thread are related but distinct identities:

- `sessionId` identifies the durable Aglit chat, timeline, tasks, tools, and UI route.
- The Codex `thread_id` identifies the provider-native conversation used by `codex exec resume`.

The first Codex turn starts with `codex exec`. The provider's `thread.started` event is persisted in
the session's `codex-cli.log`. Every later `p1_system_chat` follow-up for that Aglit session resolves
the latest usable native thread and invokes `codex exec resume <thread_id>`. The follow-up sends the
new user message and attachment context only; Codex retains the earlier conversation in its thread.

If no usable native thread can be recovered—for example, for a legacy session whose provider log is
missing—the chat tool falls back to bounded Aglit timeline replay. Other providers continue using
timeline replay when they do not expose an equivalent native resume mechanism.

```mermaid
sequenceDiagram
    participant User
    participant Chat as p1_system_chat
    participant Log as session codex-cli.log
    participant Codex

    User->>Chat: Follow up with Aglit sessionId
    Chat->>Log: Resolve latest usable thread_id
    alt Native thread exists
        Chat->>Codex: codex exec resume thread_id + new message
    else Native thread unavailable
        Chat->>Chat: Build bounded timeline replay prompt
        Chat->>Codex: codex exec + replay prompt
    end
```

Provider subprocess exit after a completed turn does not terminate the native conversation. The
thread remains resumable until its provider state is removed or becomes unavailable.
