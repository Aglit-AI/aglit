---
kind: cuj
target: audited-session-closeout
---

# Completed sessions require an audited user reply

```mermaid
flowchart LR
  A[Provider exits] --> B{Audited handoff persisted?}
  B -- No --> C[Resume same provider thread]
  C --> D[Call respond_to_user or request clarification]
  D --> B
  B -- Yes --> E{Todos resolved or clarification requested?}
  E -- No --> C
  E -- Yes --> F[Emit successful session stop]
```

1. Start a real tracked task session with at least one todo.
2. Complete the task and resolve every todo, then let the provider emit ordinary final prose without calling `p1_system respond_to_user`.
3. Verify the session remains incomplete and the same native provider thread is resumed for closeout.
4. Call `p1_system respond_to_user` with the required inspected proof.
5. Verify the reply appears in the real chat timeline, the tool execution is recorded as completed, and only then does the task/session transition to completed.
6. Repeat with a rejected or failed `respond_to_user` call and verify the task remains active until a later successful audited reply.
