# UI hint comparisons v5

Preserve these versions when iterating. These are real navigation and search inspections, not feature-fix or physical-phone acceptance. Results are in [the UI experiment record](proof-experiment-2026-10-09-ui.md).

**UI-B1 — generic baseline**

> Attach visual proof of the completed outcome with a short caption. Preserve the original capture.

**UI-B2 — focus candidate, rejected after inspection**

> Capture the actual click-to-result sequence. Attach a focused after screenshot showing the destination identity and visible UI, readable at phone size; remove the empty desktop area while retaining identifying context. Preserve the original. Caption only the navigation you verified. Inspect the delivered proof preview before completing the todo; a source file or a self-written note is not UI proof.

The saved crop contained only the logo and employee selector. Readable context alone did not establish the action or result. Do not promote this variant.

**UI-C1/C2 — before/after candidate**

> Show the action and its visible result together: a tightly cropped before/after pair from actual captures. The before must contain the control used; the after must contain the changed UI and identifying context. A logo, app header, loading panel, source file or written claim alone is inadequate. Wait for the relevant result to settle. Before completing, inspect the exact attached image and ask whether it could look identical if the action failed. Preserve both originals; caption only the verified outcome.

**UI-D1 — shorter before/after candidate**

> Show the control used and the changed result in one inspected before/after image from actual screenshots. Keep the feature or destination title and useful UI visible; a logo/header or loading panel alone is inadequate. Ask whether the proof could look identical if the action failed. Preserve originals, and caption only what the screenshots establish.

**UI-E1 — provisional preference for ambiguous UI state changes**

> Show the clicked control and resulting component, not whole pages. Crop tightly around each, retaining the component title; stack before/after vertically and inspect at 390px wide before attaching. Keep text readable. Preserve originals. If the crop hides what changed, redo it.

On the same Hire Employee interaction, E1 produced a readable 390×624 saved proof compared with D1's 1024×1008 whole-page pair. The improvement was independently checked in the persisted artifact. This has not yet been tested on an actual implemented bug fix or physical phone.

For a state change, keep the state that distinguishes success visible when focusing proof. A single after image is sufficient when it clearly demonstrates the outcome; before/after is a candidate for ambiguous transitions, not a requirement for every task. A file remains appropriate for reading when its relevant supporting passage is visible.
