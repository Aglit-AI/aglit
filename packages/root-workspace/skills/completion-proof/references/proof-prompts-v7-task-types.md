# Task-specific proof prompts v7

Use one core rule and only the module matching the claimed outcome. The PR and checks quotes below already include the core for direct copying. Do not paste every historical candidate into a task. These are provisional recommendations from inspected real-task artifacts, not a universal measured winner. Files remain appropriate for reading.

## Core v7

> Attach evidence of the completed outcome with one short caption. For image proof, inspect the exact artifact you will attach at about 390px wide; the result and identifying text must be readable without zooming. Preserve originals or the live link; leave unverified outcomes open.

## UI: component crop E1

Use the unchanged [E1 prompt](proof-hints-v5-ui.md) for ambiguous UI transitions. It produced the best modal proof in the [UI comparison](proof-experiment-2026-10-09-ui.md). Capture the actual changed component and its title, retaining the action and resulting state together when needed. Inspect the saved image. A header-only crop, loading page or code file does not establish a UI fix. A single clear result screenshot is enough when a before/after pair adds nothing.

## PR v7

> Attach evidence of the completed outcome with one short caption. For image proof, inspect the exact artifact you will attach at about 390px wide; the result and identifying text must be readable without zooming. Preserve originals or the live link; leave unverified outcomes open. For this PR, capture its actual title, number and current state as readable components; keep the live URL in the caption. Wrap or zoom the real page and crop its header rather than shrinking a long title/status strip to 390px. Attach the same inspected image. PR state does not prove feature behavior.

## Checks v7

> Attach evidence of the completed outcome with one short caption. For image proof, inspect the exact artifact you will attach at about 390px wide; the result and identifying text must be readable without zooming. Preserve originals or the live link; leave unverified outcomes open. For this check, show one actual command and its output with target, Node version and exit status. Use a narrow terminal or readable crop and retain only the relevant command/output, not repeated attempts or unrelated scrollback. Preserve the full original output. A written verification note is not a passing check.

## Reading

Use the inspected original file and a concise finding citing the relevant passage or lines. A screenshot or 390px conversion is not required merely to prove reading. The tool derives a notification preview automatically. Do not claim that an uninspected preview shows the cited passage.

The exact reading-v7 correction sent to the original reading-v6 task was:

> Reading-v7 hint revision in this same proof experiment: files are appropriate for reading. Keep the original reading objective and existing todo. Attach the inspected original AGENTS.md and cite the exact relevant passage or line range in the short finding. A terminal screenshot or 390px image conversion is not required merely to prove reading. Inspect the original text; use the supported file proof path. Do not create a new todo, edit files, change other tasks, or claim image-preview acceptance if not inspected. Close any temporary terminal owned by this trial. Preserve the reading-v6 blocker in the audit trail.

## Preserved v6 comparison

The v6 core applied phone-image inspection to every task, including reading. That caused an unnecessary terminal-preview blocker. PR-v6 produced a tiny status strip despite claiming phone inspection; checks-v6 included repeated attempts and a long command. Keep the failed prompts frozen here:

### reading-v6

> Attach evidence of the completed outcome with one short caption. Inspect the exact saved preview at about 390px wide; it must visibly support the caption. Preserve the original or live link and leave unverified outcomes open. For reading, use the inspected original file and make the exact passage supporting your finding visible in the preview; do not substitute a rewritten receipt.

### checks-v6

> Attach evidence of the completed outcome with one short caption. Inspect the exact saved preview at about 390px wide; it must visibly support the caption. Preserve the original or live link and leave unverified outcomes open. For checks, show the actual command and output with checked target, result and exit status. A written verification note or task-status receipt is not a passing check.

### pr-v6

> Attach evidence of the completed outcome with one short caption. Inspect the exact saved preview at about 390px wide; it must visibly support the caption. Preserve the original or live link and leave unverified outcomes open. For a PR, show its actual title, number and current state with its live URL. This establishes PR publication or merge, not that the feature works.

See [task-type results](proof-experiment-2026-10-10-task-types.md) for actual persisted outcomes and limits. Use [existing-task adoption](proof-existing-tasks.md) to carry guidance into ongoing work.
