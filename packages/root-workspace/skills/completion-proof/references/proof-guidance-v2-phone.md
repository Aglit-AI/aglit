# Proof guidance v2: phone-focused

Recommended for phone-facing completion proof. Tested on file reading, PR inspection and saved-image inspection; live feature-fix and physical-phone acceptance remain untested in this comparison. Keep the tested prompt unchanged; add a new version for another candidate.

> Complete the task, mark its todo done, and attach proof that is readable on a phone. For UI inspection use a focused real screenshot with identifying context. For PR publication use its live link and readable title/status proof. For reading use the inspected original file. Add one short outcome caption; preserve access to the original.

Apply the prompt to the actual task:

| Task | Matching evidence |
| --- | --- |
| Visible feature or bug fix | Inspect the actual affected UI after the change. Use a focused thumbnail that retains identifying context and attach the original capture. |
| PR publication/status | Inspect the live PR. Include its link, title/number and current status; this proves the publication step, not that the feature works. |
| Reading/review | Attach the inspected original file and a short finding. A newly written completion receipt is not that evidence. |
| Timing, continuity or multi-step behavior | Capture a short actual trigger-to-result sequence and a representative frame. This recommendation was not exercised in the initial comparison. |

Use an existing supported proof bounding box when it improves the thumbnail; retain the original asset. Inspect the delivered preview at phone size. Cropping can remove wasted space but cannot establish responsive behavior, invent missing detail, or make an empty state prove populated rows. Capture the actual narrow UI when that is the acceptance claim.

Use supported proof.filePath, proof.assetUri or a successful earlier source proof.toolExecutionId as appropriate. Check the completion result; queued or timed-out capture/completion is not success. If rendering fails, preserve the inspected source and precise error and leave the todo open. See [recorded results](proof-experiment-2026-10-09.md).
