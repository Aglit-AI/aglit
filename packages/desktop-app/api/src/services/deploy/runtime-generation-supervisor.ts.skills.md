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

