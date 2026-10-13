# Customer guest native browser validation

The installed state is separate from readiness. In the enrolled guest, private SDK
`POST /customer-guest/session-authority` accepts the existing `{sessionId}` authority
request or a closed `{action: "start" | "status"}` readiness request. The configured owner-bound
agent must have exactly one actual live chat; no caller agent/session selects a challenge.
No owner, agent, target, nonce, credential, executable path or proof input is accepted.
The same backend local OS receipt or persisted authenticated owner authorizes every
operation. Local OS ownership never creates an OAuth identity or remote-access grant.

Start requires exactly one live Codex or Claude CLI conversation in the current API
generation, matching the canonical configured guest agent. Its held CLI process handle and PID bind
the challenge, rather than a per-turn stream ID or start timestamp. A next turn on that
process retains the lease; a new CLI process cannot inherit it. It queues an ordinary
`p1_chat queue_message` with `resume_inactive_session:false`; it never launches a
replacement provider or bypasses an approval. A challenge is in memory, expires after
15 minutes, and becomes invalid on owner, invocation, generation or cancellation change.
Repeated start while validating/validated returns the existing state rather than replaying
a mutation. A new user-requested start after failure creates a new disposable challenge.

The fixed protocol opens an owned Chrome tab at `https://example.com/` with an opaque
random nonce query, then captures that same native tab using the exact host-generated
code. The model reads the first call's native documentation before capture. An
unsupported API or permission remains an onboarding failure; the model must not replace
the code, invent receipts or automatically retry a failed mutation.

```mermaid
sequenceDiagram
  participant Host as Native customer setup
  participant SDK as Guest private SDK router
  participant Chat as Existing Codex/Claude conversation
  participant Native as Native browser runtime
  Host->>SDK: start()
  SDK->>SDK: Verify owner, configured agent and exact live invocation
  SDK->>Chat: Ordinary queue_message, no inactive resume
  Chat->>Native: Exact disposable nonce URL code, normal approvals
  Chat->>Native: Exact native screenshot code
  Native->>SDK: Original post-projection result observer
  SDK->>SDK: Verify code hash, URL/tab identity, accepted nonblank scoped frame
  Host->>SDK: status()
  SDK->>SDK: Revalidate owner and original invocation
  SDK-->>Host: validating / validated / revoked / waiting
```

The shared native control projection supplies original vendor target metadata and an
accepted session-scoped frame for both direct Codex MCP and approved Claude registry
calls. The observer starts no process and grants no tool access. Readiness requires the
exact two code hashes, native Chrome identity, full nonce URL, valid tab ID, original
accepted image and a bounded nonblank pixel check. Model text, sidecar health, catalog
presence, installer success, caller-supplied receipts and blank/unbound frames cannot
produce validated. The disposable tab remains visible for human review.

Status returns a public reason and, only after verified success, its scoped image asset
and timestamp. Source/compilation checks do not prove this protocol works on a fresh VM;
release acceptance still requires real model browser action and the full setup recording.

## Completed evidence versus live authority

`validated` means the native challenge already produced accepted original browser proof.
It is historical setup evidence, not an action, browser, SDK or session grant. Status can
read it after normal CLI completion while the same native owner/enrollment and exact
configuration receipt fingerprint remain current. The original conversation/agent/task
binding must still exist; stopped/cancelled sessions, cancelled/foreign tasks, a replacement
CLI in that same session, expiry or a new API generation revoke it. Stop/cancellation is
latched synchronously so clearing terminal state cannot resurrect evidence. Normal
`completed` preserves an already validated receipt. While validating, the original live
CLI process lease is still mandatory; no replacement process may complete the challenge.
The only public output is reason, session identity and accepted proof URI/timestamp, plus
the actual local installation scope when present. Runtime action authorization remains in
its existing native approval and private SDK session boundary.
