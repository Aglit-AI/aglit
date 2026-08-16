---
kind: cuj
target: provider-exit-audited-closeout
---

# Provider final prose cannot finalize a session

1. Start a real Codex chat session with `respond_to_user` unavailable on the first turn.
2. Ask for a deterministic plain-text response and let the provider exit successfully.
3. Verify the provider output remains non-final reasoning evidence and no `message` event with `providerExitAutoFinalized` is persisted.
4. Verify the orchestrator resumes the same native Codex thread.
5. Verify the recovered turn calls `p1_system respond_to_user` and only its completed execution produces the visible assistant message and successful session stop.
