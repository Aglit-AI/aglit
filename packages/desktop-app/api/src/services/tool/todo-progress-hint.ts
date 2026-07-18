const DOCUMENTATION_PROGRESS_HINT_PROBABILITY = 0.2;
export const TODO_STATE_CHECK_INTERVAL = 4;

export const TODO_STATE_CHECK_REQUIRED_HINT =
  '[TODO STATE CHECK REQUIRED] Several non-todo tools completed while unresolved todos remain. Call p1_todo view now and mark every genuinely completed item done with completionSummary plus its exact imageAssetUri before continuing; leave unfinished items pending.';

export const shouldRequireTodoStateCheck = (
  nonTodoCompletionCount: number,
  summary: { unresolvedItems?: Array<{ status?: string }> } | null | undefined
): boolean =>
  nonTodoCompletionCount >= TODO_STATE_CHECK_INTERVAL &&
  Array.isArray(summary?.unresolvedItems) &&
  summary.unresolvedItems.length > 0;

export const TODO_PROGRESS_HINT =
  'Progress checkpoint: Check the current todos after this tool result. Mark each genuinely completed todo done immediately with completionSummary plus the best matching proof. Never defer todo updates until the final response; leave unfinished or unverified todos unresolved.';

export const DOCUMENTATION_PROGRESS_HINT =
  'Documentation reminder: When this work introduces or changes a feature, API, workflow, architecture, security boundary, or deployment behavior, update the relevant durable documentation as the implementation evolves. Add or revise architecture, sequence, or flow diagrams when they materially clarify the interaction.';

export const PROOF_QUALITY_HINT =
  'Proof reminder: Match proof to the todo outcome. For UI, mobile, browser, stream, document, image, or other visible work, prefer a fresh screenshot, live frame, rendered preview, or product artifact showing the finished result; do not use a random terminal snapshot as primary proof. Terminal snapshots are primary proof only when terminal output itself is the outcome, and otherwise are supporting evidence. Inspect the exact image you intend to use before finalizing. Do not use a black, blank, stale, ambiguous, or unrelated frame. Completion calls require the exact agent/session-scoped proof.imageAssetUri; when only part of the image proves the result, also pass proof.boundingBox with normalized x, y, width, and height (each from 0 to 1) so the preview isolates the relevant region.';

export const appendTodoProgressHint = (
  existingHint: unknown,
  todoRandomValue = Math.random(),
  documentationRandomValue = Math.random(),
  _proofRandomValue = Math.random()
): string | undefined => {
  const normalizedExistingHint =
    typeof existingHint === 'string' && existingHint.trim().length > 0
      ? existingHint.trim()
      : undefined;

  const hints = [normalizedExistingHint];
  // Progress is a deterministic checkpoint after every tool result. Random reminders were
  // routinely ignored and allowed completed work to remain pending until the final response.
  void todoRandomValue;
  hints.push(TODO_PROGRESS_HINT);
  if (documentationRandomValue < DOCUMENTATION_PROGRESS_HINT_PROBABILITY) {
    hints.push(DOCUMENTATION_PROGRESS_HINT);
  }
  // Proof selection is a completion invariant, not an occasional reminder.
  hints.push(PROOF_QUALITY_HINT);
  return hints.filter((hint): hint is string => Boolean(hint)).join('\n\n') || undefined;
};
