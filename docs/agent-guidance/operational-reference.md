# Aglit guidance

This guide now lives in the [aglit-runtime-operations skill](../../codex-skills/aglit-runtime-operations/SKILL.md). Its [maintained reference](../../codex-skills/aglit-runtime-operations/references/guidance.md) preserves the detailed guidance.


### Invalid maintenance ownership

A persisted device-maintenance task whose system-task key, workspace or configured
agent does not match the enrolled device owner is an invalid definition. Reject it
before run creation and let the scheduled-launch failure path pause it and clear
its next run. Preserve its history and original device binding for repair; never
retarget it to another named physical device. Missing identity or other temporary
launch failures remain retryable. A ready health endpoint alone does not establish
that authenticated agent reads or browser controls are usable.
