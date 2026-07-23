# Provider generation handoff lifecycle

Provider cleanup uses two independent boundaries:

- `respond_to_user` is the canonical terminal handoff. It finalizes the current task turn.
- `p1_system action="release_provider"` is an explicit nonterminal handoff. It ends only the
  provider turn, preserves the session, native provider resume id, task ownership, and unresolved
  todos, and allows a later user message to resume the same session.

`stop_session` is a user cancellation/pause operation. It is not a rollout handoff and must not be
used to free provider admission.

Both actions are verified release boundaries for their resident provider tree. They atomically
persist each matching lease as `releasing`, terminate the process group, wait for the tree to exit
(escalating after the grace period), and only then atomically persist `released`. Success is
returned only when no provider tree remains; otherwise a structured failure is returned and the
`releasing` lease remains admission-blocking. Released leases retain native resume ownership and
session/todo metadata across generations.

The provider process owns its MCP stdio bridge. The bridge may reconnect its HTTP client to the
stable localhost supervisor while its provider remains alive, but its stdin cannot be transferred
to a replacement provider. After a provider exits, the periodic restart-resource reaper removes
any bridge whose parent is no longer that live provider. The promoted generation then uses the
persisted native Codex resume id to spawn a new provider process, which creates a fresh MCP stdio
bridge and binds it to the stable localhost HTTP supervisor. Automatic Codex recovery runs in
managed generations, but only the currently promoted generation may dispatch it; draining
generations fail closed and leave recovery to the promoted owner.

## Retirement invariants

A draining generation is eligible for retirement only when its loopback drain report is readable,
all generation-scoped provider, task-run, and tool counts are zero, the most recent provider
activity is older than the bounded idle grace, and no WebRTC peer remains connected.

The supervisor fails closed. Active tools never age out. Pending approval or input state remains
provider work. Missing or unreadable drain/activity state never becomes idle because a timeout
elapsed. Before changing generation state or clearing routing pins, the supervisor captures the
generation process tree, requests termination, and verifies that every captured PID has exited.

A registered provider whose resolved session directory has been deleted is a deterministic orphan,
not an idle-timeout case. Inactive recovery may signal its process group only when no tool is active
and no approval, input, pause, or prewarm state is pending. The first scan preserves the active
registry entry, persisted lease, counters, and generation pin while the PID remains alive. A later
scan unregisters the orphan only after process death is confirmed. An unresolved or unreadable
session path remains fail-closed.

```mermaid
sequenceDiagram
    participant Agent
    participant System as p1_system
    participant Provider
    participant Runtime
    participant Supervisor

    alt terminal completion
        Agent->>System: respond_to_user
        System->>Runtime: persist final message + task lifecycle
        Runtime-->>Provider: tool_complete
    else nonterminal rollout handoff
        Agent->>System: release_provider
        System->>Runtime: persist releasing lease + terminate tree
        Runtime-->>System: verified tree exit + released lease
        System-->>Provider: resumable success (or structured failure)
    end

    Runtime->>Provider: SIGTERM after successful handoff
    Provider-->>Runtime: process exit
    Runtime->>Runtime: release admission and memory
    Supervisor->>Runtime: read generation-scoped drain status
    alt active, recent, or unreadable
        Supervisor->>Supervisor: preserve generation and pins
    else proven idle after grace
        Supervisor->>Runtime: terminate old generation tree
        Supervisor->>Supervisor: verify captured PIDs exited
        Supervisor->>Supervisor: clear generation pins
    end
    Runtime->>Runtime: reap bridge after provider-parent exit
    Supervisor->>Runtime: promoted-generation recovery sweep
    Runtime->>Provider: resume native Codex session
    Provider->>Runtime: spawn fresh MCP stdio bridge
```

A later user message clears the in-memory natural-yield marker and starts a normal provider turn
against the preserved session state.
