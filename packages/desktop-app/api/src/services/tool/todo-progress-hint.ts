const TODO_PROGRESS_HINT_PROBABILITY = 0.2;
const DOCUMENTATION_PROGRESS_HINT_PROBABILITY = 0.2;
const PROOF_QUALITY_HINT_PROBABILITY = 0.2;

export const TODO_PROGRESS_HINT =
  'Progress reminder: Check the current todos now. Mark each todo that is genuinely complete as done immediately with the best available proof; leave unfinished or unverified todos unresolved.';

export const DOCUMENTATION_PROGRESS_HINT =
  'Documentation reminder: When this work introduces or changes a feature, API, workflow, architecture, security boundary, or deployment behavior, update the relevant durable documentation as the implementation evolves. Add or revise architecture, sequence, or flow diagrams when they materially clarify the interaction.';

export const PROOF_QUALITY_HINT =
  'Proof reminder: Inspect the exact image you intend to use before finalizing. Do not use a black, blank, stale, ambiguous, or unrelated frame. Capture a fresh proof image when needed. Completion calls require proof.toolExecutionId plus the exact proof.imageAssetUri returned by that execution; when only part of the image proves the result, also pass proof.boundingBox with normalized x, y, width, and height (each from 0 to 1) so the preview isolates the relevant region.';

export const appendTodoProgressHint = (
  existingHint: unknown,
  todoRandomValue = Math.random(),
  documentationRandomValue = Math.random(),
  proofRandomValue = Math.random()
): string | undefined => {
  const normalizedExistingHint =
    typeof existingHint === 'string' && existingHint.trim().length > 0
      ? existingHint.trim()
      : undefined;

  const hints = [normalizedExistingHint];
  if (todoRandomValue < TODO_PROGRESS_HINT_PROBABILITY) {
    hints.push(TODO_PROGRESS_HINT);
  }
  if (documentationRandomValue < DOCUMENTATION_PROGRESS_HINT_PROBABILITY) {
    hints.push(DOCUMENTATION_PROGRESS_HINT);
  }
  if (proofRandomValue < PROOF_QUALITY_HINT_PROBABILITY) {
    hints.push(PROOF_QUALITY_HINT);
  }
  return hints.filter((hint): hint is string => Boolean(hint)).join('\n\n') || undefined;
};
