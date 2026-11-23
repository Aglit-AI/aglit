# Todo visual-proof completion lifecycle
> Readable guide: [Proof](../../.aglit/wiki/product/proof.md). This file remains the working note.


New todo completions are deny-by-default. A media URI is routing context, not proof that the
media belongs to the todo, agent, session, or a completed product action.

## Required lifecycle

1. Create the todo before producing its completion proof.
2. Produce fresh media through a completed audited tool execution in the same agent and session.
3. Use the exact `/session-assets/<employeeId>/<sessionId>/...` URI returned by that execution.
4. Resolve the media without shared-storage fallback and derive its timestamp from the completed
   producer execution.
5. Reject stale media and media already used to complete another todo.
6. Run semantic proof review while the todo is still pending.
7. Only after a passing review, persist the completed todo, add its completion timeline/card, and
   emit the single completion notification.

```mermaid
sequenceDiagram
    participant A as Agent
    participant P as Proof producer
    participant T as Todo tool
    participant V as Semantic verifier
    participant S as Todo/timeline store
    participant N as Notification service

    A->>T: Add todo
    P-->>A: Fresh scoped media URI
    A->>T: mark_done(todo, media, summary)
    T->>T: Validate scope, producer, freshness, reuse
    T->>V: Review proof while todo is pending
    alt review passes
      V-->>T: pass
      T->>S: Persist completion and timeline
      T->>N: Emit completion once
    else review fails or is inconclusive
      V-->>T: reject
      T-->>A: Error; todo remains pending
    end
```

The deprecated `/session-assets/sessions/...` namespace and agent-scoped-to-global filesystem
fallback remain compatibility reads for old history only. They cannot satisfy a new completion.
A proof asset cannot be reused for an unrelated todo.

Terminal snapshots and other new proof producers must write directly to the authenticated
agent/session namespace. An invalid producer scope is a tool defect: repair the producer and
capture fresh proof. It is not an agent-instruction failure and must not be worked around by
rewriting the URI or accepting shared storage.

## Background browser recovery

Background browser work must remain background-scoped. When opening a tab without a current
Chrome window, use an existing extension-bearing window id with `openInBackground: true`. Do not focus
Chrome, create a profile picker, bootstrap another Chrome window, or spawn another profile. If the
verified native-host connection cannot recover the existing target, return a structured
unavailable error and preserve the user's foreground application.

## Negative invariants

Stale, reused, uninspected, wrong-agent, wrong-session, and shared/global proof must leave the todo
pending. These failures must not persist a completion, add a completion timeline/card, or emit a
completion notification.
