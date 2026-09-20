# Provider generation handoff lifecycle

Provider handoff and cleanup have separate owners:

- `respond_to_user` is the canonical terminal handoff. It finalizes the current task turn.
- Provider lifetime belongs to the runtime. The agent-facing `release_provider` action was
  removed on 2026-09-08; stale calls are rejected without lifecycle side effects.

`stop_session` is a user cancellation/pause operation. It is not a rollout handoff and must not be
used to free provider admission.

Both the chat stop route and the `p1_system stop_session` fallback sweep resident provider process
trees by the session-scoped MCP bridge. This remains necessary when a runtime restart or rollout
has lost the in-memory or persisted invocation lease but the native Codex process is still alive.

Runtime-owned teardown verifies release boundaries for the resident provider tree. It atomically
persists each matching lease as `releasing`, terminates the process group, waits for the tree to exit
(escalating after the grace period), and only then atomically persists `released`. Success is
returned only when no provider tree remains; otherwise a structured failure is returned and the
`releasing` lease remains admission-blocking. Released leases retain native resume ownership and
session/todo metadata across generations.

The provider process owns its MCP stdio bridge. The bridge may reconnect its HTTP client to the
stable localhost supervisor while its provider remains alive, but its stdin cannot be transferred
to a replacement provider. After a provider exits, the periodic restart-resource reaper removes
any bridge whose parent is no longer that live provider. The promoted generation then uses the
persisted native Codex resume id to spawn a new provider process, which creates a fresh MCP stdio
bridge and binds it to the stable localhost HTTP supervisor. Automatic Codex recovery runs in
managed generations, but only the currently promoted generation may dispatch it. The previous
generation leaves recovery to the promoted owner after the swap grace.

## Retirement invariants

The stable supervisor has one promoted-generation pointer. Promotion atomically moves all new
HTTP, websocket, SDK, MCP, task, stream, and input admissions to that target. Requests are never
rediscovered or pinned back onto the previous generation, and the proxy does not reject work based
on a per-generation backlog counter.

The previous generation receives one fixed 60-second grace for sockets and responses that were
already in flight. The supervisor then terminates and verifies the complete old process tree.
Provider and task continuation is recovered from durable session, native-resume, task, approval,
and todo state by the promoted generation; stale activity counters, connected viewers,
provider CLIs, and MCP descendants cannot extend the old Electron runtime's
lifetime. MCP clients continue using the stable supervisor endpoint, so their target changes with
the promoted pointer rather than with a durable generation-specific URL.

A missed health probe while the promoted runtime process is alive never creates another Electron
generation. Automatic replacement is process-exit driven. This prevents scheduler pressure from
creating a recovery loop in which each extra runtime makes the next health probe more likely to
time out.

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
    else stale release action
        Agent->>System: removed action
        System-->>Agent: invalid action; no lifecycle side effects
    end

    Supervisor->>Supervisor: atomically promote one routing pointer
    Supervisor->>Runtime: route every new request to promoted runtime
    Supervisor->>Runtime: allow fixed 60-second in-flight grace
    Supervisor->>Runtime: terminate old generation tree
    Supervisor->>Supervisor: verify captured PIDs exited and clear old pins
    Runtime->>Runtime: reap bridge after provider-parent exit
    Supervisor->>Runtime: promoted-generation recovery sweep
    Runtime->>Provider: resume native Codex session
    Provider->>Runtime: spawn fresh MCP stdio bridge
```

A later user message clears the in-memory natural-yield marker and starts a normal provider turn
against the preserved session state.
