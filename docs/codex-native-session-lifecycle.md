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

## Native file execution with Aglit previews

Codex uses its native `apply_patch` tool when the session has writable `p1_file` access. Set
`AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS=0` as an emergency kill switch. The edit executes inside Codex
rather than round-tripping through an MCP file call. Completed Codex `file_change` events are mirrored
asynchronously through the existing Aglit file-view path so desktop, web, and mobile receive the
same session file-activity preview. The mirror is presentation/audit work after the native edit; it
is not fed back into the model as another tool decision.

```mermaid
sequenceDiagram
    participant Codex
    participant Workspace
    participant Adapter as Codex adapter
    participant Preview as Aglit file activity
    Codex->>Workspace: native apply_patch
    Codex-->>Adapter: completed file_change(path, kind)
    Adapter->>Preview: asynchronous mirrored file view
    Preview-->>Adapter: persisted file frame / preview
```

Native command execution remains disabled. Codex's general command tool is not a read-only search
primitive: enabling it for `rg` or file discovery would also permit shell-side mutations outside
the consolidated Aglit tool approval and preview contract. A native-search benchmark therefore
needs either a provider-level read-only command policy with complete command event interception or
a distinct provider-native search capability; it must not enable unrestricted shell execution as
an undocumented substitute.
