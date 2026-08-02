---
kind: cuj
target: delegated-chat-focus
---

# Delegated messages do not open or focus chat UI

1. Put a non-Aglit application in front.
2. Send a queued message to an existing task session without a `focus` argument.
3. Verify the message reaches that exact session and resumes or queues normally.
4. Verify no deep link opens and the frontmost application does not change.
5. Repeat with `focus: true` and verify explicit user-requested focus still opens the target session.

