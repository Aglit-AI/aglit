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
