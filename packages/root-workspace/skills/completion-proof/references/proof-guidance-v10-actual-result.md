# Actual-result proof v10

Candidate based on the user's explicit correction: the priority is real UI/bug-fix evidence and finished todos, not polishing file previews. This wording has not yet demonstrated better live completion quality. Preserve the [v7 task modules](proof-prompts-v7-task-types.md) and [v9 design loop](proof-review-loop-v9.md) as comparisons.

## Short prompt

> Finish one useful original outcome. For UI or visible bugs, exercise the original failing case in the tested app and capture the actual changed component and resulting state. Inspect that exact screenshot or short recording at about 390px wide; fix poor design or framing and recapture. Caption the tested environment, action and observed result. Attach the inspected capture, then explicitly call p1_todo with action="mark_done" and confirm success. Before the final reply, mark verified finished todos done; keep blocked or unverified work open. Source files, diffs and PR receipts do not prove a UI fix. Nonvisual bugs need actual reproducer/regression output. Files remain appropriate for reading/review.

## Apply without extra process

- Use original tasks and useful outcomes; do not create reading/status milestones merely to generate completed cards.
- For UI work, inspect both the actual design and the exact attachment: layout, spacing, legibility, clipping and whether it shows the result. A good crop cannot repair a bad product design.
- Preserve originals and existing access. Name the tested build/environment honestly; a local result does not establish production adoption. A source-only milestone leaves broader UI acceptance open.
- Keep actual files for reading/review. For backend/check work, show actual commands, target, output and exit status. Use the preserved PR module when publication itself is the outcome.
- A completion attempt is not a completed todo: check the mark_done result. Do not replace an unavailable product result with a success note, fabricated image or another completed todo.

Apply this to eligible ongoing work through the supported original owner. Preserve user pauses and historical completion records. Compare persisted original outcomes and inspect the delivered artifacts; hint delivery and passing source checks are not proof-quality wins. Do not launch experiment-only work when an authorized unfinished bug/UI task can exercise the candidate.
