# Chat events across managed generation promotion
> Readable guide: [Chat](../../.aglit/wiki/product/chat.md). This file remains the working note.


Provider event subscribers are owned by the Electron process running the native provider.
Persisted invocation records expose ownership and status across generations, but do not transport
text deltas, tool events, or completion events. Routing a reconnect to a promoted process alone
therefore cannot subscribe to a provider still running in a draining process.

The existing session event route relays that read subscription after the active generation's
consolidated authentication and scope middleware. It resolves the exact authorized agent/session
against persisted invocation records, requires live provider and owner PIDs, and maps that owner
only to a known retained supervisor generation. The port cannot come from request input. All new
SDK, MCP, chat actions, and tool requests continue through the active generation.

```mermaid
sequenceDiagram
  participant Client
  participant Supervisor
  participant Active as Promoted generation
  participant Owner as Draining provider owner
  Client->>Supervisor: Existing scoped session event subscription
  Supervisor->>Active: Current active pointer
  Active->>Active: Consolidated authentication and scope authorization
  Active->>Active: Resolve live persisted owner and supervised generation
  Active->>Owner: Same signed request and credentials, loopback SSE
  Owner->>Owner: Existing authentication and scope authorization
  Owner-->>Active: Existing provider event stream
  Active-->>Client: Stream bytes with backpressure
  Client->>Active: Disconnect
  Active->>Owner: Close owned upstream subscription
```

The relay does not create a second local subscription, restart providers, or emit finalization.
Only a supervised ready process may relay, preventing a draining owner from relaying back. A
ready candidate may read from the current active owner for validation before promotion. Failure to reach the owner closes
the connection so the existing client reconnect path can recover; it does not pretend the session
ended. Header establishment has a bounded deadline; established SSE has no inactivity timeout.

Remote ECDH keys are shared per device through the existing persisted security store. The relay
requires matching encryption-mode and server-public-key headers before forwarding any bytes.
Each encrypted event already carries its nonce; the relay does not encrypt the envelope again.
An owner auth failure or encryption mismatch closes the stream without forwarding its body.

This compatibility path supports producers already running before the change. Durable chat
history and live-stream snapshots remain the existing reconnect hydration sources; this relay
does not invent replay of historical text deltas. A future producer-owned durable event journal
can replace the relay once all retained producer generations emit that contract.

The global `/chats/active` stream opens one authenticated owner subscription per retained
generation. It accepts only transient `session_event` envelopes whose agent/session match that
owner's persisted invocation scopes. Owner snapshots and history refreshes are ignored; active
generation persisted invocation updates remain the source of status snapshots. Encrypted
envelopes use the existing request key to decode, pass the ownership scope filter, and re-enter
the normal encrypted global stream writer. A bounded 512-entry digest set suppresses duplicate
timestamped events; unsequenced identical text deltas are preserved. Complete SSE frames are
parsed with a 1 MiB bound. Disconnects close every exact upstream; failures close the client for
normal reconnect without adding a polling loop or a second task-state queue.
Owner requests add a standard HTTP `Via` hop. An already-relayed global request serves local
events without opening another fan-out layer, preventing duplicate signed-nonce use during
candidate validation. `Via` does not alter authentication or scope; a caller supplying it can
only suppress its own additional read subscriptions.
Legacy in-process IPC adapters retain their existing local subscriptions and `req.on` cleanup.
They are not treated as signed HTTP requests, and optional native response hooks are checked
before use. Cross-generation forwarding belongs to the authenticated HTTP product path; the
chat handler does not invent credentials for an IPC request.

Validation must demonstrate new events through the changed authenticated product route while
the same native provider PID remains alive in a draining generation. A connected-only response
or a direct owner-port probe establishes diagnosis, not completion of that gate.

The current supervisor has no standalone candidate-preparation endpoint or stage-only flag:
`/promote` prepares, starts, validates, and promotes in one operation. Therefore a manual
"stage then validate" command is not an available gate. The executable managed canary command
is `pnpm run deploy:desktop:managed:fast:canary`, when that deployment is authorized.

The candidate bundle owns its continuity gate through the existing remote health handler.
Its supervised `starting` process can already serve the authenticated event routes, but both
remote GET health paths return metadata-free `503` until verification finishes. The existing
supervisor waits on those paths before marking the candidate ready or promoting its pointer;
the supervisor itself does not need to restart or adopt a new control endpoint.

For every retained owner, the gate selects its most recently active existing provider session
and opens the real owner/candidate session and global SSE routes using the localhost SDK
credential. A pass requires the same fresh, timestamped substantive event in all four streams,
unchanged persisted/native owner PIDs, and `401`/`403` from an unauthenticated candidate remote
session request. Connected acknowledgments, health responses, and initial snapshots cannot
satisfy the gate. All subscriptions close after success/failure; a 90-second deadline leaves
the candidate unhealthy if events cannot be proved. An idle retained provider with no events
therefore leaves continuity unverified rather than receiving a fabricated pass.

Proof is persisted at `<userData>/deploy-chat-event-proof/<generationId>.json` with event
digests/types and provider identity, never native message text or credentials. Ordinary
unsupervised runtimes, initial bootstrap, and candidates with no retained providers have no
applicable continuity gate. The already-serving generation does not become unhealthy because
of this candidate check. Browser encryption validation still requires the existing real
browser signer; localhost runtime evidence does not claim that additional gate.

An isolated fixture server, edited generation-state PIDs, or successful promotion cannot
substitute for matching event evidence. The new candidate gate remains unverified until an
actual managed candidate produces its persisted proof.
