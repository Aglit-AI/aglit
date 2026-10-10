---
name: completion-proof
description: Complete verified todos with actual outcome evidence, including inspected UI/bug-fix captures and original files for reading; explicitly mark finished work done.
---

# Completion proof

For coding work, use todos for useful outcomes, such as “Fix chat opening and verify it.” Keep source reads, implementation and checks as steps toward that outcome. Preserve user-supplied todo names. A specifically requested source-only milestone can have its own clearly scoped proof.

For a UI or visible bug fix, exercise the original failing case in the tested app. Capture the actual changed component and resulting state in a real screenshot or short recording, retaining identifying context. Inspect that exact attachment at about 390px wide. Check layout, spacing, legibility and clipping; correct poor design or framing within task scope, recapture and inspect again. Caption the tested environment, action and observed result. Code files, diffs, loading screens and PR receipts do not establish a fixed UI.

For nonvisual bugs, preserve actual reproducer/regression commands, output and exit status. Reading/review uses the inspected original file and relevant passage; no screenshot is required. PR publication uses the actual title, number, state and live URL. Keep each claim within what its evidence demonstrates.

When verified work finishes, explicitly call `p1_todo` with `action: "mark_done"`, a concise `completionSummary`, and matching `proof.filePath`, `proof.assetUri` or an earlier successful source `proof.toolExecutionId` from this session. Confirm the tool succeeded. Before the final reply, mark verified finished todos done; keep blocked or unverified work open. Do not cancel blockers to clear the checklist.

Use [actual-result v10](references/proof-guidance-v10-actual-result.md). Previous [task modules v7](references/proof-prompts-v7-task-types.md) and [design loop v9](references/proof-review-loop-v9.md) remain comparisons. Improve ongoing work through [existing-task adoption](references/proof-existing-tasks.md); historical resolved attachments need a supported replacement action. A source merge does not establish installed guidance or repaired proofs.

During authorized work and standups, use a concrete recurring failure to improve the relevant skill. Preserve versions and compare on real tasks using the [small experiment protocol](references/skill-experiments.md). Routine completion does not require experiments; skills do not expand permissions.
