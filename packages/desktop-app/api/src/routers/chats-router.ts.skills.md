# Chat lifecycle validation

## Stop then follow up without losing native history

Start a real Codex chat with a pending wait tool. Stop through the authenticated chat stop route, then send a follow-up to the same chat. Verify that the wait result is recorded before provider termination, the same native thread resumes without missing-tool-output recovery, the follow-up is acknowledged, and the stopped task is not silently restarted. Inspect the visible chat and persisted timeline together.
