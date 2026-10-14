# Aglit guidance

This guide now lives in the [aglit-deploy-device-identity skill](../../codex-skills/aglit-deploy-device-identity/SKILL.md). Its [maintained reference](../../codex-skills/aglit-deploy-device-identity/references/guidance.md) preserves the detailed guidance.

Pipeline login starts on the shared `https://aglit.ai` homepage. Its session-sync
bridge accepts that exact source only when the receiving origin is
`https://pipeline.aglit.ai`; the persisted session, CSRF token and Pipeline
operator allowlist remain required. An allowed handoff origin grants no device
or deployment access.

Each screen-capture helper signing invocation waits at most five minutes for the assigned guest’s native keychain approval. A timeout fails the build without admitting an unsigned helper; retry with the guest available to approve the matching prompt. Signature inspection is bounded to fifteen seconds per command. This timeout applies to new builds and does not terminate an existing release job.
