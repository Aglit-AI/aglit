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
generation process tree. If that tree still contains a provider CLI, MCP bridge, or provider-owned
tool descendant, the entire generation remains running; retaining only an orphaned child is not a
valid handoff because the runtime still owns event delivery and finalization. After the provider
tree drains, the supervisor requests generation termination and verifies that every captured PID
has exited.

Candidate readiness is also controller-versioned. The supervisor status capability includes the
effective MCP canary timeout, and managed rollout treats controllers below the current 120-second
contract as legacy even if they support durable generation state. When the staged build contains a
newer controller, rollout uses the supervisor's generation-preserving restart contract, verifies
that the same active generation and desktop-capture readiness were restored, and only then runs the
candidate gate. This prevents a legacy 30-second controller from rejecting a healthy staged MCP
before the controller containing the corrected readiness policy can become active.

The persistent desktop publisher has a split packaged-code boundary during runtime-only rollout.
Its preload remains inside the signed `app.asar`, where Electron's ASAR integrity policy permits it
to create the IPC bridge. The publisher HTML and renderer may resolve from the current
`app.asar.unpacked` runtime delta so publisher behavior can advance without selecting stale renderer
assets. Replacement readiness therefore proves both boundaries: the signed preload must expose the
bridge, and the current renderer must publish a session before the previous publisher is retired.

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
    alt active, recent, unreadable, or provider process still resident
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
