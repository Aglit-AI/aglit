---
kind: cuj
target: managed-desktop-deploy
---

# Failed promotion preserves MCP and desktop control

1. Start from a healthy managed canary generation with an existing task provider and desktop stream.
2. Promote a candidate generation, then force that candidate to fail after promotion.
3. Verify the supervisor selects the prior healthy generation and `sdk-ipc.json` names its live socket.
4. From a fresh MCP stdio client, execute `p1_desktop` with `action: list_apps` successfully.
5. Reconnect the existing production desktop stream and perform one harmless remote input action.
6. Capture the real production stream plus supervisor generation, SDK endpoint, and dispatch evidence.


# Partial API failure does not strand employee tools

1. Observe supervisor liveness separately from `runtimeReady` and both generation API health fields.
2. A short burst of failed probes must preserve the current generation. A sustained main-only or remote-only failure must recover after six failures spanning two minutes.
3. After recovery, verify authenticated `/user/tools`, a real harmless SDK call, and the existing delegated task's provider progress; HTTP 200 from the supervisor alone is insufficient.
