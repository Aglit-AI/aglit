# Aglit guidance

This guide now lives in the [aglit-remote-development skill](../../codex-skills/aglit-remote-development/SKILL.md). Its [maintained reference](../../codex-skills/aglit-remote-development/references/guidance.md) preserves the detailed guidance.

## Disabling automatic task triggers

The chat's Scheduled task card opens Active triggers. Disable triggers clears all
triggers through the existing authenticated `p1_task` update action on the linked
task's agent, session, device, and workspace. It keeps the task, status, sequence,
and run history. The backend clears the next scheduled run when triggers change.
An in-flight run is not cancelled. The dialog blocks repeated submissions, displays
save failures for retry, and hides the card after a successful save while refreshing
persisted task state. Configure triggers again from task settings to restore them.

### Open-chat identity

An opened web chat belongs to the complete `(deviceId, workspaceId, agentId, sessionId)` tuple.
Dock merging, presentation state, attention dismissals, React keys and transcript reads must use
that identity. Session-only actions may resolve a unique saved chat; collisions require an
explicit descriptor and must never select the first owner. Switching teams on one device retains
the authenticated outgoing chat just as switching devices does.

Dock descriptors remain persisted per account. Transcript checkpoints use account-scoped v4
session storage and exact owner metadata; account changes cancel pending checkpoints and clear
in-memory transcripts. Legacy dock descriptors keep their recorded identity, including unknown
scope. Unknown-account v3 transcripts are rehydrated from the authenticated owner rather than
adopted into a new account. A matching session ID never authorizes retargeting an older descriptor
or cache entry. Authorized-scope filtering and authenticated owner validation remain required.
