---
name: aglit-visual-proof
description: Select, capture and inspect Aglit completion proof for phone viewing, including UI fixes, PR publication and file inspection, and evolve guidance from real task experiments.
---

# Aglit visual proof

Use for choosing and inspecting matching completion evidence, especially when people view completed work on a phone. For visible product changes, use actual visual or temporal acceptance. Focused code/component checks remain appropriate for other boundaries; do not create screenshots merely to close a step.

For phone-facing proof, use [phone-focused v2](../../packages/root-workspace/skills/completion-proof/references/proof-guidance-v2-phone.md). [Minimal v1](../../packages/root-workspace/skills/completion-proof/references/proof-guidance-v1-minimal.md) is the preserved experiment baseline, not an alternate acceptance policy. When testing or evolving guidance, read the [experiment protocol](../../packages/root-workspace/skills/completion-proof/references/skill-experiments.md) and [initial real-chat results](../../packages/root-workspace/skills/completion-proof/references/proof-experiment-2026-10-09.md). Prefer a small evidence-backed skill improvement when recurring friction appears in authorized work; record a candidate instead if testing is blocked. Do not make experimentation a gate for ordinary completion.

- Reuse the authorized product surface and owned tab/window. Keep interactions background-scoped. Show an inspected current/before image early. For product acceptance, use the actual affected UI, not GitHub screens, mockups or a gallery of reduced previews. A GitHub screenshot and live PR link can prove PR publication/status, with that narrower completion claim.
- Prefer a screenshot or recording of the working feature, then a before/after image pair, then a rendered diff summary. Use a terminal excerpt only when no visual evidence exists, retaining only the few lines that prove the claim. UI tasks require a screenshot of the feature working at every width named by the task.
- Capture a fresh full-resolution after-image for static behavior; record a short actual sequence when timing, continuity or first-attempt behavior matters. Only one proof recording at a time; stop it immediately after the relevant sequence. State environment, exact tested revision, scenarios and gaps.
- Inspect the delivered image at its actual product/device size for readability, unintended downscaling/compression and duplicate tool/action labels or headers. For notification work, inspect the real installed expanded notification and its tap route to the same task/chat. Trace the original source through the attachment/display boundary; a sharp source or passing thumbnail test does not prove delivered image quality. Attach same-chat replyable screenshots/video with honest platform coverage.
- Read the newest relevant original image/frame with the provider's direct image reader before accepting its pixels. Do not wrap native image tools in custom/system execution. Terminal/test proof uses inspected output capture or file; code/file proof uses the actual inspected file.
- Marking the todo done attaches the newest successful source capture or result automatically, so take the capture right before `mark_done`. Pass proof.filePath (exact absolute path) only to choose a different artifact. A written receipt, path mention or live stream link is not saved proof. Never hold a todo open only to publish proof somewhere else.
- Keep captures and result dumps in their owning task/session artifact storage or an explicitly authorized external artifact store. Do not copy or commit media under repository docs, proof folders or ticket-named directories. Link the original asset in authored documentation; historical source links may use the exact archived commit when its original session link is unavailable.
- Review accessible original evidence through its existing task or PR link. Do not require SCP, copies, transfer receipts or cross-task messages for review. If an artifact is inaccessible, record the missing evidence and let the manager choose the next check.
- Keep live resource links exactly as returned, including owning device/session. Live links control existing targets and are separate from saved evidence.
- If capture or product access fails, record the exact observed error and leave acceptance open. Missing evidence is unverified, not failed. Preserve release holds; do not deploy to manufacture proof.

The existing task checkpoint records the artifact, inspection result and precise remaining acceptance gate. Clean up only owned temporary captures/processes/tabs after saving proof; preserve other users' and employees' resources.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
