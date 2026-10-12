# Aglit guidance

This guide now lives in the [aglit-deploy-device-identity skill](../../codex-skills/aglit-deploy-device-identity/SKILL.md). Its [maintained reference](../../codex-skills/aglit-deploy-device-identity/references/guidance.md) preserves the detailed guidance.

Pipeline login starts on the shared `https://aglit.ai` homepage. Its session-sync
bridge accepts that exact source only when the receiving origin is
`https://pipeline.aglit.ai`; the persisted session, CSRF token and Pipeline
operator allowlist remain required. An allowed handoff origin grants no device
or deployment access.
